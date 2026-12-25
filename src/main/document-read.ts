/**
 * The lane a document the person opened is read on.
 *
 * Every other file read of this process shares four threads (libuv's pool). In a synced Collection a read
 * of a file that is not on this Mac waits for its download, so four such reads (a history record, a folder
 * listing, a search) used to hold back every later read, including the plain local document just clicked.
 * Here a document's bytes are read by a thread of its own: it waits for nothing but them. A document that
 * is itself being downloaded keeps its thread until it arrives, and the next document gets another. The
 * number of threads is bounded, and documents known to be online-only (a size, but no blocks on this disk)
 * may take only MOST_AWAY of them: however many are waiting, one that is on this Mac starts at once.
 *
 * Electron-free. The caller has checked the path (Workspace `absolute`); only `ENOENT` and the like come back.
 */
import { statSync, type Stats } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'

export type DocumentBytes = { content: string; modifiedAt: number; size: number }
/** `steady`: the file was the same before its bytes were read and after, so they are of one moment. */
type Answer = DocumentBytes & { ino: number; changedAt: number; steady: boolean }
type Reply = { answer: Answer } | { error: { message: string; code?: string } }
type Job = { path: string; away: boolean; at?: number; settle: (reply: Reply) => void }

/** Most online-only documents downloading at once; a further one waits for one of these. */
const MOST_AWAY = 16
/** The bound on all threads at work. The rest are for documents on this Mac, which never wait for the ones
 *  above: only that many documents that look local and still never answer (a stuck disk) could fill it. */
const MOST_THREADS = 32
/** Reads of a document that changes each time it is read, before it is said to be unavailable. */
const TRIES = 4
/** Idle threads kept: opening several tabs at once is common, and starting a thread takes about 20 ms. */
const IDLE_THREADS = 2

const THREAD = `
const { parentPort } = require('node:worker_threads')
const fs = require('node:fs')
parentPort.on('message', (path) => {
  let fd
  try {
    fd = fs.openSync(path, 'r')
    const before = fs.fstatSync(fd)
    const content = fs.readFileSync(fd, 'utf8')
    const info = fs.fstatSync(fd)
    // (A pipe has no earlier state to compare: its times move as it is written.)
    const steady = !before.isFile() || ['mtimeMs', 'ctimeMs', 'size'].every((of) => before[of] === info[of])
    parentPort.postMessage({ answer: { content, modifiedAt: info.mtimeMs, size: info.size, ino: info.ino, changedAt: info.ctimeMs, steady } })
  } catch (error) {
    parentPort.postMessage({ error: { message: String(error && error.message), code: error && error.code } })
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch {}
  }
})
`

export class DocumentReader {
  readonly #idle: Worker[] = []
  readonly #working = new Map<Worker, Job>()
  /** Openings beyond the bounds. The last one asked for goes first, a local one before any other. */
  readonly #waiting: Job[] = []
  readonly #reading = new Map<string, { answer: Promise<Answer>; job: Job }>()
  readonly #threads = new WeakSet<Worker>()
  readonly #isAway: (info: Stats, path: string) => boolean

  /** `isAway`: whether a document's bytes are known not to be on this Mac (a test has its own). */
  constructor(isAway = (info: Stats, _path: string): boolean => info.size > 0 && info.blocks === 0) { this.#isAway = isAway }

  /** When each read that has a thread now began. */
  underWay(): number[] { return [...this.#working.values()].map((job) => job.at ?? 0) }

  /** Whether `worker` is one of this reader's: it reads one file at a time and does nothing else. */
  owns(worker: Worker): boolean { return this.#threads.has(worker) }

  /** Start a thread before the first document is asked for. */
  warm(): void {
    if (this.#idle.length + this.#working.size === 0) {
      const worker = this.#start()
      if (worker) this.#idle.push(worker)
    }
  }

  /**
   * The text of `path` (absolute) with the times of the file it came from. Two openings of one document
   * share the read under way, so going back and forth to one that is still downloading starts no second
   * thread. What is answered is the file at the name once its bytes have come: one replaced or edited
   * meanwhile is read again, one no longer there is ENOENT, and one that changed at every try is EBUSY.
   */
  async read(path: string): Promise<DocumentBytes> {
    for (let tries = 0; tries < TRIES; tries++) {
      const { ino, changedAt, steady, ...read } = await this.#shared(path)
      const now = statSync(path)
      if (steady && now.ino === ino && now.ctimeMs === changedAt && now.mtimeMs === read.modifiedAt && now.size === read.size) return read
    }
    throw Object.assign(new Error('The document kept changing while it was read.'), { code: 'EBUSY' })
  }

  #shared(path: string): Promise<Answer> {
    let away = false
    // The file, not only its name: a new file put there does not wait for the old one's download.
    let file = path
    try {
      const info = statSync(path)
      file = `${path}\0${info.ino}`
      away = this.#isAway(info, path)
    } catch { /* the read says what is wrong */ }
    const under = this.#reading.get(file)
    if (under) {
      // Asked for again while it queued, and it has arrived since: it queues no longer.
      if (!away && under.job.away && this.#withdraw(under.job)) {
        under.job.away = false
        this.#run(under.job)
      }
      return under.answer
    }
    let settle!: Job['settle']
    const answer = new Promise<Answer>((resolve, reject) => {
      settle = (reply) => {
        this.#reading.delete(file)
        if ('answer' in reply) resolve(reply.answer)
        else reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }))
      }
    })
    const job: Job = { path, away, settle }
    this.#reading.set(file, { answer, job })
    this.#run(job)
    return answer
  }

  #mayRun(job: Job): boolean {
    if (this.#working.size >= MOST_THREADS) return false
    return !job.away || [...this.#working.values()].filter((at) => at.away).length < MOST_AWAY
  }

  #withdraw(job: Job): boolean {
    const at = this.#waiting.indexOf(job)
    if (at >= 0) this.#waiting.splice(at, 1)
    return at >= 0
  }

  /** The next queued opening that may start, taken off the queue. */
  #next(): Job | undefined {
    const next = this.#waiting.findLast((job) => !job.away && this.#mayRun(job))
      ?? this.#waiting.findLast((job) => this.#mayRun(job))
    if (next) this.#withdraw(next)
    return next
  }

  #run(job: Job): void {
    if (!this.#mayRun(job)) { this.#waiting.push(job); return }
    const worker = this.#idle.pop() ?? this.#start()
    if (worker === null) { void readWithoutThread(job); return }
    job.at = Date.now()
    this.#working.set(worker, job)
    worker.postMessage(job.path)
  }

  /** Null when this process cannot start a thread: the document is then read the ordinary way. */
  #start(): Worker | null {
    let worker: Worker
    try { worker = new Worker(THREAD, { eval: true }) } catch { return null }
    this.#threads.add(worker)
    worker.on('message', (reply: Reply) => this.#finished(worker, reply))
    worker.on('error', (error: Error) => this.#lost(worker, error.message))
    worker.on('exit', () => this.#lost(worker, 'The reading thread stopped.'))
    // Never what keeps the app (or a test) running. After the listeners: adding one holds the process again.
    worker.unref()
    return worker
  }

  #finished(worker: Worker, reply: Reply): void {
    const job = this.#working.get(worker)
    this.#working.delete(worker)
    const next = this.#next()
    if (next) {
      next.at = Date.now()
      this.#working.set(worker, next)
      worker.postMessage(next.path)
    } else if (this.#idle.length < IDLE_THREADS) this.#idle.push(worker)
    else void worker.terminate()
    job?.settle(reply)
  }

  #lost(worker: Worker, message: string): void {
    const at = this.#idle.indexOf(worker)
    if (at >= 0) this.#idle.splice(at, 1)
    const job = this.#working.get(worker)
    this.#working.delete(worker)
    job?.settle({ error: { message } })
    const next = this.#next()
    if (next) this.#run(next)
  }
}

async function readWithoutThread(job: Job): Promise<void> {
  try {
    const before = await stat(job.path)
    const content = await readFile(job.path, 'utf8')
    const info = await stat(job.path)
    const steady = before.ino === info.ino && before.mtimeMs === info.mtimeMs && before.ctimeMs === info.ctimeMs && before.size === info.size
    job.settle({ answer: { content, modifiedAt: info.mtimeMs, size: info.size, ino: info.ino, changedAt: info.ctimeMs, steady } })
  } catch (error) {
    job.settle({ error: { message: error instanceof Error ? error.message : String(error), code: (error as NodeJS.ErrnoException).code } })
  }
}

/** The app's one reader. */
export const documentReader = new DocumentReader()
