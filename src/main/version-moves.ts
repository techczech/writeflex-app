/** Unfinished move state table (identity alone decides; reads never write):
 * Destination identity found                 -> happened, versions at destination.
 * Source identity only                      -> not happened, versions at source.
 * Neither recorded identity found           -> held back, visible at neither path; map to any name.
 * Both names, hard links (not case-only)     -> destination wins.
 * Both names resolve to one inode, case-only -> full on-disk spelling decides, including parents.
 * Hold record                               -> assigned IDs stay held back.
 * Explicit map                              -> assigned IDs attach; pending inference is cancelled.
 * Undo map                                  -> recovered IDs return to held back.
 * Copy identity is content, not inode: identical empty/template files can match.
 * Copy moves use the recorded destination hash instead of destination inode identity.
 * Device changes on remount and inode reuse remain identity limitations; intents do not expire.
 * Claim and pre-save settlement freeze resolved states before atomic saves replace identities.
 * Every in-process move holds the Collection write turn; pinned blocks stay synchronous, so
 * settlement cannot race another move in flight. Re-entrant copy saves see the destination hash.
 *
 * WAITING FOR ONEDRIVE. The history of a synced Collection (records, journal) may be online-only, and a
 * read then waits for its download. Nothing here makes the main thread wait for that:
 *  - a view asks `arrivedVersions` (what has been read so far; the rest follows, replica-history.ts);
 *  - whatever must know the whole history awaits `versionHistoryRead` first, or runs inside
 *    `withMoveReady` (a move). The synchronous steps below then use what was read, wait for nothing, and
 *    REFUSE (`VersionHistoryNotRead`, nothing written) when part of it is still unread;
 *  - a move waits OUTSIDE the Collection's write turn, and looks again inside it, last in the very tick of its
 *    first change (`beforeFirstChange`, asked by every step that changes something): what came before that is
 *    read outside the turn too, and the turn is asked for again. From its first change on it keeps one view of
 *    the history;
 *  - a save needs the journal alone, and waits only briefly for that (`settleBeforeSave`).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { parseVersionLine, type Version } from '../engine'
import { appendStoreLineSync } from './checked-store-append'
import { bringBytesHere, bytesAreHere, deliver, fileStamp, inLane, wasNotDelivered } from './bytes-here'
import { MAX_GUARDED_DOCUMENT_BYTES } from './guarded-document-read'
import { withinGrace } from './replica-save-cycles'
import { replicaHistoryFor, versionOfReplica, type ReplicaRecord } from './replica-versions'
import { assertCollectionWritable } from './collection-write-gate'
import { isListedPath, realLocation } from './document-path'
import { historyPath, ordinary, fileHash, moveEvidence, relativeHistoryPath } from './version-move-evidence'
import { finishState, projectVersionRows, type Assignment, type Evidence, type MoveRecord, type Finish, type JournalRecord } from '../engine/version-move-projection'
export { historyPath, relativeHistoryPath } from './version-move-evidence'

const JOURNAL = '.writeflex/versions.jsonl'
/** A copy of the version journal made by sync (`versions-Example-Mac.jsonl`, `versions (1).jsonl`):
 *  `.writeflex` is the app's own folder, so a `versions…jsonl` there can only be this journal's copy. */
const JOURNAL_COPY = /^versions[- ].+\.jsonl$/

/** The rows of a journal file as last read, with the form of the file they were read from. */
const journalsRead = new Map<string, { stamp: string; rows: JournalRecord[] }>()
const JOURNAL_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

/** What a Collection's moves are settled by, read one file at a time (bytes-here.ts). */
const movesLane = (root: string): string => `moves:${root}`

/** Read one journal file asynchronously, so that `journalRows` finds its rows. Never rejects. */
const readJournalAhead = (root: string, path: string): Promise<void> => inLane(movesLane(root), 1, () => deliver(path, async (handle) => {
  const info = await handle.stat({ bigint: true })
  if (info.isFile()) journalsRead.set(path, { stamp: fileStamp(info), rows: parseJournal(await handle.readFile('utf8')) })
}))

/** Rows of one journal file; [] when absent, a link or not a file. Read again only when the file changed; refused
 *  when it was asked for and did not come, because reading it here would hold the app while it is asked for again. */
function journalRows(path: string): readonly JournalRecord[] {
  let fd: number
  try { fd = openSync(path, JOURNAL_FLAGS) } catch (error) {
    if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
    throw error
  }
  try {
    const info = fstatSync(fd, { bigint: true })
    if (!info.isFile()) return []
    const known = journalsRead.get(path)
    if (known?.stamp === fileStamp(info)) return known.rows
    if (wasNotDelivered(path)) throw new VersionHistoryNotRead()
    const rows = parseJournal(readFileSync(fd, 'utf8'))
    journalsRead.set(path, { stamp: fileStamp(info), rows })
    return rows
  } finally { closeSync(fd) }
}

/** Lines are validated one by one. */
function parseJournal(text: string): JournalRecord[] {
  const rows: JournalRecord[] = []
  const lines = text.split('\n')
  // Parse a complete final record even without a newline; malformed tails have no authority.
  for (const line of lines) {
    const version = parseVersionLine(line)
    if (version) { rows.push(version); continue }
    try {
      const row = JSON.parse(line)
      if (row?.kind === 'version-paths' && typeof row.id === 'string' && Array.isArray(row.assignments) && row.assignments.every((a: Assignment) => typeof a.id === 'string' && historyPath(a.from) && historyPath(a.to))) {
        if (['reattachedIds', 'heldBackIds'].some(key => row[key] !== undefined && (!Array.isArray(row[key]) || !row[key].every((id: unknown) => typeof id === 'string')))) continue
        if (row.destinationIds !== undefined && (!Array.isArray(row.destinationIds) || !row.destinationIds.every((id: unknown) => typeof id === 'string'))) continue
        if (row.evidence) {
          historyPath(row.evidence.from); historyPath(row.evidence.to)
          if (row.evidence.beforeHash !== undefined && !/^[a-f0-9]{64}$/.test(row.evidence.beforeHash)) continue
          if (!Number.isFinite(row.evidence.dev) || !Number.isFinite(row.evidence.ino) || (row.evidence.hash !== undefined && !/^[a-f0-9]{64}$/.test(row.evidence.hash))) continue
        }
        rows.push(row)
      } else if (row?.kind === 'version-paths-finish' && typeof row.id === 'string' && ['done', 'cancelled'].includes(row.state)) rows.push(row)
    } catch { /* Unknown or malformed records have no authority. */ }
  }
  return rows
}

/**
 * The version journal and every copy of it that sync made (contract rule 7: a conflict copy of a store
 * is read and merged, never discarded, and the copies are never rewritten). The journal's own rows come
 * first and stay authoritative for every version id they name: rows are appended with the version's
 * original `ts` (a rename keeps it), so file order is not chronology, and a copy's row must never
 * replace the name, author or note this Mac shows. From each copy, in order:
 *  - a row identical to one already read adds nothing (the history both Macs shared);
 *  - rows for a version this journal does not have, and move records, are added (made on the other Mac);
 *    the first copy that has such a version is its authority, as the journal is for its own;
 *  - a different row for a version this journal does have (a rename or note made on the other Mac, or an
 *    older state of it) is kept beside it as its own entry, `<id>_c<first 8 hex of the SHA-256 of the
 *    row>` (the same on every read), so both sides' metadata is visible. Once this Mac has written a row
 *    under that derived id itself (renamed it), the journal's row stands for it too.
 */
function mergedJournal(root: string): JournalRecord[] {
  const { own: path, copies } = journalFiles(root)
  const rows = path ? [...journalRows(path)] : []
  if (!copies.length) return rows
  const own = new Set(rows.filter(row => !('kind' in row)).map(row => (row as Version).id))
  const seen = new Set(rows.map(row => JSON.stringify(row)))
  for (const copy of copies) {
    // A version first met in this copy: this copy's rows for it are its history (in this copy's order).
    const introduced = new Set<string>()
    for (const row of journalRows(copy)) {
      const key = JSON.stringify(row)
      if (seen.has(key)) continue
      seen.add(key)
      if ('kind' in row) { rows.push(row); continue }
      if (!own.has(row.id)) { introduced.add(row.id); rows.push(row); continue }
      const derived = `${row.id}_c${createHash('sha256').update(key).digest('hex').slice(0, 8)}`
      if (own.has(derived)) continue
      const exposed = { ...row, id: derived }
      const exposedKey = JSON.stringify(exposed)
      if (seen.has(exposedKey)) continue
      seen.add(exposedKey)
      rows.push(exposed)
    }
    for (const id of introduced) own.add(id)
  }
  return rows
}

/** The journal, for whatever acts on it: refused while a file an unfinished copy is recognised by has not come. */
function journal(root: string): JournalRecord[] {
  const rows = mergedJournal(root)
  if (unfinishedCopies(root, rows).some(wasNotDelivered)) throw new VersionHistoryNotRead()
  return rows
}

/** The files that unfinished copies are recognised by: their bytes decide whether the copy was made. */
function unfinishedCopies(root: string, rows: JournalRecord[]): string[] {
  const finished = finishState(rows)
  return rows.flatMap(row => {
    if (!('kind' in row) || row.kind !== 'version-paths' || !row.evidence?.hash || finished.has(row.id)) return []
    try { return [ordinary(root, row.evidence.to)] } catch { return [] }
  })
}

/** Where this Collection's journal and sync's copies of it stand, in the order they are read. */
function journalFiles(root: string): { own: string | null; copies: string[] } {
  let own: string | null = null
  try { own = ordinary(root, JOURNAL) } catch (error) {
    if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
  try {
    const names = readdirSync(ordinary(root, '.writeflex')).filter(name => JOURNAL_COPY.test(name)).sort()
    return { own, copies: names.flatMap(name => { try { return [ordinary(root, `.writeflex/${name}`)] } catch { return [] } }) }
  } catch { return { own, copies: [] } }
}

/**
 * What settling this Collection's moves reads: its journal, and any file an unfinished copy is recognised by.
 * Undefined when all of it is here already, so a caller awaits only when there is something to wait for.
 */
export function versionMovesHere(root: string): Promise<void> | undefined {
  let files: string[]
  try { const { own, copies } = journalFiles(root); files = own ? [own, ...copies] : copies } catch { return undefined }
  const unread = files.filter(path => {
    try { return journalsRead.get(path)?.stamp !== fileStamp(lstatSync(path, { bigint: true })) } catch { return false }
  })
  return unread.length ? Promise.all(unread.map(path => readJournalAhead(root, path))).then(() => copiedFilesHere(root)) : copiedFilesHere(root)
}

function copiedFilesHere(root: string): Promise<void> | undefined {
  try { return bringBytesHere(movesLane(root), unfinishedCopies(root, mergedJournal(root))) } catch { return undefined }
}

/** Listed files include dot-named documents; the bin is a recovery source only. */
export function isHistoryMapPath(path: string, source = false): boolean {
  return isListedPath(path, 'file') || (source && path.startsWith('.folio-bin/') && isListedPath(path.slice('.folio-bin/'.length), 'file'))
}

/** Replica versions (replica-versions.ts) come first: they are immutable per-version files that every
 *  replica writes for itself, and a move recorded later in the journal assigns them by id like any other. */
function project(root: string, records: readonly ReplicaRecord[]) { return projectVersionRows([...records.map(versionOfReplica), ...journal(root)], e => moveEvidence(root, e)) }

/** Part of this Collection's version history has not been read, so nothing that depends on all of it was done. */
export class VersionHistoryNotRead extends Error {
  override readonly name = 'VersionHistoryNotRead'
  /** Without numbers: the version journal, or a file its moves are settled by. */
  constructor(unread = 0, total = 0) {
    super(`${unread
      ? `WriteFlex has read ${total - unread} of the ${total} entries in this Collection’s version history; the rest are still being downloaded or could not be read.`
      : 'The record of this Collection’s versions is still being downloaded or could not be read.'} Nothing was changed. Try again when it has arrived.`)
  }
}

/** How long a move, restore or attachment waits for the history before it is refused. */
const HISTORY_WAIT_MS = 30_000
/** The same inside the Collection's write turn, where saves wait behind it, and for the one file being moved. */
export const HISTORY_WAIT_IN_TURN_MS = 5_000

/** An operation that runs on the whole history of a Collection, read before it began. */
type Operation = {
  /** It has made its first change (or is over): from then on its view of the history stands. */
  changed: boolean
  /** Why it may not make its first change; every later step of the attempt is then refused too. */
  refused: VersionHistoryNotRead | null
  /** Throws when something it needs has not been read. */
  look: () => void
}

/** By Collection, the operation now running (its async context: `historyHeld`). */
const readFor = new AsyncLocalStorage<ReadonlyMap<string, Operation>>()

function lookAgain(operation: Operation): void {
  if (operation.refused) throw operation.refused
  try { operation.look() } catch (error) {
    if (error instanceof VersionHistoryNotRead) operation.refused = error
    throw error
  }
}

/**
 * Asked in the tick of every write, move or removal a move can begin with, nothing awaited between the two. For the
 * first of an operation it looks once more whether any of the history is unread: then it throws, nothing has been
 * changed, and `betweenTurns` makes the attempt again. Outside such an operation, and after its first change, nothing.
 * Answers what to call when the change asked for failed and changed nothing (a link this disk cannot make): it then
 * does not count as the first, and the next one looks again. Does nothing when an earlier change was the first.
 */
export function beforeFirstChange(root: string): () => void {
  const operation = readFor.getStore()?.get(root)
  if (!operation || operation.changed) return () => {}
  lookAgain(operation)
  operation.changed = true
  return () => { operation.changed = false }
}

/**
 * The whole version history of `root` has been read, up to what stands there now; the journal too. Awaited
 * by everything that acts on all of a document's versions, before its synchronous step. Refused with
 * `VersionHistoryNotRead` when it has not been read within `waitMs` or part of it cannot be read.
 */
export async function versionHistoryRead(root: string, waitMs = HISTORY_WAIT_MS): Promise<void> {
  const until = Date.now() + waitMs
  const history = replicaHistoryFor(root)
  const refuse = (): never => { const { unread, total } = history.arrived(); throw new VersionHistoryNotRead(unread, total) }
  if (!await withinGrace(versionMovesHere(root) ?? Promise.resolve(), waitMs)) refuse()
  journal(root) // refuses when it did not come
  for (let before = Infinity; ;) {
    const { unread } = history.arrived({ present: false })
    if (!unread) return
    // A whole reading that left as many unread as before met files that cannot be read now.
    if (unread >= before) refuse()
    before = unread
    if (!await withinGrace(history.load(), until - Date.now())) refuse()
  }
}

/**
 * `work` on the history as it was read for its operation, by default one that has made its first change already: a
 * record sync delivers meanwhile counts as arriving after it, so it neither refuses a step nor stops a roll-back half way.
 */
export const historyHeld = <T>(root: string, work: () => Promise<T>, operation: Operation = { changed: true, refused: null, look() {} }): Promise<T> =>
  readFor.run(new Map([...(readFor.getStore() ?? []), [root, operation]]), work)

/** Every version, for a synchronous step that must know all of them: refuses when part is unread. */
function projectMovedVersions(root: string) {
  const { records, unread, total } = replicaHistoryFor(root).arrived()
  if (unread && !readFor.getStore()?.has(root)) throw new VersionHistoryNotRead(unread, total)
  return project(root, records)
}

export function readHeldBackVersions(root: string): Version[] { return projectMovedVersions(root).heldBack }

export function readMovedVersions(root: string): Version[] { return projectMovedVersions(root).visible }

/** How long a view waits for records, so that a Collection on this disk is listed whole the first time. */
const VIEW_WAIT_MS = 100

/**
 * For a view that is shown again when more arrives (replica-history.ts `onArrived`): the versions read so
 * far. Each is exact (its own record and the journal decide its name and path); others may be missing yet.
 */
export async function arrivedVersions(root: string, waitMs = VIEW_WAIT_MS): Promise<Version[]> {
  const history = replicaHistoryFor(root)
  await Promise.all([versionMovesHere(root), withinGrace(history.load(), waitMs)])
  return project(root, history.arrived().records).visible
}

/** For a reader with nothing to show until it has them: every version that can be read, however long that takes. */
export async function allVersions(root: string): Promise<Version[]> {
  const history = replicaHistoryFor(root)
  await Promise.all([versionMovesHere(root), history.load()])
  return project(root, history.arrived().records).visible
}

/** Whether nothing of the history is outstanding, without waiting for what is: that is asked for, and `onArrived` tells. */
export async function versionHistoryIsRead(root: string): Promise<boolean> {
  return versionHistoryRead(root, VIEW_WAIT_MS).then(() => true, () => false)
}

/** Collection-wide notice: held-back versions are never offered as restorable file versions. */
export function waitingVersionHistory(root: string): Array<{ from: string; count: number }> {
  const counts = new Map<string, number>()
  for (const version of projectMovedVersions(root).heldBack) counts.set(version.path, (counts.get(version.path) ?? 0) + 1)
  return [...counts].map(([from, count]) => ({ from, count }))
}

function append(root: string, record: MoveRecord | Finish): void {
  assertCollectionWritable(root)
  // Non-recursive creation refuses a linked parent before the checked append.
  try { mkdirSync(join(realpathSync(root), '.writeflex')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  appendStoreLineSync(root, JOURNAL, `${JSON.stringify('assignments' in record ? { ts: Date.now(), ...record } : record)}\n`)
}

/** Called before a known move, including a folder move. No versions means no journal write. */
export function prepareVersionMove(root: string, from: string, to: string, copy = false): { id: string | null; finish(): void; cancel(): void } {
  beforeFirstChange(root)
  settleVersionMoves(root)
  historyPath(from); historyPath(to)
  if (!readMovedVersions(root).length) return { id: null, finish() {}, cancel() {} }
  if (posix.dirname(to) !== '.') ordinary(root, posix.dirname(to))
  // Preserve the requested leaf for a genuine case-only rename, but resolve every parent.
  from = relativeHistoryPath(root, realpathSync.native(ordinary(root, from)))
  const parent = realLocation(dirname(join(root, to)))
  if (parent) to = relativeHistoryPath(root, join(parent, posix.basename(to)))
  if (from === to) return { id: null, finish() {}, cancel() {} }
  const versions = readMovedVersions(root)
  const records = journal(root)
  const states = finishState(records)
  const prior = records.slice().reverse().find((r): r is MoveRecord => 'kind' in r && r.kind === 'version-paths' && !!r.evidence && states.get(r.id) !== 'cancelled' && ((r.evidence.from === to && r.evidence.to === from) || (r.evidence.from === from && r.evidence.to === to)))
  const excluded = new Set(prior?.evidence?.from === to ? prior.destinationIds ?? [] : [])
  const assignments = versions.filter(v => !excluded.has(v.id) && (v.path === from || v.path.startsWith(`${from}/`))).map(v => ({ id: v.id, from: v.path, to: `${to}${v.path.slice(from.length)}` }))
  const destinationIds = versions.filter(v => v.path === to || v.path.startsWith(`${to}/`)).map(v => v.id)
  if (!assignments.length) return { id: null, finish() {}, cancel() {} }
  const source = ordinary(root, from)
  const info = lstatSync(source)
  const id = randomUUID()
  const evidence: Evidence = { from, to, dev: info.dev, ino: info.ino, ...(info.isFile() ? { beforeHash: fileHash(source) } : {}), ...(copy && info.isFile() ? { hash: fileHash((() => { try { return ordinary(root, to) } catch { return source } })()) } : {}) }
  if (copy && info.isFile() && !evidence.hash) throw new Error('This file is too large to identify a history copy safely.')
  append(root, { kind: 'version-paths', id, assignments, destinationIds, evidence })
  // A journal made just now came from nowhere else: read at once, so that a later look does not take it for new history.
  if (!records.length) mergedJournal(root)
  return {
    id,
    finish() {
      // The synced intent already carries history. A failed completion append must not turn a
      // successful file move into an unrecorded failure in its caller's rollback stack.
      finishVersionMove(root, id)
    },
    cancel() { append(root, { kind: 'version-paths-finish', id, state: 'cancelled' }) },
  }
}

/** Match Bridle's rename activity to the explicit move records made during those turns.
 * Some Bridle builds describe a rename as a deleted/created pair rather than a moved item. */
export function versionMovesForRestore(root: string, turns: ReadonlyArray<{ startedAt: number; endedAt?: number; items: ReadonlyArray<{ kind: string; capability: string; path?: string; toPath?: string }> }>): Array<{ from: string; to: string }> {
  const rows = journal(root)
  const result: Array<{ from: string; to: string }> = []
  for (const turn of turns) {
    const renamePaths = new Set(turn.items.filter(item => item.capability === 'housekeeping.rename_file').flatMap(item => [item.path, item.toPath].filter((path): path is string => !!path)))
    for (const row of rows.slice().reverse()) {
      if ('kind' in row && row.kind === 'version-paths' && row.evidence && row.ts !== undefined && row.ts >= turn.startedAt && row.ts <= (turn.endedAt ?? Infinity)
        && renamePaths.has(row.evidence.from) && renamePaths.has(row.evidence.to)) result.push({ from: row.evidence.to, to: row.evidence.from })
    }
  }
  return result
}

/** Bridle restores snapshots rather than calling Workspace.renameFile. Carry the exact
 * reversed move map in durable intents before that restore, including chains across turns. */
export function prepareVersionRestore(root: string, moves: ReadonlyArray<{ from: string; to: string }>): { settle(): void } {
  if (!moves.length) return { settle() {} }
  const rows = journal(root)
  const states = finishState(rows)
  const groups = new Map<string, { from: string; to: string; evidenceTo: string; hash?: string; assignments: Assignment[] }>()
  for (const version of readMovedVersions(root)) {
    let to = version.path
    let evidenceTo = version.path
    let originalHash: string | undefined
    for (const move of moves) {
      if (evidenceTo === move.from || evidenceTo.startsWith(`${move.from}/`)) {
        const forward = rows.slice().reverse().find((r): r is MoveRecord => 'kind' in r && r.kind === 'version-paths' && r.evidence?.from === move.to && r.evidence.to === move.from && states.get(r.id) !== 'cancelled')
        evidenceTo = `${move.to}${evidenceTo.slice(move.from.length)}`
        originalHash = forward?.evidence?.beforeHash
      }
      if (to !== move.from && !to.startsWith(`${move.from}/`)) continue
      const forward = rows.slice().reverse().find((r): r is MoveRecord => 'kind' in r && r.kind === 'version-paths' && r.evidence?.from === move.to && r.evidence.to === move.from && states.get(r.id) !== 'cancelled')
      if (forward?.destinationIds?.includes(version.id)) continue
      to = `${move.to}${to.slice(move.from.length)}`
    }
    if (to === version.path) continue
    const key = `${version.path}\0${to}`
    const group = groups.get(key) ?? { from: version.path, to, evidenceTo, hash: originalHash, assignments: [] }
    group.assignments.push({ id: version.id, from: version.path, to })
    groups.set(key, group)
  }
  const intents: MoveRecord[] = []
  try {
    for (const group of groups.values()) {
      const source = ordinary(root, group.from)
      const info = lstatSync(source)
      const record: MoveRecord = { kind: 'version-paths', id: randomUUID(), assignments: group.assignments,
        evidence: { from: group.from, to: group.evidenceTo, dev: info.dev, ino: info.ino, ...(group.hash ? { hash: group.hash } : {}) } }
      append(root, record)
      intents.push(record)
    }
  } catch (error) {
    for (const intent of intents) append(root, { kind: 'version-paths-finish', id: intent.id, state: 'cancelled' })
    throw error
  }
  return { settle() {
    for (const intent of intents) {
      const state = moveEvidence(root, intent.evidence!)
      if (state !== 'held-back') append(root, { kind: 'version-paths-finish', id: intent.id, state: state === 'happened' ? 'done' : 'cancelled' })
    }
  } }
}

/** Complete a move by its opaque id; no pinned filesystem path escapes a synchronous block. */
export function finishVersionMove(root: string, id: string | null): void {
  if (id === null) return
  try { append(root, { kind: 'version-paths-finish', id, state: 'done' }) } catch (error) {
    console.error('WriteFlex could not finish a version-history move; the next settle will retry.', { root, id, error })
  }
}

/** Freeze recovered moves. Cancellation is allowed only at fresh owner claim or before
 * a save in the Collection write turn; heartbeat checks may observe a move in flight. A claim that settles
 * after the Collection is already in use (its journal had to be downloaded) cancels only moves begun before it. */
export function settleVersionMoves(root: string, cancelBeforeMove: boolean | { begunBefore: number } = false): void {
  const rows = journal(root)
  const finished = finishState(rows)
  for (const row of rows) {
    if ('kind' in row && row.kind === 'version-paths' && row.evidence && !finished.has(row.id)) {
      const evidence = moveEvidence(root, row.evidence)
      const mayCancel = typeof cancelBeforeMove === 'object' ? (row.ts ?? 0) <= cancelBeforeMove.begunBefore : cancelBeforeMove
      if (evidence === 'happened' || (mayCancel && evidence === 'not-happened')) {
        append(root, { kind: 'version-paths-finish', id: row.id, state: evidence === 'happened' ? 'done' : 'cancelled' })
      }
    }
  }
}

/** How long a save waits for a journal that is still being downloaded. */
const SAVE_WAIT_MS = 250

/**
 * `settleVersionMoves` before the bytes of a document are replaced. A journal OneDrive does not deliver never
 * holds up saving: the save goes on without settling. If a crash cut a move of that document short, the file the
 * move is recognised by is then gone, so its earlier versions are held back until the writer attaches them.
 */
export async function settleBeforeSave(root: string, cancelBeforeMove = false): Promise<void> {
  const reading = versionMovesHere(root)
  try {
    if (!reading || await withinGrace(reading, SAVE_WAIT_MS)) return settleVersionMoves(root, cancelBeforeMove)
  } catch (error) { if (!(error instanceof VersionHistoryNotRead)) throw error }
  console.warn('WriteFlex saved before the version-history journal had been downloaded; a later save settles its moves.', { root })
}

/** How often a move asks for the write turn: again each time more history came while it waited for it. */
const TURNS_ASKED = 5

/** Thrown inside the write turn, before anything is changed: something a move needs has not been read. */
class HistoryCameMeanwhile extends VersionHistoryNotRead {}

/** The files a move needed when it was last read for, in the form they then had. */
type FilesRead = ReadonlyMap<string, string>
const formNow = (path: string): string => { try { return fileStamp(lstatSync(path, { bigint: true })) } catch { return '' } }

/** Read all that moving `files` needs: the history, and the bytes of each that has versions. Not in the write turn. */
async function readForMove(root: string, files: readonly string[], waitMs: number): Promise<FilesRead> {
  await versionHistoryRead(root, waitMs)
  return historyHeld(root, async () => {
    for (const file of files) await movedFileHere(root, file)
    return new Map(filesNeeded(root, files).map((path) => [path, formNow(path)]))
  })
}

/** The files whose bytes a move of `files` reads: those with versions, and the copies unfinished moves left. */
function filesNeeded(root: string, files: readonly string[]): string[] {
  const moved = files.flatMap((file) => { const path = movedFileToRead(root, file); return path ? [path] : [] })
  return [...unfinishedCopies(root, mergedJournal(root)), ...moved]
}

/** Whether the journal at `path` can be read without waiting: read already, or the same file on this disk with rows
 *  added since (by a move or a save whose turn came first). */
function journalIsHere(path: string): boolean {
  let info
  try { info = lstatSync(path, { bigint: true }) } catch { return true }
  if (!info.isFile() || info.size === 0n) return true
  const known = journalsRead.get(path)?.stamp
  return known === fileStamp(info) || (info.blocks !== 0n && !!known?.startsWith(`${info.dev}:${info.ino}:`) && !wasNotDelivered(path))
}

/** Refuses when a move would act on part of the history or wait for a download. Looks at names and file states only. */
function assertNothingCame(root: string, files: readonly string[], read: FilesRead): void {
  const { unread, total } = replicaHistoryFor(root).arrived({ present: false })
  if (unread) throw new HistoryCameMeanwhile(unread, total)
  const { own, copies } = journalFiles(root)
  if (![...(own ? [own] : []), ...copies].every(journalIsHere)) throw new HistoryCameMeanwhile()
  if (filesNeeded(root, files).some((path) => !bytesAreHere(path) && read.get(path) !== formNow(path))) throw new HistoryCameMeanwhile()
}

/** `step`, all that an operation changes and the checks and reads before it, on one view of the whole history. */
export type OnWholeHistory = <R>(step: () => Promise<R>) => Promise<R>

type BetweenTurns = {
  /** Files whose bytes the move reads. */
  files?: readonly string[]
  /** Read before the first attempt too (left out by an operation that learns only in its turn whether it moves anything). */
  first?: boolean
  /** Before each attempt after the first, outside the turn: what was worked out for the last one is worked out anew. */
  again?: () => Promise<void>
}

/**
 * `attempt` asks for the write turn and, inside it, runs in `whole`: whether anything of the history is unread is
 * looked at as `whole` begins and once more at the first change made in it (`beforeFirstChange`). If something is,
 * the attempt changes nothing, whatever it answers or throws; what came is read outside the turn, and the attempt is
 * made again. `TURNS_ASKED` turns at most, and as long as a move may wait for history; then refused, nothing changed.
 */
export async function betweenTurns<T>(root: string, attempt: (whole: OnWholeHistory) => Promise<T>, { files = [], first = true, again }: BetweenTurns = {}): Promise<T> {
  // Part of an operation that holds the history already: that one waits, looks and is made again.
  if (readFor.getStore()?.has(root)) return attempt((step) => step())
  // Only waiting for the history counts: reading a large Collection to plan the links is the operation's own time.
  let left = HISTORY_WAIT_MS
  const readOutside = async (): Promise<FilesRead> => {
    const began = Date.now()
    try { return await readForMove(root, files, left) } finally { left = Math.max(0, left - (Date.now() - began)) }
  }
  let read: FilesRead = first ? await readOutside() : new Map()
  for (let asked = 1; ; asked += 1) {
    const operation: Operation = { changed: false, refused: null, look: () => assertNothingCame(root, files, read) }
    try {
      const answer = await attempt(async (step) => { lookAgain(operation); return historyHeld(root, step, operation) })
      if (!operation.refused) return answer
    } catch (error) {
      if (!operation.refused) throw error
    } finally { operation.changed = true } // Over: nothing it left running is refused for it.
    if (asked === TURNS_ASKED || left === 0) throw operation.refused
    read = await readOutside()
    await again?.()
  }
}

/**
 * Move `files` (and whatever else `work` moves): `turn` is the Collection's write turn, and `work`, run inside it, the
 * checks of what is moved and of the place it goes to, and the move. All waiting for history is done before the turn.
 * `work` may run more than once, and changes nothing but in its last run. `again`: as for `betweenTurns`.
 */
export const withMoveReady = <T>(root: string, files: readonly string[], turn: (run: () => Promise<T>) => Promise<T>, work: () => Promise<T>, again?: () => Promise<void>): Promise<T> =>
  betweenTurns(root, (whole) => turn(() => whole(work)), { files, again })

/**
 * Carry the versions of `from` with `move`, which starts in the same tick. Its caller waited (`withMoveReady`). A `move`
 * whose first way failed and moved nothing calls `lookAgain` in the tick of its second: a version that came meanwhile is
 * not in the intent, so that throws, the intent is cancelled and the attempt is made again.
 */
export async function withVersionMove<T>(root: string, from: string, to: string, move: (lookAgain: () => void) => Promise<T>): Promise<T> {
  const changedNothing = beforeFirstChange(root)
  const lookAgain = (): void => { changedNothing(); beforeFirstChange(root) }
  let intent: ReturnType<typeof prepareVersionMove>
  try { intent = prepareVersionMove(root, from, to) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ELOOP') throw error
    console.warn('The file rename will proceed, but its history cannot move through a linked path.', error)
    return move(lookAgain)
  }
  let result: T
  try { result = await move(lookAgain) } catch (error) { intent.cancel(); throw error }
  intent.finish()
  return result
}

/** The file at `from` when its bytes will be read to identify it (`beforeHash`): it has versions to carry. */
function movedFileToRead(root: string, from: string): string | null {
  let path: string
  try { path = ordinary(root, from); if (bytesAreHere(path) || lstatSync(path).size > MAX_GUARDED_DOCUMENT_BYTES) return null } catch { return null }
  const own = from.toLowerCase()
  return readMovedVersions(root).some(version => version.path.toLowerCase() === own) ? path : null
}

async function movedFileHere(root: string, from: string): Promise<void> {
  const path = movedFileToRead(root, from)
  if (path && (!await withinGrace(bringBytesHere(movesLane(root), [path]) ?? Promise.resolve(), HISTORY_WAIT_IN_TURN_MS) || wasNotDelivered(path))) {
    throw new Error(`${from} is still being downloaded, so it was not moved. Try again when it has arrived.`)
  }
}

export type HistoryFollowResult = { undo: string | null; attached: number; refused: Array<{ line: number; from: string; to: string; reason: string }> }

/** Read-only parser and validation shared by approval previews and map imports. */
export function previewVersionMap(root: string, text: string, heldBackOnly = false): { assignments: Assignment[]; accepted: Array<{ line: number; from: string; to: string }>; refused: HistoryFollowResult['refused'] } {
  const { visible, heldBack } = projectMovedVersions(root)
  const assignments: Assignment[] = []
  const used = new Set<string>()
  const result: ReturnType<typeof previewVersionMap> = { assignments, accepted: [], refused: [] }
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim() || (index === 0 && line === 'old_path\tnew_path')) return
    const [from = '', to = '', ...extra] = line.split('\t')
    try {
      historyPath(from); historyPath(to)
      if (extra.length) throw new Error('Give two paths separated by one tab.')
      if (!isHistoryMapPath(from, true) || !isHistoryMapPath(to)) throw new Error('A map may only name visible documents.')
      const pending = heldBack.filter(v => v.path === from)
      if (from === to && !pending.length) throw new Error('The old path has no history waiting to be reattached.')
      let sourceExists = false
      try {
        lstatSync(join(root, from))
        sourceExists = true
        if (!pending.length) throw new Error('The old path still exists; history can only follow an outside move.')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const target = ordinary(root, to)
      if (!lstatSync(target).isFile()) throw new Error('The new path is not a file.')
      // A live replacement keeps its own visible versions; only the held-back history moves.
      const found = heldBackOnly || sourceExists ? pending : [...visible.filter(v => v.path === from), ...pending]
      if (!found.length) throw new Error('The old path has no versions.')
      if (found.some(v => used.has(v.id))) throw new Error('The old path is listed more than once.')
      for (const v of found) { used.add(v.id); assignments.push({ id: v.id, from, to }) }
      result.accepted.push({ line: index + 1, from, to })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const reason = code === 'ENOENT' ? 'A map path does not exist; check the old and new workspace-relative paths.'
        : code === 'ELOOP' ? 'History cannot use a linked path.'
        : code === 'EACCES' || code === 'EPERM' ? 'A map path cannot be read; check its permissions.'
        : code ? 'A map path could not be checked; check the old and new workspace-relative paths.'
        : error instanceof Error ? error.message : 'The history map row could not be checked.'
      result.refused.push({ line: index + 1, from, to, reason })
    }
  })
  return result
}

/** The same dry-run parser determines the exact rows committed in one journal record. */
export function followVersionMap(root: string, text: string, approvedPlan?: string, heldBackOnly = false): HistoryFollowResult {
  const plan = previewVersionMap(root, text, heldBackOnly)
  if (approvedPlan !== undefined && JSON.stringify(plan) !== approvedPlan) throw new Error('History map validation changed since approval; preview again. Nothing was written.')
  const result: HistoryFollowResult = { undo: null, attached: plan.accepted.length, refused: plan.refused }
  if (plan.assignments.length) {
    settleVersionMoves(root)
    const heldBack = projectMovedVersions(root).heldBack
    const heldIds = new Set(heldBack.map(v => v.id))
    const reattachedIds = plan.assignments.filter(a => heldIds.has(a.id)).map(a => a.id)
    const taken = new Set(reattachedIds)
    const rows = journal(root)
    const finished = finishState(rows)
    // Retire the superseded inference before the map, in this same Collection write turn.
    for (const row of rows) {
      if ('kind' in row && row.kind === 'version-paths' && row.evidence && !finished.has(row.id) && row.assignments.some(a => taken.has(a.id))) {
        // Cancelling a folder intent must not expose descendants omitted from this map.
        // Freeze its held-back assignments first, so cancellation cannot release them on replay.
        const ids = new Set(row.assignments.map(a => a.id))
        const held = heldBack.filter(v => ids.has(v.id))
        append(root, { kind: 'version-paths', id: randomUUID(),
          assignments: held.map(v => ({ id: v.id, from: v.path, to: v.path })), heldBackIds: held.map(v => v.id) })
        append(root, { kind: 'version-paths-finish', id: row.id, state: 'cancelled' })
      }
    }
    result.undo = randomUUID()
    append(root, { kind: 'version-paths', id: result.undo, assignments: plan.assignments, reattachedIds })
  }
  return result
}

/** Exact inverse of only the versions the import moved. Refuses if any has since moved. */
export function undoVersionMap(root: string, id: string): number {
  const rows = journal(root)
  const record = rows.find((r): r is MoveRecord => 'kind' in r && r.kind === 'version-paths' && r.id === id && !r.evidence && !r.undoes)
  if (!record || rows.some(r => 'kind' in r && r.kind === 'version-paths' && r.undoes === id)) throw new Error('No pending history attachment with that id.')
  const current = new Map(readMovedVersions(root).map(v => [v.id, v.path]))
  if (record.assignments.some(a => current.get(a.id) !== a.to)) throw new Error('History moved again; Undo refused without changing anything.')
  append(root, { kind: 'version-paths', id: randomUUID(), undoes: id, heldBackIds: record.reattachedIds, assignments: record.assignments.map(a => ({ id: a.id, from: a.to, to: a.from })) })
  return record.assignments.length
}

/** The latest explicit attachment still available to Undo for this file, including after reload. */
export function pendingHistoryAttachment(root: string, path: string): { id: string; files: number } | null {
  historyPath(path)
  const rows = journal(root)
  const undone = new Set(rows.flatMap(row => 'kind' in row && row.kind === 'version-paths' && row.undoes ? [row.undoes] : []))
  const current = new Map(readMovedVersions(root).map(version => [version.id, version.path]))
  for (const row of rows.slice().reverse()) {
    if (!('kind' in row) || row.kind !== 'version-paths' || row.evidence || row.undoes || undone.has(row.id)) continue
    if (row.assignments.some(a => a.to === path) && row.assignments.every(a => current.get(a.id) === a.to)) return { id: row.id, files: new Set(row.assignments.map(a => a.to)).size }
  }
  return null
}
