/**
 * THE RECORDS OF ONE COLLECTION'S REPLICA STORE, read once for the whole process and never on the main
 * thread's time. replica-versions.ts owns the store and its files; this is the one reader of its records.
 *
 * WHY. In OneDrive a record another Mac wrote is often online-only: looking at it is instant, reading it
 * waits until OneDrive delivers it (about half a second each, and a Collection has thousands). Reading them
 * synchronously froze the app for minutes. So records are read asynchronously, a few at a time, and
 *  - `arrived()` answers at once with the records read so far and how many are still to come. A view shows
 *    those and lists again when `onArrived` tells it that more have come;
 *  - `load()` waits for every record standing in the store now. Whatever must know the WHOLE history (a
 *    move, a restore, the held-back notice) waits for it and then asks `arrived()` whether anything is
 *    unread (version-moves.ts `versionHistoryRead`): a partly read history is never taken for a whole one.
 *
 * Records are immutable, so one read well is never read again. One that could not be read stays unread and
 * is asked for again by the next `load()`; one that is not a record (sync may still be delivering it) is
 * looked at again by each `load()` too, but does not count as missing history while it stays as it is.
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { inLane } from './bytes-here'
import { chainStands, pinChain, readPinnedOutcome, type PinnedChain } from './pinned-folder-chain'
import type { ReplicaRecord } from './replica-versions'

/** Records of one Collection read at once (bytes-here.ts `inLane` limits the whole app). */
const READS_AT_ONCE = 2
/** While records keep arriving, listeners are told at most this often. */
const ANNOUNCE_MS = 1_000

export type RecordStore = { records: string; objects: string; limit: number; parse: (text: string, name: string) => ReplicaRecord | null }
/** `unread`: records standing in the store that have not been read (yet, or could not be). */
export type ArrivedRecords = { records: ReplicaRecord[]; unread: number; total: number }

const isRecordName = (name: string): boolean => name.endsWith('.json') && !name.startsWith('.')

export class ReplicaHistory {
  readonly #records = new Map<string, ReplicaRecord>()
  /** Names that hold something other than a record, with the file they were judged on. */
  readonly #notRecords = new Map<string, string>()
  readonly #reading = new Map<string, Promise<void>>()
  /** Objects seen standing at their recorded size: content-addressed, so only their absence can change that. */
  readonly #sized = new Map<string, number>()
  readonly #listeners = new Set<() => void>()
  #news = false
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(readonly root: string, readonly store: RecordStore) {}

  /** A record this process just wrote: known without reading it back. */
  add(name: string, record: ReplicaRecord): void { this.#records.set(name, record) }

  /** Whether this record is among those `arrived()` answers with. Looks at no file. */
  hasRead(name: string): boolean { return this.#records.has(name) }

  /** Told when records read since have changed what `arrived()` answers. Returns the way to stop. */
  onArrived(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Read every record standing in the store now that has not been read. Resolves when each has been read
   *  or has failed; never rejects. Calls made together share one read of each record. */
  async load(): Promise<void> {
    const folder = this.#pin(this.store.records)
    if (!folder) return
    let names: string[]
    try { names = chainStands(folder) ? (await readdir(folder.real)).filter(isRecordName) : [] } catch { return }
    await Promise.all(names.filter((name) => !this.#records.has(name)).map((name) => {
      let reading = this.#reading.get(name)
      if (!reading) {
        reading = inLane(`records:${this.root}`, READS_AT_ONCE, () => this.#read(folder, name)).finally(() => { this.#reading.delete(name); this.#announce() })
        this.#reading.set(name, reading)
      }
      return reading
    }))
  }

  /** What has been read of the store as it stands, oldest first. Reads no file. `present` (the default): only
   *  records whose object stands here at its recorded size. */
  arrived(opts: { present?: boolean } = {}): ArrivedRecords {
    const nothing: ArrivedRecords = { records: [], unread: 0, total: 0 }
    const folder = this.#pin(this.store.records)
    if (!folder) return nothing
    let names: string[]
    try { names = chainStands(folder) ? readdirSync(folder.real).filter(isRecordName) : [] } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? nothing : { records: [], unread: 1, total: 1 }
    }
    const standing = opts.present === false ? null : this.#objects()
    const records: ReplicaRecord[] = []
    let unread = 0
    for (const name of names) {
      const record = this.#records.get(name)
      if (!record) { if (!this.#judged(folder, name)) unread += 1; continue }
      if (!standing || this.#stands(standing, record)) records.push(record)
    }
    return { records: records.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id)), unread, total: names.length }
  }

  #pin(rel: string): PinnedChain | null {
    try { return pinChain(this.root, rel, false) } catch { return null }
  }

  async #read(folder: PinnedChain, name: string): Promise<void> {
    try {
      const judgedOn = this.#identity(folder, name)
      const read = await readPinnedOutcome(folder, name, this.store.limit)
      if (read.kind === 'failed') { this.#notRecords.delete(name); return }
      const record = read.kind === 'read' ? this.store.parse(read.bytes.toString('utf8'), name) : null
      if (!record) { this.#notRecords.set(name, judgedOn); return }
      this.#notRecords.delete(name)
      this.#records.set(name, record)
      this.#news = true
    } catch { // Not judged: it stays unread, as a failed read does.
      this.#notRecords.delete(name)
    }
  }

  #identity(folder: PinnedChain, name: string): string {
    const info = lstatSync(join(folder.real, name), { throwIfNoEntry: false })
    return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}` : ''
  }

  #judged(folder: PinnedChain, name: string): boolean {
    const judgedOn = this.#notRecords.get(name)
    return judgedOn !== undefined && judgedOn === this.#identity(folder, name)
  }

  #objects(): { folder: string; names: Set<string> } | null {
    const folder = this.#pin(this.store.objects)
    try {
      if (!folder || !chainStands(folder)) return { folder: '', names: new Set() }
      return { folder: folder.real, names: new Set(readdirSync(folder.real, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)) }
    } catch { return { folder: '', names: new Set() } }
  }

  #stands(objects: { folder: string; names: Set<string> }, record: ReplicaRecord): boolean {
    if (!objects.names.has(record.sha256)) { this.#sized.delete(record.sha256); return false }
    if (this.#sized.get(record.sha256) === record.bytes) return true
    const info = lstatSync(join(objects.folder, record.sha256), { throwIfNoEntry: false })
    if (!info?.isFile() || info.size !== record.bytes) return false
    this.#sized.set(record.sha256, record.bytes)
    return true
  }

  #announce(): void {
    if (!this.#news) return
    if (this.#reading.size) {
      if (this.#timer) return
      this.#timer = setTimeout(() => { this.#timer = null; this.#tell() }, ANNOUNCE_MS)
      ;(this.#timer as { unref?: () => void }).unref?.()
      return
    }
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    this.#tell()
  }

  #tell(): void {
    this.#news = false
    for (const listener of [...this.#listeners]) { try { listener() } catch { /* a listener never stops the reading */ } }
  }
}

const histories = new Map<string, ReplicaHistory>()

/** The one reader of `root`'s records in this process. */
export function replicaHistoryOf(root: string, store: RecordStore): ReplicaHistory {
  let key = root
  try { key = realpathSync.native(root) } catch { /* a root that is not there has no records either */ }
  let history = histories.get(key)
  if (!history) { history = new ReplicaHistory(root, store); histories.set(key, history) }
  return history
}

/** @internal Tests: forget what was read (each test makes its own roots). */
export function forgetReplicaHistories(): void { histories.clear() }
