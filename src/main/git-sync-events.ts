/**
 * The machine-local record of what Git vault sync did (plan disk-writes-2026-11, ticket 08; decision D).
 *
 * One log per app profile, outside every vault: `<profile>/sync-events/<UTC day>.jsonl`, one JSON record per
 * line. The engine writes a `begin` and an `end` record for each send or receive operation (never for a save,
 * a status read, a file or a Git subprocess). Records carry reason codes, counts and at most 20 vault-relative
 * document paths: never document contents, credentials, Git's own messages or the remote's address.
 *
 * Writing never throws and never waits on anything but one small local append: each record is at most one
 * `appendFileSync`, plus one `mkdir` when the append found the folder missing, and the day file's size is read
 * (`stat`) once per day per process and then tracked in memory. A write that fails, or one refused because the
 * day's file is full, is counted and becomes a `gap` record: at the moment the day's limit is first reached (the
 * limit keeps room for that one record), otherwise at the next write that succeeds. The report then says the record
 * is incomplete. Retention: day files older than 14 days are deleted once per process start or day change, after the
 * write and off its path (never during a quit). Bound: 14 files of at most 1 MiB.
 *
 * Reading (the command line's `sync-report`, the Sync tab's "Recent activity") only lists and reads these
 * files: no Git, no settings, no write.
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { GitSyncReasonCode } from './git-vault-sync-types'

export const SYNC_EVENT_FOLDER = 'sync-events'
export const SYNC_EVENT_RETAIN_DAYS = 14
export const SYNC_EVENT_DAY_BYTES = 1024 * 1024
/** Kept free at the end of each day file for the one `day-limit` gap record. */
const GAP_ROOM = 256
/** Document paths kept per event (ticket 08 of the Fable check, item 4). */
export const SYNC_EVENT_PATHS = 20
const DAY = 86_400_000

export type SyncOperation = 'send' | 'fetch'
/** Who started the operation: the timed send or periodic check, the writer's button, opening the vault, quitting. */
export type SyncTrigger = 'automatic' | 'manual' | 'open' | 'quit'
export type SyncSent = {
  /** Documents the remote advance carried (version history alone counts 0). */
  count: number; paths: string[]
  /** Commits in the pushed range that WriteFlex did not make, and their authors' names (at most five). */
  foreign?: { count: number; authors: string[] }
}
export type SyncReceived = { count: number; paths: string[]; from: string }
type Base = { v: 1; at: string }
export type SyncBeginRecord = Base & { type: 'begin'; id: string; vault: string; vaultId: string; machine?: string; computer: string; op: SyncOperation; trigger: SyncTrigger }
export type SyncEndRecord = Omit<SyncBeginRecord, 'type'> & {
  type: 'end'
  outcome: 'ok' | 'failed'
  reason?: GitSyncReasonCode
  /** Present only when this operation's push advanced the remote. */
  sent?: SyncSent
  /** Present only when this operation installed incoming documents here. */
  received?: SyncReceived
  /** Keep-both pairs this operation created (new pair identities), at most 20 listed. */
  pairs?: Array<{ id: string; path: string }>
  /** How many pairs it created, listed or not. */
  pairCount?: number
  /** Commits this Mac had that were already on the remote, sent by something other than this WriteFlex. */
  alreadySent?: { count: number; authors: string[] }
  /** What was still waiting to be sent when the operation ended. */
  waiting?: { count: number; paths: string[] }
  /** Documents the secret check flagged and this operation held back (paths only; never what was found). */
  held?: { count: number; paths: string[] }
  /** A fact could not be measured (a Git read for the record failed or ran out of time); the operation itself is unaffected. */
  unmeasured?: true
}
export type SyncSessionRecord = Base & { type: 'session' }
export type SyncGapRecord = Base & { type: 'gap'; from: string; lost: number; cause: 'write-failed' | 'day-limit' }
export type SyncEventRecord = SyncBeginRecord | SyncEndRecord | SyncSessionRecord | SyncGapRecord
export type SyncEventSink = (record: SyncBeginRecord | SyncEndRecord) => void

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10)
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

/** The app's writer. One per process; the first record of a process is preceded by a `session` record. */
export function createSyncEventLog(folder: string, options: { now?: () => number; dayBytes?: number; retainDays?: number } = {}) {
  const now = options.now ?? Date.now
  const dayBytes = options.dayBytes ?? SYNC_EVENT_DAY_BYTES, retainDays = options.retainDays ?? SYNC_EVENT_RETAIN_DAYS
  let lost = 0, lostFrom: number | undefined, cause: SyncGapRecord['cause'] = 'write-failed', session = false, version = 0
  // Today's file as this process knows it: its size from one stat, then from its own appends.
  let day: string | undefined, size = 0, fresh = true, full = false, pruned: string | undefined
  function prune(today: number) {
    try {
      const oldest = dayOf(today - retainDays * DAY)
      for (const name of readdirSync(folder)) {
        const kept = DAY_FILE.exec(name)?.[1]
        if (kept && kept < oldest) try { unlinkSync(join(folder, name)) } catch { /* tried again at the next day change */ }
      }
    } catch { /* no folder yet, or unlistable: tried again at the next day change */ }
  }
  function appendLine(file: string, text: string) {
    try { appendFileSync(file, text, { mode: 0o600 }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      appendFileSync(file, text, { mode: 0o600 })
    }
    size += Buffer.byteLength(text); fresh = false
  }
  const gapLine = (at: number) => JSON.stringify({ v: 1, type: 'gap', at: new Date(at).toISOString(), from: new Date(lostFrom ?? at).toISOString(), lost, cause } satisfies SyncGapRecord)
  function append(record: SyncBeginRecord | SyncEndRecord): void {
    const at = now()
    try {
      const today = dayOf(at), file = join(folder, today + '.jsonl')
      if (day !== today) {
        day = today; fresh = true; full = false
        try { size = statSync(file).size } catch { size = 0 }
      }
      const lines: string[] = []
      if (!session) lines.push(JSON.stringify({ v: 1, type: 'session', at: new Date(at).toISOString() } satisfies SyncSessionRecord))
      if (lost) lines.push(gapLine(at))
      lines.push(JSON.stringify(record))
      // A record cut short by a crash of an earlier process must not swallow this process's first one.
      const text = (fresh && size ? '\n' : '') + lines.join('\n') + '\n'
      if (size + Buffer.byteLength(text) > dayBytes - GAP_ROOM) {
        lost++; lostFrom ??= at; cause = 'day-limit'
        // The first refusal of the day is written at once, in the room kept for it.
        if (!full) {
          full = true
          try { appendLine(file, (fresh && size ? '\n' : '') + gapLine(at) + '\n'); lost = 0; lostFrom = undefined; version++ } catch { cause = 'write-failed' }
        }
        return
      }
      appendLine(file, text)
      session = true; lost = 0; lostFrom = undefined; cause = 'write-failed'; version++
    } catch {
      lost++; lostFrom ??= at; cause = 'write-failed'
    } finally {
      // Retention runs after the write, off the operation's path, and never for a quit's record.
      const today = dayOf(at)
      if (pruned !== today && record.trigger !== 'quit') {
        pruned = today
        try { setImmediate(() => prune(at)).unref?.() } catch { /* tried again at the next day change */ }
      }
    }
  }
  return {
    folder,
    /** Never throws. */
    write: (record: SyncBeginRecord | SyncEndRecord) => { try { append(record) } catch { /* counted as lost inside */ } },
    /** Changes whenever a record is written by this process; readers cache on it. */
    version: () => version,
  }
}
export type SyncEventLog = ReturnType<typeof createSyncEventLog>

const REASONS: Record<GitSyncReasonCode, true> = {
  'repository-state': true, 'repository-changed': true, unsupported: true, 'sibling-changes': true, 'local-changes': true, 'index-busy': true,
  'secret-found': true, 'scanner-unavailable': true, 'auth-refused': true, 'network-unavailable': true, 'remote-not-found': true, 'push-rejected': true,
  'operation-failed': true, 'rollback-failed': true, 'outside-vault-commits': true, 'content-conversion': true, 'git-renames': true, 'tools-missing': true,
  'large-file-needs-checking': true, 'held-file-in-history': true, 'large-file-changed-elsewhere': true, 'large-file-future-time': true,
}
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const PRINTABLE = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/
/** Any text (a path may hold any character a file name can). */
const string = (value: unknown, max = 4096): value is string => typeof value === 'string' && value.length <= max
/** A short printable label: an identity, a computer's or an author's name. */
const label = (value: unknown, max: number): value is string => string(value, max) && PRINTABLE.test(value)
const strings = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => string(item))
const labels = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => label(item, 60))
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const time = (value: unknown): number | undefined => {
  if (!string(value, 40)) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}
const optional = (value: unknown, valid: (value: Record<string, unknown>) => boolean) => value === undefined || (object(value) && valid(value))
const listed = (fact: Record<string, unknown>) => count(fact.count) && strings(fact.paths, SYNC_EVENT_PATHS)
const authored = (fact: Record<string, unknown>) => count(fact.count) && labels(fact.authors, 5)
function validEnd(value: Record<string, unknown>): boolean {
  if (value.outcome !== 'ok' && value.outcome !== 'failed') return false
  if (value.reason !== undefined && !(typeof value.reason === 'string' && Object.hasOwn(REASONS, value.reason))) return false
  if (!optional(value.sent, sent => listed(sent) && optional(sent.foreign, authored))) return false
  if (!optional(value.received, received => listed(received) && label(received.from, 200))) return false
  if (!optional(value.waiting, listed) || !optional(value.held, listed) || !optional(value.alreadySent, authored)) return false
  if (value.pairs !== undefined && !(Array.isArray(value.pairs) && value.pairs.length <= SYNC_EVENT_PATHS && value.pairs.every(p => object(p) && label(p.id, 80) && string(p.path)))) return false
  if (value.pairCount !== undefined && !(count(value.pairCount) && value.pairCount >= ((value.pairs as unknown[] | undefined)?.length ?? 0))) return false
  return value.unmeasured === undefined || value.unmeasured === true
}
/** A record as written by createSyncEventLog, or undefined: anything else on a line is unreadable. Never throws. */
export function parseSyncEvent(line: string): SyncEventRecord | undefined {
  try {
    const value: unknown = JSON.parse(line)
    if (!object(value) || value.v !== 1 || time(value.at) === undefined) return undefined
    if (value.type === 'session') return value as SyncSessionRecord
    if (value.type === 'gap') return time(value.from) !== undefined && count(value.lost) && (value.cause === 'write-failed' || value.cause === 'day-limit') ? value as SyncGapRecord : undefined
    if (value.type !== 'begin' && value.type !== 'end') return undefined
    if (!label(value.id, 80) || !string(value.vault) || !label(value.vaultId, 80) || !label(value.computer, 200) || (value.op !== 'send' && value.op !== 'fetch')) return undefined
    if (value.machine !== undefined && !(typeof value.machine === 'string' && /^[a-f0-9-]{36}$/.test(value.machine))) return undefined
    if (!['automatic', 'manual', 'open', 'quit'].includes(value.trigger as string)) return undefined
    if (value.type === 'begin') return value as SyncBeginRecord
    return validEnd(value) ? value as SyncEndRecord : undefined
  } catch { return undefined }
}

export type SyncEventRead = {
  /** False when the folder does not exist or cannot be listed. */
  exists: boolean
  /** Records in time order whose time is in the period. */
  records: SyncEventRecord[]
  /** Lines in the files read for the period that are not a whole record (a truncated last line, a damaged one). */
  unreadable: number
  /** The time of the oldest readable record that can establish coverage: a session or gap record, or (with a vault
   *  named) one of that vault's own records; without a vault named, any record. */
  firstAt?: number
  /** With a vault named: whether the log holds any record of that vault at all. */
  vaultSeen?: boolean
}
const isOperation = (r: SyncEventRecord): r is SyncBeginRecord | SyncEndRecord => r.type === 'begin' || r.type === 'end'
function readDay(folder: string, name: string): { records: SyncEventRecord[]; unreadable: number } | undefined {
  let text: string
  try { text = readFileSync(join(folder, name), 'utf8') } catch { return undefined }
  const records: SyncEventRecord[] = []
  let unreadable = 0
  for (const line of text.split('\n')) {
    if (!line) continue
    const record = parseSyncEvent(line)
    if (record) records.push(record); else unreadable++
  }
  return { records, unreadable }
}
const dayNames = (folder: string) => readdirSync(folder).filter(name => DAY_FILE.test(name)).sort()
/** Reads the day files that can hold records from `since` on, and as many older ones as it takes to find where the
 *  vault's coverage begins. Lists and reads only. */
export function readSyncEvents(folder: string, since: number, until = Infinity, vaultId?: string): SyncEventRead {
  let names: string[]
  try { names = dayNames(folder) } catch { return { exists: false, records: [], unreadable: 0 } }
  const records: SyncEventRecord[] = []
  let unreadable = 0, firstAt: number | undefined, vaultSeen = false
  const first = dayOf(since), last = until === Infinity ? undefined : dayOf(until)
  const establishes = (r: SyncEventRecord) => !vaultId || !isOperation(r) || r.vaultId === vaultId
  const note = (r: SyncEventRecord) => {
    if (vaultId && isOperation(r) && r.vaultId === vaultId) vaultSeen = true
    const at = Date.parse(r.at)
    if (establishes(r) && (firstAt === undefined || at < firstAt)) firstAt = at
  }
  const earlier: string[] = []
  for (const name of names) {
    const day = name.slice(0, 10)
    if (day < first) { earlier.push(name); continue }
    if (last !== undefined && day > last) continue
    const read = readDay(folder, name)
    if (!read) { unreadable++; continue }
    unreadable += read.unreadable
    for (const record of read.records) {
      note(record)
      const at = Date.parse(record.at)
      if (at >= since && at <= until) records.push(record)
    }
  }
  // Older files only say where coverage begins: oldest first, stopping once that and the vault's presence are known.
  for (const name of earlier) {
    if (firstAt !== undefined && firstAt < since && (!vaultId || vaultSeen)) break
    for (const record of readDay(folder, name)?.records ?? []) note(record)
  }
  records.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { exists: true, records, unreadable, ...(firstAt === undefined ? {} : { firstAt }), ...(vaultId ? { vaultSeen } : {}) }
}
/**
 * The newest end records of one vault, oldest first, reading day files newest first and stopping after the first
 * file at which `enough` says so (the Sync tab's five lines). Lists and reads only.
 */
export function readRecentSyncEnds(folder: string, vaultId: string, enough: (ends: SyncEndRecord[]) => boolean): SyncEndRecord[] {
  let names: string[]
  try { names = dayNames(folder).reverse() } catch { return [] }
  let ends: SyncEndRecord[] = []
  for (const name of names) {
    const mine = (readDay(folder, name)?.records ?? []).filter((r): r is SyncEndRecord => r.type === 'end' && r.vaultId === vaultId)
    ends = [...mine.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), ...ends]
    if (enough(ends)) break
  }
  return ends
}

export type SyncCounts = {
  /** Operations whose push advanced the remote, and the documents they carried. */
  sends: number; documentsSent: number
  /** Operations that installed incoming documents here, and those documents. */
  receives: number; documentsReceived: number
  /** New keep-both pairs, by pair identity. */
  conflicts: number
  /** Operations that ended stopped (a reason code), including ones that also sent. */
  failures: number
  /** Operations that found this Mac's commits already on the remote, sent by something else. */
  alreadySent: number
  /** Operations that ended without sending, receiving, pairing or failing. */
  noChange: number
  /** Operations started and never recorded as ended: interrupted (a quit, a crash) or still running. */
  unfinished: number
  /** Operations started in the period. */
  started: number
}
export type SyncCoverage =
  | { state: 'unavailable'; why: 'no-log' | 'no-records' }
  | { state: 'complete' | 'partial'; start: number; noRecordBefore?: number; gaps: Array<{ from: number; to: number; lost: number; cause: SyncGapRecord['cause'] }>; unreadable: number
      /** Operations some of whose facts could not be measured: what they sent or found may be missing from the counts. */
      unmeasured: number }
export type SyncFailure = { at: number; op: SyncOperation; trigger: SyncTrigger; reason: GitSyncReasonCode | 'unknown'; sent: boolean }
export type SyncSummary = { coverage: SyncCoverage; counts?: SyncCounts; failures: SyncFailure[]; machine?: { id?: string; computer: string } }

/**
 * The report's counting rules, from records alone. Sends are remote advances recorded at the push, so a local
 * installation that fails afterwards neither adds a send nor removes one; conflicts are distinct pair identities
 * (with any pairs beyond an event's listed twenty counted from its pair count), so a pair recorded at the push and
 * again at the installation counts once and dismissing it later changes nothing; status reads and the stored
 * "incoming" list are never records. Coverage is the vault's own: another vault's records establish none of it.
 */
export function summariseSyncEvents(read: SyncEventRead, vaultId: string, since: number, until: number): SyncSummary {
  if (!read.exists) return { coverage: { state: 'unavailable', why: 'no-log' }, failures: [] }
  const mine = read.records.filter((r): r is SyncBeginRecord | SyncEndRecord => isOperation(r) && r.vaultId === vaultId)
  const seen = read.vaultSeen ?? mine.length > 0
  const firstAt = read.firstAt
  if (!seen || firstAt === undefined) return { coverage: { state: 'unavailable', why: 'no-records' }, failures: [] }
  const gaps = read.records.filter((r): r is SyncGapRecord => r.type === 'gap').map(r => ({ from: Date.parse(r.from), to: Date.parse(r.at), lost: r.lost, cause: r.cause }))
  const ends = mine.filter((r): r is SyncEndRecord => r.type === 'end'), ended = new Set(ends.map(r => r.id))
  const unmeasured = ends.filter(r => r.unmeasured).length
  const start = Math.max(since, firstAt)
  const coverage: SyncCoverage = { state: firstAt > since || gaps.length || read.unreadable || unmeasured ? 'partial' : 'complete', start,
    ...(firstAt > since ? { noRecordBefore: firstAt } : {}), gaps, unreadable: read.unreadable, unmeasured }
  const begins = mine.filter(r => r.type === 'begin')
  const pairs = new Set(ends.flatMap(r => r.pairs?.map(p => p.id) ?? []))
  const unlisted = ends.reduce((n, r) => n + Math.max(0, (r.pairCount ?? 0) - (r.pairs?.length ?? 0)), 0)
  const counts: SyncCounts = {
    sends: ends.filter(r => r.sent).length, documentsSent: ends.reduce((n, r) => n + (r.sent?.count ?? 0), 0),
    receives: ends.filter(r => r.received && r.received.count > 0).length, documentsReceived: ends.reduce((n, r) => n + (r.received?.count ?? 0), 0),
    conflicts: pairs.size + unlisted,
    failures: ends.filter(r => r.outcome === 'failed').length,
    alreadySent: ends.filter(r => r.alreadySent).length,
    noChange: ends.filter(r => r.outcome === 'ok' && !r.sent && !r.received?.count && !r.pairs?.length && !r.alreadySent).length,
    unfinished: begins.filter(r => !ended.has(r.id)).length,
    started: begins.length,
  }
  const failures = ends.filter(r => r.outcome === 'failed').slice(-50)
    .map(r => ({ at: Date.parse(r.at), op: r.op, trigger: r.trigger, reason: r.reason ?? 'unknown' as const, sent: Boolean(r.sent) }))
  const newest = mine.at(-1)
  return { coverage, counts, failures, ...(newest ? { machine: { ...(newest.machine ? { id: newest.machine } : {}), computer: newest.computer } } : {}) }
}
