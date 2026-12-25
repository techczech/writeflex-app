import type { TextFirst } from './text-first'
import { clearFolioDeclarations } from './folio-declaration'
import type { AmbientState } from './ambient'
// type-only: erased at runtime, keeps this module electron-free for tests
import type { BrowserWindow } from 'electron'
import type { Workspace } from './workspace'
import type { ScriptedTurn, WorkspaceAgent } from './agent'
import type { ThreadManager } from './threads'
import type { ScrapStore } from './scraps'
import type { ScratchpadStore } from './scratchpad-store'
import type { ChangeStore } from './changes'
import type { VersionStore } from './versions'
import type { WorkspaceWatcher } from './workspace-watcher'
import type { DiaryCaptureTracker } from './diary-capture'
import type { ExplicitSessionRecorder } from './explicit-session'
import type { CloseController } from './window-close'
import type { CloseCheckpointRun } from './close-checkpoints'
import { persistDiarySession } from './diary'
import { randomUUID } from 'node:crypto'
import { recordMainProcessDiagnostic } from './shutdown'
import type { RequestInboxWatch } from './request-inbox-watch'
import type { SyncReplicaSession } from './sync-replica-session'
import type { CloudFiles } from './cloud-files'

export type WindowState = {
  collectionPageActive?: boolean
  collectionPageCanStartFolio?: boolean
  collectionPageFolio?: boolean
  window: BrowserWindow
  ambient: AmbientState | null
  workspace: Workspace | null
  /** Native recursive watcher bound to this window's current Workspace; disposed on rebind/close. */
  workspaceWatcher: WorkspaceWatcher | null
  /** Answers the command line's requests while this window has the Collection open; disposed on rebind/close. */
  requestInbox: RequestInboxWatch | null
  /** Replica versions and sync-copy reconciliation, when this window's Collection is in a synced folder
   *  (OneDrive: sync-replica-session.ts); null otherwise. Disposed (pending save versions kept) on rebind/close. */
  syncReplicas?: SyncReplicaSession | null
  /** Which documents are only in OneDrive's cloud (cloud-files.ts); null when the Collection is not in a cloud folder. */
  cloudFiles?: CloudFiles | null
  /** Readers' notes collected into this Collection's ledger (0.24 ticket 07). */
  /** Readers' notes in, and (ticket 08) outcomes and replies back: `look` runs one look now. */
  readerNotes: { dispose(): void; look?(): Promise<void> } | null
  /** Automatic Counted-Collection session accumulator; main-owned so renderer remounts cannot erase it. */
  diaryCapture: DiaryCaptureTracker | null
  diaryIdleTimer: ReturnType<typeof setTimeout> | null
  diaryRoot: string | null
  /** Writer-started Diary session. While active it owns capture and automatic eligibility stands down. */
  explicitSession: ExplicitSessionRecorder | null
  explicitDurationTimer: ReturnType<typeof setTimeout> | null
  explicitCompletionTimer: ReturnType<typeof setTimeout> | null
  agent: WorkspaceAgent | null
  /** The in-flight agent creation: binding a Workspace returns immediately (the editor is usable at
   *  once) while the agent boots in the background. Agent-needing IPC awaits this; `agent` is set —
   *  and `agent:ready` pushed — when it resolves. Null when no Workspace is bound.
   *  Since 0.7b these are VIEWS onto the ThreadManager's active thread — the manager repoints them
   *  on every activation, so the whole pre-threads agent:* IPC surface works unchanged. */
  agentReady: Promise<WorkspaceAgent> | null
  /** The window's thread world (0.7b B1): one skill-bound or chat instance per thread. */
  threads: ThreadManager | null
  /** E2e-only scripted TurnScript queues, one per THREAD (each thread's factory owns one Cache-Law
   *  session, so queues can never be shared across differently-composed threads). Null in production. */
  e2eScriptQueues: Map<string, ScriptedTurn[]> | null
  /** Which thread raised each pending approval (requestId → threadId): responses route to the owner. */
  approvalOwners: Map<string, string>
  /** Bumped on every rebind/close so a stale in-flight agent creation disposes itself on arrival
   *  instead of clobbering the newer bind's agent. */
  bindGeneration: number
  scraps: ScrapStore | null
  /** The floating Scratchpad's exact-payload store (ADR-0050), bound with `scraps`, whose files it reads. */
  scratchpad: ScratchpadStore | null
  /** The window's Change Ledger store (ADR-0010/0011): agent suggestions, the writer's own edits, and
   *  reviewer changes, journaled to `.writeflex/changes.jsonl`. Bound alongside `scraps` on open. */
  changes: ChangeStore | null
  /** Named, authored version records for the version spine, journaled to `.writeflex/versions.jsonl`. */
  versions: VersionStore | null
  /** Documents this window was asked to open from outside its page, in the order asked: focusFile below. */
  pendingFocus: { path: string; line: number | null }[]
  /** The page takes what is sent to it: it has asked for its context. A window that exists need not have a
   *  page that listens yet, and a reload starts again. */
  pageListens: boolean
  /** The Guide tab was asked for by a route that ran in main (Get started, a chapter link): the window's renderer takes it once. */
  guideTabWanted: boolean
  /** The folder focused in this window (ticket 03): workspace-relative, a view state that narrows the
   *  tree and scopes search — never a second root binding. Restored at bind from the root's recents
   *  entry (folder-focus.ts), which is also where every change is persisted. Null = whole archive. */
  folderFocus: string | null
  /** Set once the close has been resolved (the renderer saved/discarded and asked to proceed): the
   *  'close' guard then lets the window through instead of intercepting again. */
  forceClose: boolean
  /** The window's one close in flight (window-close.ts): the request to the renderer, its
   *  acknowledgement, and what happens when none comes. Set by windows.ts when the window is made. */
  closing: CloseController | null
  /** The checkpoints this window owed when it was let go (close-checkpoints.ts). The window's agent is
   *  disposed only after the run is over: its budget stops it starting documents, and the checkpoint in
   *  flight then is finished first. will-quit's 1500 ms bound is the limit on a quit's wait for it. */
  closeWork: CloseCheckpointRun | null
  /** Told when the renderer abandons a guarded close because a save failed (window:cancel-close). Set
   *  only while main itself is waiting on that close (removing the Example collection, ticket 10). */
  onCloseCancelled: (() => void) | null
  /** Unguessable authority embedded in this window's wf-asset URLs. */
  assetToken: string
  /** The root the window's page last said it loaded and shows (`renderer:ready`): null for the start
   *  screen, undefined until it has said. The vault switcher shows a new window only once this is the
   *  root it was bound to (window-switch.ts, `whenReady`). */
  rendererRoot: string | null | undefined
  /** What this window's document comes before (text-first.ts); made when a Collection is bound. */
  textFirst?: TextFirst | null
  /** Told on each `renderer:ready`. Set only while main waits for one (the vault switcher). */
  onRendererReady: (() => void) | null
}

const states = new Map<number, WindowState>()
const pendingAgentDisposals = new Set<Promise<void>>()

/** `after`: the window's close checkpoints, which use the agent. It settles when none is in flight and
 *  none will start (close-checkpoints.ts): the agent is never disposed under a checkpoint being written. */
function trackAgentDisposal(agent: WorkspaceAgent, windowId: number, after: Promise<void>): void {
  recordMainProcessDiagnostic('agent.dispose.started', { windowId, pending: pendingAgentDisposals.size + 1 })
  const startedAt = Date.now()
  const pending = after.then(() => agent.dispose()).catch((error) => {
    recordMainProcessDiagnostic('agent.dispose.failed', { windowId, message: error instanceof Error ? error.message : String(error) })
  }).finally(() => {
    pendingAgentDisposals.delete(pending)
    recordMainProcessDiagnostic('agent.dispose.settled', { windowId, elapsedMs: Date.now() - startedAt, pending: pendingAgentDisposals.size })
  })
  pendingAgentDisposals.add(pending)
}

function trackThreadsDisposal(threads: ThreadManager, windowId: number, after: Promise<void>): void {
  recordMainProcessDiagnostic('agent.dispose.started', { windowId, pending: pendingAgentDisposals.size + 1 })
  const startedAt = Date.now()
  const pending = after.then(() => threads.disposeAll()).catch((error) => {
    recordMainProcessDiagnostic('agent.dispose.failed', { windowId, message: error instanceof Error ? error.message : String(error) })
  }).finally(() => {
    pendingAgentDisposals.delete(pending)
    recordMainProcessDiagnostic('agent.dispose.settled', { windowId, elapsedMs: Date.now() - startedAt, pending: pendingAgentDisposals.size })
  })
  pendingAgentDisposals.add(pending)
}

/** A teardown started outside the window-close path (a thread boot resolving after its manager was
 *  disposed) still needs to block will-quit until its recorder flush settles. */
export function trackPendingDisposal(pending: Promise<void>): void {
  const tracked = pending.catch(() => {}).finally(() => { pendingAgentDisposals.delete(tracked) })
  pendingAgentDisposals.add(tracked)
}

/** A closed window's work (its assistant's record, its checkpoints, its diary, its sync copies) is still being
 *  written: an update's restart waits for it (ADR-0054) as will-quit does. */
export function agentDisposalsPending(): boolean {
  return pendingAgentDisposals.size > 0
}

/** Electron's closed event cannot await; will-quit uses this to let Bridle finish its async flush.
 *  Loops rather than snapshotting once: a late boot's tracked teardown can join AFTER the wait
 *  began (review finding B1 round 2), and quit must cover it too. Bounded — teardowns never spawn unboundedly. */
export async function waitForAgentDisposals(): Promise<void> {
  for (let round = 0; round < 10 && pendingAgentDisposals.size > 0; round++) {
    await Promise.allSettled([...pendingAgentDisposals])
  }
}

/** App-wide quit intent (set on before-quit): lets window-all-closed resume a ⌘Q that the dirty-close
 *  guard paused for its sheet. Reset when a close is cancelled so a stale intent can't quit later. */
let quitting = false
const quitCancelledListeners = new Set<() => void>()
export function setQuitting(value: boolean): void {
  const was = quitting
  quitting = value
  // A ⌘Q that a close guard called off (a save failed): what waited for the quit to finish runs now (ADR-0054 item 7).
  if (was && !value) for (const listener of [...quitCancelledListeners]) { try { listener() } catch { /* one listener's fault */ } }
}
/** Told when quit intent is withdrawn (a guarded close was cancelled), so work skipped for the quit can be reconciled. */
export function onQuitCancelled(listener: () => void): () => void {
  quitCancelledListeners.add(listener)
  return () => { quitCancelledListeners.delete(listener) }
}
export function isQuitting(): boolean {
  return quitting
}

/** "A window closed or left its root": told after the window's state was removed or rebound, so
 *  `allStates()` already shows the change. The vault IPC stops the watchers of roots no window holds. */
const windowReleaseListeners = new Set<() => void>()
export function onWindowReleased(listener: () => void): () => void {
  windowReleaseListeners.add(listener)
  return () => { windowReleaseListeners.delete(listener) }
}
export function notifyWindowReleased(): void {
  for (const listener of windowReleaseListeners) {
    try {
      listener()
    } catch {
      // A listener's failure never blocks a window's close or rebind.
    }
  }
}

/**
 * Open `path` (workspace-relative; `line` 1-based, null for the top) in the window's page: at once if the page
 * listens, else when it does. Every document asked for is opened, in the order asked, so the last is in front.
 */
export function focusFile(state: WindowState, path: string, line: number | null = null): void {
  state.pendingFocus.push({ path, line })
  if (state.pageListens) pageListens(state)
}

/** The window's page listens (it has just asked for its context): what waited for that is sent. */
export function pageListens(state: WindowState): void {
  state.pageListens = true
  if (state.window.isDestroyed()) return
  for (const { path, line } of state.pendingFocus.splice(0)) {
    // A bare path keeps the original payload; a line rides with it only when a link named one.
    state.window.webContents.send('workspace:focus-file', line === null ? path : { path, line })
  }
}

export function registerWindow(window: BrowserWindow): WindowState {
  const state: WindowState = { window, ambient: null, workspace: null, workspaceWatcher: null, requestInbox: null, readerNotes: null, diaryCapture: null, diaryIdleTimer: null, diaryRoot: null, explicitSession: null, explicitDurationTimer: null, explicitCompletionTimer: null, agent: null, agentReady: null, threads: null, e2eScriptQueues: null, approvalOwners: new Map(), bindGeneration: 0, scraps: null, scratchpad: null, changes: null, versions: null, pendingFocus: [], pageListens: false, guideTabWanted: false, folderFocus: null, forceClose: false, closing: null, closeWork: null, onCloseCancelled: null, assetToken: randomUUID(), rendererRoot: undefined, onRendererReady: null }
  const webContentsId = window.webContents.id
  states.set(webContentsId, state)
  window.on('closed', () => {
    const teardownStartedAt = Date.now()
    recordMainProcessDiagnostic('window.closed', { windowId: webContentsId, hasAgent: Boolean(state.agent), hasAgentReady: Boolean(state.agentReady) })
    state.bindGeneration += 1 // a still-booting agent disposes itself on arrival (generation mismatch)
    state.textFirst?.shown() // nothing waits for a window that is gone; what was held sees the new generation
    state.workspaceWatcher?.dispose()
    state.workspaceWatcher = null
    if (state.workspace) clearFolioDeclarations(state.workspace.root)
    // This window hears of no more changes: save its search cache now, not minutes later. Quit waits for it.
    void state.workspace?.searchIndex.close()
    // Its executor stops at once; windows.ts keeps the Collection's lock until it has (waitForRequestDisposals).
    void state.requestInbox?.dispose()
    if (state.syncReplicas) trackPendingDisposal(state.syncReplicas.dispose())
    state.syncReplicas = null
    if (state.cloudFiles) trackPendingDisposal(state.cloudFiles.dispose())
    state.cloudFiles = null
    state.readerNotes?.dispose()
    state.readerNotes = null
    state.requestInbox = null
    if (state.diaryIdleTimer) clearTimeout(state.diaryIdleTimer)
    state.diaryIdleTimer = null
    if (state.explicitDurationTimer) clearTimeout(state.explicitDurationTimer)
    state.explicitDurationTimer = null
    if (state.explicitCompletionTimer) clearTimeout(state.explicitCompletionTimer)
    state.explicitCompletionTimer = null
    const diaryRecord = state.explicitSession?.active
      ? state.explicitSession.close('manual')?.record ?? null
      : state.diaryCapture?.close() ?? null
    if (diaryRecord && state.diaryRoot) {
      const diaryWorkspace = [...states.values()].find((candidate) => candidate.workspace?.root === state.diaryRoot)?.workspace ?? undefined
      trackPendingDisposal(persistDiarySession(state.diaryRoot, diaryRecord, {
        ...(state.workspace ? { sourceWorkspace: state.workspace } : {}),
        ...(diaryWorkspace ? { diaryWorkspace } : {}),
      }).then(async (result) => {
        if (!result.error) return
        await recordMainProcessDiagnostic('diary.write.failed', { windowId: webContentsId, message: result.error })
        // The closing renderer is gone; any surviving window can still tell the writer.
        for (const candidate of states.values()) {
          try {
            if (!candidate.window.isDestroyed() && !candidate.window.webContents.isDestroyed()) {
              candidate.window.webContents.send('diary:error', result.error)
            }
          } catch { /* A second window may close while the final write settles. */ }
        }
      }))
    }
    // The manager owns every thread instance (incl. the active one state.agent points at); its
    // disposeAll aborts in-flight turns and lets will-quit's waitForAgentDisposals cover the flush.
    // The window's close checkpoints (if any) run on this agent: it is disposed once they settle.
    const closeWork = state.closeWork?.done ?? Promise.resolve()
    if (state.threads) trackThreadsDisposal(state.threads, webContentsId, closeWork)
    else if (state.agent) trackAgentDisposal(state.agent, webContentsId, closeWork)
    states.delete(webContentsId)
    notifyWindowReleased()
    // This handler runs synchronously between the window going and quit starting: how long it held the
    // main process (closing folder watches once took seconds here; shared-folder-watch.ts).
    recordMainProcessDiagnostic('window.closed.teardown', { windowId: webContentsId, elapsedMs: Date.now() - teardownStartedAt })
  })
  return state
}

export function stateForSender(webContentsId: number): WindowState {
  const state = states.get(webContentsId)
  if (!state) throw new Error('No window state for this renderer.')
  return state
}

export function allStates(): WindowState[] {
  return [...states.values()]
}
