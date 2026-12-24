/**
 * The search cache's file in app data (search-index.ts): reading and writing it on a worker thread, and
 * the notes that keep an old file from serving a document changed since it was written.
 *
 * THE WORKER. Turning the whole cache into JSON, hashing it and parsing it back take about 100 ms and
 * 60 ms for an 18 MB cache, so none of it runs on the main thread: main only hands rows over and takes
 * them back, in batches with a turn of the event loop between them. The worker's file calls are
 * synchronous on its own thread, so they never wait behind (or take) one of the file threads all other
 * asynchronous file work in the process shares, which reads of online-only files can hold for minutes.
 *
 * THE FORMAT is the one 0.29.0-alpha.16 wrote (version 1): `{version, digest, payload}`, the payload a
 * JSON text of `[path, mtimeMs, size, content, tags]` rows. The worker writes it beside; main renames it
 * over, so a crash leaves the old file or the new one, and a save given up is one main never renames.
 *
 * NOTES. The file is rewritten only now and then (search-index.ts). Until it is, a document the app was
 * told had changed is named in a small notes file beside it (`<cache>.<id>.stale`), and a load drops the
 * rows of every document named there. Each append is one line, a JSON list of paths; a path ending in `/`
 * stands for everything in that folder. Each save starts a new notes file and, in the same step that puts
 * its cache file in place, deletes the ones it has replaced. That is safe because a save leaves out every
 * row read before the last change any window was told of: what the deleted notes said, the new file knows.
 *
 * WHEN A NOTE CANNOT BE WRITTEN the old cache file is deleted (or emptied) at once: the next save, from
 * memory, brings it back, and only a crash before that costs reading the documents again.
 * THE LIMIT: where the file can be neither deleted nor emptied either (both it and its folder refuse
 * writing), it stands with nothing beside it to say what changed. Should the app then crash before a note or
 * a save succeeds, the next launch can show the earlier text of a document whose size and time stayed the
 * same. That is logged, once.
 *
 * A DAMAGED NOTES FILE (cut short, not whole lines) makes the load a miss: any document might have been
 * named in what is gone. An app that is killed cannot cause it, since each append is a single write the
 * system completes; it takes a power cut, a failing disk or another program.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, ftruncateSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { Worker } from 'node:worker_threads'

export const MAX_CACHE_BYTES = 32 * 1024 * 1024
/** Rows go to and from the worker this many characters of content at a time (about 1 ms of copying). */
const BATCH_CHARACTERS = 4 * 1024 * 1024
/** A worker that has not finished by now never will: a load is then a miss, and a save is given up. */
const WORKER_LIMIT_MS = 30_000

export type CacheRow = [path: string, mtimeMs: number, size: number, content: string, tags: string[]]
export type SaveOutcome = 'saved' | 'oversized' | 'failed'
/** `temporary`: where a save writes, for main to rename over `path`. */
type Job = { kind: 'load' | 'save'; path: string; temporary: string; maxBytes: number; batchCharacters: number }
type FromWorker = { rows: CacheRow[] } | { loaded: true; notes: string[] } | { written: 'whole' | 'oversized' | 'failed' }

/**
 * Runs in the worker, as source text: it may use nothing from this module but its own body. Inline, it
 * needs no bundle entry and no file path that differs between the tests, the build and the packaged app.
 */
function searchCacheWorker(): void {
  const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads')
  const fs = process.getBuiltinModule('node:fs')
  const { createHash } = process.getBuiltinModule('node:crypto')
  const { basename: nameOf, dirname: folderOf, join: joined } = process.getBuiltinModule('node:path')
  const { kind, path, temporary, maxBytes, batchCharacters } = workerData as Job
  const port = parentPort!
  const reply = (message: FromWorker): void => port.postMessage(message)
  const folder = folderOf(path)
  const checksum = (payload: string): string => createHash('sha256').update(nameOf(path)).update('\0').update(payload).digest('hex')

  /** Only the app's own regular files are read. */
  const readOwn = (file: string): string | null => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const info = fs.fstatSync(fd)
      return info.isFile() && info.size <= maxBytes ? fs.readFileSync(fd, 'utf8') : null
    } finally { fs.closeSync(fd) }
  }

  /** The notes files beside the cache. */
  const findNotes = (): string[] => {
    const beside = fs.readdirSync(folder).filter((name) => name.startsWith(nameOf(path) + '.'))
    // A crash during a save leaves its temporary file; an hour is far longer than any save takes.
    for (const name of beside.filter((entry) => entry.endsWith('.tmp'))) {
      const file = joined(folder, name)
      try { if (Date.now() - fs.lstatSync(file).mtimeMs > 3_600_000) fs.unlinkSync(file) } catch { /* gone already */ }
    }
    return beside.filter((name) => name.endsWith('.stale')).map((name) => joined(folder, name))
  }

  /** The paths a notes file names. Throws unless every line of it is whole. */
  const readNotes = (file: string): string[] => {
    const lines = (readOwn(file) ?? '').split('\n')
    if (lines.pop() !== '' || !lines.length) throw new Error('Damaged notes')
    return lines.flatMap((line) => {
      const paths = JSON.parse(line) as unknown
      if (!Array.isArray(paths) || !paths.every((entry) => typeof entry === 'string')) throw new Error('Damaged notes')
      return paths as string[]
    })
  }

  /** The rows still good. Throws on anything unexpected, for a cache miss. */
  const readCache = (notes: string[]): CacheRow[] => {
    const rows: CacheRow[] = []
    const envelope = JSON.parse(readOwn(path) ?? 'null') as { version?: unknown; digest?: unknown; payload?: unknown } | null
    if (envelope?.version !== 1 || typeof envelope.payload !== 'string' || envelope.digest !== checksum(envelope.payload)) return rows
    const changed = new Set(notes.flatMap(readNotes))
    const changedFolders = [...changed].filter((entry) => entry.endsWith('/'))
    const seen = new Set<string>()
    for (const row of JSON.parse(envelope.payload) as unknown[]) {
      if (!Array.isArray(row) || row.length !== 5) throw new Error('Unknown row')
      const [file, mtimeMs, size, content, tags] = row as unknown[]
      if (typeof file !== 'string' || !file || seen.has(file)
        || !Number.isFinite(mtimeMs) || !Number.isSafeInteger(size) || (size as number) < 0
        || typeof content !== 'string' || !Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) throw new Error('Unknown row')
      seen.add(file)
      if (!changed.has(file) && !changedFolders.some((entry) => file.startsWith(entry))) rows.push(row as CacheRow)
    }
    return rows
  }

  const load = (): void => {
    let rows: CacheRow[] = []
    let notes: string[] = []
    // A save in another window may replace the file and delete its notes between the reads here, or a note be
    // half made: read everything again before believing that anything is missing or damaged.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      try { rows = readCache(notes = findNotes()); break } catch { /* a miss, if it stays so; the next save deletes these notes */ }
    }
    let batch: CacheRow[] = []
    let characters = 0
    for (const row of rows) {
      batch.push(row)
      characters += row[3].length
      if (characters >= batchCharacters) { reply({ rows: batch }); batch = []; characters = 0 }
    }
    if (batch.length) reply({ rows: batch })
    reply({ loaded: true, notes })
  }

  const write = (all: CacheRow[]): 'whole' | 'oversized' => {
    const encoded: string[] = []
    let bytes = 2 // brackets
    for (const row of all) {
      const text = JSON.stringify(row)
      // The payload is itself a JSON string in the envelope. Count its escaped bytes.
      bytes += Buffer.byteLength(JSON.stringify(text)) - 1 // outer quotes out, comma in
      if (bytes > maxBytes) return 'oversized'
      encoded.push(text)
    }
    const payload = '[' + encoded.join(',') + ']'
    const snapshot = JSON.stringify({ version: 1, digest: checksum(payload), payload })
    if (Buffer.byteLength(snapshot) > maxBytes) return 'oversized'
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    fs.writeFileSync(temporary, snapshot, { flag: 'wx', mode: 0o600 })
    return 'whole'
  }

  if (kind === 'load') return load()
  const rows: CacheRow[] = []
  port.on('message', (batch: CacheRow[] | null) => {
    if (batch) { for (const row of batch) rows.push(row); return }
    let written: 'whole' | 'oversized' | 'failed' = 'failed'
    try { written = write(rows) } catch { /* A convenience cache must never interrupt a search or quit. */ }
    reply({ written })
  })
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

type LastMessage = Exclude<FromWorker, { rows: CacheRow[] }>

/** Starts a worker on `job`. `last` is its closing message, or null when it failed, ran out of time or was stopped. */
function startWorker(job: Pick<Job, 'kind' | 'path' | 'temporary'>, takeRows: (rows: CacheRow[]) => void = () => {}): { worker: Worker; last: Promise<LastMessage | null>; stop: () => void } {
  const workerData: Job = { ...job, maxBytes: MAX_CACHE_BYTES, batchCharacters: BATCH_CHARACTERS }
  const worker = new Worker(`(${searchCacheWorker.toString()})()`, { eval: true, workerData })
  let stop!: () => void
  const last = new Promise<LastMessage | null>((resolve) => {
    stop = () => resolve(null)
    worker.on('message', (message: FromWorker) => { if ('rows' in message) takeRows(message.rows); else resolve(message) })
    worker.once('error', stop)
    worker.once('exit', stop)
  })
  const limit = setTimeout(stop, WORKER_LIMIT_MS)
  limit.unref()
  void last.then(() => { clearTimeout(limit); void worker.terminate() })
  return { worker, last, stop }
}

const folderNote = (path: string): string => path.replace(/\/*$/, '/')

/**
 * What this process knows of one cache file: which documents have changed and when, the notes on disk that
 * say so, and the save under way. Every window on the same Collection shares it, as they share the file.
 */
class CacheRecord {
  #file: string
  /** Notes files the next save replaces: earlier runs' (found by a load) and this run's. */
  readonly #earlier = new Set<string>()
  /** Named in `#file`. */
  readonly #noted = new Set<string>()
  /** Changes no note says, because it could not be written. */
  #unrecorded = new Set<string>()
  /** The moment (`now`) each document or folder last changed, as far as any window was told. */
  readonly #changedAt = new Map<string, number>()
  #foldersChanged = false
  #now = 0
  /** `now` when the rows of the cache file that stands were captured. */
  #savedNow = 0
  /** Saves wait for one another: the rows of each are captured after the one before it stands. */
  #saves: Promise<unknown> = Promise.resolve()
  #stopSave?: () => void
  #warned = false

  constructor(readonly path: string) { this.#file = this.#newFile() }

  #newFile(): string { return `${this.path}.${randomUUID()}.stale` }

  /** A count of the changes so far. Text read from now on holds every change up to it. */
  get now(): number { return this.#now }

  /** Whether `path`, or a folder it is in, changed after the moment `since`. */
  changedAfter(path: string, since: number): boolean {
    if ((this.#changedAt.get(path) ?? 0) > since) return true
    if (this.#foldersChanged) for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1)) {
      if ((this.#changedAt.get(path.slice(0, at + 1)) ?? 0) > since) return true
    }
    return false
  }

  /**
   * Documents (or `folders`: everything in them) whose saved rows must not be used again. Written before
   * this returns, so a crash straight after still finds them: one short append to a local app-data file, at
   * most once per path per save. An asynchronous write could wait for minutes behind reads of online-only
   * files. True when they could not be written and the old cache file was taken away for it: it should be
   * saved again soon.
   */
  changed(paths: Iterable<string>, folders = false): boolean {
    const named = [...new Set(paths)].map((path) => folders ? folderNote(path) : path)
    if (!named.length) return false
    this.#now += 1
    this.#foldersChanged ||= folders
    for (const path of named) {
      this.#changedAt.set(path, this.#now)
      if (!this.#noted.has(path)) this.#unrecorded.add(path)
    }
    return !this.#record() && this.#dropCache()
  }

  /** Write down every change no note says yet. */
  #record(): boolean {
    if (!this.#unrecorded.size) return true
    if (!this.#append([...this.#unrecorded])) return false
    for (const path of this.#unrecorded) this.#noted.add(path)
    this.#unrecorded.clear()
    return true
  }

  #append(paths: string[]): boolean {
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 })
      const fd = openSync(this.#file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
      try {
        const before = fstatSync(fd).size
        const line = Buffer.from(JSON.stringify(paths) + '\n')
        if (writeSync(fd, line) === line.length) return true
        ftruncateSync(fd, before) // a full disk: leave whole lines only
      } finally { closeSync(fd) }
    } catch {
      // No room or no access.
    }
    return false
  }

  /** A change no note says: take the cache file away, or empty it where its folder does not let it go. True
   *  when it is gone; false when there was none, or when neither worked and it still stands (THE LIMIT, above).
   *  Either way the change stays unrecorded, for the next one to write down. */
  #dropCache(): boolean {
    try { unlinkSync(this.path); return true } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return false
    }
    try { closeSync(openSync(this.path, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW)); return true } catch (error) {
      if (!this.#warned) console.warn('[WriteFlex] The search cache can be neither changed nor removed. After a crash, search may show an earlier text.', error)
      this.#warned = true
      return false
    }
  }

  /** The saved rows that may still be used; none when the file is missing, damaged or of another version. */
  async load(): Promise<CacheRow[]> {
    const rows: CacheRow[] = []
    const savedNow = this.#savedNow
    try {
      const last = await startWorker({ kind: 'load', path: this.path, temporary: '' }, (batch) => { for (const row of batch) rows.push(row) }).last
      if (!last || !('loaded' in last)) return []
      for (const file of last.notes) if (file !== this.#file) this.#earlier.add(file)
      // The notes say this too, but for one that could not be written or came after the worker read them.
      return rows.filter(([path]) => !this.changedAfter(path, savedNow))
    } catch {
      return [] // No thread to be had: a cache miss.
    }
  }

  /**
   * Replace the file, after the saves already waiting. `capture` gives the rows when the turn comes, without
   * any that `changedAfter` says are older than a change; or null when there is nothing to save any more.
   */
  save(capture: () => CacheRow[] | null): Promise<SaveOutcome> {
    const turn = this.#saves.then(() => this.#save(capture)).catch((): SaveOutcome => 'failed')
    this.#saves = turn
    return turn
  }

  /** Give up the save under way: the old file and its notes stand. */
  giveUp(): void { this.#stopSave?.() }

  async #save(capture: () => CacheRow[] | null): Promise<SaveOutcome> {
    const rows = capture()
    if (!rows) return 'failed'
    // From here on, a change goes to a new notes file. The rows hold every change the earlier ones name.
    const replaced = [...this.#earlier.add(this.#file)]
    const capturedNow = this.#now
    this.#file = this.#newFile()
    this.#noted.clear()
    const unrecorded = this.#unrecorded
    this.#unrecorded = new Set()
    const temporary = `${this.path}.${randomUUID()}.tmp`
    let outcome: SaveOutcome = 'failed'
    try {
      outcome = await this.#write(rows, temporary)
      // One step on the main thread, so no change, load or other save comes between its parts.
      if (outcome === 'saved' && !this.#record()) {
        outcome = 'failed'
        this.#dropCache()
      }
      if (outcome === 'saved') {
        renameSync(temporary, this.path)
        this.#savedNow = capturedNow
        for (const file of replaced) {
          try { unlinkSync(file) } catch { /* never written */ }
          this.#earlier.delete(file)
        }
      }
    } catch {
      outcome = 'failed'
    } finally {
      this.#stopSave = undefined
      if (outcome !== 'saved') {
        for (const path of unrecorded) this.#unrecorded.add(path)
        try { unlinkSync(temporary) } catch { /* never made */ }
      }
    }
    return outcome
  }

  async #write(rows: readonly CacheRow[], temporary: string): Promise<SaveOutcome> {
    let characters = 0
    for (const row of rows) characters += row[3].length
    if (characters > MAX_CACHE_BYTES) return 'oversized'
    const { worker, last, stop } = startWorker({ kind: 'save', path: this.path, temporary })
    let stopped = false
    this.#stopSave = () => { stopped = true; stop() }
    let batch: CacheRow[] = []
    characters = 0
    for (const row of rows) {
      batch.push(row)
      characters += row[3].length
      if (characters < BATCH_CHARACTERS) continue
      worker.postMessage(batch)
      batch = []
      characters = 0
      await nextTurn()
      if (stopped) return 'failed'
    }
    worker.postMessage(batch)
    worker.postMessage(null)
    const message = await last
    if (stopped || !message || !('written' in message)) return 'failed'
    return message.written === 'whole' ? 'saved' : message.written
  }
}

const records = new Map<string, CacheRecord>()

/** The one record, in this process, of the cache file at `path`. */
export function cacheRecord(path: string): CacheRecord {
  let record = records.get(path)
  if (!record) records.set(path, record = new CacheRecord(path))
  return record
}
export type { CacheRecord }
