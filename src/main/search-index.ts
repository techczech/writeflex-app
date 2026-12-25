/**
 * The content cache behind Workspace.search.
 *
 * Every query used to read every in-scope file from disk, sequentially, so a workspace of a few
 * hundred pieces made each keystroke a full re-read ("the speed is bad"). The index keeps each
 * file's text and frontmatter tags in memory keyed by path, and on a query re-reads ONLY the files
 * whose listing entry (mtime or size) no longer matches the cached one, or that are new. Files that
 * have left the listing leave the cache. Matching then runs from memory.
 *
 * The listing already carries `modifiedAt` and `size` from the walk's own `stat`, so freshness costs
 * no second stat pass. Reads take turns (index-read-slots.ts). In the desktop app the content cache
 * is also snapshotted under userData, per root. Across launches a saved entry is used only for a
 * file in the current listing with the same mtime and size. A rewrite while the app is closed
 * that preserves both is indistinguishable by this stamp and can reuse the earlier text until
 * the next detectable change or watcher invalidation. The snapshot is read and written on a worker
 * thread, and rewritten at most every ten minutes and on quitting; a change the app is told of in
 * between is noted beside it, so an earlier text is never used again (search-cache-file.ts).
 *
 * Each entry's title (what the piece is called — search ranks a file whose title holds every term
 * first) is derived lazily on first ask and kept with the entry, so a refresh re-derives it only for
 * the files it re-read.
 *
 * Each entry's task summary (its boxes and whether it is a checklist note — the Files tree's and
 * Quick Open's progress chip, shared/markdown/task-lines.ts) is derived the same lazy way.
 *
 * `invalidate(paths)` is the watcher's door: an external change or unlink drops the entry so the
 * next query re-reads it even when a same-size rewrite lands inside the same mtime tick.
 * It also revokes reads already queued or underway for that path.
 *
 * WAITING. `ensure` and `refresh` resolve when every document they asked for has been read, by their own
 * request or by a later one that took its place. If the index closes first they reject (SearchIndexClosed),
 * so nobody takes a part of the texts for all of them.
 *
 * LEAVING AWAY. A request with `leaveAway` (search and the checklist chips, in a cloud folder) never makes this
 * Mac fetch a document: one found to be only in the cloud is neither read nor waited for, and `get` has no
 * entry for it unless its text was read before. A reader that does fetch is not disturbed by such a request.
 *
 * THE PER-FILE FACTS CACHE (0.24.1). The same entries serve every listing that derives facts from a
 * file — Collection pieces, the agent's Digest, wikilink candidates, the vault index — so a file is
 * read once and its facts derived once per (path, mtime, size), whoever asks first:
 *   - `ensure(files, listed)` brings just the named files up to date WITHOUT forgetting the rest
 *     (a Collection of one folder must not empty the cache search relies on). Files it brought in
 *     are retained across a search `refresh` whose scope leaves them out (search skips top-level
 *     `cache/` and `indexes/`, a Collection does not), until a later `ensure` sees they have left
 *     the whole listing.
 *   - `derive(path, slot, fn)` memoises anything computed from an entry's content on the entry
 *     itself, so a re-read (new mtime or size), an own write or a watcher change — which all replace
 *     or drop the entry — take every derived fact with it. There is no second invalidation path to
 *     forget.
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { isPathInSearchScope } from '../shared/search-scope'
import { summariseTasks, type TaskSummary } from '../shared/markdown/task-lines'
import { awaitReadSlot, leaveReadQueue, type ReadTurn } from './index-read-slots'
import { cacheRecord, type CacheRecord, type CacheRow } from './search-cache-file'

export type SearchIndexEntry = {
  mtimeMs: number
  size: number
  content: string
  tags: string[]
  /** When its text was read, as the cache record counts (search-cache-file.ts): a save leaves it out if
   *  any window has been told of a change since. */
  readAt: number
  title?: string
  tasks?: TaskSummary
  /** Facts derived from `content` by `derive`, by slot name; they live and die with the entry. */
  derived?: Map<string, unknown>
}
/** The listing shape the index needs to decide freshness — a subset of Workspace's MarkdownFile. */
export type IndexableFile = { path: string; modifiedAt: number; size: number; /** Only in the cloud: `refresh` forgets an older text and does not read it. */ away?: boolean }

/** After a change, wait for this much quiet before saving, so one burst is one save. */
const CACHE_QUIET_MS = 750
/**
 * And at least this long between saves of the whole cache. macOS reports an app that writes more than
 * about 8.6 GB in a day; a cache at its 32 MiB limit saved every ten minutes all day stays under 5 GB.
 * What changed since the last save is in the notes (search-cache-file.ts), so a crash costs at most
 * re-reading those documents, and quitting saves at once.
 */
export const SEARCH_CACHE_SAVE_INTERVAL_MS = 10 * 60_000
/** How long quitting waits for the saves, as for the rest of its clean-up (index.ts). */
const QUIT_LIMIT_MS = 1_500
/** The longest `#read` keeps the main thread at a time while it looks at which files are here. */
const LOOK_SLICE_MS = 4
const pendingCaches = new Set<SearchIndex>()
const oversizedCaches = new Set<string>()

/** The window left the Collection before the documents asked for were read. */
export class SearchIndexClosed extends Error {
  constructor() { super('This Collection was closed before all its documents were read.') }
}

/** A document to read. `started`: its read is under way, and may already hold an earlier text. `leaveAway`: nobody
 *  who asked for it wants it fetched from the cloud. */
type Wanted = IndexableFile & { started: boolean; leaveAway: boolean }
/** Someone waiting for `paths`; those before `at` have been read. */
type Waiter = { paths: string[]; at: number; resolve: () => void; reject: (error: Error) => void }
type CacheLocation = { root: string; dir: string; saveIntervalMs?: number }

const fileStem = (path: string): string => (path.split('/').pop() ?? path).replace(/\.(?:md|markdown|mdx)$/i, '')

export class SearchIndex {
  readonly #entries = new Map<string, SearchIndexEntry>()
  /** Only the latest scheduled read for a path may update its entry. */
  readonly #pendingReads = new Map<string, Wanted>()
  /** Those of them that wait for a slot, by the kind of file: neither kind waits behind the other. The kind is
   *  what the last request for the file found; one that arrives on this Mac unasked waits for the next request. */
  readonly #queuedAway = new Set<Wanted>()
  readonly #queuedLocal = new Set<Wanted>()
  readonly #awayTurn: ReadTurn = () => this.#startNext(this.#queuedAway, true, this.#awayTurn)
  readonly #localTurn: ReadTurn = () => this.#startNext(this.#queuedLocal, false, this.#localTurn)
  readonly #waiters = new Set<Waiter>()
  /** Paths `ensure` brought in: a scoped `refresh` that does not list them leaves them alone. */
  readonly #retained = new Set<string>()
  readonly #record?: CacheRecord
  readonly #saveIntervalMs: number
  // Saved entries stay here until a listing has verified their stamp. They are invisible to get/title/derive.
  #unchecked?: Map<string, SearchIndexEntry>
  #loading?: Promise<void>
  #timer?: ReturnType<typeof setTimeout>
  #writing?: Promise<void>
  #closed = false
  #dirty = false
  #dirtySince = 0
  /** When the file on disk was last known good: loaded or saved. */
  #savedAt = -Infinity
  /** Files read from disk since construction — the counter tests assert on. */
  reads = 0

  constructor(
    /** With `leaveAway` it refuses a file that is not on this Mac at that moment. */
    private readonly read: (path: string, leaveAway: boolean) => Promise<string>,
    private readonly tagsOf: (content: string) => string[],
    /** Whether a file's bytes are known not to be on this Mac, so that reading it waits for a download. */
    private readonly onlineOnly: (path: string) => boolean = () => false,
    private readonly titleOf: (content: string, path: string) => string = (_content, path) => fileStem(path),
    cache?: CacheLocation,
  ) {
    if (cache) this.#record = cacheRecord(join(cache.dir, createHash('sha1').update(cache.root).digest('hex') + '.json'))
    this.#saveIntervalMs = cache?.saveIntervalMs ?? SEARCH_CACHE_SAVE_INTERVAL_MS
  }

  /**
   * The app is quitting: save what is still to be saved, closed windows' caches included, but wait no longer
   * than `limitMs`. A save given up leaves the old file and its notes, which the next launch can use.
   */
  static async flushPending(limitMs = QUIT_LIMIT_MS): Promise<void> {
    const pending = [...pendingCaches]
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), limitMs) })
    if (await Promise.race([Promise.all(pending.map((index) => index.close())), late]) === true) {
      for (const index of pending) index.#giveUp()
    }
    clearTimeout(timer)
  }

  /** Finish the outstanding write and any newer changes it did not include. */
  async flush(): Promise<void> {
    while (this.#dirty || this.#writing) await (this.#writing ?? this.#startSave())
  }

  /** The window has left this Collection: one last save, and from now on no document is read or saved. A read
   *  under way cannot be stopped, but its answer is dropped. Whoever waits for documents is told. */
  close(): Promise<void> {
    this.#closed = true
    this.#dropPending()
    leaveReadQueue(this.#awayTurn)
    leaveReadQueue(this.#localTurn)
    for (const waiter of this.#waiters) waiter.reject(new SearchIndexClosed())
    this.#waiters.clear()
    return this.flush()
  }

  get closed(): boolean { return this.#closed }

  #giveUp(): void {
    this.#dirty = false
    this.#unchecked = undefined
    this.#entries.clear()
    this.#record?.giveUp()
    pendingCaches.delete(this)
  }

  #startSave(): Promise<void> {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#dirty = false
    this.#savedAt = performance.now()
    this.#writing = this.#saveSnapshot().finally(() => {
      this.#writing = undefined
      if (!this.#dirty) pendingCaches.delete(this)
    })
    return this.#writing
  }

  #scheduleSnapshot(): void {
    if (!this.#record || this.#closed) return
    const now = performance.now()
    if (!this.#dirty) this.#dirtySince = now
    this.#dirty = true
    pendingCaches.add(this)
    // Steady changes put the save off only so far: a long first fill saves what it has as it goes.
    const due = Math.min(Math.max(now + CACHE_QUIET_MS, this.#savedAt + this.#saveIntervalMs), this.#dirtySince + this.#saveIntervalMs)
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      void Promise.resolve(this.#writing).then(() => { if (this.#dirty && !this.#writing) return this.#startSave() })
    }, Math.max(0, due - now))
    this.#timer.unref()
  }

  async #saveSnapshot(): Promise<void> {
    const record = this.#record
    if (!record) return
    const outcome = await record.save(() => {
      if (!this.#entries.size && !this.#unchecked) return null // given up
      const entries = new Map([...(this.#unchecked ?? []), ...this.#entries])
      return Array.from(entries).filter(([path, entry]) => !record.changedAfter(path, entry.readAt))
        .map(([path, entry]): CacheRow => [path, entry.mtimeMs, entry.size, entry.content, entry.tags])
    })
    if (outcome === 'oversized' && !oversizedCaches.has(record.path)) {
      oversizedCaches.add(record.path)
      console.warn('[WriteFlex] Search cache exceeds its 32 MiB disk limit. Keeping the updated cache in memory.')
    }
  }

  async #load(): Promise<void> {
    const record = this.#record
    if (!record || this.#unchecked) return
    const readAt = record.now
    this.#loading ??= record.load().then((rows) => {
      if (this.#unchecked) return // clear() ran during the load
      this.#unchecked = new Map(rows.map(([path, mtimeMs, size, content, tags]): [string, SearchIndexEntry] => [path, { mtimeMs, size, content, tags, readAt }]))
      if (rows.length) this.#savedAt = performance.now()
    })
    await this.#loading
  }

  #needsRead(file: IndexableFile): boolean {
    if (this.current(file)) return false
    const saved = this.#unchecked?.get(file.path)
    if (!saved) return true
    this.#unchecked?.delete(file.path)
    if (saved.mtimeMs !== file.modifiedAt || saved.size !== file.size) return true
    this.#entries.set(file.path, saved)
    return false
  }

  get size(): number {
    return this.#entries.size
  }

  get(path: string): SearchIndexEntry | undefined {
    return this.#entries.get(path)
  }

  /** The cached piece's title, derived from its cached content on first ask; undefined when the
   *  path is not in the cache. Never reads the disk. */
  title(path: string): string | undefined {
    const entry = this.#entries.get(path)
    if (!entry) return undefined
    entry.title ??= this.titleOf(entry.content, path)
    return entry.title
  }

  /** The cached piece's task summary, derived from its cached content on first ask; undefined when
   *  the path is not in the cache. Never reads the disk. */
  tasks(path: string): TaskSummary | undefined {
    const entry = this.#entries.get(path)
    if (!entry) return undefined
    entry.tasks ??= summariseTasks(entry.content)
    return entry.tasks
  }

  /** A fact derived from the cached entry's content, computed on first ask and kept on the entry
   *  until it is re-read or dropped; undefined when the path is not cached. Never reads the disk.
   *  `slot` names the fact; one slot must always be derived by the same function. */
  derive<T>(path: string, slot: string, compute: (content: string) => T): T | undefined {
    const entry = this.#entries.get(path)
    if (!entry) return undefined
    entry.derived ??= new Map()
    if (entry.derived.has(slot)) return entry.derived.get(slot) as T
    const value = compute(entry.content)
    entry.derived.set(slot, value)
    return value
  }

  /** The entry for `file` only when it matches the listing's mtime and size. */
  current(file: IndexableFile): SearchIndexEntry | undefined {
    const entry = this.#entries.get(file.path)
    return entry && entry.mtimeMs === file.modifiedAt && entry.size === file.size ? entry : undefined
  }

  /** Drop entries so the next refresh re-reads them (watcher change/unlink, own writes). */
  invalidate(changed: Iterable<string>): void {
    const paths = [...changed]
    const dropped = this.#record?.changed(paths) ?? false
    let removed = false
    for (const path of paths) removed = this.#forget(path) || removed
    this.#changed(removed, dropped)
  }

  /** Drop everything in these folders too: a move has put other files at the same paths, and a file that moves
   *  keeps its modification time, so its stamp may be that of the one that was there before. */
  invalidateFolders(changed: Iterable<string>): void {
    const folders = [...changed].map((folder) => folder + '/')
    const dropped = this.#record?.changed(folders, true) ?? false
    let removed = false
    for (const held of [this.#pendingReads, this.#unchecked, this.#entries]) for (const path of held?.keys() ?? []) {
      if (folders.some((folder) => path.startsWith(folder))) removed = this.#forget(path) || removed
    }
    this.#changed(removed, dropped)
  }

  #forget(path: string): boolean {
    const wanted = this.#pendingReads.get(path)
    if (wanted) {
      this.#pendingReads.delete(path)
      this.#queuedAway.delete(wanted)
      this.#queuedLocal.delete(wanted)
    }
    const unchecked = this.#unchecked?.delete(path) ?? false
    return this.#entries.delete(path) || unchecked
  }

  #dropPending(): void {
    this.#pendingReads.clear()
    this.#queuedAway.clear()
    this.#queuedLocal.clear()
  }

  #changed(removed: boolean, cacheDropped: boolean): void {
    this.#wake()
    if (cacheDropped) this.#savedAt = -Infinity // no file stands: save again without waiting out the interval
    if (removed || cacheDropped) this.#scheduleSnapshot()
  }

  clear(): void {
    const removed = this.#entries.size > 0 || !this.#unchecked || this.#unchecked.size > 0
    this.#entries.clear()
    this.#dropPending()
    this.#wake()
    this.#retained.clear()
    this.#unchecked = new Map()
    this.#savedAt = -Infinity // nothing on disk may be used again: replace it without waiting out the interval
    if (removed) this.#scheduleSnapshot()
  }

  /**
   * Bring the named files up to date (re-read the stale or missing) without forgetting any other
   * entry. `listed` is every path of the whole current listing: a retained entry no longer in it is
   * forgotten here. After this resolves, `current(file)` answers for every named file that could
   * be read.
   */
  async ensure(files: readonly IndexableFile[], listed?: ReadonlySet<string>, leaveAway = false): Promise<void> {
    await this.#load()
    let removed = false
    if (listed) {
      if (this.#unchecked) for (const path of this.#unchecked.keys()) {
        if (!listed.has(path)) removed = this.#unchecked.delete(path) || removed
      }
      for (const path of this.#retained) {
        if (listed.has(path)) continue
        this.#retained.delete(path)
        removed = this.#entries.delete(path) || removed
      }
    }
    const stale = files.filter((file) => this.#needsRead(file))
    for (const file of files) this.#retained.add(file.path)
    await this.#read(stale, leaveAway)
    if (removed || stale.length) this.#scheduleSnapshot()
  }

  /**
   * Bring the cache in line with a listing: re-read stale or missing files, forget files that have
   * gone. After this resolves, `get(path)` answers for every listed path that could be read.
   */
  async refresh(files: readonly IndexableFile[], leaveAway = false): Promise<void> {
    await this.#load()
    const listed = new Set<string>()
    const stale: IndexableFile[] = []
    for (const file of files) {
      listed.add(file.path)
      if (this.#needsRead(file)) { if (file.away) this.#leave(file.path); else stale.push(file) }
    }
    let removed = false
    for (const path of this.#entries.keys()) {
      if (!listed.has(path) && !this.#retained.has(path)) removed = this.#entries.delete(path) || removed
    }
    // Scope-excluded files may still be asked for by a Collection facts listing.
    if (this.#unchecked) for (const path of this.#unchecked.keys()) {
      if (!listed.has(path) && isPathInSearchScope(path)) removed = this.#unchecked.delete(path) || removed
    }
    await this.#read(stale, leaveAway)
    if (removed || stale.length) this.#scheduleSnapshot()
  }

  /** A document that is not to be fetched: an older text is forgotten, and so is a read that waits only for
   *  requests like this one. */
  #leave(path: string): void {
    const pending = this.#pendingReads.get(path)
    if (pending?.leaveAway && !pending.started) this.#forget(path)
    this.#entries.delete(path)
  }

  /** Read files into the cache, each when it gets a slot; a file that cannot be read is dropped. Resolves when
   *  none of them is still to be read. */
  async #read(files: readonly IndexableFile[], leaveAway: boolean): Promise<void> {
    if (files.length === 0) return
    if (this.#closed) throw new SearchIndexClosed()
    let slice = performance.now()
    // Waits only when it is due: even a finished promise would let another request take its turn between two files.
    const breathe = (): Promise<void> | undefined => performance.now() - slice > LOOK_SLICE_MS ? nextTurn().then(() => { slice = performance.now() }) : undefined
    const stale = leaveAway ? [] : files
    if (leaveAway) for (const file of files) {
      const due = breathe()
      if (due) await due
      if (this.onlineOnly(file.path)) this.#leave(file.path)
      else (stale as IndexableFile[]).push(file)
    }
    if (this.#closed) throw new SearchIndexClosed()
    const queued: Wanted[] = []
    for (const { path, modifiedAt, size } of stale) {
      const pending = this.#pendingReads.get(path)
      if (pending && !pending.started) { // the read to come serves this request too
        pending.modifiedAt = modifiedAt
        pending.size = size
        pending.leaveAway &&= leaveAway
        queued.push(pending)
        continue
      }
      // A read under way may hold an earlier text: its answer is dropped, and the document read again.
      const wanted = { path, modifiedAt, size, started: false, leaveAway: leaveAway && (pending?.leaveAway ?? true) }
      this.#pendingReads.set(path, wanted)
      queued.push(wanted)
    }
    for (const wanted of queued) {
      const due = breathe()
      if (due) await due
      if (this.#pendingReads.get(wanted.path) !== wanted || wanted.started) continue
      // Looked at again for a read that waits already: its file may have arrived on this Mac since, or left it.
      const away = !leaveAway && this.onlineOnly(wanted.path) // with `leaveAway`, just found to be here
      const [queue, other] = away ? [this.#queuedAway, this.#queuedLocal] : [this.#queuedLocal, this.#queuedAway]
      other.delete(wanted)
      queue.add(wanted)
      if (queue.size === 1) awaitReadSlot(away, away ? this.#awayTurn : this.#localTurn)
    }
    if (this.#closed) throw new SearchIndexClosed()
    await new Promise<void>((resolve, reject) => {
      this.#waiters.add({ paths: stale.map((file) => file.path), at: 0, resolve, reject })
      this.#wake()
    })
  }

  /** Settle those whose documents have all been read. Each looks at each of its paths once, whatever the
   *  number of reads: a path it has passed was read after it asked. */
  #wake(): void {
    for (const waiter of this.#waiters) {
      while (waiter.at < waiter.paths.length && !this.#pendingReads.has(waiter.paths[waiter.at])) waiter.at += 1
      if (waiter.at < waiter.paths.length) continue
      this.#waiters.delete(waiter)
      waiter.resolve()
    }
  }

  /** A slot is free: start on the first document in `queue`, and wait for the next slot if there are more. */
  #startNext(queue: Set<Wanted>, away: boolean, turn: ReadTurn): Promise<void> | undefined {
    const [wanted] = queue
    if (!wanted) return undefined
    queue.delete(wanted)
    wanted.started = true
    const reading = this.#readFile(wanted)
    if (queue.size) awaitReadSlot(away, turn)
    return reading
  }

  /** Never rejects. */
  async #readFile(file: Wanted): Promise<void> {
    const readAt = this.#record?.now ?? 0
    let text: Pick<SearchIndexEntry, 'content' | 'tags'> | undefined
    try {
      this.reads += 1
      const content = await this.read(file.path, file.leaveAway)
      if (this.#pendingReads.get(file.path) === file) text = { content, tags: this.tagsOf(content) }
    } catch {
      // The file may have vanished, or left this Mac, between listing and reading.
    }
    if (this.#pendingReads.get(file.path) !== file) return
    this.#pendingReads.delete(file.path)
    if (text) {
      this.#entries.set(file.path, { mtimeMs: file.modifiedAt, size: file.size, ...text, readAt })
      this.#scheduleSnapshot()
    } else this.#entries.delete(file.path)
    this.#wake()
  }
}
