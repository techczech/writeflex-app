/**
 * One window's knowledge of a vault that OneDrive syncs: which documents are only in its cloud, and which
 * message (if any) that deserves. Decisions and words are in shared/cloud-files.ts; what the Mac and
 * OneDrive are asked is in cloud-ports.ts; how much may be asked at once is in cloud-calls.ts.
 *
 * It must never slow anything down (Dominik, 23 December 2026: opening a simple Markdown file is instant).
 * What it knows comes first of all from the metadata each file listing has just read, which costs nothing.
 * Between listings it looks by itself, with `lstat`, one file at a time:
 *  - often at the document being waited for and at the rows on screen that have a cloud (`#glance`);
 *  - rarely at the whole folder (`#round`), sooner while documents are seen to come or go.
 * No document is ever read to learn its state, and no online-only folder is listed. A question that is not
 * answered, or fails, changes nothing. The icons and the message are always of one moment (`#publish`).
 *
 * What was here last time is kept in this Mac's application data (never in the vault), so that documents
 * that leave are noticed the next time the vault is opened.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import {
  cloudFilesNote, hiddenBy, speaksAbout, staysHidden,
  type CloudFilesNote, type CloudFilesView, type CloudWaitFacts, type HiddenCloudNote, type KeptProgress,
} from '../shared/cloud-files'
import { CloudCalls, type CloudLane } from './cloud-calls'
import type { CloudPorts, CloudSurvey } from './cloud-ports'
import { CloudPresence, isOnlineOnly } from './cloud-presence'

/** After the first listing, and after the window shows its document (`textShown`). */
const FIRST_LOOK_MS = 1_000
/** While the window is in front: the document waited for, and the rows on screen that have a cloud. */
const GLANCE_MS = 3_000
export const MOST_ROWS = 60
/** The whole folder: this soon after a document was seen to come or go, then twice as long each time nothing did. */
export const ROUND_SOON_MS = 15_000
export const ROUND_RARE_MS = 5 * 60_000
/** Coming back to the window looks at the whole folder, but not if that was done this recently. */
const ROUND_AGAIN_MS = 60_000
/** `find` walks the whole folder in a process of its own. */
const SURVEY_EVERY_MS = 5 * 60_000
/** Free space, whether OneDrive is open, and Always Keep: with each round and when the window comes to the front. */
const QUESTIONS_AGAIN_MS = 5_000
/** While documents that OneDrive is to keep here have not arrived, so that the message says what is so now. */
const QUESTIONS_WHILE_KEPT_MS = 30_000
/** Files count as arriving for this long after one was seen to arrive. */
const ARRIVING_FOR_MS = 60_000
/** Documents that come and go together are told together. */
const TELL_MS = 50
const SAVE_EVERY_MS = 60_000
const HISTORY_FOLDER = '.writeflex/replica-versions/records'

type Memory = {
  /** When everything in `here` was last seen here. */
  since: number
  here: Set<string>
  hidden: HiddenCloudNote | null
}
type Metadata = { size: number; blocks: number }

export type CloudFilesOptions = {
  service: string
  presence: CloudPresence
  ports: CloudPorts
  /** Application data; one small file per vault. */
  memoryDir: string
  changed: (view: CloudFilesView) => void
  /** Is the window in front? A window at the back looks rarely. */
  inFront: () => boolean
  /** The document the window opens comes first (text-first.ts): nothing here looks at the disk by itself before. */
  textShown?: Promise<void>
  /** The versions list shows every record this process has read, wherever its file is now (replica-history.ts). */
  history?: { hasRead: (name: string) => boolean; onArrived: (listener: () => void) => () => void }
  now?: () => number
  /** Tests look by hand. */
  scheduled?: boolean
  /** Tests stand in for a disk that fails or does not answer. */
  lookAt?: (absolute: string) => Promise<Metadata>
}

export class CloudFiles {
  readonly #file: string
  readonly #now: () => number
  readonly #lookAt: (absolute: string) => Promise<Metadata>
  readonly #calls = new CloudCalls()
  #documents = new Set<string>()
  #listed = false
  #memory: Memory | null = null
  /** The names of saved versions that were found online-only, and how many there are in all. */
  #records: { total: number; away: Set<string> } | null = null
  #survey: CloudSurvey | null = null
  #free: number | null = null
  #running: boolean | null = null
  #pinned: boolean | null = null
  #arrivedAt = -Infinity
  /** The document opened last, and the rows on screen that have a cloud. */
  #open: string | null = null
  #rows: string[] = []
  #glancing = false
  readonly #checking = new Set<string>()
  #round: Promise<void> | null = null
  #roundMs = ROUND_RARE_MS
  #roundAt = -Infinity
  /** When every document was last looked at, by a listing or a round. */
  #seenAt = -Infinity
  readonly #askedAt = { survey: -Infinity, questions: -Infinity, save: -Infinity }
  #asking: Promise<boolean | null> | null = null
  #questions: Promise<void> | null = null
  #saved = ''
  #timer: ReturnType<typeof setTimeout> | null = null
  #telling: ReturnType<typeof setTimeout> | null = null
  #published = ''
  #disposed = false
  readonly #leaveHistory?: () => void

  constructor(readonly root: string, private readonly options: CloudFilesOptions) {
    this.#file = join(options.memoryDir, `${createHash('sha1').update(root).digest('hex')}.json`)
    this.#now = options.now ?? Date.now
    this.#lookAt = options.lookAt ?? lstat
    this.#leaveHistory = options.history?.onArrived(() => this.#publish())
    options.presence.onNews = (path, away) => this.#news(path, away)
  }

  /**
   * After each whole listing, whose metadata pass has already noted every document in `presence`. The first says
   * nothing: the window asks once it has drawn the list (`get`), because an answer that came while it was
   * drawing would make it start again.
   */
  listed(files: readonly { path: string }[]): void {
    if (this.#disposed) return
    const first = !this.#listed
    this.#listed = true
    this.#documents = new Set(files.map((file) => file.path))
    this.#seenAt = this.#now()
    for (const path of this.options.presence.paths()) if (!this.#documents.has(path)) this.options.presence.forget(path)
    if (!first) { this.#publish(); return }
    void (this.options.textShown ?? Promise.resolve()).then(() => { this.#roundAt = this.#now(); this.#schedule(FIRST_LOOK_MS) })
  }

  /** A document is being opened. Its page says at once that it is on its way, though the list may still be waiting
   *  for another folder: what is already known is told now, and what is not is asked. */
  opening(path: string): void {
    this.#open = path
    if (this.options.presence.isAway(path)) this.#publish()
    else void this.#check('document', path).then(() => { if (this.options.presence.isAway(path)) this.#publish() })
  }

  /** The text of a document has just been read, so it is here. */
  read(path: string): void {
    if (this.options.presence.forget(path)) this.#publish()
  }

  /** The rows on screen that have a cloud, as the window reports them. */
  onScreen(rows: readonly string[]): void {
    this.#rows = rows.slice(0, MOST_ROWS)
    if (this.#timer && this.#rows.length > 0) this.#schedule(GLANCE_MS)
  }

  view(): CloudFilesView {
    const { presence } = this.options
    return {
      root: this.root, service: this.options.service, folder: basename(this.root), documents: this.#documents.size,
      away: presence.paths(), note: this.#note(), history: this.#history(),
    }
  }

  /** The person hid the message under the file list. What has left is accepted; later losses count from now. */
  hide(): void {
    const note = this.#note()
    if (!this.#memory || !note) return
    this.#memory.hidden = hiddenBy(note, this.options.presence.count)
    this.#memory.here = this.#here()
    this.#memory.since = this.#now()
    this.#publish()
    void this.#save()
  }

  /** The window came to the front, perhaps from Finder. */
  lookSoon(): void {
    if (!this.#timer) return // none before the first look has been planned
    this.#roundAt = Math.min(this.#roundAt, Math.max(this.#now(), this.#seenAt + ROUND_AGAIN_MS))
    this.#schedule(200)
    void this.#askQuestions()
  }

  async waiting(): Promise<CloudWaitFacts> {
    return { running: await this.#isRunning(), offline: this.options.ports.offline() }
  }

  /** Look at every document now. One round at a time: while one is unanswered, this is that one. */
  look(): Promise<void> {
    this.#round ??= this.#lookRound(true).finally(() => { this.#round = null })
    return this.#round
  }

  /** What was here is kept for next time. A question still unanswered now changes nothing when it is answered. */
  async dispose(): Promise<void> {
    this.#disposed = true
    this.#calls.close()
    this.options.ports.stop?.()
    this.options.presence.onNews = undefined
    this.#leaveHistory?.()
    if (this.#timer) clearTimeout(this.#timer)
    if (this.#telling) clearTimeout(this.#telling)
    this.#timer = this.#telling = null
    if (this.#remembers() !== this.#saved) await this.#save()
  }

  // ---- When ------------------------------------------------------------------------------------

  #schedule(ms: number): void {
    if (this.options.scheduled === false || this.#disposed) return
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#tick(), ms)
    this.#timer.unref?.()
  }

  #tick(): void {
    if (this.options.inFront()) void this.#glance()
    if (!this.#round && this.#now() >= this.#roundAt) {
      // A listing a moment ago has already looked at every document.
      this.#round = this.#lookRound(this.#now() - this.#seenAt >= ROUND_SOON_MS / 2).catch(() => {}).finally(() => {
        this.#round = null
        if (this.#roundAt === Infinity) this.#roundAt = this.#now() + ROUND_RARE_MS
      })
    }
    if (this.#pinned && this.options.inFront() && this.#now() - this.#askedAt.questions >= QUESTIONS_WHILE_KEPT_MS) void this.#askQuestions()
    this.#publish() // arriving ends by itself
    this.#schedule(this.#waitedFor().length > 0 ? GLANCE_MS : Math.min(ROUND_SOON_MS, Math.max(GLANCE_MS, this.#roundAt - this.#now())))
  }

  /** A document was found to have come or gone. More may follow. */
  #news(path: string, away: boolean): void {
    if (this.#disposed || !this.#listed) return
    if (!away && path !== this.#open) this.#arrivedAt = this.#now() // that one the writer asked for
    this.#roundMs = ROUND_SOON_MS
    this.#roundAt = Math.min(this.#roundAt, this.#now() + ROUND_SOON_MS)
    this.#telling ??= setTimeout(() => { this.#telling = null; this.#publish() }, TELL_MS)
  }

  // ---- Looking ---------------------------------------------------------------------------------

  async #check(lane: CloudLane, path: string): Promise<void> {
    // Asked for the same document again and again, one that is not answered would take every place.
    if (lane === 'document' && this.#checking.has(path)) return
    if (lane === 'document') this.#checking.add(path)
    const info = await this.#calls.ask(lane, () => this.#lookAt(join(this.root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 'gone' as const
      throw error
    }))
    if (lane === 'document') this.#checking.delete(path)
    // Deleted or moved away: it is not in the cloud any more either, whatever the last listing said.
    if (info === 'gone') { if (this.options.presence.forget(path)) this.#publish() }
    else if (info) this.options.presence.note(path, info)
  }

  #waitedFor(): string[] {
    return [...new Set([...(this.#open === null ? [] : [this.#open]), ...this.#rows])].filter((path) => this.options.presence.isAway(path))
  }

  /** The document waited for has a place of its own, so a row that is not answered does not hold it up. */
  async #glance(): Promise<void> {
    const waited = this.#waitedFor()
    if (this.#open !== null && waited[0] === this.#open) void this.#check('document', waited.shift()!)
    if (this.#glancing) return
    this.#glancing = true
    for (const path of waited) await this.#check('rows', path)
    this.#glancing = false
  }

  async #lookRound(everyDocument: boolean): Promise<void> {
    const { presence, ports } = this.options
    this.#roundAt = Infinity
    this.#memory ??= await this.#load() ?? { since: this.#now(), here: new Set(), hidden: null }
    if (this.#disposed) return
    if (this.#now() - this.#askedAt.survey >= SURVEY_EVERY_MS || this.#survey?.folders.length) {
      this.#askedAt.survey = this.#now()
      this.#survey = await ports.survey(this.root) ?? this.#survey
    }
    const closed = (this.#survey?.folders ?? []).map((folder) => folder + sep)
    for (const path of [...this.#documents]) {
      if (this.#disposed) return
      if (closed.some((folder) => join(this.root, path).startsWith(folder))) presence.noteAway(path)
      else if (everyDocument) await this.#check('folder', path)
    }
    if (everyDocument) this.#seenAt = this.#now()
    await this.#lookAtHistory(closed)
    if (this.#disposed) return
    this.#remember()
    await this.#askQuestions(true)
    if (this.#disposed) return
    // `#news` has set these if anything came or went.
    if (this.#roundAt === Infinity) this.#roundMs = Math.min(this.#roundMs * 2, ROUND_RARE_MS)
    this.#roundAt = Math.min(this.#roundAt, this.#now() + this.#roundMs)
    this.#publish()
    if (this.#remembers() !== this.#saved && this.#now() - this.#askedAt.save >= SAVE_EVERY_MS) {
      this.#askedAt.save = this.#now()
      await this.#save()
    }
  }

  /** Which saved versions the list leaves out because they have not arrived. The folder is listed only when no
   *  folder above it is online-only; a record already read is not looked at. */
  async #lookAtHistory(closed: readonly string[]): Promise<void> {
    const folder = join(this.root, HISTORY_FOLDER)
    if (closed.some((above) => (folder + sep).startsWith(above))) return
    const names = await this.#calls.ask('folder', () => readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    }))
    if (!names) return
    const records = names.filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    const away = new Set<string>()
    for (const name of records) {
      if (this.#disposed) return
      if (this.options.history?.hasRead(name)) continue
      const info = await this.#calls.ask('folder', () => this.#lookAt(join(folder, name)))
      if (info ? isOnlineOnly(info) : this.#records?.away.has(name)) away.add(name)
    }
    this.#records = records.length > 0 ? { total: records.length, away } : null
  }

  /** Free space, whether OneDrive is open, and whether it keeps this vault here: only while there is something to say. */
  #askQuestions(now = false): Promise<void> {
    if (!now && this.#now() - this.#askedAt.questions < QUESTIONS_AGAIN_MS) return Promise.resolve()
    this.#questions ??= this.#askThem().finally(() => { this.#questions = null })
    return this.#questions
  }

  async #askThem(): Promise<void> {
    const { presence, ports } = this.options
    if (presence.count === 0) this.#pinned = null
    if (this.#pinned !== true && !speaksAbout(presence.count, this.#documents.size)) return
    this.#askedAt.questions = this.#now()
    this.#free = await this.#calls.ask('folder', () => ports.free(this.root)) ?? this.#free
    if (await this.#isRunning()) {
      const before = this.#pinned
      this.#pinned = this.#disposed ? before : await ports.pinned(this.root) ?? before
      // Just chosen in Finder: the first documents will be here soon.
      if (this.#pinned && !before) { this.#roundMs = ROUND_SOON_MS / 2; if (this.#roundAt !== Infinity) this.#roundAt = Math.min(this.#roundAt, this.#now() + ROUND_SOON_MS) }
    }
    this.#publish()
  }

  /** One question at a time, whoever asks. */
  async #isRunning(): Promise<boolean | null> {
    this.#asking ??= this.options.ports.running().finally(() => { this.#asking = null })
    return this.#running = await this.#asking
  }

  // ---- What it comes to ------------------------------------------------------------------------

  #here(): Set<string> {
    return new Set([...this.#documents].filter((path) => !this.options.presence.isAway(path)))
  }

  #left(memory: Memory): number {
    let left = 0
    for (const path of memory.here) if (this.#documents.has(path) && this.options.presence.isAway(path)) left += 1
    return left
  }

  #remember(): void {
    const memory = this.#memory
    if (!memory) return
    const away = this.options.presence.count
    for (const path of memory.here) if (!this.#documents.has(path)) memory.here.delete(path)
    if (this.#left(memory) === 0) memory.since = this.#now()
    for (const path of this.#here()) memory.here.add(path)
    if (away === 0) memory.hidden = null
    else if (memory.hidden && away < memory.hidden.away) memory.hidden = { ...memory.hidden, away }
  }

  /** Worked out from what is known now, so that it always agrees with the icons. None before the first look. */
  #note(): CloudFilesNote | null {
    const memory = this.#memory
    if (!memory) return null
    const { presence } = this.options
    const away = presence.count
    const documents = this.#documents.size
    const note = cloudFilesNote({
      documents, away, left: this.#left(memory), since: memory.since,
      bytes: Math.max(presence.bytes(), this.#survey?.bytes ?? 0), free: this.#free, kept: this.#pinned ? this.#keptProgress() : null,
    })
    return note && staysHidden(memory.hidden, note, away, documents) ? null : note
  }

  /** Only what is known: files are coming only if one was seen to come. */
  #keptProgress(): KeptProgress {
    if (this.#running === false) return 'closed'
    if (this.options.ports.offline()) return 'offline'
    return this.#now() - this.#arrivedAt < ARRIVING_FOR_MS ? 'arriving' : 'waiting'
  }

  #history(): CloudFilesView['history'] {
    if (!this.#records) return null
    const { total, away } = this.#records
    return { total, away: [...away].filter((name) => !this.options.history?.hasRead(name)).length }
  }

  #publish(): void {
    if (this.#disposed) return
    const view = this.view()
    const said = JSON.stringify([view.documents, view.away, view.note, view.history])
    if (said === this.#published) return
    this.#published = said
    this.options.changed(view)
  }

  async #load(): Promise<Memory | null> {
    try {
      const saved = JSON.parse(await readFile(this.#file, 'utf8')) as { since?: unknown; here?: unknown; hidden?: HiddenCloudNote | null }
      if (typeof saved.since !== 'number' || !Array.isArray(saved.here)) return null
      const hidden = saved.hidden && typeof saved.hidden.away === 'number' && ['away', 'disk', 'kept'].includes(saved.hidden.cause) ? saved.hidden : null
      return { since: saved.since, here: new Set(saved.here.filter((path): path is string => typeof path === 'string')), hidden }
    } catch { return null }
  }

  /** What would be worth writing again: the time alone counts only every ten minutes. */
  #remembers(): string {
    const memory = this.#memory
    return memory ? JSON.stringify([memory.here.size, memory.hidden, Math.floor(memory.since / 600_000)]) : ''
  }

  async #save(): Promise<void> {
    if (!this.#memory) return
    this.#saved = this.#remembers()
    const { since, here, hidden } = this.#memory
    try {
      await mkdir(this.options.memoryDir, { recursive: true })
      const staged = `${this.#file}.${process.pid}.tmp`
      await writeFile(staged, JSON.stringify({ root: this.root, since, here: [...here], hidden }), { mode: 0o600 })
      await rename(staged, this.#file)
    } catch { /* A convenience: without it, documents that left are not noticed next time. */ }
  }
}
