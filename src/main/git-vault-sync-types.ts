import type { SecretScanner } from '@app-patterns/vault-sync'
import type { SettingsStore } from './settings'

export type GitSyncDocument = { path: string; kind: 'new' | 'changed' | 'removed' }
/** The family of key the secret check matched (ticket 14): never what it matched, nor the scanner's rule. */
export type SecretKind = 'private-key' | 'github-token' | 'gitlab-token' | 'slack-token' | 'cloud-key' | 'ai-key' | 'password' | 'sign-in-token' | 'api-key' | 'other'
/** `secret`: the secret check found a possible password or key in this document (ticket 14); `kind` is present only then. */
export type GitSyncHeldFile = { path: string; cause: 'lfs' | 'size' | 'secret'; state: 'needs-checking' | 'changed'; kind?: SecretKind }
export type GitSyncLargeCheck = { path: string; state: 'unchanged' | 'changed' | 'needs-checking' }
export type GitSyncPair = { id: string; local: string; other: string; from: string; at: number }
export type GitSyncReasonCode = 'repository-state' | 'repository-changed' | 'unsupported' | 'sibling-changes' | 'local-changes' | 'index-busy' | 'secret-found' | 'scanner-unavailable' | 'auth-refused' | 'network-unavailable' | 'remote-not-found' | 'push-rejected' | 'operation-failed' | 'rollback-failed' | 'outside-vault-commits' | 'content-conversion' | 'git-renames' | 'tools-missing' | 'large-file-needs-checking' | 'held-file-in-history' | 'large-file-changed-elsewhere' | 'large-file-future-time'
export type GitSyncWarning = { code: 'history-kept' | 'machine-local-tracked' | 'internal-content-mismatch' | 'internal-value-selected' | 'internal-ledger-recovery' | 'internal-write-deferred' | 'local-write-preserved'; path: string; message: string; copy?: string }
export type GitSyncReason = { code: GitSyncReasonCode; message: string; document?: string; place?: string; retryAt?: number; connectionConfirmed?: true }
export type GitVaultSyncResult = {
  state: 'off' | 'up-to-date' | 'incoming' | 'waiting-to-send' | 'stopped' | 'needs-you' | 'held'
  enabled: boolean
  computerName: string
  held?: GitSyncHeldFile[]
  largeChecks?: GitSyncLargeCheck[]
  pending: GitSyncDocument[]
  /** At least one of the lists of work waiting to be sent could not be read. */
  pendingUnknown?: true
  incoming: GitSyncDocument[]
  /** What this send or receive itself brought in (the shown `incoming` list may be an earlier one). */
  received?: GitSyncDocument[]
  pairs: GitSyncPair[]
  warnings: GitSyncWarning[]
  internalPending: string[]
  /** Saved versions and removals waiting with documents held for the secret check (ticket 14); present with a secret row. */
  heldHistory?: { folders: { folder: string; name: string }[]; removals: number }
  reason?: GitSyncReason
  retryBlock?: GitSyncRetryBlock
  lastSentAt?: number
  lastReceived?: { at: number; from: string }
  checkedAt?: number
  location?: { host: string; repository: string; branch: string; localPath?: string }
}
export const isLargeSyncRefusal = (code?: GitSyncReasonCode) =>
  code === 'held-file-in-history' || code === 'large-file-changed-elsewhere' || code === 'large-file-future-time'

export type GitSyncRetryBlock = { head:string; index:string; remote:string; expiresAt?: number }
export type GitSyncRecord = {
  retryBlock?: GitSyncRetryBlock
  warnings?: GitSyncWarning[]; pairs: GitSyncPair[]; incoming: GitSyncDocument[]; remoteTip?: string; checkedAt?: number
  sentTip?: string; sentBase?: string; lastSentAt?: number; lastReceived?: { at: number; from: string }; reason?: GitSyncReason
  /** What the last scan held back for the secret check (ticket 14): vault-relative paths, blob ids, kind codes and store
   *  folders ('' is the vault folder's store). Never what was found or the scanner's rule. */
  flagged?: GitSyncFlagged
  identity?: { root: string; gitDir: string; branch: string }
}
export type GitSyncFlagged = { documents: { path: string; blob: string; kind: SecretKind }[]; deletions: string[]; stores: string[] }
export type GitVaultSyncOptions = {
  settings: Pick<SettingsStore, 'get' | 'set'>
  withFileLock?: <T>(absolute: string, work: () => Promise<T>) => Promise<T>
  ownWrite?: (absolute: string, expected: import('./workspace-watcher').OwnWriteExpectation) => void
  computerName?: string
  scanner?: SecretScanner
  /** Trusted main-process configuration only; never renderer input. Tests isolate global Git config. */
  gitEnv?: Record<string, string>
  gitTimeoutMs?: number
  networkTimeoutMs?: number
  lockWaitMs?: number
  lockPollMs?: number
  pushAttempts?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Main-only fault/race seam; there is no renderer or production IPC for it. */
  checkpoint?: (phase: 'before-push' | 'before-apply' | 'after-write' | 'after-index-install') => Promise<void>
  /** Main-only test seam: whether this Mac's Git merges without detecting renames (default: measured, cached). */
  renameProbe?: () => Promise<import('./git-vault-sync-rename-probe').RenameProbe>
  /** The machine-local sync event log (git-sync-events.ts): one record as each send or receive begins and ends. */
  events?: import('./git-sync-events').SyncEventSink
}
export type GitSyncCall = { unsavedPaths?: readonly string[]; clashFrom?: string; /** For the event log only. */ trigger?: import('./git-sync-events').SyncTrigger }
export class GitSyncFailure extends Error {
  clash?: {document:string;from:string}
  constructor(readonly reason: GitSyncReason) { super(reason.message) }
}
export function refuse(code: GitSyncReasonCode, message: string, document?: string): never {
  throw new GitSyncFailure({ code, message, ...(document ? { document } : {}) })
}
export const siblingBlocked = (): never => refuse('sibling-changes', 'Another folder in this repository has changes that block the update.')
