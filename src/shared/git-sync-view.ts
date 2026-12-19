import type { GitVaultSyncResult, GitSyncReasonCode, GitSyncReason, GitSyncHeldFile, GitSyncLargeCheck, SecretKind } from '../main/git-vault-sync-types'
import type { GitVaultDiscovery } from '../main/git-vault-discovery'
import type { BackupToolInfo, RemoteProtection, WriteFlexRoute } from './remote-protection'
import type { SyncEndRecord } from '../main/git-sync-events'
export const remoteNotFoundSentence = (place: string) =>
  'WriteFlex could not find ' + place + ', or no longer has access to it. Nothing can be sent or received until that is put right. Your writing is saved on this Mac.'
/** The tools WriteFlex carries for sync on macOS (ticket 13). */
export type BundledTool = 'Git' | 'Git LFS' | 'gitleaks'
/** The fault when one of them is missing or cannot run: no other Git is used, and nothing is installed for it. */
export function bundledToolSentence(tool: BundledTool): string {
  return "WriteFlex's own copy of " + (tool === 'gitleaks' ? 'gitleaks, the password and key safety check,' : tool) + ' is missing or cannot run: reinstall or update WriteFlex.'
}
export const macHttpsAuthSentence = 'WriteFlex sync cannot read a password stored only in the macOS Keychain, so sign in with gh auth login followed by gh auth setup-git, or use an SSH address.'
export const bundledScannerFailureSentence = "WriteFlex's own copy of gitleaks could not finish the password and key safety check. Reinstall or update WriteFlex."
export const stopSentences: Record<GitSyncReasonCode, string> = {
  'held-file-in-history': 'An unsent commit contains a large file. Nothing is being sent. Send that commit with Git, then try again.',
  'large-file-future-time': 'The recorded time for a large file is in the future. Nothing is being sent. Correct the file\'s date, or wait until then; sync then carries on.',
  'large-file-changed-elsewhere': 'A large file differs in the other copy. Update this folder with Git and Git LFS, then sync carries on by itself.',
  'repository-state': 'This folder is not ready to receive changes. Finish the other operation in your repository, then try again.',
  'repository-changed': 'This folder or its branch has moved or changed. Check where it is kept, then turn sync off and on again.',
  unsupported: 'This folder uses a file or repository arrangement that WriteFlex cannot safely update. Update it with Git.',
  'sibling-changes': 'Another folder in this repository has changes that block the update. Save those changes with Git, then try again.',
  'large-file-needs-checking': 'A large file is held back because WriteFlex could not confirm it as unchanged. This file is not being sent. Other writing is sent automatically.',
  'local-changes': 'A document has newer writing or a separate saved version waiting. Finish saving it, then try again.',
  'index-busy': 'Another application is saving this repository. Wait for it to finish, then try again.',
  'secret-found': 'A possible password or key was found in a document. Remove it, then try again.',
  'scanner-unavailable': 'The password and key safety check could not finish. Repair the safety check, then try again.',
  'auth-refused': 'Sign-in was refused. Check your saved sign-in or access key with Git, then try again.',
  'network-unavailable': 'The place where this vault is kept cannot be reached. Check your connection and its location, then try again.',
  'remote-not-found': remoteNotFoundSentence('the connected repository'),
  'push-rejected': 'The other copy kept changing while WriteFlex tried to send. Wait a moment, then try again.',
  'operation-failed': 'WriteFlex could not finish this update. Your local writing was kept. Try again.',
  'rollback-failed': 'WriteFlex could not finish restoring the update. Keep this folder here and check it with Git before trying again.',
  'outside-vault-commits': 'This repository has changes of your own outside this vault waiting to be sent. Send them with Git, then try again.',
  'content-conversion': 'This repository changes file contents or line endings when receiving them. Update it with Git before syncing here.',
  'git-renames': "WriteFlex's Git handles renames in a way WriteFlex cannot sync safely. Update WriteFlex, then try again.",
  'tools-missing': bundledToolSentence('Git'),
}
export type GitView = { root: string; result: GitVaultSyncResult; discovery: GitVaultDiscovery; gitFolder: boolean; busy: boolean; toolFault?: string; /** Sync is switched on but cannot run: one of WriteFlex's own sync tools is missing or cannot run. */ paused?: boolean; /** Vault sync with Git was switched off at launch (Settings › Advanced): none of it runs. */ experimentalOff?: boolean; restartPending?: 'on' | 'off'; unsentAtDisable?: UnsentWriting; turnOffProblem?: string; /** Switched off, and this vault carries a sync marker (its preference or sync's own files). */ syncMarker?: boolean; wait: number; editedAt?: number; failedAt?: number; nextBusyRetryAt?: number; edits?: Record<string, number>; /** Writing the last quit could not send: being sent on this opening, then sent. */ leftAtQuit?: 'sending' | 'waiting' | 'sent'; /** Issue 257: what the backup tool's records and Git's ignore rules say about this folder's remote copy. */ protection?: RemoteProtection; /** Issue 257: the backup tool those records come from, named before they are first read. */ backupTool?: BackupToolInfo; /** Ticket 11/13: when WriteFlex first sent from this vault (kept per vault); a backup tool upload verified after it means the tool still uploads the folder. */ firstSentAt?: number; /** Plan ticket 08 / check ticket 08: the newest lines of the sync event log, newest first (five, or the last week). */ activity?: SyncActivity[]; /** The last week was asked for (action `activity-week`). */ activityWeek?: boolean; /** With the week: the log holds nothing before this time. */ activityNoRecordBefore?: number; /** With the week: a gap or unreadable line in the log within it. */ activityGap?: boolean }

export function gitState(view: GitView, now = Date.now()) {
  if (view.toolFault) return 4
  const r = view.result
  const waiting = r.pending.length > 0 || r.internalPending.length > 0
  const withinGrace = view.failedAt === undefined || now - view.failedAt < 900_000
  const offline = r.reason?.code === 'network-unavailable'
  if (offline) {
    if (r.pairs.length) return 5
    if (r.held?.length) return 6
    if (!waiting) return 7
  }
  if (r.reason?.code === 'index-busy' && (!waiting || withinGrace)) return 8
  if (r.reason && !(offline && waiting && withinGrace)) return 4
  if (r.pairs.length) return 5
  if (r.pending.length) return 3
  if (r.internalPending.length) return 9
  if (r.held?.length) return 6
  return r.incoming.length ? 2 : 1
}

export function gitTone(state: ReturnType<typeof gitState>, busy: boolean) {
  if (state === 4) return 'red'
  if (state === 5 || state === 6) return 'amber'
  if (state === 7) return 'grey'
  if (state === 3 || state === 8 || state === 9 || busy) return 'blue'
  return 'green'
}
export const shortReason: Record<GitSyncReasonCode, string> = {
  'repository-state': 'needs attention', 'repository-changed': 'needs attention', unsupported: 'needs attention',
  'large-file-needs-checking': 'check a large file', 'held-file-in-history': 'needs attention', 'large-file-changed-elsewhere':'needs attention', 'large-file-future-time': 'check a large file',
  'sibling-changes': 'needs attention', 'local-changes': 'check a document', 'index-busy': 'needs attention',
  'secret-found': 'check a document', 'scanner-unavailable': 'needs attention', 'auth-refused': 'sign in',
  'network-unavailable': 'offline', 'remote-not-found': 'needs attention', 'push-rejected': 'needs attention', 'operation-failed': 'needs attention',
  'rollback-failed': 'needs attention',
  'outside-vault-commits': 'needs attention', 'content-conversion': 'needs attention', 'git-renames': 'needs attention', 'tools-missing': 'needs attention',
}
/** Told to the writer when a quit could not send their last writing in time. */
export const leftAtQuitSentence = { sending: 'Some writing was not sent when WriteFlex last quit. It is being sent now.', waiting: 'Some writing may not have been sent when WriteFlex last quit. It will be sent when sync can run again.', sent: 'Writing that could not be sent when WriteFlex last quit has now been sent.' } as const
export const busyHeading = 'Waiting for another application'
export const offlineSentence = 'WriteFlex checks again when you are back online.'
export const pendingUnknownSentence = 'WriteFlex could not tell what is waiting to be sent.'
export function busySentence(retryAt?: number): string {
  const retry = retryAt === undefined
    ? 'WriteFlex checks again when you next use this window; nothing is lost.'
    : 'WriteFlex tries again at ' + new Date(retryAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '; nothing is lost.'
  return 'Another application is using this repository. ' + retry
}
export function futureLargeFileSentence(file: string, time: number): string {
  const date = new Date(time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium' })
  return 'The recorded time for ' + file + ' is in the future (' + date + '). Nothing is being sent. Correct the file\'s date, or wait until then; sync then carries on.'
}
export const nothingWaiting = 'Nothing is waiting to be sent.'
export const historyHeading = 'Version history waiting to be sent'
export const historyLabel = 'History to send'
export const historySentence = 'Your documents are sent. The record of their versions goes with the next send.'
export type UnsentWriting = { documents: string[]; history: boolean; held: string[]; /** The waiting list could not be confirmed before turn-off. */ unknown?: boolean }
export function unsentWriting(result: GitVaultSyncResult): UnsentWriting {
  return { documents: result.pending.map(d => d.path), history: result.internalPending.length > 0, held: result.held?.map(f => f.path) ?? [], ...(result.pendingUnknown ? { unknown: true } : {}) }
}
export function hasUnsentWriting(result: GitVaultSyncResult): boolean {
  return Boolean(result.pending.length || result.internalPending.length || result.held?.length || result.pendingUnknown)
}
export function unsentNames(names: string[]): string {
  const first = names.slice(0, 3).join(', ')
  return names.length > 3 ? first + ' and ' + (names.length - 3) + ' more' : first
}
export const documents = (n: number) => `${n} document${n === 1 ? '' : 's'}`
export function stopSentence(reason: GitSyncReason): string {
  if (reason.code === 'tools-missing') return reason.message || stopSentences['tools-missing']
  if (reason.code === 'auth-refused' && reason.message === macHttpsAuthSentence) return macHttpsAuthSentence
  if (reason.code === 'scanner-unavailable' && [bundledScannerFailureSentence, bundledToolSentence('gitleaks')].includes(reason.message)) return reason.message
  // These refusals already name the relevant file or Git version.
  if (reason.code === 'held-file-in-history' || reason.code === 'large-file-changed-elsewhere') return reason.message || stopSentences[reason.code]+(reason.document?` Document or folder: ${reason.document}.`:'')
  if (reason.code === 'git-renames' && reason.message) return reason.message
  if (reason.code === 'remote-not-found') return reason.place
    ? remoteNotFoundSentence(reason.place)
    : stopSentences[reason.code]
  if (reason.code === 'large-file-future-time') return reason.retryAt !== undefined
    ? futureLargeFileSentence(reason.document ?? 'a large file', reason.retryAt)
    : stopSentences[reason.code]
  if (reason.code === 'large-file-needs-checking') return `${reason.document ?? 'A large file'} is held back because WriteFlex could not confirm it as unchanged without reading its contents. This file is not being sent. Other writing is sent automatically.`
  if (reason.code === 'secret-found') {
    const path = reason.document ?? 'a document'
    const where = /(?:^|\/)\.bridle\/objects\//.test(path) ? `a saved version of a document (${path})` : path
    return `A possible password or key was found in ${where}. Remove it, then try again.`
  }
  return stopSentences[reason.code] + (reason.document ? ` Document or folder: ${reason.document}.` : '')
}
export const shortPath = (path: string) => path.length > 40 ? path.slice(0, 17) + '…' + path.slice(-22) : path


export type GitSyncAction = 'open' | 'status' | 'enable' | 'disable' | 'disable-keep' | 'send-and-disable' | 'send' | 'fetch' | 'done' | 'wait' | 'e2e-idle' | 'check-large-files' | 'activity-week'
export interface GitSyncAppPort {
  call(input: { action: GitSyncAction; value?: unknown }): Promise<GitView | null>
  buffers(input: { id: string; root: string; paths: string[] }): Promise<void>
  onPrepare(callback: (input: { id: string; root: string }) => void): () => void
}

/** Held back for the secret check (ticket 14), as against large files held back (ticket 04). */
export const flaggedHeld = (held: readonly GitSyncHeldFile[] = []) => held.filter(file => file.cause === 'secret')
export const largeHeld = (held: readonly GitSyncHeldFile[] = []) => held.filter(file => file.cause !== 'secret')
export const heldCount = (large: number, documents = 0) => [
  documents ? documents + (documents === 1 ? ' document' : ' documents') : '',
  large || !documents ? large + (large === 1 ? ' large file' : ' large files') : '',
].filter(Boolean).join(' and ') + ' held back'
/** The Sync tab's label in state 6. */
export const heldLabel = (held: readonly GitSyncHeldFile[] = []) => !flaggedHeld(held).length ? 'Large files held back' : largeHeld(held).length ? 'Files held back' : 'Documents held back'
export const heldSummary = (count: number, offline = false, documents = 0) => heldCount(count, documents) + (offline
  ? '. Offline. ' + offlineSentence
  : '. Other writing is sent as usual.')
/** Which family of key the secret check matched: never what it matched. */
export const secretKindPhrase: Record<SecretKind, string> = {
  'private-key': 'a private key', 'github-token': 'a GitHub token', 'gitlab-token': 'a GitLab token', 'slack-token': 'a Slack token',
  'cloud-key': 'a cloud service key', 'ai-key': 'an AI service key', password: 'a password', 'sign-in-token': 'a sign-in token',
  'api-key': 'an API key', other: 'a possible password or key',
}
export function heldRowStatus(state: GitSyncLargeCheck['state'], cause?: GitSyncHeldFile['cause'], kind?: SecretKind): string {
  if (cause === 'secret') return 'looks like ' + secretKindPhrase[kind ?? 'other']
  if (state === 'changed') return cause === 'lfs' ? 'changed · send it with Git and Git LFS' : 'changed · send it with Git'
  return state === 'unchanged' ? 'unchanged · no longer held' : 'not checked yet'
}
export function largeCheckAnnouncement(checks: GitSyncLargeCheck[]): string {
  const unchanged = checks.filter(check => check.state === 'unchanged').length
  const changed = checks.filter(check => check.state === 'changed').length
  return 'Checked ' + checks.length + (checks.length === 1 ? ' large file: ' : ' large files: ') + unchanged + ' unchanged, ' + changed + ' changed.'
}

export function heldSentence(file:GitSyncHeldFile, canSync=true):string {
 if (file.cause === 'secret') return flaggedSentence([file], canSync)
 const why=file.cause==='lfs'?'a Git version uses Git LFS':'its saved file or a Git version is over 100 MB'
 return `${file.path} is held back because ${why} and ${file.state==='changed'?'its contents have changed':'WriteFlex could not confirm it as unchanged'}. This file is not being sent. ${canSync?'Other writing is sent automatically.':'Other writing is waiting for sync to resume.'}`
}
const otherWriting = (canSync: boolean) => canSync ? 'Other writing is sent as usual.' : 'Other writing is waiting for sync to resume.'
/** The held-documents section's sentence (ticket 14). */
export function flaggedSentence(files: readonly GitSyncHeldFile[], canSync = true): string {
 if (files.length === 1) return `A possible password or key was found in ${files[0].path}. It is not being sent. ${otherWriting(canSync)} Remove it from the document and it will be sent.`
 return `A possible password or key was found in ${unsentNames(files.map(file => file.path))}. They are not being sent. ${otherWriting(canSync)} Remove it from these documents and they will be sent.`
}
/** The small note under the held documents: the saved versions and removals that wait with them. */
export function heldHistoryNote(history: GitVaultSyncResult['heldHistory'], documents: number): string {
 if (!history) return ''
 const them = documents > 1 ? 'them' : 'it'
 return [
  history.folders.length ? `Saved versions in ${unsentNames(history.folders.map(f => f.name))} wait with ${them}, so the other Mac never gets a version it cannot open.` : '',
  history.removals > 0 ? `${history.removals} ${history.removals === 1 ? 'removal waits' : 'removals wait'} with ${them}${history.folders.length ? ' too' : ''}.` : '',
 ].filter(Boolean).join(' ')
}
/** What stays on this Mac when sync is turned off with holds in place. */
export const heldStaySentence = (large: number, documents: number) => heldCount(large, documents).replace(/ held back$/, '') + ((large + documents) === 1 ? ' is held back and stays on this Mac.' : ' are held back and stay on this Mac.')
export function largeCheckSentence(check:GitSyncLargeCheck):string {
 return check.state==='unchanged'?`${check.path} matches its committed contents. WriteFlex saved the check on this Mac. This check sent nothing.`:check.state==='changed'?`${check.path} has changed and stays held back. This file is not being sent. Other writing is sent automatically.`:`${check.path} could not be confirmed as unchanged and stays held back. This file is not being sent. Other writing is sent automatically.`
}

/** WriteFlex's sync route as the Remote copy section reads it (the one derivation, shared with tests). Sync switched on but paused (a bundled tool is missing) is still WriteFlex's vault: stopped, never the backup tool's row. */
export const routeOf = (v: GitView): WriteFlexRoute => ({ enabled: v.result.enabled || v.paused === true, state: v.paused ? 4 : v.result.enabled ? gitState(v) : null, lastSentAt: v.result.lastSentAt, ...(v.result.checkedAt !== undefined ? { checked: true } : {}), firstSentAt: v.firstSentAt, busy: v.busy, held: v.result.held?.length, heldDocuments: flaggedHeld(v.result.held).length, offline: v.result.reason?.code === 'network-unavailable', pendingUnknown: v.result.pendingUnknown })

/** One line of "Recent activity", chosen from an event record's fields (never from its text). */
export type SyncActivity =
  | { kind: 'sent'; id: string; at: number; count: number; paths: string[]; quit?: true; foreign?: { count: number; authors: string[] } }
  | { kind: 'already-sent'; id: string; at: number }
  | { kind: 'received'; id: string; at: number; count: number; from: string }
  | { kind: 'kept-both'; id: string; at: number; count: number; paths: string[] }
  | { kind: 'failed'; id: string; at: number; op: 'send' | 'fetch'; reason: GitSyncReasonCode; sentAt?: number }
/** What a failed send left waiting, when the record lists all of it; otherwise nothing can later be shown as sent. */
const waitingOf = (r: SyncEndRecord): string[] | undefined =>
  r.op === 'send' && r.waiting && r.waiting.count > 0 && r.waiting.paths.length === r.waiting.count ? r.waiting.paths : undefined
/**
 * The ended operations of one vault, oldest first, as activity lines, newest first. One line per operation, the most
 * important of its facts: a failure (never hidden, also after a push that reached the remote), then kept both, then
 * sent, received, already on the remote. An operation that did nothing visible (a check that found nothing, a send of
 * version history alone) has no line. Consecutive failures of the same operation with the same reason are one line at
 * the first. A failed send is marked "sent at" only when a later successful send's recorded paths include every path
 * it recorded as waiting.
 */
export function syncActivity(records: readonly SyncEndRecord[]): SyncActivity[] {
  const items: SyncActivity[] = []
  const open: Array<{ item: Extract<SyncActivity, { kind: 'failed' }>; waiting?: string[] }> = []
  let run: (typeof open)[number] | undefined
  for (const r of records) {
    const at = Date.parse(r.at)
    if (r.sent && r.outcome === 'ok') {
      for (const failed of open) if (failed.item.sentAt === undefined && failed.waiting?.every(path => r.sent!.paths.includes(path))) failed.item.sentAt = at
    }
    if (r.outcome === 'failed') {
      const reason = r.reason ?? 'operation-failed', waiting = waitingOf(r)
      if (run && run.item.reason === reason && run.item.op === r.op) {
        run.waiting = run.waiting && waiting ? [...new Set([...run.waiting, ...waiting])] : undefined
        continue
      }
      const item: Extract<SyncActivity, { kind: 'failed' }> = { kind: 'failed', id: r.id, at, op: r.op, reason }
      items.push(item); run = { item, waiting }
      if (r.op === 'send') open.push(run)
      continue
    }
    run = undefined
    if (r.pairs?.length) items.push({ kind: 'kept-both', id: r.id, at, count: Math.max(r.pairCount ?? 0, r.pairs.length), paths: r.pairs.map(p => p.path) })
    else if (r.sent && r.sent.count > 0) items.push({ kind: 'sent', id: r.id, at, count: r.sent.count, paths: r.sent.paths, ...(r.trigger === 'quit' ? { quit: true as const } : {}), ...(r.sent.foreign ? { foreign: r.sent.foreign } : {}) })
    else if (r.received?.count) items.push({ kind: 'received', id: r.id, at, count: r.received.count, from: r.received.from })
    else if (r.alreadySent) items.push({ kind: 'already-sent', id: r.id, at })
  }
  return items.reverse()
}
const firstTwo = (paths: string[], count: number) => paths.slice(0, 2).join(', ') + (count > 2 ? ' and ' + (count - 2) + ' more' : '')
const clock = (time: number) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = (time: number) => new Date(time).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
/** The time column: protectionTime's short form ("today 09:14", "Wed 2 Dec 18:40"). Not imported from
 *  remote-protection.ts, which imports this module. */
export const activityTime = (at: number, now = Date.now()) => (new Date(at).toDateString() === new Date(now).toDateString() ? 'today' : day(at)) + ' ' + clock(at)
export function activitySentence(item: SyncActivity): string {
  switch (item.kind) {
    case 'sent': return 'Sent ' + documents(item.count) + (item.quit ? ' when you quit' : '') + ': ' + firstTwo(item.paths, item.count)
    case 'already-sent': return 'Already on the remote: sent by another tool.'
    case 'received': return 'Received ' + documents(item.count) + ' from ' + (!item.from || item.from === 'other copy' ? 'another computer' : item.from)
    case 'kept-both': return 'Kept both versions of ' + item.paths[0] + (item.count > 1 ? ' and ' + (item.count - 1) + ' more' : '')
    case 'failed': {
      const made = item.sentAt === undefined ? '' : ' · sent at ' + (new Date(item.sentAt).toDateString() === new Date(item.at).toDateString() ? clock(item.sentAt) : day(item.sentAt) + ' ' + clock(item.sentAt))
      return 'Could not ' + (item.op === 'send' ? 'send' : 'receive') + ': ' + (shortReason[item.reason] ?? 'needs attention') + made
    }
  }
}
/** The second, quieter line under a send that carried commits WriteFlex did not make. */
export function activityDetail(item: SyncActivity): string | undefined {
  if (item.kind !== 'sent' || !item.foreign?.count) return undefined
  const { count, authors } = item.foreign
  return 'Included ' + count + (count === 1 ? ' change' : ' changes') + ' committed by ' + (authors.length > 1 ? 'other tools' : 'another tool') + (authors.length ? ' (' + authors.join(', ') + ')' : '') + '.'
}
export const noRecordBeforeSentence = (time: number) => 'No record before ' + day(time) + '.'
export const activityGapSentence = 'Some activity in this period was not recorded.'
