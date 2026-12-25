/**
 * What this process has begun and not finished: file calls, threads and programs.
 *
 * A process waits, as it ends, for every one of its file calls and threads, and it can write nothing to its log
 * by then. So the log says what is left just before (index.ts, `app.will-quit`): kinds, ages and counts, and never
 * the name, the path or the text of a document.
 */
import { createHook } from 'node:async_hooks'
import { constants } from 'node:buffer'
import { subscribe } from 'node:diagnostics_channel'
import type { ChildProcess } from 'node:child_process'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { documentReader } from './document-read'
import { recordMainProcessDiagnosticNow } from './shutdown'

const threads = new Map<Worker, number>()
const programs = new Map<ChildProcess, number>()
/** The programs a line may name. Any other is `other`: its name could be the writer's own. */
const NAMED = new Set(['git', 'node', 'claude', 'codex', 'ssh', 'security', 'pandoc'])

/** Watch for threads and programs from here on. Once, before the first is started. */
export function watchUnderWay(): void {
  process.on('worker', (worker) => {
    threads.set(worker, Date.now())
    worker.once('exit', () => threads.delete(worker))
  })
  subscribe('child_process', (message) => {
    const { process: child } = message as { process: ChildProcess }
    programs.set(child, Date.now())
    const gone = (): void => { programs.delete(child) }
    child.once('exit', gone).once('error', () => { if (child.pid === undefined) gone() })
  })
}

/** Every call the runtime itself counts as under way, by its kind. Computing (a digest, packing) is not among them. */
const callsNow = (): string[] => process.getActiveResourcesInfo()
const isFileCall = (kind: string): boolean => kind.startsWith('FSReq')

/** The calls themselves: each stays the same object from its beginning to its answer. */
const requests = (): object[] => (process as unknown as { _getActiveRequests(): object[] })._getActiveRequests()
/** The file calls a quit need not wait for, and when each began. */
const listed = new WeakMap<object, number>()

/**
 * Make ONE file call that only reads, and put it on the list of what a quit need not wait for. For it to be there,
 * nothing may be written because of it once the windows have closed. A read before a write (a move, a history
 * record, a merge) does NOT belong here, however harmless the reading itself is.
 *
 * What is listed is the call that begins as `read` is called, and no later one: nothing is listed when none began
 * then, or several. So a read with several steps lists each (`pureReadText`), and one that forgets to is waited
 * for. A read left off the list costs a slow quit. A write let in would cost the writer's words.
 */
export function pureRead<T>(read: () => Promise<T>): Promise<T> {
  const before = new Set(requests())
  const answer = read()
  const begun = requests().filter((call) => !before.has(call))
  if (begun.length === 1) listed.set(begun[0]!, Date.now())
  return answer
}

/** As `readFile` does. With 64 KB, each in a buffer of its own, a first search took nearly twice as long (25 Dec 2026). */
const STEP = 512 * 1024

/**
 * The text of a file, as `readFile(path, 'utf8')` gives it, each step of reading it on the list.
 *
 * One buffer of the file's size, not one for each step: many kept buffers make the runtime stop again and again to
 * clear memory. It has room for one byte more, so that a read which leaves it unfilled has met the end of the file.
 */
export async function pureReadText(path: string): Promise<string> {
  const file = await pureRead(() => open(path))
  try {
    const { size } = await pureRead(() => file.stat())
    // Refused before a byte is read. The search index asks again at every look for a text it could not keep.
    if (size > constants.MAX_STRING_LENGTH) throw new RangeError('Invalid string length') // what `readFile` says
    let buffer = Buffer.allocUnsafe(size + 1), length = 0
    for (;;) {
      if (length === buffer.length) buffer = Buffer.concat([buffer], length + Math.max(STEP, length)) // it has grown since
      const asked = Math.min(STEP, buffer.length - length)
      const { bytesRead } = await pureRead(() => file.read(buffer, length, asked))
      length += bytesRead
      if (bytesRead === 0 || (length === size && bytesRead < asked)) return buffer.toString('utf8', 0, length)
    }
  } finally { await file.close() }
}

let systemWrites = 0
/** A write the system makes for us, which the runtime does not count (moving a file to the Bin). */
export async function writing<T>(work: Promise<T>): Promise<T> {
  systemWrites += 1
  try { return await work } finally { systemWrites -= 1 }
}

/** Handles: an ordinary end closes them without waiting. A kind that is not here is waited for. */
const HOLD_NOTHING = new Set(['PipeWrap', 'TTYWrap', 'TCPSocketWrap', 'TCPServerWrap', 'FSEventWrap', 'StatWatcher', 'Timeout', 'Immediate', 'MessagePort'])

const idle = (): boolean => requests().length === 0 && documentReader.underWay().length === 0
/** Every call, thread and program still under way is itself a read on the list. Not a count: each one is looked at. */
function onlyReadsLeft(): boolean {
  return process.platform === 'darwin' && !idle() && systemWrites === 0 && requests().every((call) => listed.has(call))
    && callsNow().every((kind) => isFileCall(kind) || HOLD_NOTHING.has(kind))
    && programs.size === 0 && [...threads.keys()].every((worker) => documentReader.owns(worker))
}

const GRACE_MS = 300, LONGEST_LOOK_MS = 3000
/** After every clean-up: whether held reads, and only they, have been under way for GRACE_MS without a break. Any
 *  file call that begins starts the time again, so a write in several steps is let finish, however short each step
 *  and whatever it waits for between them, up to GRACE_MS. After LONGEST_LOOK_MS the end is an ordinary one. */
export async function onlyReadsStay(): Promise<boolean> {
  const turn = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
  await turn(0) // the call that led here is counted until its turn is over
  let since = Date.now()
  const begins = createHook({ init: (_id, kind) => { if (kind.startsWith('FSREQ')) since = Date.now() } }).enable()
  try {
    for (const until = since + LONGEST_LOOK_MS; Date.now() < until && !idle(); await turn(10)) {
      if (!onlyReadsLeft()) since = Date.now()
      else if (Date.now() - since >= GRACE_MS) return true
    }
    return false
  } finally { begins.disable() }
}

/**
 * End this process although a read is held, if that is still all there is. The last thing a quit does.
 *
 * A process that ends waits for its threads, and one inside a read that waits for a download cannot be stopped:
 * `app.exit`, `process.exit`, `process.reallyExit` and SIGTERM were each tried with a held read and none ends it.
 * SIGKILL does, and so does becoming another program (`process.execve`), which is the stranger way.
 *
 * On 23 Dec 2026 a quit was ended like this whenever ANY file call was held, and that was taken out the same day
 * (55fecb443): a write waiting behind held reads is a file call too, and it was cut off. The runtime does not say
 * which is which. So the test is the other way round: every single call must be one we know to be a read
 * (`pureRead`). Do not replace that by "only reads are slow", by comparing numbers, or by a time limit.
 *
 * Why this cuts no write that an ordinary end would finish: after the `quit` event none of the app's own code runs
 * any more, whichever way it ends (tried 25 Dec 2026: timers and the later steps of a write stop there). All that
 * an ordinary end still finishes is the calls, threads and programs under way, and those have just been looked at.
 *
 * macOS only: elsewhere nothing has been tried, and the end is the ordinary one.
 */
export function endPastHeldReads(): void {
  if (!onlyReadsLeft()) return
  recordMainProcessDiagnosticNow('app.quit.past-held-reads', { pid: process.pid })
  process.kill(process.pid, 'SIGKILL')
}

let callsWhenAsked = 0
/** The quit was asked for: file calls still there at the end can then be told from later ones. */
export function noteQuitAsked(): void { callsWhenAsked = callsNow().filter(isFileCall).length }

export type UnderWay = {
  calls: Record<string, number>
  fileCallsWhenAsked: number
  /** Ages in milliseconds, here and below: the file calls that are listed reads (`pureRead`). */
  listedReads: number[]
  /** Documents being read, each on a thread of its own. */
  documentReads: number[]
  otherThreads: number[]
  programs: { kind: string; ms: number }[]
}

export function underWay(now = Date.now()): UnderWay {
  const calls: Record<string, number> = {}
  for (const kind of callsNow()) calls[kind] = (calls[kind] ?? 0) + 1
  return {
    calls, fileCallsWhenAsked: callsWhenAsked, listedReads: requests().flatMap((call) => listed.has(call) ? now - listed.get(call)! : []),
    documentReads: documentReader.underWay().map((at) => now - at),
    otherThreads: [...threads].filter(([worker]) => !documentReader.owns(worker)).map(([, at]) => now - at),
    programs: [...programs].map(([child, at]) => {
      const name = basename(child.spawnfile ?? '')
      return { kind: NAMED.has(name) ? name : 'other', ms: now - at }
    }),
  }
}
