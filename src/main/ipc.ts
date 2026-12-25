import { sweepSyncedSnapshots as sweepSnapshots } from './git-vault-sync-retention'
import { registerGitSync, gitSyncSaved, changeGitSyncPreference, type GitSyncLifecycle } from './git-sync-app'
import { developerToolsPresent, missingToolsMessage } from './developer-tools'
import { requireSettingsPagePreference } from './main-window-settings'
import { receiveCommandMenu, invokeNativeMenuCommand } from './menu'
import type { MenuCommand, MenuFocus } from '../shared/command-menu'
import { readEditorFile } from './editor-read'
import { TextFirst } from './text-first'
import { readDiaryGlance } from './diary-views'
import { askConfirm, registerConfirmIpc } from './confirm-ask'
import { createFolioManifest } from './folio-manifest-create'
import { withFolioTitleIdentity } from './folio-title-write'
import { announcesFolioDocumentWrite } from '../shared/folio-write-preparation'
import { clearFolioDeclarations, activateFolioDeclaration, folioDeclaration, folioDeclarationReady } from './folio-declaration'
import { restoredFolioMessage, prepareMakeFolio, restoreTurnedBackFolio, writeRestoredFolioInstructions } from './folio-conversion'
import { HISTORY_WAIT_IN_TURN_MS, previewVersionMap, waitingVersionHistory, pendingHistoryAttachment, followVersionMap, undoVersionMap, versionHistoryIsRead, versionHistoryRead } from './version-moves'
import { suggestHistoryAttachments } from './version-history-reattach'
import { ASSISTANT_MODE_KEY } from '../shared/assistant-turns'
import { gatedSnapshots } from './gated-snapshots'
import { CollectionChangeBatches } from './collection-change-batch'
import { workspaceMetadataValues } from './metadata-vocabulary'
import { writeMainWindowPreference, requireMainWindowPreference } from './main-window-settings'
import { focusWindow } from './window-presentation'
import { AmbientState, type AmbientSnapshot } from './ambient'
import { agentMutationId, agentMutationPath, agentMutationRecord, invalidAgentRequest, parseAgentPromptInput, parseResolveChangeInput } from './agent-mutation-input'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { basename, dirname, extname, isAbsolute, join, posix, resolve } from 'node:path'
import { existsSync, lstatSync, statSync } from 'node:fs'
import { watchFolder as watchSharedFolder } from './shared-folder-watch'
import { fileURLToPath } from 'node:url'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { BridleAuth, createModelService, scriptedSessionFactory, SnapshotStore, type BridleModelService } from '@bridle/core'
import { registerWriteFlexAuth } from './auth'
import { settingsWindowOnlyAuth } from './auth-guard'
import { fetchLinkTitle } from './fetch-title'
import { openCloudFiles, registerCloudFilesIpc } from './cloud-files-ipc'
import { allStates, focusFile, notifyWindowReleased, onWindowReleased, pageListens, stateForSender, setQuitting, trackPendingDisposal, type WindowState } from './state'
import { duringRestartHold } from './restart-holds'
import { writing } from './under-way'
import { saveReceiptPort } from './backup-helper/save-port'
import type { MainSaveReceipt } from './backup-helper/receipt-service'
import { basisAllows, isSaveBasis } from '../shared/save-basis'
import { e2eWriteHooksAllowed } from '../shared/e2e-write-hooks'
import { preserveVersion } from './preserve-version'
import { markdownNameProblem, newPathNameProblem } from './file-name-rules'
import { fileMutationName, fileMutationPath, fileMutationRecord, parseFileSaveInput } from './file-mutation-input'
import { assertRelativeWorkspacePath, DiskChangedUnderBuffer, DocumentChangedError, isRescuedEmptyWriteRefusal, NameTaken, type RescuedEmptyWriteRefusal, sanitiseFileName, SaveWithoutBasis, Workspace, type MarkdownFile } from './workspace'
import { listingEntryOf, type CollectionChanged } from '../shared/listing-patch'
import { RestoreNotCompletedError } from './restore-failure'
import { toggleAgentNoteTask } from './tasks'
import { parseFrontmatter } from './frontmatter'
import { addCollectionPieceTags, assertCollectionTags, collectionPattern, collectionStatus, createIndexNote, isUnderDir, listCollection, localCalendarDate, createPiece, unresolvedFolderPieces, setCollectionPieceMode, setCollectionPieceStatus } from './collection'
import { countedCollections, countedSettingKey, diaryCaptureRoot, DIARY_FOLDER_SETTING, invalidateCountedCollectionCache, isCountedCollection, isInsideDiaryRoot, parseCountedSettingKey, persistDiarySession, setCollectionCounted } from './diary'
import { DiaryCaptureTracker, DIARY_IDLE_MS } from './diary-capture'
import { ExplicitSessionRecorder, shouldIdleCloseExplicitSession, type ExplicitSessionOptions } from './explicit-session'
import { endRunningExplicitSessions } from './explicit-session-guard'
import type { ExplicitSessionEndReason, ExplicitSessionState } from '../shared/explicit-session'
import { normaliseCollectionStatus } from '../shared/collection-status'
import { OBJECTS_LESSON } from '../shared/example-files'
import { collectionQueryInvalidation, evaluateCollectionQuery, parseQuery } from './query-engine'
import { randomUUID } from 'node:crypto'
import { TURN_BACK_DESCRIPTION, createNestedFolio, recordFolioInstructionOwnership, turnBackIntoCollection } from './folio-conversion'
import { collectionLinks, createCollectionStub, previewCollectionStub, type StubInput } from './wikilinks'
import { validateCollectionStubIpcInput } from './collection-stub-ipc'
import { folioContaining, folioDirOf, folioPlace, invalidateFolioPlaces } from './folio-place'
import { proposePartTitles } from './folio-part-proposals'
import { invalidateFolioOrderFacts } from './folio-order-cache'
import { folioOutline, invalidateFolioOutlineFile, invalidateFolioOutlines } from './folio-outline'
import { resolveTabGroups, tabGroupPaths } from './tab-groups'
import { applyFolderFocus, describeFolderFocus, isFocusableFolder, restoreFolderFocus } from './folder-focus'
import { folioConfirmSummaryFromDraft } from '../shared/folio-confirm-summary'
import { MANIFEST_NAME, indexNotePath, assertManifestAbsent, folioPieces, orderEntriesByFolio, readManifest } from './folio'
import { registerPlanIpcHandlers } from './plan-ipc'
import { registerFolioDetailsIpc } from './folio-details-ipc'
import { registerFolioRoomIpc } from './folio-room-ipc'
import { registerFolioVersionsIpc } from './folio-versions-ipc'
import { registerFileVersionsIpc } from './file-versions-ipc'
import { registerFolioVersionExportIpc } from './folio-version-export-ipc'
import { registerFolioVersionImportIpc } from './folio-version-import-ipc'
import { registerFolioVersionDecideIpc } from './folio-version-decide-ipc'
import { windowOwner } from './folio-version-import'
import { compareFolioVersions } from './folio-version-compare'
import { defaultCompareSources, defaultReaderSources } from './folio-version-sources'
import { registerFolioAgentInstructionsIpc } from './folio-agent-instructions-ipc'
import { writeFolioAgentInstructions } from './folio-agent-instructions'
import { registerScoutIpcHandlers } from './scout-ipc'
import { registerResearchCaptureIpc } from './research-capture-ipc'
import { registerPlanProposalIpcHandlers } from './plan-proposal-ipc'
import { registerBoardMaterialIpcHandlers } from './board-material-ipc'
import { registerWidgetIpcHandlers } from './widget-ipc'
import { registerWidgetInsertHandlers } from './widget-insert'
import { createWidgetWatches } from './widget-watch'
import { registerWidgetOpenHandler } from './widget-open'
import { registerStandardWidgetHandlers } from './standard-widgets/ipc'
import { setAppSyncGrantStore, SyncGrantStore } from './standard-widgets/sync-grants'
import { readPieceSources } from './piece-sources'
import { BoardMaterialDesk } from './board-material-desk'
import { planRenameRepair } from './rename-repair'
import { followAgentRename, moveFile, previewRename, renameFile, renameFolder, RenameBatch, type RenameDoorDeps, type RenameFollow } from './rename-doors'
import { readDocumentBytesGuarded } from './guarded-document-read'
import type { PathIdentity } from './guarded-document-move'
import type { CommitTarget } from './guarded-document-write'
import { collectionNamingTitle, hasNewCollectionTitle, planCollectionName, preferredCollectionTitle, type AutoNameSave } from './collection-auto-name'
import { isUntitledPiece } from '../shared/collection-naming-title'
import { ScrapStore } from './scraps'
import { ScratchpadStore } from './scratchpad-store'
import { registerScratchLiveReads } from './scratchpad-live'
import { registerScratchpadIpc } from './scratchpad-ipc'
import { bindScratchpadExternalSettings } from './scratchpad-external'
import { configureScratchpadHolders, scratchpadHolder } from './scratchpad-holders'
import { isLosslessScrapId, listScrapsWithScratchpad } from './scrap-listing'
import { ChangeStore, isChangeJournalPath } from './changes'
import type { Change, ChangeScope } from './changes'
import { parseNewChangeInput, parseVersionSelection, parseWriterChangeInput, reviewEditClass, reviewName, reviewStatus } from './review-mutation-input'
import { humanAuthorForWorkspace, VersionStore, WRITEFLEX_AGENT_AUTHOR, WRITEFLEX_SELF_AUTHOR } from './versions'
import { FolioVersionStore } from './folio-versions'
import { listFolioVersions } from './folio-version-listing'
import type { AuthorIdentity, VersionScope } from './versions'
import { scanFolder, scanText } from './jumps'
import {
  attachTurnExecutions,
  buildE2EScriptedTurn,
  isRunAsIsInstruction,
  registryModels,
  runAsIsInstruction,
  WorkspaceAgent,
  type ScriptedStep,
  type ScriptedTurn,
  type ThinkingLevel,
} from './agent'
import { CollectionDigestRevisions } from './digest'
import { capabilityEnabled, removeFrontmatterKeys, setFrontmatterKeys } from './capabilities'
import { GuideProgressStore } from './guide-progress-store'
import { GUIDE_LINKS, isGuideLink } from './guide-connections'
import { TASK_GROUPS, type TaskGroup } from '../renderer/src/commands/command-task-groups'
import { resolveModelDefaults, type ResolvedModelDefaults, type SettingsStore, type SettingValue } from './settings'
import { historyRestoreCheckpoints, readVersionContent, replicaAwareReader, restoreVersionContent } from './version-content'
import { preserveDocumentVersion, replicaRestoreCheckpoints, replicaHistoryRoute, SyncReplicaSession } from './sync-replica-session'
import { replicaRecoveryDir } from './replica-save-cycles'
import { versionTextReader } from './cli/history-store'
import { compareVersionRange } from './version-compare'
import { saveInitialVersionOnClose, saveNamedVersion } from './save-version'
import { requestedVersionSave } from './requested-version-save'
import { RendererErrorLog, type RendererErrorInput } from './renderer-errors'
import { recordMainProcessDiagnostic } from './shutdown'
import { CLOSE_STEPS } from './window-close'
import { parseCloseCheckpointPaths, startCloseCheckpoints } from './close-checkpoints'
import { createWorkspaceWatcher } from './workspace-watcher'
import { registerVaultIpcHandlers } from './vault-ipc'
import { onVaultChanged, vaultStoreFor } from './vault-store'
import { VaultIndexService } from './vault-index-service'
import { SearchIndex } from './search-index'
import { previewSettingsFrom } from './vault-preview'
import { assertCollectionWritable, collectionWritesPaused } from './collection-write-gate'
import { OPERATIONS_SAVING_A_VERSION, RequestExecutor } from './request-executor'
import { folioVersionSaveWithApproval, requestedFolioVersionSave } from './requested-folio-version-save'
import { requestedRevisionImport, requestedRevisionWithdraw } from './requested-folio-revision'
import { folioSaveSheetFacts, type FolioSaveChangedAnswer, type FolioSheetStores } from './folio-version-sheet'
import { FolioSaveChanged } from './folio-version-save'
import { verifiedSnapshotHash } from './cli/history-store'
import { readBytes } from './cli/guarded-fs'
import type { CapabilityServices } from './verbs/verb-support'
import { readerClaimFor, releaseReaderClaim, readerReplyVisibility, repliesNeedServiceUpdate, startReaderNotesCollection } from './sharing-reader-notes-run'
import { outsideSummary, readerNoteOf } from './outside-change-fields'
import { batchTargets, orderOutsideBatch } from './outside-batch-review'
import { missingOutsideDocument } from './outside-batch-target'
import { readerReplyFor } from './sharing-reader-replies'
import { MAX_UNDECIDED_OUTSIDE_CHANGES, MAX_UNDECIDED_PER_SOURCE } from './cli/review-format'
import { OUTSIDE_SOURCES, type OutsideBulkAccept, type OutsideLook, type OutsideSource, type OutsideSummary } from '../shared/outside-source'
import { asFrontmatterForWindow } from './frontmatter-change'
import { REPLY_KEY_FOLDER, readReplyKey } from './reply-key'
import { watchRequestInbox } from './request-inbox-watch'
import { queueThenTurn, readyBeforeTurn, REQUEST_READINESS_WAIT_MS } from './collection-write-order'
import { AreaImageJournal } from './area-image-journal'
import { removeStaleTemporaryFiles } from './cli/stale-temporary-files'
import { normaliseRoot, resolveWorkspaceRoot, WorkspaceRootError } from './root-resolution'
import { isMarkdownPath } from './writeflex-url'
import { openDocumentLocation, type DocumentLocationRequest } from './document-location'
import { registerSwitcherIpcHandlers } from './vault-switcher-ipc'
import { rootPresences } from './vault-presence'
import type { WindowSwitchOutcome } from './window-switch'
import { classifyOpenPath } from './writeflex-url'
import {
  parseSkillApplyEditInput,
  parseSkillOpenForEditingInput,
  parseSkillProposeEditInput,
  type SkillsRegistry,
} from './skills'
import { ThreadIndex, ThreadManager, isThinkingLevel } from './threads'
import { readSoundFile, soundPackDir } from './sound-pack'
import { clipboardPayload, CLIPBOARD_KIND_LABELS } from './clipboard'
import { modelRegistryDiagnostic } from './model-diagnostics'
import { summariseModelRefresh, type ModelRefreshResult } from '../shared/model-refresh'
import {
  exportBundle,
  exportDocument,
  exportFolderToRemember,
  exportSaveDialogOptions,
  isExportFormat,
  LAST_EXPORT_FOLDER_KEY,
  suggestedName,
  type ExportFormat,
  type ExportOutcome,
} from './export'
import { exportBundleRequest, exportDocumentRequest } from './export-ipc'
import { captureExportDestination, CHOOSE_EXPORT_AGAIN, type ExportDestination } from './export-destination'
import { readTocDepthSource } from './export-toc-depth'
import { exportCollectionTitle, exportDocumentTitle } from './export-title'
import { startScreenLists, startScreenModel, withVaults, type StartScreenModel } from './start-screen-model'
import type { ExampleRemovalPreview, ExampleRemoveResult, ExampleRestoreResult } from './example-removal'

type SharedDeps = {
  skills: SkillsRegistry
  threadIndex: ThreadIndex
  authFilePath: string
  modelService: BridleModelService
  modelServiceReady: Promise<void>
  auth: BridleAuth
  resolvedDefaults: () => ResolvedModelDefaults
}
let shared: SharedDeps | null = null
function sharedDeps(): SharedDeps {
  if (!shared) throw new Error('IPC has not been registered yet.')
  return shared
}

/** The e2e scripted queue for one thread, created on first touch (stub or boot, whichever first). */
function queueForThread(queues: Map<string, ScriptedTurn[]>, threadId: string): ScriptedTurn[] {
  let queue = queues.get(threadId)
  if (!queue) {
    queue = []
    queues.set(threadId, queue)
  }
  return queue
}

export type OpenPathRouter = {
  openFolder: (state: WindowState, root: string) => Promise<void> // binds or delegates (Task 9 swaps impl)
  openFile: (state: WindowState, filePath: string, line?: number) => Promise<void>
  recents: () => Array<{ root: string; openedAt: number }>
  openRecent: (state: WindowState, root: string, options?: { newWindow?: boolean }) => Promise<void>
  /** Rebuild the app menu after the pinned list changes (File > Open Recent). */
  refreshMenu?: () => void
  /** Roots bound in any open window — admitted for pinning alongside recents. */
  openWorkspaceRoots?: () => string[]
  /** Replace a window by one on another root at the same place (vaults ticket 06, windows.ts `switchWindow`). */
  switchWindow?: (state: WindowState, root: string, focusFile: string | null) => Promise<WindowSwitchOutcome<WindowState>>
  /** A persisted recent or pin, or the shown Example collection at its fixed path. */
  isKnownRoot?: (root: string) => Promise<boolean>
  /** The start screen's two marked entries (ADR-0043). The renderer names a target, never a path. */
  example?: {
    /** The start screen's whole model, computed after the example check has resolved. */
    startScreen: () => Promise<StartScreenModel>
    open: (state: WindowState, target: 'guide' | 'collection') => Promise<void>
    /** Is the example shown, and is this window its own (the Guide's two questions). */
    /** `canRestore`: the example is not shown and may be brought back (it was removed, or never finished). */
    context: (state: WindowState) => Promise<{ shown: boolean; here: boolean; canRestore: boolean; removed: boolean; wantsTab: boolean }>
    /** Ticket 10. The path is the fixed one, held in main; nothing path-like is an argument. `sender` is
     *  main's own number for the asking window. `remove` takes the token its `removalPreview` returned
     *  to that same window (`example-removal.ts`, rule H) and nothing else from the renderer. */
    removalPreview: (sender: number) => Promise<ExampleRemovalPreview>
    remove: (token: unknown, sender: number) => Promise<ExampleRemoveResult>
    restore: () => Promise<ExampleRestoreResult>
    /** Open a chapter's lesson file in the example's window (a chapter name from the ten, validated here). */
    openChapter: (state: WindowState, chapter: TaskGroup | typeof OBJECTS_LESSON) => Promise<void>
  }
}

/** Ticket 08: a reader's note was decided or replied to; the collecting window sends it now, not at the next minute. */
function hearBackSoon(state: WindowState, change: Change): void {
  if (readerNoteOf(change)) void state.readerNotes?.look?.()
}

/** Send to a window's renderer only if the window still exists (windows can close mid-flow). */
function sendSafe(state: WindowState, channel: string, payload: unknown): void {
  // The two pushes that tell the app a collection or a file changed also drop the Folio-place answers.
  if (state.workspace && (channel === 'collection:changed' || channel === 'file:changed-on-disk')) {
    invalidateFolioPlaces(state.workspace.root)
    invalidateFolioOrderFacts(state.workspace.root)
    // Heading entries are checked by size, times and inode; only a named changed file is dropped outright.
    if (channel === 'file:changed-on-disk' && Array.isArray(payload)) {
      for (const changed of payload) if (typeof changed === 'string') invalidateFolioOutlineFile(state.workspace.root, changed)
    }
  }
  if (!state.window.isDestroyed()) state.window.webContents.send(channel, payload)
}

/** The existing Collection change push is the shared invalidation mechanism for all three Query
 * projections. Keep the legacy null event for the current Collection view and add path-addressed
 * Query invalidation for W1c–W1e consumers. */
let collectionRevision = 0
const collectionDigestRevisions = new CollectionDigestRevisions()

function collectionDigestRevision(root: string, dir: string): number {
  return collectionDigestRevisions.get(root, dir)
}

function bumpCollectionDigestRevisions(root: string, paths: string[]): void {
  collectionDigestRevisions.bump(root, paths)
}

/**
 * The common post-save notification point: every write the app makes to a piece (a save, an Accept,
 * a rename, a restore, an agent's turn) and every change the Workspace watcher sees ends here, with
 * the Workspace root and the paths written. Sharing's publisher (ticket 03) subscribes; a listener
 * never throws into a write.
 */
const documentsChangedListeners = new Set<(root: string, paths: readonly string[]) => void>()
export function onDocumentsChanged(listener: (root: string, paths: readonly string[]) => void): () => void {
  documentsChangedListeners.add(listener)
  return () => { documentsChangedListeners.delete(listener) }
}

/**
 * Sharing ticket 04: the app's own rename/move and Trash, told before the save signal above that
 * follows them, so a share follows its piece to the new path (and is never published at the old one),
 * and a piece sent to the Trash ends its shares. Workspace-relative paths, as the file IPC names them.
 */
const documentsMovedListeners = new Set<(root: string, from: string, to: string) => void>()
const documentsTrashedListeners = new Set<(root: string, paths: readonly string[]) => void>()
export function onDocumentsMoved(listener: (root: string, from: string, to: string) => void): () => void {
  documentsMovedListeners.add(listener)
  return () => { documentsMovedListeners.delete(listener) }
}
export function onDocumentsTrashed(listener: (root: string, paths: readonly string[]) => void): () => void {
  documentsTrashedListeners.add(listener)
  return () => { documentsTrashedListeners.delete(listener) }
}
function tellDocumentMoved(root: string, from: string, to: string): void {
  if (from === to) return
  for (const listener of documentsMovedListeners) {
    try { listener(root, from, to) } catch { /* a listener never breaks a rename */ }
  }
}
function tellDocumentsTrashed(root: string, paths: string[]): void {
  for (const listener of documentsTrashedListeners) {
    try { listener(root, paths) } catch { /* a listener never breaks a Trash */ }
  }
}
/** Every window on `state`'s folder re-lists its Scratchpad (and the scraps views that read it). */
function announceScratchpad(state: WindowState): void {
  const root = state.workspace?.root
  if (!root) return
  for (const other of allStates()) {
    if (other.workspace?.root !== root) continue
    sendSafe(other, 'scratchpad:changed', null)
    sendSafe(other, 'scraps:changed', null)
  }
}
function notifyDocumentMoved(state: WindowState, from: string, to: string): void {
  if (state.workspace) tellDocumentMoved(state.workspace.root, from, to)
}
/**
 * Sharing ticket 04 (ruling R-H): what the agent's file services tell, as the app's own rename does:
 * a rename before the save signal that follows it (verbs `housekeeping.rename_file` calls
 * `onFileRenamed` before it repairs and notifies), and the paths it wrote.
 */
const folioFlushRequests = new Map<string, { sender: number; done: (saved: boolean) => void }>()

function prepareFolioInstructions(
  state: WindowState, dir: string, workspace = state.workspace, generation = state.bindGeneration,
): Promise<void> {
  if (!workspace) return Promise.reject(new Error('Open a workspace first.'))
  const current = () => state.workspace === workspace && state.bindGeneration === generation
  const workspaceChanged = () => new Error('The workspace changed while preparing Folio instructions. Try Make Folio again.')
  if (!current()) return Promise.reject(workspaceChanged())
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const timer = setTimeout(() => finish(false), 10_000)
    const finish = (saved: boolean): void => {
      clearTimeout(timer)
      folioFlushRequests.delete(id)
      if (!current()) reject(workspaceChanged())
      else if (saved) resolve()
      else reject(new Error('Save any open AGENTS.md and CLAUDE.md editors before changing this Folio. The instructions could not be saved; nothing was changed.'))
    }
    folioFlushRequests.set(id, { sender: state.window.webContents.id, done: finish })
    sendSafe(state, 'folio:flush-requested', { id, dir })
  })
}

/**
 * The agent's Folio version verbs (verbs/folio-versions.ts), bound to this window's Collection at the
 * time of the call: the window's own stores and the agent serving it now, never a snapshot taken
 * earlier. The save is the same function a requested `save-folio-version` runs and it settles nothing.
 */
function folioVersionServices(state: WindowState): { folioVersions?: NonNullable<CapabilityServices['folioVersions']> } {
  return {
    folioVersions: {
      list: async (dir) => {
        if (!state.workspace) throw new Error('No Collection is open in this window.')
        return listFolioVersions(state.workspace, new FolioVersionStore(state.workspace), dir)
      },
      compare: async (dir, from, to) => {
        if (!state.workspace) throw new Error('No Collection is open in this window.')
        return compareFolioVersions(defaultCompareSources(state.workspace), dir, from, to)
      },
      save: async (input) => {
        const workspace = state.workspace
        const versions = state.versions
        const changes = state.changes
        if (!workspace || !versions || !changes) throw new Error('No Collection is open in this window.')
        const bound = state.bindGeneration
        return requestedFolioVersionSave({
          workspace, versions, changes, live: () => state.bindGeneration === bound && state.workspace === workspace,
          agent: async () => (state.bindGeneration === bound ? state.agentReady ?? null : null),
          author: async () => WRITEFLEX_AGENT_AUTHOR,
          onSaved: () => sendSafe(state, 'versions:changed', null),
        })({ ...input, author: WRITEFLEX_AGENT_AUTHOR }, async () => {})
      },
      importRevision: async (input) => {
        const bound = revisionBinding(state)
        return requestedRevisionImport(bound)({ ...input, by: WRITEFLEX_AGENT_AUTHOR.name }, async () => {})
      },
      withdrawRevision: async (id) => requestedRevisionWithdraw(revisionBinding(state))(id, async () => {}),
    },
  }
}

/** The binding of this window's Collection for a revision import or withdrawal by the in-app agent: stores, snapshot agent and `live`, captured when the call begins. */
function revisionBinding(state: WindowState): Parameters<typeof requestedRevisionImport>[0] {
  const workspace = state.workspace
  const versions = state.versions
  const changes = state.changes
  if (!workspace || !versions || !changes) throw new Error('No Collection is open in this window.')
  const bound = state.bindGeneration
  return {
    workspace, versions, changes, live: () => state.bindGeneration === bound && state.workspace === workspace,
    agent: async () => (state.bindGeneration === bound ? state.agentReady ?? null : null),
    author: async () => WRITEFLEX_AGENT_AUTHOR,
    onSaved: () => { sendSafe(state, 'versions:changed', null); sendSafe(state, 'changes:changed', null) },
  }
}

/** What follows a document to its new name in this window (rename-doors.ts). Each never fails a rename. */
function renameFollow(state: WindowState): RenameFollow {
  return {
    // Never fails a rename: a Change left on the old path closes with its reason at accept.
    ledger: async (from, to) => {
      // A synced Collection's pending save version follows the document to its new name.
      state.syncReplicas?.cycles.renamed(from, to)
      try {
        if (await state.changes?.followRename(from, to)) sendSafe(state, 'changes:changed', null)
      } catch (error) {
        void recordMainProcessDiagnostic('outside-changes.rename-not-followed', { from, to, message: error instanceof Error ? error.message : String(error) })
      }
    },
    // The floating Scratchpad's items follow their document (spec §7.7).
    scratchpad: async (from, to) => {
      try {
        if (state.scratchpad && (await state.scratchpad.followRename(from, to)) > 0) announceScratchpad(state)
      } catch (error) {
        void recordMainProcessDiagnostic('scratchpad.rename-not-followed', { from, to, message: error instanceof Error ? error.message : String(error) })
      }
    },
    sharing: (from, to) => notifyDocumentMoved(state, from, to),
  }
}
export function agentFileServices(state: WindowState): { prepareFolioInstructions: (dir: string) => Promise<void>; trashFile: (absolute: string) => Promise<void>; onFileRenamed: (from: string, to: string) => Promise<void>; onVersionHistoryChanged: () => void; notifyFilesChangedOnDisk: (paths: string[]) => void; folioVersions?: NonNullable<CapabilityServices['folioVersions']> } {
  const { workspace, bindGeneration } = state
  return {
    ...folioVersionServices(state),
    onVersionHistoryChanged: () => sendSafe(state, 'versions:changed', null),
    prepareFolioInstructions: (dir) => prepareFolioInstructions(state, dir, workspace, bindGeneration),
    trashFile: (absolute) => writing(shell.trashItem(absolute)),
    // The agent's rename moves the Scratchpad's items with the document and tells sharing, as the app's own rename does.
    onFileRenamed: (from, to) => followAgentRename(renameFollow(state), from, to),
    notifyFilesChangedOnDisk: (paths) => {
      notifyCollectionChanged(state, paths)
      sendSafe(state, 'file:changed-on-disk', paths)
    },
  }
}
/** Sharing ticket 04 (ruling R-D): a Collection bound to a window (opened, or opened again): its shares are looked at. */
const workspaceOpenedListeners = new Set<(root: string) => void>()
export function onWorkspaceOpened(listener: (root: string) => void): () => void {
  workspaceOpenedListeners.add(listener)
  return () => { workspaceOpenedListeners.delete(listener) }
}
/** Editor receipts (backup-helper/receipt-service.ts): a window was bound to a Collection (another one or the same one
 *  again), so the window's receipt owner is retired, whether or not any receipt arrived in between. */
const workspaceBoundListeners = new Set<(webContentsId: number) => void>()
export function onWindowWorkspaceBound(listener: (webContentsId: number) => void): () => void {
  workspaceBoundListeners.add(listener)
  return () => { workspaceBoundListeners.delete(listener) }
}
function notifyDocumentsTrashed(state: WindowState, paths: string[]): void {
  if (state.workspace) tellDocumentsTrashed(state.workspace.root, paths)
}
const sharingIdentityChangedListeners = new Set<(root: string) => void>()
export function onSharingIdentityChanged(listener: (root: string) => void): () => void {
  sharingIdentityChangedListeners.add(listener)
  return () => { sharingIdentityChangedListeners.delete(listener) }
}

/**
 * Sharing ticket 04: what the workspace watcher saw change outside WriteFlex, told before the save
 * signal for the same paths, so a shared piece that vanished is held (moved or ended) rather than
 * published (sharing-outside-changes.ts).
 */
const documentsChangedOutsideListeners = new Set<(root: string, paths: readonly string[]) => void>()
/** The Mac woke (powerMonitor 'resume', index.ts): sync may have delivered while it slept. Reconcile every
 *  synced Collection open in a window; nothing waits for it. */
export function reconcileSyncedCollectionsAfterWake(): void {
  for (const state of allStates()) void state.syncReplicas?.reconcile()
}

export function onDocumentsChangedOutside(listener: (root: string, paths: readonly string[]) => void): () => void {
  documentsChangedOutsideListeners.add(listener)
  return () => { documentsChangedOutsideListeners.delete(listener) }
}

/** The vault index per root (ticket 0.25-02); created in registerIpc, where userData is known. */
let vaultIndexService: VaultIndexService | null = null
const vaultIndexTimers = new WeakMap<WindowState, ReturnType<typeof setTimeout>>()
/** How long a burst of changes settles before the vault index is recomputed and pushed. */
const VAULT_INDEX_SETTLE_MS = 250

/** A change in a root the renderer has asked about: drop the stale index, recompute after the burst
 *  settles, and push the new one as `vault:index-changed`. */
function scheduleVaultIndexRecompute(state: WindowState, paths: string[]): void {
  const workspace = state.workspace
  if (!vaultIndexService || !workspace || !vaultIndexService.known(workspace.root)) return
  vaultIndexService.invalidate(workspace.root, paths)
  const pending = vaultIndexTimers.get(state)
  if (pending) clearTimeout(pending)
  vaultIndexTimers.set(state, setTimeout(() => {
    vaultIndexTimers.delete(state)
    if (!vaultIndexService || state.workspace !== workspace) return
    void vaultIndexService.get(workspace)
      .then((index) => { if (state.workspace === workspace) sendSafe(state, 'vault:index-changed', index) })
      .catch((error: unknown) => recordMainProcessDiagnostic('vault.index.failed', {
        root: workspace.root,
        message: error instanceof Error ? error.message : String(error),
      }))
  }, VAULT_INDEX_SETTLE_MS))
}

/** The app's answer for a refused document save (the renderer's own, App.tsx bulk route): the status route says it
 *  when the file changed under its plan (D-STA-1). */
export const STATUS_SAVE_REFUSED = 'Could not save this document. Try again.'

/**
 * `ownSave` is the one case the renderer may answer without re-listing the folder: the editor saved a
 * document in place (file:save, same path), and this is its fresh listing entry. Every other change
 * says nothing and the renderer re-pulls the whole listing as before.
 */
const collectionBatches = new CollectionChangeBatches<WindowState>()
const collectionMoveBatches = new WeakMap<WindowState, RenameBatch>()

function notifyCollectionChanged(state: WindowState, paths: string[] = [], ownSave?: MarkdownFile, fromSync = false): void {
  if (!fromSync && state.workspace) for (const path of paths) gitSyncSaved(state.workspace.root, path)
  if (collectionBatches.collect(state, paths)) return
  scheduleVaultIndexRecompute(state, paths)
  if (state.workspace && paths.length > 0) {
    for (const listener of documentsChangedListeners) {
      try { listener(state.workspace.root, paths) } catch { /* a listener never breaks a write */ }
    }
  }
  if (state.workspace) {
    invalidateCountedCollectionCache(state.workspace.root)
    bumpCollectionDigestRevisions(state.workspace.root, paths)
    // Renamed, trashed, restored or created paths: their heading entries go (the stamp covers the rest).
    for (const changed of paths) invalidateFolioOutlineFile(state.workspace.root, changed)
  }
  collectionRevision += 1
  const change: CollectionChanged | null = ownSave ? { ownSave: listingEntryOf(ownSave) } : null
  sendSafe(state, 'collection:changed', change)
  sendSafe(state, 'collection:query-changed', collectionQueryInvalidation(paths))
}

function configureWorkspaceWatcher(state: WindowState, enabled: boolean): void {
  state.workspaceWatcher?.dispose()
  state.workspaceWatcher = null
  if (!state.workspace || state.window.isDestroyed()) return
  // Bound to this Workspace: the session is looked up when an event comes (the watcher is made before the
  // session on opening), and only a session of this same Workspace is given it.
  const workspace = state.workspace
  const replicas = (): SyncReplicaSession | null => {
    const session = state.workspace === workspace ? state.syncReplicas : null
    return session?.workspace === workspace && session.open ? session : null
  }
  // A OneDrive Collection's replica records and objects that sync delivers go to the session alone, in
  // either display setting; they never reach the listing or the banner. Undefined for other Collections.
  const history = replicaHistoryRoute(workspace, replicas)
  if (!enabled) {
    // "Watch outside changes" is a display preference. A OneDrive Collection's versions and reconciliation
    // still need to see what sync delivers (contract rule 6), so it gets a watcher that only does that:
    // no banner, no listing refresh. No other Collection gets one, as before.
    if (!state.syncReplicas) return
    try {
      state.workspaceWatcher = createWorkspaceWatcher(workspace, (paths) => { void replicas()?.arrived(paths) }, undefined, history)
    } catch (error) {
      recordMainProcessDiagnostic('workspace.watcher.failed', {
        windowId: state.window.webContents.id,
        root: state.workspace.root,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }
  try {
    state.workspaceWatcher = createWorkspaceWatcher(workspace, (paths) => {
      // An external edit (another agent in the same folder) must invalidate the Query projections
      // — Board and query objects — as well as the Collection view, then raise the disk-notice banner.
      // The search content cache drops the same paths so the next query re-reads them.
      state.workspace?.searchIndex.invalidate(paths)
      // A synced Collection (OneDrive): keep this Mac's last save and what arrived as versions, then
      // reconcile copies sync made (sync-replica-session.ts). Never delays the notice below.
      void replicas()?.arrived(paths)
      if (state.workspace) {
        for (const listener of documentsChangedOutsideListeners) {
          try { listener(state.workspace.root, paths) } catch { /* a listener never breaks the watcher */ }
        }
      }
      notifyCollectionChanged(state, paths)
      sendSafe(state, 'file:changed-on-disk', paths)
    }, undefined, history, () => {
      for (const listener of sharingIdentityChangedListeners) {
        try { listener(workspace.root) } catch { /* one listener never breaks the watcher */ }
      }
    })
  } catch (error) {
    recordMainProcessDiagnostic('workspace.watcher.failed', {
      windowId: state.window.webContents.id,
      root: state.workspace.root,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

function syncWorkspaceWatcherSetting(settings: SettingsStore): void {
  const enabled = settings.get('workspace.watchExternalChanges') !== false
  for (const state of allStates()) configureWorkspaceWatcher(state, enabled)
}

/** Native confirm for user-invoked Make Folio, showing the drafted manifest before it is written.
 *  Native sheets aren't drivable by Playwright, so under the e2e flag it auto-confirms (env
 *  WRITEFLEX_E2E_FOLIO='cancel' declines) — the same e2e-fence pattern the agent:stub seam uses. */
async function confirmMakeFolio(state: WindowState, dir: string, draft: string, warning?: string): Promise<boolean> {
  if (process.env.WRITEFLEX_E2E === '1') return process.env.WRITEFLEX_E2E_FOLIO !== 'cancel'
  return askConfirm(state.window, {
    title: `Make ${dir || 'this folder'} a Folio?`,
    detail: folioConfirmSummaryFromDraft(draft, warning),
    recover: 'You can turn it back into a collection later; Undo restores the folder as it was.',
    confirmLabel: 'Create Folio',
    tone: 'neutral',
  })
}

/** After an asynchronous confirm card (R11): the window must still have the folder the card was asked about open. */
function assertSameWorkspaceAfterConfirm(state: WindowState, ws: Workspace): void {
  if (state.workspace !== ws) throw new Error('The folder changed while the card was open. Nothing was changed.')
}

/** What the last look at the request inbox did, per window, for `changes:outside-summary`. Cleared when the window is bound again. */
const outsideLooks = new WeakMap<WindowState, OutsideLook>()

/** The e2e write hooks below (another program writing between a write and its readback) run only in an
 *  unpackaged build with the e2e flag set, as example-collection.ts gates its own (review S1). */
function e2eHooksAllowed(): boolean {
  return e2eWriteHooksAllowed(process.env, app.isPackaged)
}

let areaImageJournal: AreaImageJournal | undefined

/** Registers every IPC handler and returns cleanup hooks the WindowManager calls on window close. */
export function registerIpc(
  router: OpenPathRouter,
  settings: SettingsStore,
  skills: SkillsRegistry,
  hooks?: {
    appVersionLabel?: string; onSettingChanged?: (key: string) => void; soundPackDir?: string; guide?: GuideProgressStore; /** The Guide's Zotero row: is Zotero's database on this Mac (index.ts supplies the probe). */ zoteroFound?: () => boolean
    /** Whether an IPC event comes from the Settings window's own page (settings-host.ts); the whole event, never just its sender. */
    isSettingsSender?: (event: Electron.IpcMainInvokeEvent) => boolean
    /** The Settings window's page, when open: it hears the sign-in flow's events too. */
    settingsWebContents?: () => Electron.WebContents | null
    onAuthChanged?: () => void
  },
): {
  evictWindow: (webContentsId: number) => void
  dispose: () => Promise<void>
  /** Git sync's periodic checks and bounded quit attempt; the app's start-up and quit sequence (index.ts) drive them. */
  gitSync: GitSyncLifecycle
  /** The agent's credential store (userData/auth.json), for Accounts and keys (key-slots.ts). */
  auth: BridleAuth
  /** Preferences changed outside a window's own `wf-settings:set` (the Settings window, the CLI, an import): tell every window. */
  preferencesChanged: (keys: readonly string[]) => void
} {
  // bindWorkspace is a separate export the WindowManager calls; these app-wide services reach it
  // through the module seam rather than a widened signature (registerIpc always runs first at boot).
  const unsubscribeFolioIdentityMoves = onDocumentsMoved((root, from, to) => {
    if (!settings.followFolioIdentityMove(root, from, to)) {
      for (const state of allStates()) if (state.workspace?.root === root) sendSafe(state, 'window:status', 'The folder moved, but its completed chapter-linking state could not be saved.')
    }
  })
  const gitSync = registerGitSync(settings, (state, paths) => notifyCollectionChanged(state, paths, undefined, true))
  const disposeConfirmIpc = registerConfirmIpc()
  areaImageJournal = new AreaImageJournal(join(app.getPath('userData'), 'area-image-receipts'))
  const authFilePath = resolve(join(app.getPath('userData'), 'auth.json'))
  const vaultIndexDir = join(app.getPath('userData'), 'vault-index')
  vaultIndexService = new VaultIndexService({ cacheDir: vaultIndexDir })
  const rendererErrors = new RendererErrorLog(join(app.getPath('userData'), 'renderer-errors.log'), () => app.getVersion())
  const auth = BridleAuth.file(authFilePath)
  const modelService = createModelService({ auth, appDataDir: app.getPath('userData') })
  let discoveryNotice: string | null = null
  const projectModels = () => {
    const { all, available } = registryModels(modelService)
    return {
      catalogue: all,
      models: process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1' ? all : available,
    }
  }
  const unsubscribeModels = modelService.onChange((_models, outcome) => {
    discoveryNotice = outcome.discovery === 'failed'
      ? `Model refresh failed: ${outcome.reason ?? 'provider-error'}.`
      : null
    const payload = {
      ...projectModels(), discovery: outcome.discovery, at: outcome.at,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      modelsChecked: modelService.lastDiscovery(),
    }
    for (const state of allStates()) {
      sendSafe(state, 'agent:models-changed', {
        ...payload, modelNotice: discoveryNotice ?? state.threads?.activeModelNotice() ?? null,
      })
    }
  })
  const modelServiceReady = modelService.refresh().then(() => undefined)
  // Coalesce repeated mouse/keyboard opens while discovery is still in flight.
  let pickerRefresh: Promise<void> | null = null
  ipcMain.handle('agent:models-picker-opened', async (event) => {
    stateForSender(event.sender.id) // only a registered WriteFlex window may trigger discovery
    await modelServiceReady
    if (pickerRefresh) return pickerRefresh
    // Bridle owns the hourly freshness rule; a failed or empty discovery is never fresh, so it retries.
    pickerRefresh = modelService.refreshModels().then(() => undefined).finally(() => { pickerRefresh = null })
    return pickerRefresh
  })
  // "Refresh models" (palette, picker, Settings): a forced refresh that reports the diff. Bridle bounds
  // it (joins a forced check in flight; reuses a successful one for ~10 s), so a renderer cannot
  // turn repeated invokes into a provider-request burst.
  ipcMain.handle('agent:models-refresh', async (event): Promise<ModelRefreshResult> => {
    stateForSender(event.sender.id) // only a registered WriteFlex window may force discovery
    await modelServiceReady
    return summariseModelRefresh(await modelService.refreshModels({ force: true }))
  })
  const resolvedDefaults = () => {
    const explicit = settings.modelDefaults()
    const defaults = resolveModelDefaults(explicit)
    return explicit.modelId ? defaults : { ...defaults, model: { ...defaults.model, id: modelService.recommendedModel(defaults.model.provider) ?? defaults.model.id } }
  }
  shared = {
    skills,
    threadIndex: new ThreadIndex(join(app.getPath('userData'), 'threads', 'index.json')),
    authFilePath,
    modelService,
    modelServiceReady,
    auth,
    resolvedDefaults,
  }
  // Bridle auth migration (0.7a, D1): ONE app-wide broker on the framework's
  // bridle.auth:* channels. Auth state is global — interactive login events
  // broadcast to every window, so a Settings window in window B stays truthful
  // about a sign-in started in window A. Storage stays userData/auth.json so the
  // shared agent-side BridleAuth observes the same credential changes.
  // Signing in, out and saving a key change Accounts and keys, so only the Settings window may ask
  // (shared settings, 2026-10-20): the main window's sign-in buttons open Settings at Accounts. The
  // provider list stays readable from every window (the agent panel and the Guide show who is connected).
  const isSettingsSender = (event: unknown): boolean => Boolean(hooks?.isSettingsSender?.(event as Electron.IpcMainInvokeEvent))
  const authRegistration = registerWriteFlexAuth(settingsWindowOnlyAuth(ipcMain, isSettingsSender), auth, {
    openExternal: (url) => void shell.openExternal(url),
    emit: (event) => {
      for (const state of allStates()) sendSafe(state, 'bridle.auth:event', event)
      const settingsPage = hooks?.settingsWebContents?.()
      if (settingsPage && !settingsPage.isDestroyed()) settingsPage.send('bridle.auth:event', event)
    }
  }, () => hooks?.onAuthChanged?.())
  const requireWorkspace = (state: WindowState) => {
    if (!state.workspace) throw new Error('No Workspace is open in this window.')
    return state.workspace
  }
  const diaryContext = (state: WindowState, diaryRoot: string) => {
    const diaryWorkspace = allStates().find((candidate) => candidate.workspace?.root === diaryRoot)?.workspace ?? undefined
    return {
      ...(state.workspace ? { sourceWorkspace: state.workspace } : {}),
      ...(diaryWorkspace ? { diaryWorkspace } : {}),
    }
  }
  const persistDiaryRecord = async (state: WindowState, record: ReturnType<DiaryCaptureTracker['close']>) => {
    if (!record || !state.diaryRoot) return
    const result = await persistDiarySession(state.diaryRoot, record, diaryContext(state, state.diaryRoot))
    if (result.error) sendSafe(state, 'diary:error', result.error)
  }
  const publishExplicitSession = (state: WindowState, session: ExplicitSessionState | null) => {
    sendSafe(state, 'diary:session', session)
  }
  const publishSessionMessage = (state: WindowState, message: string) => {
    sendSafe(state, 'diary:session-message', message)
  }
  const publishAutomaticSession = (state: WindowState, active: boolean) => {
    sendSafe(state, 'diary:automatic-session', active)
  }
  const closeDiaryCapture = async (state: WindowState) => {
    if (state.diaryIdleTimer) clearTimeout(state.diaryIdleTimer)
    state.diaryIdleTimer = null
    const record = state.diaryCapture?.close() ?? null
    await persistDiaryRecord(state, record)
    publishAutomaticSession(state, false)
  }
  const closeExplicitSession = async (state: WindowState, reason: ExplicitSessionEndReason, announce = true) => {
    if (state.diaryIdleTimer) clearTimeout(state.diaryIdleTimer)
    state.diaryIdleTimer = null
    if (state.explicitDurationTimer) clearTimeout(state.explicitDurationTimer)
    state.explicitDurationTimer = null
    if (state.explicitCompletionTimer) clearTimeout(state.explicitCompletionTimer)
    state.explicitCompletionTimer = null
    const closed = state.explicitSession?.close(reason) ?? null
    if (!closed) return null
    await persistDiaryRecord(state, closed.record)
    publishExplicitSession(state, closed.session)
    if (reason === 'duration') {
      state.explicitCompletionTimer = setTimeout(() => {
        state.explicitCompletionTimer = null
        state.explicitSession = null
        publishExplicitSession(state, null)
      }, 10_000)
    }
    if (announce && reason === 'manual') publishSessionMessage(state, closed.record ? 'Session ended' : 'Session ended — nothing recorded (no edits).')
    if (announce && reason === 'duration' && !closed.record) publishSessionMessage(state, 'Session ended — nothing recorded (no edits).')
    state.diaryRoot = null
    return closed.session
  }
  const armDiaryIdleClose = (state: WindowState) => {
    if (state.diaryIdleTimer) clearTimeout(state.diaryIdleTimer)
    if (state.explicitSession?.state()?.durationMs !== null && state.explicitSession?.active) {
      state.diaryIdleTimer = null
      return
    }
    const e2eDelay = process.env.WRITEFLEX_E2E === '1' ? Number(process.env.WRITEFLEX_E2E_DIARY_IDLE_MS) : NaN
    const delay = Number.isFinite(e2eDelay) && e2eDelay >= 0 ? e2eDelay : DIARY_IDLE_MS
    state.diaryIdleTimer = setTimeout(() => {
      state.diaryIdleTimer = null
      if (state.explicitSession?.active) void closeExplicitSession(state, 'idle')
      else {
        void persistDiaryRecord(state, state.diaryCapture?.close() ?? null)
        publishAutomaticSession(state, false)
      }
    }, delay)
  }
  let countedListCache: { key: string; value: Promise<Awaited<ReturnType<typeof countedCollections>>[]> } | null = null
  const knownCountedCollections = async () => {
    const roots = new Set([
      ...settings.recents().map((recent) => recent.root),
      ...allStates().flatMap((state) => state.workspace ? [state.workspace.root] : []),
    ])
    const orderedRoots = [...roots].sort()
    const key = `${collectionRevision}:${orderedRoots.join('\0')}`
    if (countedListCache?.key === key) return (await countedListCache.value).flat().sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root) || a.dir.localeCompare(b.dir))
    const lists = Promise.all(orderedRoots.map(async (root) => {
      try { return statSync(root).isDirectory() ? await countedCollections(new Workspace(root)) : [] } catch { return [] }
    }))
    countedListCache = { key, value: lists }
    return (await lists).flat().sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root) || a.dir.localeCompare(b.dir))
  }
  // The agent boots in the BACKGROUND after a Workspace binds (the editor is usable immediately);
  // agent-needing calls await the in-flight creation rather than failing during the boot window.
  const requireAgent = async (state: WindowState) => {
    if (state.agent) return state.agent
    if (state.agentReady) return state.agentReady
    throw new Error('No agent for this window (open a Workspace first).')
  }
  const requireScraps = (state: WindowState) => {
    if (!state.scraps) throw new Error('No Scraps store for this window (open a Workspace first).')
    return state.scraps
  }
  const requireChanges = (state: WindowState) => {
    if (!state.changes) throw new Error('No Change Ledger for this window (open a Workspace first).')
    return state.changes
  }
  const requireVersions = (state: WindowState) => {
    if (!state.versions) throw new Error('No Version journal for this window (open a Workspace first).')
    return state.versions
  }
  const workspaceState = async (state: WindowState) => {
    const { workspace, cloudFiles } = state
    if (!workspace) return { root: null, files: [], folders: [], assetBaseUrl: null }
    const listing = await workspace.listFilesAndFolders()
    cloudFiles?.listed(listing.files)
    return { root: workspace.root, ...listing, assetBaseUrl: `wf-asset://${state.assetToken}` }
  }
  const agentState = async (state: WindowState) => {
    // `catalogue` is the shared full registry (for naming a signed-out selection, M7); `models`
    // stays credential-filtered (the select's options). Present in both branches — Settings can
    // open before the agent boots and must still name the stored model. `thread` names the ACTIVE
    // thread (0.7b B1) so the panel can wear its skill (banner, composer copy — B4).
    const record = state.threads?.activeRecord() ?? null
    const thread = record
      ? { id: record.id, kind: record.kind, ...(record.skillName ? { skillName: record.skillName } : {}), title: record.title }
      : null
    // The active thread's boot failure, as human copy (ThreadSkillGoneError etc) — the renderer's
    // designed notice for a thread that could not start (never a silent chat fallback).
    const threadError = state.threads?.activeBootError() ?? null
    const defaults = resolvedDefaults()
    const agent = state.agent
    if (!agent) {
      // A thread that CANNOT boot (missing/malformed skill), or that waits for a model choice ("ask
      // first"), still shows its history: the persisted session file is read directly, so the notice
      // arrives with the transcript, not an empty pane.
      const messages = thread && state.threads ? await state.threads.activeIdleTranscript() : []
      await modelServiceReady
      // "Ask first": the chat names the model it wanted and offers the other providers' models.
      const choice = state.threads?.activeModelChoice() ?? null
      return {
        available: false, messages, suggestions: [], pendingApprovals: [], model: choice ? record?.model ?? null : null, ...projectModels(),
        thinking: record?.thinkingLevel ?? 'medium', defaults, thread, threadError,
        modelNotice: discoveryNotice ?? state.threads?.activeModelNotice() ?? null, modelsChecked: modelService.lastDiscovery(),
        modelChoice: choice ? { candidates: choice.candidates } : null,
      }
    }
    const { catalogue, models } = projectModels()
    return {
      available: true,
      messages: attachTurnExecutions(agent.messages(), state.threads?.activeTurnRecords() ?? []),
      suggestions: await agent.suggestions(),
      pendingApprovals: agent.pendingApprovals(),
      model: process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
        ? record?.model ?? null // the scripted provider cannot adopt real registry models
        : agent.currentModel() ?? record?.model ?? null,
      models,
      catalogue,
      thinking: agent.thinkingLevel(),
      defaults,
      thread,
      threadError,
      modelNotice: discoveryNotice ?? state.threads?.activeModelNotice() ?? null,
      modelsChecked: modelService.lastDiscovery(),
      modelChoice: null,
    }
  }

  ipcMain.handle('diagnostics:renderer-error', (_event, input: RendererErrorInput) => rendererErrors.capture(input))
  ipcMain.handle('diagnostics:reload-renderer', (event) => { event.sender.reload() })

  ipcMain.handle('workspace:open-dialog', async (event, droppedPath?: string) => {
    const state = stateForSender(event.sender.id)
    if (typeof droppedPath === 'string' && droppedPath.length > 0) {
      const kind = classifyOpenPath(droppedPath)
      if (kind === 'folder') await router.openFolder(state, droppedPath)
      else if (kind === 'file') await router.openFile(state, droppedPath)
      return workspaceState(state)
    }
    const result = await dialog.showOpenDialog(state.window, {
      title: 'Open Folder or Markdown File',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const picked = result.filePaths[0]
    if (statSync(picked).isDirectory()) await router.openFolder(state, picked)
    else await router.openFile(state, picked)
    return workspaceState(state)
  })
  ipcMain.handle('assets:pick-image', async (event) => {
    const state = stateForSender(event.sender.id)
    const result = await dialog.showOpenDialog(state.window, {
      title: 'Insert Image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif'] }],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const source = result.filePaths[0]!
    return requireWorkspace(state).saveNamedImage(await readFile(source), source.split('/').at(-1) ?? `image${extname(source)}`)
  })
  const imagePayload = (input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid image payload.')
    const candidate = input as { bytes?: unknown; ext?: unknown }
    if (typeof candidate.ext !== 'string') throw new Error('Invalid image extension.')
    if (!(candidate.bytes instanceof Uint8Array) && !(candidate.bytes instanceof ArrayBuffer)) {
      throw new Error('Invalid image bytes.')
    }
    const bytes = candidate.bytes instanceof Uint8Array ? candidate.bytes : new Uint8Array(candidate.bytes)
    if (candidate.ext.toLowerCase() === 'png') {
      const signature = [137, 80, 78, 71, 13, 10, 26, 10]
      if (bytes.length > 16 * 1024 * 1024) throw new Error('The PNG is larger than 16 MiB.')
      if (!signature.every((byte, index) => bytes[index] === byte)) throw new Error('The PNG signature is invalid.')
    }
    return { bytes, ext: candidate.ext }
  }
  ipcMain.handle('assets:save-image', async (event, input: unknown) => {
    const { bytes, ext } = imagePayload(input)
    return requireWorkspace(stateForSender(event.sender.id)).saveImage(bytes, ext)
  })
  const pendingAreaImages = new WeakMap<Electron.WebContents, Map<string, ((inserted: boolean) => Promise<void>) | null>>()
  ipcMain.handle('assets:prepare-area-image', async (event, bytes: unknown, root: unknown) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid Area image owner.')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    if (workspace.root !== root) throw new Error('The destination Collection changed before the Area image could be saved.')
    const image = imagePayload({ bytes, ext: 'png' })
    let pending = pendingAreaImages.get(event.sender)
    if (!pending) pendingAreaImages.set(event.sender, pending = new Map())
    if (pending.size >= 16) throw new Error('Too many Area drops are in progress.')
    const receipt = randomUUID()
    // Reserve an entry before saving so concurrent drops share the same limit.
    pending.set(receipt, null)
    try {
      const { path, keep, discard } = await workspace.prepareAreaImage(image.bytes)
      if (state.workspace !== workspace) {
        await discard()
        throw new Error('The destination Collection changed while the Area image was saved.')
      }
      pending.set(receipt, async (inserted) => {
        if (inserted) keep()
        else await discard()
      })
      return { path, receipt }
    } catch (error) {
      pending.delete(receipt)
      throw error
    }
  })
  ipcMain.handle('assets:finish-area-image', async (event, receipt: unknown, inserted: unknown) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame
      || typeof receipt !== 'string' || typeof inserted !== 'boolean') throw new Error('Invalid Area image receipt.')
    const pending = pendingAreaImages.get(event.sender)
    const finish = pending?.get(receipt)
    if (!pending || !finish) throw new Error('The Area image receipt is missing.')
    pending.delete(receipt)
    await finish(inserted)
  })
  ipcMain.handle('workspace:context', async (event) => {
    const state = stateForSender(event.sender.id)
    // The shortcut-at-launch spec presses a key before the renderer knows its workspace.
    const e2eDelay = e2eHooksAllowed() ? Number(process.env.WRITEFLEX_E2E_WORKSPACE_GET_DELAY_MS ?? 0) : 0
    if (e2eDelay > 0) await new Promise((resolve) => setTimeout(resolve, e2eDelay))
    state.textFirst?.asked()
    pageListens(state)
    const workspace = state.workspace
    return {
      root: workspace?.root ?? null,
      assetBaseUrl: workspace ? `wf-asset://${state.assetToken}` : null,
      canRestoreTabsEarly: Boolean(state.workspaceWatcher?.isWatching()
        || (!state.syncReplicas && settings.get('workspace.watchExternalChanges') === false)),
    }
  })
  // The window shows its document's text (or has none open): what the opening held may start (text-first.ts).
  ipcMain.handle('workspace:text-shown', (event, root: unknown) => {
    const state = stateForSender(event.sender.id)
    if (state.workspace?.root === root) state.textFirst?.shown()
  })
  ipcMain.handle('workspace:check-startup-tabs', async (event, root: unknown, paths: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    if (workspace.root !== root || !Array.isArray(paths) || paths.length > 256
      || !paths.every((path): path is string => typeof path === 'string')) {
      throw new Error('Invalid startup tabs.')
    }
    const existing = await Promise.all(paths.map(async (path) => await workspace.hasListedDocument(path) ? path : null))
    if (state.workspace !== workspace) throw new Error('The folder changed while restoring tabs.')
    return existing.filter((path): path is string => path !== null)
  })
  ipcMain.handle('workspace:get', async (event) => {
    const state = stateForSender(event.sender.id)
    const e2eDelay = e2eHooksAllowed() ? Number(process.env.WRITEFLEX_E2E_WORKSPACE_LIST_DELAY_MS ?? 0) : 0
    if (e2eDelay > 0) await new Promise((resolve) => setTimeout(resolve, e2eDelay))
    const view = await workspaceState(state)
    pageListens(state)
    return view
  })
  const workspaceRootInput = (raw: unknown): string => {
    const root = fileMutationName(raw, 'the Workspace folder')
    if (!isAbsolute(root)) throw new Error('Invalid Workspace request. Check the Workspace folder.')
    return root
  }
  ipcMain.handle('workspace:recents', () => router.recents())
  ipcMain.handle('workspace:open-recent', async (event, raw: unknown, options?: { newWindow?: unknown }) => {
    const root = workspaceRootInput(raw)
    await router.openRecent(stateForSender(event.sender.id), root, { newWindow: options?.newWindow === true })
  })

  // ---- Guide and Example collection (start screen marked entries, ADR-0043) ---------------------
  // The start screen asks ONE question and gets its whole model: the marked entries or none, the
  // person's pins as numbered, the recents that are not pins. It compares no paths of its own.
  ipcMain.handle('start:model', async () =>
    withVaults(await (router.example ? router.example.startScreen() : startScreenModel(settings, undefined)), settings, { cacheDir: vaultIndexDir, home: app.getPath('home') }))
  // ---- The Guide (ticket 07) -------------------------------------------------------------------
  // Progress is one settings key kept by GuideProgressStore; every window's events reach it here, and
  // each change goes out to every window through the ordinary settings:changed push.
  const guide = hooks?.guide ?? new GuideProgressStore(settings)
  guide.onChange = (key) => broadcastSettingChange(key)
  ipcMain.handle('guide:command-ran', (_event, id: unknown) => guide.commandRan(id))
  ipcMain.handle('guide:chapter-finished', (_event, chapter: unknown) => guide.chapterFinished(chapter))
  ipcMain.handle('guide:chapter-opened', (_event, chapter: unknown) => guide.chapterOpened(chapter))
  ipcMain.handle('guide:topic-read', (_event, id: unknown) => guide.topicRead(id))
  // What it connects to: Zotero is read here; the account and the voices are read in the renderer. Read-only.
  ipcMain.handle('guide:connections', () => ({ zotero: hooks?.zoteroFound?.() ?? false }))
  ipcMain.handle('guide:open-link', (_event, link: unknown) => {
    if (!isGuideLink(link)) throw new Error('Not a Guide link.')
    if (process.env.WRITEFLEX_E2E !== '1') void shell.openExternal(GUIDE_LINKS[link])
  })
  ipcMain.handle('guide:context', async (event) =>
    router.example ? router.example.context(stateForSender(event.sender.id)) : { shown: false, here: false, canRestore: false, removed: false, wantsTab: false })
  // ---- Removing the example and bringing it back (ticket 10) ------------------------------------
  // The folder is the fixed one; main resolves and checks it. One handler reads one argument:
  // `example:remove` takes the token main itself gave this window with the preview (rule H), and
  // main refuses unless it is that token, from that window, recent, and the folder is as it was shown.
  // Every window is told when the answer to "is the example shown" has changed, so each start
  // screen, Guide tab and Settings page asks again.
  const NO_EXAMPLE = { ok: false as const, message: 'The Example collection is not on this Mac.' }
  const broadcastExampleChange = (change: 'removed' | 'restored'): void => {
    for (const state of allStates()) sendSafe(state, 'example:changed', { change })
  }
  ipcMain.handle('example:removal-preview', async (event): Promise<ExampleRemovalPreview> =>
    router.example ? router.example.removalPreview(event.sender.id) : NO_EXAMPLE)
  ipcMain.handle('example:remove', async (event, token: unknown): Promise<ExampleRemoveResult> => {
    if (!router.example) return NO_EXAMPLE
    const result = await router.example.remove(token, event.sender.id)
    if (result.ok) broadcastExampleChange('removed')
    return result
  })
  const restoreExample = async (): Promise<ExampleRestoreResult> => {
    if (!router.example) return NO_EXAMPLE
    const result = await router.example.restore()
    if (result.ok) broadcastExampleChange('restored')
    return result
  }
  ipcMain.handle('example:restore', restoreExample)
  ipcMain.handle('guide:open-chapter', async (event, chapter: unknown) => {
    if (!router.example) throw new Error('The Example collection is not on this Mac.')
    if (chapter === OBJECTS_LESSON) return void (await router.example.openChapter(stateForSender(event.sender.id), OBJECTS_LESSON)) // a lesson, not a chapter: no progress is kept
    if (typeof chapter !== 'string' || !(TASK_GROUPS as readonly string[]).includes(chapter)) throw new Error('Not a chapter.')
    await guide.chapterOpened(chapter)
    await router.example.openChapter(stateForSender(event.sender.id), chapter as TaskGroup)
  })
  ipcMain.handle('example:open', async (event, target: unknown) => {
    if (!router.example) throw new Error('The Example collection is not on this Mac.')
    await router.example.open(stateForSender(event.sender.id), target === 'guide' ? 'guide' : 'collection')
  })

  // ---- Pinned workspaces (start screen left column) --------------------------------------------
  // The renderer names roots only from lists main already gave it, and main re-checks: a root may be
  // pinned only if it is a persisted recent, an already-open Workspace, or this window's own root;
  // every other pinned operation accepts only a root that is currently pinned.
  const pinnedView = (): Array<{ root: string; missing: boolean }> =>
    settings.pinned().map((root) => {
      let missing = true
      try { missing = !statSync(root).isDirectory() } catch { /* absent */ }
      return { root, missing }
    })
  const pinnedRoot = (root: unknown): string => {
    if (typeof root !== 'string' || !settings.isPinned(root)) throw new Error('That folder is not pinned.')
    return root
  }
  ipcMain.handle('workspace:pinned', () => pinnedView())
  ipcMain.handle('workspace:pin', (event, root?: unknown) => {
    const own = stateForSender(event.sender.id).workspace?.root
    const target = root === undefined ? own : workspaceRootInput(root)
    if (!target) throw new Error('There is no Workspace to pin.')
    const wanted = normaliseRoot(target)
    const stored = settings.recents().find((r) => normaliseRoot(r.root) === wanted)?.root
      ?? (own && normaliseRoot(own) === wanted ? own : undefined)
      ?? router.openWorkspaceRoots?.().find((r) => normaliseRoot(r) === wanted)
    if (!stored) throw new Error('Only a recent or open Workspace can be pinned.')
    settings.pin(stored)
    router.refreshMenu?.()
    return pinnedView()
  })
  ipcMain.handle('workspace:unpin', (event, root?: unknown) => {
    const target = root === undefined ? stateForSender(event.sender.id).workspace?.root : workspaceRootInput(root)
    settings.unpin(pinnedRoot(target))
    router.refreshMenu?.()
    return pinnedView()
  })
  ipcMain.handle('workspace:pin-move', (_event, root: string, toIndex: number) => {
    if (typeof toIndex !== 'number' || !Number.isFinite(toIndex)) throw new Error('Invalid position.')
    settings.movePinned(pinnedRoot(root), Math.trunc(toIndex))
    router.refreshMenu?.()
    return pinnedView()
  })
  ipcMain.handle('workspace:pin-locate', async (event, root: string) => {
    const old = pinnedRoot(root)
    const state = stateForSender(event.sender.id)
    const result = await dialog.showOpenDialog(state.window, {
      title: 'Locate Folder',
      defaultPath: dirname(old),
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    settings.locatePinned(old, normaliseRoot(result.filePaths[0]))
    router.refreshMenu?.()
    return pinnedView()
  })
  ipcMain.handle('workspace:pin-reveal', (_event, root: string) => {
    shell.showItemInFolder(pinnedRoot(root))
  })
  // The vault index for this window's root: works, Writing only hidden set, Titles labels (ticket 0.25-02).
  // Null when the root has no .writeflex/vault.json. No argument: the window's own root only.
  ipcMain.handle('vault:index', async (event) => {
    const workspace = stateForSender(event.sender.id).workspace
    return workspace && vaultIndexService ? vaultIndexService.get(workspace) : null
  })
  // What the Make-this-folder-a-vault sheet shows: detection over this window's root with the draft's
  // hide list and support folders (untrusted; bounded in previewSettingsFrom). Writes nothing (no vault.json, no userData snapshot). Vaults ticket 03.
  ipcMain.handle('vault:preview', async (event, input: unknown) => {
    const workspace = stateForSender(event.sender.id).workspace
    if (!workspace || !vaultIndexService) return null
    return vaultIndexService.preview(workspace, previewSettingsFrom(input))
  })
  ipcMain.handle('workspace:checklist-progress', async (event, input?: unknown) => {
    const { workspace, textFirst } = stateForSender(event.sender.id)
    if (!workspace) return []
    // `{ paths }` asks for just those files (a save patched them in the listing); anything else asks for all.
    const paths = input && typeof input === 'object' && Array.isArray((input as { paths?: unknown }).paths)
      ? (input as { paths: unknown[] }).paths.filter((path): path is string => typeof path === 'string')
      : undefined
    // Every document's count comes after the opened document's text (text-first.ts).
    return paths || !textFirst ? workspace.checklistProgress(paths) : textFirst.after(() => workspace.checklistProgress())
  })
  ipcMain.handle('workspace:search', async (event, query: unknown, input?: { scope?: unknown }) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    const empty = { matches: [], total: 0 }
    if (typeof query !== 'string') return empty
    if (input?.scope === undefined) return workspace.search(query)
    let scope, folder
    try {
      scope = fileMutationRecord(input.scope)
      folder = fileMutationPath(scope.folder, 'the search folder', true)
    } catch { return empty }
    if (folder === '') return workspace.search(query)
    return workspace.search(query, {
      scope: { folder, results: scope.results === 'everywhere' ? 'everywhere' : 'folder' },
    })
  })

  // ---- Folder focus (ticket 03) ------------------------------------------------------------
  // A view state owned by main: the live value on the window's state, persisted on the root's
  // recents entry so it survives a relaunch. A focused folder that has gone reads as no focus and is
  // cleared silently — on relaunch (bindWorkspace) and on any later read.
  ipcMain.handle('focus:get', async (event) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    if (state.folderFocus !== null && !isFocusableFolder(workspace, state.folderFocus)) {
      state.folderFocus = null
      settings.setFolderFocus(workspace.root, null)
    }
    return describeFolderFocus(workspace, state.folderFocus)
  })
  ipcMain.handle('focus:set', async (event, path: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    state.folderFocus = applyFolderFocus(settings, workspace, path)
    return describeFolderFocus(workspace, state.folderFocus)
  })

  // Favourites live in the app-level SettingsStore keyed by workspace root (Task 4), not in the
  // Workspace folder — pins are a per-user convenience, never workspace content the agent can touch.
  ipcMain.handle('workspace:favourites:list', (event) =>
    settings.favourites(requireWorkspace(stateForSender(event.sender.id)).root))
  ipcMain.handle('workspace:favourites:toggle', (event, path: string) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    assertRelativeWorkspacePath(path) // validate the renderer-supplied path at the boundary before it is persisted
    return settings.toggleFavourite(workspace.root, path)
  })

  // ---- Settings (Task 17) ----------------------------------------------------------------------
  // The generic values + changelog live in the app-level SettingsStore (userData/settings.json).
  // These channels did NOT exist before this task (the T12 plan error of record): the renderer's
  // settings window is their first and only consumer. Values are validated primitives at the
  // boundary; effects re-fire renderer-side (theme, editor) or read live main-side (permissions,
  // snapshots), so set/revert here never special-case a key.
  const isSettingValue = (v: unknown): v is SettingValue =>
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
  // A setting is APP-level state, so a change made in one window is true in all of them (the auth
  // broadcast precedent above). ADR-0040's action bar is the first setting whose surface is live in
  // every window at once: without this push, window B would keep painting the bar window A hid
  // until it was reopened. The payload is the stored value AFTER the write — never the request.
  const broadcastSettingChange = (key: string): void => {
    for (const state of allStates()) sendSafe(state, 'wf-settings:changed', { key, value: settings.get(key) })
  }
  ipcMain.handle('wf-settings:get', (_event, key?: string) =>
    typeof key === 'string' ? settings.get(key) : settings.values())
  ipcMain.handle('wf-settings:set', async (_event, raw: unknown) => {
    const { key, value, label, log } = fileMutationRecord(raw)
    if (typeof key !== 'string' || typeof label !== 'string' || !(value === null || isSettingValue(value))
      || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new Error('Invalid settings request. Check the setting name, label and value.')
    }
    const input = { key, value, label, log: log !== false }
    return writeMainWindowPreference(settings, input, () => {
      hooks?.onSettingChanged?.(input.key)
      broadcastSettingChange(input.key)
    })
  })
  ipcMain.handle('wf-settings:changelog', () => settings.changelog())
  const revertSetting = async (index: number) => {
    const candidate = typeof index === 'number' ? settings.revertCandidate(index) : null
    const counted = candidate ? parseCountedSettingKey(candidate.key) : null
    if (candidate && !counted) requireMainWindowPreference(candidate.key)
    if (counted) {
      if (!existsSync(counted.root) || !statSync(counted.root).isDirectory()) {
        throw new Error(`Could not reset ${candidate?.label ?? 'that Counted Collection'} because the Workspace no longer exists: ${counted.root}`)
      }
      const openState = allStates().find((candidate) => candidate.workspace?.root === counted.root)
      const target = openState?.workspace ?? new Workspace(counted.root)
      const saved = await setCollectionCounted(target, counted.dir, candidate?.old === true)
      if (saved) {
        if (openState?.workspace === target) {
          notifyCollectionChanged(openState, [saved.file.path])
          sendSafe(openState, 'file:changed-on-disk', [saved.file.path])
        } else {
          invalidateCountedCollectionCache(counted.root)
          bumpCollectionDigestRevisions(counted.root, [saved.file.path])
          collectionRevision += 1
        }
      }
    }
    const currentIndex = candidate ? settings.changelog().findIndex(e => e.key === candidate.key && e.at === candidate.at && !e.reverted) : -1
    const entry = currentIndex >= 0 ? await settings.revertPersisted(currentIndex) : null
    if (entry?.key === 'workspace.watchExternalChanges') syncWorkspaceWatcherSetting(settings)
    if (entry) hooks?.onSettingChanged?.(entry.key)
    if (entry) broadcastSettingChange(entry.key)
    return { entry, changelog: settings.changelog() }
  }
  ipcMain.handle('wf-settings:revert', (_event, index: number) => revertSetting(index))
  // Named export presets are structured app settings, deliberately outside both the generic
  // primitive setting values and every Workspace folder.
  ipcMain.handle('export-presets:get', () => settings.exportPresetSettings())
  ipcMain.handle('export-presets:set', (_event, input: unknown) =>
    settings.setExportPresetSettings(input as Parameters<SettingsStore['setExportPresetSettings']>[0]))
  // ---- Diary (0.18 Parcel 4) -----------------------------------------------------------------
  ipcMain.handle('diary:glance', async (event, dir: string) => {
    const state = stateForSender(event.sender.id)
    const root = settings.get(DIARY_FOLDER_SETTING)
    const designated = typeof root === 'string' && root.trim() !== ''
    const counted = await isCountedCollection(requireWorkspace(state), collectionDir({ dir }))
    const session = state.explicitSession?.state()
    const automatic = state.diaryCapture?.current()
    const active = session?.status === 'running'
    const minutes = active ? Math.floor((Date.now() - session.startedAt) / 60_000) : automatic?.minutes
    return { designated, counted, ...(designated ? await readDiaryGlance(root) : { todayWords: 0, streak: 0, days: [] }),
      sessionLine: active || automatic ? `writing now · ${minutes} min` : 'no session running' }
  })
  ipcMain.handle('diary:choose-folder', async (event) => {
    const state = stateForSender(event.sender.id)
    const scripted = process.env.WRITEFLEX_E2E === '1' ? process.env.WRITEFLEX_E2E_DIARY_FOLDER : undefined
    if (scripted) return statSync(scripted).isDirectory() ? scripted : null
    const result = await dialog.showOpenDialog(state.window, { title: 'Choose Diary Folder', properties: ['openDirectory', 'createDirectory'] })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })
  ipcMain.handle('diary:counted-collections', () => knownCountedCollections())
  ipcMain.handle('diary:is-counted', (event, dir: string) => isCountedCollection(requireWorkspace(stateForSender(event.sender.id)), collectionDir({ dir })))
  ipcMain.handle('diary:set-counted', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    if (typeof input.counted !== 'boolean') throw new Error('Invalid Counted Collection request. Check whether to count this Collection.')
    const root = input.root === undefined ? undefined : workspaceRootInput(input.root)
    const dir = fileMutationPath(input.dir === undefined ? '' : input.dir, 'the Collection folder', true)
    const state = stateForSender(event.sender.id)
    const current = requireWorkspace(state)
    const requestedRoot = root === undefined ? current.root : normaliseRoot(root)
    const allowedRoots = new Set([...settings.recents().map((recent) => recent.root), ...allStates().flatMap((candidate) => candidate.workspace ? [candidate.workspace.root] : [])])
    if (!allowedRoots.has(requestedRoot) || !existsSync(requestedRoot) || !statSync(requestedRoot).isDirectory()) {
      throw new Error('A Counted Collection can only be changed inside an open or recent Workspace.')
    }
    // The Workspace of the window that has the root open, when one does: its saves take that Collection's one write turn.
    const workspace = requestedRoot === current.root ? current : allStates().find((candidate) => candidate.workspace?.root === requestedRoot)?.workspace ?? new Workspace(requestedRoot)
    const old = await isCountedCollection(workspace, dir)
    if (old === input.counted) return null
    const saved = await setCollectionCounted(workspace, dir, input.counted)
    if (!saved) return null
    collectionRevision += 1
    await settings.set(countedSettingKey(workspace.root, dir), input.counted, `Counted Collection: ${dir ? basename(dir) : basename(workspace.root)}`)
    const openState = allStates().find((candidate) => candidate.workspace?.root === workspace.root)
    if (openState) notifyCollectionChanged(openState, [saved.file.path])
    return saved
  })
  ipcMain.handle('diary:session:get', (event) => stateForSender(event.sender.id).explicitSession?.state() ?? null)
  ipcMain.handle('diary:automatic-session:get', (event) => stateForSender(event.sender.id).diaryCapture?.current() != null)
  ipcMain.handle('diary:session:start', async (event, input: {
    path?: string
    words?: number
    durationMinutes?: number | null
    targetWords?: number | null
    tick?: boolean
  }) => {
    if (typeof input?.path !== 'string' || !Number.isFinite(input.words) || typeof input.tick !== 'boolean') {
      throw new Error('Invalid explicit session request.')
    }
    assertRelativeWorkspacePath(input.path)
    const durationMinutes = input.durationMinutes === null ? null : Number(input.durationMinutes)
    const targetWords = input.targetWords === null ? null : Number(input.targetWords)
    if ((durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 999))
      || (targetWords !== null && (!Number.isInteger(targetWords) || targetWords <= 0 || targetWords > 10_000_000))) {
      throw new Error('Invalid explicit session duration or words target.')
    }
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const designated = settings.get(DIARY_FOLDER_SETTING)
    if (typeof designated !== 'string' || designated.trim() === '') return { kind: 'diary-required' as const }
    if (isInsideDiaryRoot(designated, workspace.absolute(input.path))) return { kind: 'diary-root' as const }
    await endRunningExplicitSessions(
      allStates(),
      state,
      async (owner) => { await closeExplicitSession(owner, 'manual', false) },
      publishSessionMessage,
    )
    if (state.explicitCompletionTimer) clearTimeout(state.explicitCompletionTimer)
    state.explicitCompletionTimer = null
    await closeDiaryCapture(state)
    state.diaryCapture?.reset()
    state.diaryRoot = designated
    state.explicitSession = new ExplicitSessionRecorder()
    const options: ExplicitSessionOptions = { durationMinutes, targetWords, tick: input.tick }
    const session = state.explicitSession.start(input.path, Math.trunc(input.words as number), options)
    publishExplicitSession(state, session)
    armDiaryIdleClose(state)
    if (session.durationMs !== null) {
      const e2eMinuteMs = process.env.WRITEFLEX_E2E === '1' ? Number(process.env.WRITEFLEX_E2E_SESSION_MINUTE_MS) : NaN
      const delay = Number.isFinite(e2eMinuteMs) && e2eMinuteMs > 0
        ? durationMinutes! * e2eMinuteMs
        : session.durationMs
      state.explicitDurationTimer = setTimeout(() => {
        state.explicitDurationTimer = null
        void closeExplicitSession(state, 'duration')
      }, delay)
    }
    return { kind: 'started' as const, session }
  })
  ipcMain.handle('diary:session:end', async (event) => closeExplicitSession(stateForSender(event.sender.id), 'manual'))
  ipcMain.handle('diary:session:dismiss', (event) => {
    const state = stateForSender(event.sender.id)
    if (state.explicitSession?.state()?.status !== 'completed') return null
    if (state.explicitCompletionTimer) clearTimeout(state.explicitCompletionTimer)
    state.explicitCompletionTimer = null
    state.explicitSession = null
    publishExplicitSession(state, null)
    return null
  })
  ipcMain.handle('diary:session:adjust-target', (event, target: unknown) => {
    if (!(target === null || (typeof target === 'number' && Number.isInteger(target) && target > 0 && target <= 10_000_000))) {
      throw new Error('Invalid explicit session words target.')
    }
    const state = stateForSender(event.sender.id)
    const session = state.explicitSession?.adjustTarget(target) ?? null
    publishExplicitSession(state, session)
    return session
  })
  ipcMain.handle('diary:prime', async (event, input: { path?: string; words?: number }) => {
    if (typeof input?.path !== 'string' || !Number.isFinite(input.words)) return false
    assertRelativeWorkspacePath(input.path)
    const state = stateForSender(event.sender.id)
    if (state.explicitSession?.active) return true
    const diaryRoot = settings.get(DIARY_FOLDER_SETTING)
    const workspace = requireWorkspace(state)
    const target = await diaryCaptureRoot(workspace, input.path, diaryRoot)
    if (!target) {
      await closeDiaryCapture(state)
      state.diaryCapture?.reset()
      state.diaryRoot = null
      return false
    }
    state.diaryRoot = target
    state.diaryCapture ??= new DiaryCaptureTracker()
    state.diaryCapture.prime(input.path, Math.trunc(input.words as number))
    return true
  })
  ipcMain.handle('diary:activity', async (event, input: { path?: string; words?: number; at?: number; beforeWords?: number }) => {
    if (typeof input?.path !== 'string' || !Number.isFinite(input.words)) return false
    assertRelativeWorkspacePath(input.path)
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const diaryRoot = settings.get(DIARY_FOLDER_SETTING)
    if (typeof diaryRoot === 'string' && isInsideDiaryRoot(diaryRoot, workspace.absolute(input.path))) return false
    const now = Date.now()
    let at = now
    if (process.env.WRITEFLEX_E2E === '1' && input.at !== undefined) {
      if (!Number.isFinite(input.at) || Math.abs((input.at as number) - now) > 24 * 60 * 60_000) throw new Error('Diary activity time is outside the allowed test window.')
      at = input.at as number
    }
    const beforeWords = Number.isFinite(input.beforeWords) ? Math.trunc(input.beforeWords as number) : Math.trunc(input.words as number)
    const explicit = state.explicitSession
    if (explicit?.active) {
      const session = explicit.state()!
      if (shouldIdleCloseExplicitSession(session, at)) {
        await closeExplicitSession(state, 'idle')
      } else {
        const updated = explicit.observe(input.path, Math.trunc(input.words as number), at, beforeWords)
        for (const record of explicit.takePersistenceRecords()) await persistDiaryRecord(state, record)
        publishExplicitSession(state, updated)
        if (updated.durationMs === null) armDiaryIdleClose(state)
        return true
      }
    }
    const target = await diaryCaptureRoot(workspace, input.path, diaryRoot)
    if (!target) {
      await closeDiaryCapture(state)
      state.diaryCapture?.reset()
      state.diaryRoot = null
      return false
    }
    state.diaryRoot = target
    state.diaryCapture ??= new DiaryCaptureTracker()
    const capture = state.diaryCapture.observe(input.path, Math.trunc(input.words as number), at, beforeWords, { edited: true })
    if (capture.kind === 'checkpoint') await persistDiaryRecord(state, capture.record)
    else if (capture.kind === 'split') {
      await persistDiaryRecord(state, capture.closed)
      await persistDiaryRecord(state, capture.started)
    }
    publishAutomaticSession(state, true)
    armDiaryIdleClose(state)
    return true
  })
  ipcMain.handle('skills:list', () => skills.list())
  ipcMain.handle('skills:get', (_event, name: string) => skills.get(name))

  // Sounds: the renderer cannot fetch() a file: URL off a file: page, so the bundled pack arrives as
  // bytes and is decoded once into cached AudioBuffers. `name` is checked against the shared pack
  // table before anything touches disk — this is not a general file read.
  const soundsDir = hooks?.soundPackDir ?? soundPackDir({
    packaged: app.isPackaged, resourcesPath: process.resourcesPath, entryDir: dirname(fileURLToPath(import.meta.url)),
  })
  ipcMain.handle('sounds:load', (_event, name: unknown) => readSoundFile(soundsDir, name))

  // ---- Copy (Round B T5) -----------------------------------------------------------------------

  // The clipboard is written HERE, not in the renderer, because only the main process can put
  // several flavours on it at once — and one flavour is exactly what fails: Word, Teams and Outlook
  // treat RTF as authoritative and reinterpret an HTML-only paste. The renderer decides the SCOPE
  // (the selection if there is one, otherwise the whole document) and hands over the Markdown; the
  // emitters decide what may leave (never frontmatter, never comments, never a wikilink).
  ipcMain.handle('clipboard:copy', async (event, input: { markdown?: unknown; kind?: unknown; path?: unknown }) => {
    // The document the copy came FROM is what makes its pictures resolvable — a relative `src` means
    // nothing to the application receiving the paste. Reading still goes through the workspace
    // containment check, so a copy can no more read outside the workspace than an export can.
    const workspace = hooks?.isSettingsSender?.(event) ? null : stateForSender(event.sender.id).workspace ?? null
    const path = typeof input?.path === 'string' && input.path !== '' ? input.path : null
    const { kind, payload } = await clipboardPayload(
      input?.markdown,
      input?.kind,
      workspace && path ? { workspace, path } : null,
    )
    clipboard.write(payload)
    return { kind, label: CLIPBOARD_KIND_LABELS[kind], flavours: Object.keys(payload).sort(), characters: payload.text.length }
  })

  // ---- Export (Round B T6/T7, ADR-0029) --------------------------------------------------------
  // The Export sheet asks the two questions it is allowed to ask (what, and in which format) and
  // then hands over to the system save dialog: the sheet never asks the writer to type a path.
  // Cancelling there writes nothing and raises nothing. The file itself is written here, in main,
  // because only main may reach a folder outside the Workspace — which is the point of an export.
  const lastExport = new Map<number, string>()
  const exportSelections = new WeakMap<WindowState, {
    id: string
    generation: number
    workspace: Workspace
    format: ExportFormat
    destination?: ExportDestination
  }>()
  ipcMain.handle('export:title', async (event, input: { scope?: unknown; path?: unknown; dir?: unknown; source?: unknown; sources?: unknown }) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    if (input?.scope === 'collection' && typeof input.dir === 'string') {
      if (input.dir !== '') assertRelativeWorkspacePath(input.dir)
      const buffers = new Map<string, string>()
      if (input.sources !== undefined) {
        if (!Array.isArray(input.sources)) throw new Error('Invalid export title sources.')
        for (const entry of input.sources) {
          if (!entry || typeof entry.path !== 'string' || typeof entry.source !== 'string') throw new Error('Invalid export title source.')
          assertRelativeWorkspacePath(entry.path)
          buffers.set(entry.path, entry.source)
        }
      }
      return exportCollectionTitle(workspace, input.dir, buffers)
    }
    if (input?.scope === 'piece' && typeof input.path === 'string' && (input.source === undefined || typeof input.source === 'string')) {
      assertRelativeWorkspacePath(input.path)
      const source = input.source ?? (await workspace.readFile(input.path)).content
      return exportDocumentTitle(source)
    }
    throw new Error('Choose a document or collection for the export title.')
  })
  ipcMain.handle('export:choose', async (event, raw: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const { scope, format, dir, path } = fileMutationRecord(raw)
    if (scope !== 'collection' && scope !== 'piece') throw new Error('Check what to export. Choose a document or Collection.')
    if (!isExportFormat(format)) throw new Error('Check the export format. Choose HTML or Word.')
    const request = scope === 'collection'
      ? { scope, dir: fileMutationPath(dir, 'the Collection folder', true), format } as const
      : { scope, path: fileMutationPath(path, 'the document path'), format } as const
    const selection = { id: randomUUID(), workspace, format, generation: state.bindGeneration, destination: undefined as ExportDestination | undefined }
    exportSelections.set(state, selection)
    const name = await suggestedName(workspace, request)
    const destination = await chooseHtmlWordDestination(state, name, format)
    if (exportSelections.get(state) !== selection || state.bindGeneration !== selection.generation || state.workspace !== workspace) {
      throw new Error(`This export choice expired. ${CHOOSE_EXPORT_AGAIN}`)
    }
    if (!destination) return { target: null, name }
    selection.destination = destination
    return { target: destination.path, name, choiceId: selection.id }
  })
  // The save dialog for an export, one for the document and Folio exports and for a saved Folio version's (ticket 11).
  const askExportTarget = async (state: ReturnType<typeof stateForSender>, name: string, format: ExportFormat | 'epub'): Promise<string | null> => {
    // A native save sheet is not drivable by Playwright, so under the e2e flag the destination comes
    // from the environment — the same fence Make Folio uses. Unset means the writer cancelled.
    if (process.env.WRITEFLEX_E2E === '1') {
      const scripted = process.env.WRITEFLEX_E2E_EXPORT
      return !scripted || scripted === 'cancel' ? null : scripted
    }
    // The sheet opens in the last export folder. The folder only — the name always comes from the piece's own title, so a
    // remembered name would offer to overwrite a different piece's export.
    const result = await dialog.showSaveDialog(state.window, exportSaveDialogOptions({
      name,
      format,
      remembered: settings.get(LAST_EXPORT_FOLDER_KEY),
      documents: app.getPath('documents'),
    }))
    return result.canceled || !result.filePath ? null : result.filePath
  }
  const rememberExportFolder = (target: string | null): void => {
    if (process.env.WRITEFLEX_E2E === '1') return
    const folder = exportFolderToRemember(target)
    if (folder) void settings.set(LAST_EXPORT_FOLDER_KEY, folder, 'Last export folder', { log: false })
  }
  const chooseHtmlWordDestination = async (state: WindowState, name: string, format: ExportFormat) => {
    const generation = state.bindGeneration
    const target = await askExportTarget(state, name, format)
    if (target === null) return null
    const destination = await captureExportDestination(target)
    if (state.bindGeneration !== generation) throw new Error(`This export choice expired. ${CHOOSE_EXPORT_AGAIN}`)
    rememberExportFolder(target)
    return destination
  }
  const takeExportSelection = (state: WindowState, request: { target: string; format: ExportFormat }, input: unknown): ExportDestination => {
    const choiceId = (input as { choiceId?: unknown } | null)?.choiceId
    const selection = exportSelections.get(state)
    if (!selection?.destination || selection.id !== choiceId || selection.generation !== state.bindGeneration
      || selection.workspace !== state.workspace || selection.destination.path !== request.target || selection.format !== request.format) {
      throw new Error(`This export needs the location selected for it in this window. ${CHOOSE_EXPORT_AGAIN}`)
    }
    exportSelections.delete(state)
    return selection.destination
  }
  // A saved Folio version exported, and marked as sent (Folio versions ticket 11): the version is read from the history, never the working files.
  registerFolioVersionExportIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    chooseTarget: (event, name, format) => chooseHtmlWordDestination(stateForSender(event.sender.id), name, format),
    exported: (event, target) => { lastExport.set(event.sender.id, target) },
    // The staged suggestions are ledger records: the margins and the Versions tab both read again.
    versionsChanged: (event) => { const state = stateForSender(event.sender.id); sendSafe(state, 'versions:changed', null); sendSafe(state, 'changes:changed', null) },
  })
  // An HTML export asked to keep its Contents depth saves it with the file it exported (export.ts); a
  // file that was written is announced as any direct write is.
  const announceTocDepthSave = (state: WindowState, outcome: ExportOutcome): void => {
    const saved = outcome.tocDepthSave
    if (saved && !('refused' in saved) && saved.written !== undefined) notifyCollectionChanged(state, [saved.file.path])
  }
  ipcMain.handle('export:document', async (event, input: unknown) => {
    const state = stateForSender(event.sender.id)
    const request = exportDocumentRequest(input)
    const target = takeExportSelection(state, request, input)
    const outcome = await duringRestartHold('exporting', () => exportDocument(requireWorkspace(state), { ...request, target }))
    lastExport.set(event.sender.id, outcome.target)
    announceTocDepthSave(state, outcome)
    return outcome
  })
  ipcMain.handle('export:bundle', async (event, input: unknown) => {
    const state = stateForSender(event.sender.id)
    const request = exportBundleRequest(input)
    const target = takeExportSelection(state, request, input)
    const outcome = await duringRestartHold('exporting', () => exportBundle(requireWorkspace(state), { ...request, target }))
    lastExport.set(event.sender.id, outcome.target)
    announceTocDepthSave(state, outcome)
    return outcome
  })
  // "Show in Finder" reveals THIS window's last export. The renderer never names the path: an
  // arbitrary absolute path from a renderer is exactly what app:show-item refuses to reveal.
  ipcMain.handle('export:reveal', (event) => {
    const target = lastExport.get(event.sender.id)
    if (!target) throw new Error('There is nothing to show yet — export a file first.')
    shell.showItemInFolder(target)
  })

  // ---- Threads (0.7b B1, ADR-0027) -------------------------------------------------------------
  // The switcher/palette rows drive these; every mutation resolves with the fresh agent state so
  // the renderer can swap its transcript without a second round-trip. Errors carry human copy
  // (ThreadSkillGoneError, "needs an open document") — surfaces render `message` directly.
  const requireThreads = (state: WindowState) => {
    if (!state.threads) throw new Error('No Workspace is open in this window.')
    return state.threads
  }
  ipcMain.handle('skills:propose-edit', async (event, rawInput: unknown) => {
    const input = parseSkillProposeEditInput(rawInput)
    const state = stateForSender(event.sender.id)
    return requireThreads(state).proposeSkillEdit(input.name, input.request)
  })
  ipcMain.handle('skills:apply-edit', (_event, rawInput: unknown) => {
    const input = parseSkillApplyEditInput(rawInput)
    return skills.applyEdit(input.name, input.content, input.basis)
  })
  ipcMain.handle('skills:open-for-editing', async (event, rawInput: unknown) => {
    const input = parseSkillOpenForEditingInput(rawInput)
    const state = stateForSender(event.sender.id)
    const target = await skills.resolveOpenForEditing(input.name)
    await router.openFile(state, target.source)
    return target
  })
  ipcMain.handle('threads:list', async (event) => {
    const state = stateForSender(event.sender.id)
    const threads = requireThreads(state)
    return { ...(await threads.list()), activeId: threads.activeThreadId() }
  })
  ipcMain.handle('threads:activate', async (event, raw: unknown) => {
    const id = agentMutationId(raw, 'the thread ID')
    const state = stateForSender(event.sender.id)
    await requireThreads(state).activate(id)
    return agentState(state)
  })
  ipcMain.handle('threads:new-chat', async (event) => {
    const state = stateForSender(event.sender.id)
    await requireThreads(state).newChat()
    return agentState(state)
  })
  ipcMain.handle('threads:open-skill', async (event, rawName: unknown, rawLaunch?: unknown) => {
    const skillName = agentMutationId(rawName, 'the skill name')
    const launch = rawLaunch === undefined ? undefined : agentMutationRecord(rawLaunch)
    const id = launch === undefined ? undefined : agentMutationId(launch.id, 'the palette run ID')
    const state = stateForSender(event.sender.id)
    if (launch && state.workspace?.root !== workspaceRootInput(launch.root)) return null
    const threads = requireThreads(state)
    let run
    if (launch?.scope !== undefined) {
      const scope = agentMutationRecord(launch.scope)
      const activeFile = scope.activeFile === null ? null : agentMutationPath(scope.activeFile, 'the active document')
      const activeCollectionDir = agentMutationPath(scope.activeCollectionDir, 'the active Collection', true)
      const runOnFolder = scope.runOnFolder === undefined ? undefined : agentMutationPath(scope.runOnFolder, 'the launch folder', true)
      const dir = runOnFolder ?? activeCollectionDir
      const ambient = state.ambient!.get()
      // The latest ambient IPC can still describe the previous Piece when the palette is used
      // immediately after a tab switch. Keep selection and Folio position only for the chosen Piece.
      if (activeFile !== (ambient.activeFile?.path ?? null) || activeFile === null) {
        ambient.activeFile = activeFile === null ? null : { path: activeFile, title: activeFile.split('/').at(-1) ?? activeFile }
        ambient.selection = null
      }
      if (ambient.activeFile) ambient.activeFile.collection = dir
      run = { activeFile, activeCollectionDir: dir, ...(runOnFolder === undefined ? {} : { runOnFolder: dir }), ambient }
    }
    const opened = await threads.openSkillThread(skillName, id === undefined ? undefined : { id, run })
    if (id === undefined) return agentState(state)
    const current = () => state.threads === threads && threads.paletteSkillIsCurrent(id, opened.id)
    if (!current()) return null
    const next = await agentState(state)
    return current() && next.thread?.id === opened.id ? next : null
  })
  ipcMain.handle('threads:retire-palette-skill', (event, raw: unknown) => {
    const id = agentMutationId(raw, 'the palette run ID')
    stateForSender(event.sender.id).threads?.retirePaletteSkill(id)
  })
  ipcMain.handle('threads:run-skill', async (event, raw: unknown) => {
    const input = agentMutationRecord(raw)
    const skillName = agentMutationId(input.skillName, 'the skill name')
    const activeFile = input.activeFile === null ? null : agentMutationPath(input.activeFile, 'the active document')
    return requireThreads(stateForSender(event.sender.id)).runSkillAsIs(skillName, activeFile)
  })
  ipcMain.handle('threads:close', async (event, raw: unknown) => {
    const id = agentMutationId(raw, 'the thread ID')
    const state = stateForSender(event.sender.id)
    await requireThreads(state).close(id)
    // The closed thread's pending approvals died with its agent; drop their owner entries.
    for (const [requestId, threadId] of state.approvalOwners) {
      if (threadId === id) state.approvalOwners.delete(requestId)
    }
    return agentState(state)
  })
  // ---- end Threads ------------------------------------------------------------------------------

  // Jumps scanner (Task 9): bookmarks / `//` comments / tasks across the Workspace. File scope reads
  // one saved file; folder scope aggregates a subtree. The renderer scans the LIVE (possibly dirty)
  // buffer itself for file scope, so this channel is the disk-backed path used by folder scope (Task
  // 10). Any renderer-supplied path is workspace-relative and boundary-validated before it reaches the
  // filesystem — the same guard favourites use.
  ipcMain.handle('jumps:scan', async (event, raw: unknown) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    let scope, path
    try {
      const input = fileMutationRecord(raw)
      scope = input.scope
      if (scope !== 'file' && scope !== 'folder') return []
      path = fileMutationPath(input.path === undefined ? '' : input.path, 'the scan path', true)
    } catch { return [] }
    if (scope === 'file') {
      if (path === '') return []
      const { content } = await workspace.readFile(path)
      return scanText(content).map((entry) => ({ ...entry, file: path }))
    }
    const subpath = path === '' ? undefined : path
    // Folder scope lists each file's ATX headings alongside its jumps (Task 10), so the outline pane
    // can render a heading-and-jump outline per file. File scope above omits headings — the renderer
    // parses the live buffer's headings itself, keeping unsaved structure visible.
    const entries = await scanFolder(workspace, { headings: true, ...(subpath !== undefined ? { subpath } : {}) })
    // Task 24: when the scoped folder is a Folio, its file-groups follow the manifest's compile order.
    return subpath !== undefined ? orderEntriesByFolio(workspace, subpath, entries) : entries
  })

  // ---- Scraps (Task 20, ADR-0008) --------------------------------------------------------------
  // File-native cuttings: one `## <id> <flags>` section per scrap in scraps/<origin>-SCRAPS.md. All
  // writes go through the app-owned ScrapStore (audit/undo/refresh stay possible), and every mutation
  // pushes `scraps:changed` so the pane re-lists and the file tree refreshes (scraps/ appears on the
  // first cut). The renderer supplies `origin` from the active file's workspace-relative path; the
  // store reduces it to a basename stem, so no path escapes the Workspace.
  // The list also carries the floating Scratchpad's waiting lossless items (scrap-listing.ts), so a new
  // cut appears in the Agent panel's embedded scraps too; their done/colour go to the Scratchpad's store.
  ipcMain.handle('scraps:list', async (event, scope?: { origin?: unknown }) => {
    const state = stateForSender(event.sender.id)
    let origin: string | undefined
    if (scope?.origin !== undefined && scope.origin !== '') {
      try { origin = fileMutationPath(scope.origin, 'the source document path') } catch { return [] }
    }
    return listScrapsWithScratchpad(requireWorkspace(state), requireScraps(state), origin === undefined ? undefined : { origin })
  })
  ipcMain.handle('scraps:add', async (event, raw: unknown) => {
    const { origin, text } = fileMutationRecord(raw)
    const path = fileMutationPath(origin, 'the source document path')
    if (typeof text !== 'string') throw new Error('Invalid scrap request. Check the scrap text.')
    const state = stateForSender(event.sender.id)
    const scrap = await requireScraps(state).add(path, text)
    sendSafe(state, 'scraps:changed', null)
    return scrap
  })
  ipcMain.handle('scraps:toggle-done', async (event, raw: unknown) => {
    const id = reviewName(raw, 'the scrap ID')
    const state = stateForSender(event.sender.id)
    if (isLosslessScrapId(id) && state.scratchpad) {
      await state.scratchpad.toggleDone(id)
      announceScratchpad(state)
      return
    }
    await requireScraps(state).toggleDone(id)
    sendSafe(state, 'scraps:changed', null)
  })
  ipcMain.handle('scraps:set-colour', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const id = reviewName(input.id, 'the scrap ID')
    const { colour } = input
    if (colour !== null && (typeof colour !== 'string' || !/^[^\s()]+$/.test(colour))) {
      throw new Error('Invalid scrap request. Check the scrap colour.')
    }
    const state = stateForSender(event.sender.id)
    if (isLosslessScrapId(id) && state.scratchpad) {
      await state.scratchpad.setColour(id, colour)
      announceScratchpad(state)
      return
    }
    await requireScraps(state).setColour(id, colour)
    sendSafe(state, 'scraps:changed', null)
  })
  ipcMain.handle('scraps:remove', async (event, raw: unknown) => {
    const id = reviewName(raw, 'the scrap ID')
    const state = stateForSender(event.sender.id)
    // A lossless item has no scraps file to be removed from; the Scratchpad rejects or keeps it.
    if (isLosslessScrapId(id)) throw new Error('This item is kept in the floating Scratchpad; reject it there instead.')
    const removed = await requireScraps(state).remove(id)
    sendSafe(state, 'scraps:changed', null)
    return removed
  })

  // ---- Change Ledger (Task 2, ADR-0010/0011) ---------------------------------------------------
  // The review-and-learn spine: agent suggestions, the writer's own edits, and reviewer changes, all
  // journaled to `.writeflex/changes.jsonl` via the app-owned ChangeStore (through the Workspace guard,
  // like ScrapStore — the renderer never touches the fs). Every mutation pushes `changes:changed` so
  // the dock re-lists. `add` is here for the writer-edit capture (Task 6); agent ingest (Task 3) writes
  // through the same store in-process, so it also lands as a pending Change the dock can review.
  // Ticket 08: a reader's record on a link whose service is too old to confirm replies is marked so for
  // the card (`readerRepliesWait`), as the window reads it; never stored.
  // A whole-document record of an older build that changes only the frontmatter is read as the
  // frontmatter lines it changes (frontmatter-change.ts `asFrontmatterForWindow`); the ledger keeps it as filed.
  ipcMain.handle('changes:list', async (event, scope?: ChangeScope) =>
    (await requireChanges(stateForSender(event.sender.id)).list(scope)).map(asFrontmatterForWindow).map((change) => {
      const note = readerNoteOf(change)
      const claim = readerClaimFor(change)
      return { ...change, ...(claim ? { readerClaim: claim } : {}), ...(note && repliesNeedServiceUpdate(note.shareId) ? { readerRepliesWait: true } : {}) } as Change
    }))
  ipcMain.handle('changes:add', async (event, raw: unknown) => {
    const input = parseNewChangeInput(raw)
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    // WriteFlex's own author marks its part-title proposals (shared/part-title-proposal.ts); only main files under it.
    if (input?.author?.name === WRITEFLEX_SELF_AUTHOR.name) throw new Error('That author is reserved for WriteFlex itself.')
    const change = await requireChanges(state).add({
      ...input,
      ...(input.provenance === 'writer' && input.author === undefined
        ? { author: await humanAuthorForWorkspace(workspace.root) }
        : {}),
    })
    sendSafe(state, 'changes:changed', null)
    return change
  })
  ipcMain.handle('changes:update-writer', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const id = reviewName(input.id, 'the change ID')
    const edit = parseWriterChangeInput(input.input)
    const state = stateForSender(event.sender.id)
    const change = await requireChanges(state).updateWriterChange(id, edit)
    sendSafe(state, 'changes:changed', null)
    return change
  })
  ipcMain.handle('changes:set-status', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const id = reviewName(input.id, 'the change ID')
    const status = reviewStatus(input.status)
    const document = input.document === undefined ? undefined : fileMutationPath(input.document, 'the document path')
    const state = stateForSender(event.sender.id)
    // The status-only door: it never stands in for Accept (ChangeStore.setReviewStatus).
    const change = await requireChanges(state).setReviewStatus(id, status, document)
    if (change.status === 'accepted' || change.status === 'rejected') {
      state.threads?.clearRestagedOrigin(id)
      state.agent?.clearRestagedOrigin(id)
    }
    sendSafe(state, 'changes:changed', null)
    hearBackSoon(state, change)
    return change
  })
  // The writer's reply on a reader's note or proposed edit (0.24 ticket 08): kept on the record as plain
  // text, then sent to the link the note came through by the window that collects (sharing-reader-replies.ts).
  // Never a write to a piece; never a decision on the note.
  ipcMain.handle('changes:release-reader-claim', async (event, id: unknown) => {
    const state = stateForSender(event.sender.id), workspace = requireWorkspace(state)
    if (typeof id !== 'string') return false
    const change = await requireChanges(state).get(id)
    if (!change) return false
    const released = await releaseReaderClaim(workspace.root, change, async () => {
      const ok = await askConfirm(state.window, {
        title: 'Release this reader edit?',
        detail: 'The edit may already be in the file on the other Mac. Check the text before accepting it again.',
        recover: 'Releasing allows another Mac to handle this item. It does not undo any edit.',
        confirmLabel: 'Release', tone: 'neutral',
      })
      assertSameWorkspaceAfterConfirm(state, workspace)
      return ok
    })
    sendSafe(state, 'changes:changed', null)
    return released
  })
  ipcMain.handle('changes:reader-reply', async (event, input: { id?: unknown; text?: unknown }) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    if (typeof input?.id !== 'string' || input.id === '') throw new Error('Name the comment to reply to.')
    const target = (await requireChanges(state).list()).find((change) => change.id === input.id)
    const note = target ? readerNoteOf(target) : null
    const visibility = note ? readerReplyVisibility(workspace.root, note.shareId) : 'private'
    const author = await humanAuthorForWorkspace(workspace.root)
    const change = await requireChanges(state).addReaderReply(input.id, readerReplyFor(input.text, author.name, Date.now(), undefined, visibility))
    sendSafe(state, 'changes:changed', null)
    hearBackSoon(state, change)
    return change
  })
  ipcMain.handle('changes:classify', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const id = reviewName(input.id, 'the change ID')
    const editClass = reviewEditClass(input.editClass)
    const state = stateForSender(event.sender.id)
    const change = await requireChanges(state).setEditClass(id, editClass)
    sendSafe(state, 'changes:changed', null)
    return change
  })
  // Accept/Reject from the docked Changes surface (Task 4): the agent routes it through the live staged
  // suggestion when there is one (same disk-writing pipeline as the callout), else resolves from the ledger.
  // How full the ledger is with undecided Changes from outside (in all, per source, per request),
  // and what the last look at the inbox did: the data for the dock's source label and clearing action.
  ipcMain.handle('changes:outside-summary', async (event): Promise<OutsideSummary> => {
    const state = stateForSender(event.sender.id)
    return outsideSummary(await requireChanges(state).list(), { limit: MAX_UNDECIDED_OUTSIDE_CHANGES, limitPerSource: MAX_UNDECIDED_PER_SOURCE }, outsideLooks.get(state) ?? null)
  })
  // The writer's one action to clear what came from outside: every undecided Change of one request,
  // or of one source, rejected in one write of the ledger. Exactly one of the two must be named.
  ipcMain.handle('changes:reject-outside', async (event, input: { request?: unknown; source?: unknown }) => {
    const state = stateForSender(event.sender.id)
    const byRequest = typeof input?.request === 'string' && input.request !== ''
    const bySource = typeof input?.source === 'string' && (OUTSIDE_SOURCES as readonly string[]).includes(input.source)
    if (byRequest === bySource) throw new Error('Name one request or one source to reject.')
    const rejected = await requireChanges(state).rejectOutside(byRequest ? { requestId: input.request as string } : { source: input.source as string })
    if (rejected.length > 0) sendSafe(state, 'changes:changed', null)
    return { rejected: rejected.length }
  })
  // Accept all from one source: each undecided Change of that source by the single Accept, in order
  // (agent.ts `acceptOutsideFromSource`). `open` names the documents the window has open: their Changes
  // come back in `open`, for the window to accept through its own route. A reader's are never accepted in bulk.
  ipcMain.handle('changes:accept-outside', async (event, input: { source?: unknown; open?: unknown }): Promise<OutsideBulkAccept> => {
    const state = stateForSender(event.sender.id)
    const source = input?.source
    if (typeof source !== 'string' || !(OUTSIDE_SOURCES as readonly string[]).includes(source) || source === 'reader') throw new Error('Name one source to accept from.')
    const open = Array.isArray(input?.open) ? input.open.filter((path): path is string => typeof path === 'string').slice(0, 1000) : []
    const outcome = await (await requireAgent(state)).acceptOutsideFromSource(source as OutsideSource, open)
    if (outcome.files.length > 0) notifyCollectionChanged(state, outcome.files)
    sendSafe(state, 'changes:changed', null)
    return outcome
  })
  ipcMain.handle('changes:batch-missing', async (event, input: unknown) => {
    if (!Array.isArray(input) || input.length > 1000 || !input.every(path => typeof path === 'string')) {
      throw new Error('Invalid outside proposal paths.')
    }
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    const paths = [...new Set<string>(input)]
    const checks = await Promise.all(paths.map(path => missingOutsideDocument(workspace, path)))
    return paths.filter((_, index) => checks[index])
  })
  ipcMain.handle('changes:batch-order', async (event, input: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    return orderOutsideBatch(workspace, await requireChanges(state).list(), batchTargets(input))
  })
  for (const action of ['clear', 'reject'] as const) {
    ipcMain.handle(`changes:batch-${action}`, async (event, input: unknown) => {
      const state = stateForSender(event.sender.id)
      const result = await requireChanges(state).decideOutsideBatch(batchTargets(input), action)
      if (result.decided) sendSafe(state, 'changes:changed', null)
      return result
    })
  }
  ipcMain.handle('changes:resolve', async (event, raw: unknown) => {
    const { id, action, options } = parseResolveChangeInput(raw)
    const state = stateForSender(event.sender.id)
    // What the accept wrote is the renderer's next baseline, never the file read back after it (Muse M2,
    // round 2): another program may write between the two, and that version was not seen. It is the
    // receipt of the accept's own write call (Sol r3 M1, Muse r3 S1), absent when the accept wrote nothing.
    // `sweep: false` only from Accept all from one source (the window's own route for an open document).
    const { receipt, ...result } = await (await requireAgent(state)).resolveChange(id, action, options)
    const change = await requireChanges(state).get(id)
    if (change) hearBackSoon(state, change)
    if (!result.applied || action !== 'accept') return result
    if (!change) return result
    const withWritten = receipt === undefined ? result : { ...result, written: receipt.written, seq: receipt.seq }
    // e2e only: another program writes the file between the accept and its readback (Muse r3 M1).
    // Honoured only in an unpackaged e2e run (as example-collection.ts gates its own e2e hook; review S1).
    const outside = e2eHooksAllowed() ? process.env.WRITEFLEX_E2E_ACCEPT_OUTSIDE_WRITE : undefined
    if (outside !== undefined) await writeFile(requireWorkspace(state).absolute(change.path), outside, 'utf8')
    try {
      const file = await requireWorkspace(state).readFile(change.path)
      notifyCollectionChanged(state, [change.path])
      return { ...withWritten, file }
    } catch {
      return withWritten
    }
  })
  ipcMain.handle('changes:save-version', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const name = reviewName(input.name, 'the version name')
    if (!Array.isArray(input.changeIds)) throw new Error('Invalid version request. Check the selected changes.')
    const changeIds = Array.from(input.changeIds, id => reviewName(id, 'the selected changes'))
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const result = await saveNamedVersion({
      path, name, changeIds,
      changes: requireChanges(state),
      versions: requireVersions(state),
      agent: await requireAgent(state),
      author: await humanAuthorForWorkspace(workspace.root),
      ...(note ? { note } : {}),
    })
    sendSafe(state, 'changes:changed', null)
    sendSafe(state, 'versions:changed', null)
    return result
  })
  // The four history answers a window asks for with every document come after the document itself (text-first.ts):
  // each works through the whole Collection's history on the main thread, once the records have been read.
  const afterText = <T,>(state: WindowState, work: () => T | Promise<T>): T | Promise<T> => state.textFirst ? state.textFirst.after(work) : work()
  ipcMain.handle('versions:attachment-suggestions', async (event, raw: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const path = fileMutationPath(raw, 'the document path')
    return afterText(state, () => suggestHistoryAttachments(workspace, path))
  })
  // The notice counts versions, so it says nothing until the whole history has been read; `versions:changed`
  // follows the last of it (sync-replica-session.ts).
  ipcMain.handle('versions:waiting', async (event) => {
    const state = stateForSender(event.sender.id)
    const { root } = requireWorkspace(state)
    return afterText(state, async () => await versionHistoryIsRead(root) ? waitingVersionHistory(root) : [])
  })
  ipcMain.handle('versions:attachment-undo', async (event, raw: unknown) => {
    const state = stateForSender(event.sender.id)
    const { root } = requireWorkspace(state)
    const path = fileMutationPath(raw, 'the document path')
    return afterText(state, async () => await versionHistoryIsRead(root) ? pendingHistoryAttachment(root, path) : null)
  })
  ipcMain.handle('versions:attach', async (event, raw: unknown) => {
    const request = fileMutationRecord(raw)
    const input = {
      from: fileMutationPath(request.from, 'the source document path'),
      to: fileMutationPath(request.to, 'the destination document path'),
    }
    if (/[\t\r\n]/.test(input.from) || /[\t\r\n]/.test(input.to)) {
      throw new Error('History paths cannot contain tabs or line breaks. Check both document paths.')
    }
    const state = stateForSender(event.sender.id)
    const ws = requireWorkspace(state)
    const text = `${input.from}\t${input.to}\n`
    await versionHistoryRead(ws.root)
    const heldBackOnly = waitingVersionHistory(ws.root).some(row => row.from === input.from)
    const validate = async () => {
      const suggestions = await suggestHistoryAttachments(ws, input.to)
      const waiting = waitingVersionHistory(ws.root)
      if (!waiting.some(row => row.from === input.from) && !suggestions.some(row => row.from === input.from)) throw new Error('This history attachment is no longer suggested.')
      const plan = previewVersionMap(ws.root, text, heldBackOnly)
      if (plan.refused.length || !plan.assignments.length) throw new Error(plan.refused[0]?.reason ?? 'No history is waiting to be attached.')
      return plan
    }
    const plan = await validate()
    const count = plan.assignments.length
    const confirmed = process.env.WRITEFLEX_E2E === '1'
      ? process.env.WRITEFLEX_E2E_ATTACH_HISTORY !== 'cancel'
      : await askConfirm(state.window, {
        title: 'Attach history here?', detail: `Move ${count} ${count === 1 ? 'version' : 'versions'} from ${input.from} to ${input.to}.`,
        recover: 'You can undo this attachment.', confirmLabel: 'Attach history', tone: 'neutral',
      })
    if (!confirmed) return null
    assertSameWorkspaceAfterConfirm(state, ws)
    await versionHistoryRead(ws.root) // before the turn: no save waits behind history still being downloaded
    const result = await ws.exclusiveAll(async () => {
      await versionHistoryRead(ws.root, HISTORY_WAIT_IN_TURN_MS)
      const current = await validate()
      if (JSON.stringify(current) !== JSON.stringify(plan)) throw new Error('History attachment changed since confirmation. Try again. Nothing was written.')
      return followVersionMap(ws.root, text, JSON.stringify(plan), heldBackOnly)
    })
    sendSafe(state, 'versions:changed', null)
    return result.undo
  })
  ipcMain.handle('versions:undo-attachment', async (event, raw: unknown) => {
    const id = reviewName(raw, 'the attachment ID')
    const state = stateForSender(event.sender.id)
    const ws = requireWorkspace(state)
    await versionHistoryRead(ws.root)
    await ws.exclusiveAll(async () => {
      await versionHistoryRead(ws.root, HISTORY_WAIT_IN_TURN_MS)
      return undoVersionMap(ws.root, id)
    })
    sendSafe(state, 'versions:changed', null)
  })
  // In a synced Collection the list shows what has been read so far, and is asked for again when more arrives.
  ipcMain.handle('versions:list', async (event, scope?: VersionScope) => {
    const state = stateForSender(event.sender.id)
    const versions = requireVersions(state)
    const arrived = !!state.syncReplicas
    return afterText(state, () => versions.list(scope, { arrived }))
  })
  ipcMain.handle('versions:rename', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const id = reviewName(input.id, 'the version ID')
    const name = reviewName(input.name, 'the version name')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const version = await requireVersions(state).rename(id, name, {
      author: await humanAuthorForWorkspace(workspace.root),
    })
    sendSafe(state, 'versions:changed', null)
    return version
  })
  // Version text: replica versions need no agent; other versions are read from the agent's History, and in
  // a synced Collection without the agent from the same store (version-content.ts replicaAwareReader).
  // Outside a synced Collection the agent is required as it always was.
  // In a OneDrive Collection only an agent already running is asked; one still starting is never waited for.
  const versionReader = (state: WindowState) =>
    state.syncReplicas
      ? replicaAwareReader(requireWorkspace(state).root, async () => state.agent ?? null, versionTextReader(requireWorkspace(state).root), (sha) => state.syncReplicas?.localBytes(sha) ?? null)
      : replicaAwareReader(requireWorkspace(state).root, async () => requireAgent(state))
  ipcMain.handle('versions:content', async (event, raw: unknown) => {
    const state = stateForSender(event.sender.id)
    let input
    try { input = parseVersionSelection(fileMutationRecord(raw)) } catch { return null }
    if (input.id === undefined && input.versionId === undefined && input.snapshotId === undefined) return null
    return readVersionContent(requireVersions(state), versionReader(state), input)
  })
  ipcMain.handle('versions:compare', async (event, raw: unknown) => {
    const request = fileMutationRecord(raw)
    const input = {
      path: fileMutationPath(request.path, 'the document path'),
      fromId: reviewName(request.fromId, 'the starting version'),
      toId: reviewName(request.toId, 'the ending version'),
      currentContent: typeof request.currentContent === 'string' ? request.currentContent : undefined,
    }
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    return compareVersionRange(
      requireVersions(state),
      requireChanges(state),
      versionReader(state),
      workspace,
      input,
      await humanAuthorForWorkspace(workspace.root),
    )
  })
  ipcMain.handle('versions:restore', async (event, raw: unknown) => {
    const request = fileMutationRecord(raw)
    const { basis } = request
    // A restore replaces the open document: like every editor write it says which version it replaces.
    if (!isSaveBasis(basis)) throw new SaveWithoutBasis(typeof request.path === 'string' ? request.path : 'the document')
    const input = parseVersionSelection(request)
    if (input.id === undefined && input.versionId === undefined && input.snapshotId === undefined) return null
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const versions = requireVersions(state)
    const bound = state.bindGeneration
    const live = () => state.bindGeneration === bound && state.workspace === workspace
    const replicas = state.syncReplicas ?? null
    const liveAgent = () => live() ? state.agent : null
    const agent = replicas ? null : await requireAgent(state)
    const reader = replicas
      ? replicaAwareReader(workspace.root, async () => liveAgent(), versionTextReader(workspace.root), (sha) => replicas.localBytes(sha))
      : replicaAwareReader(workspace.root, async () => agent)
    const checkpoints = replicas
      ? replicaRestoreCheckpoints({ replicas, liveAgent })
      : historyRestoreCheckpoints(agent!, versions)
    const assertLive = () => {
      if (!live()) throw new Error('The Collection changed before the restore could finish.')
    }
    try {
      assertLive()
      const restored = await restoreVersionContent(versions, { ...checkpoints, readSnapshotContent: (id) => reader.readSnapshotContent(id) }, workspace, { ...input, basis }, assertLive)
      if (restored && 'written' in restored && live()) {
        sendSafe(state, 'versions:changed', null)
        if (restored.file.path) notifyCollectionChanged(state, [restored.file.path])
      }
      return restored
    } catch (error) {
      if (error instanceof DiskChangedUnderBuffer) {
        return { refused: 'disk-changed' as const, path: error.path, diskText: error.diskText, message: error.message }
      }
      if (error instanceof DocumentChangedError) {
        const disk = await workspace.readFile(error.path).catch(() => null)
        return { refused: 'disk-changed' as const, path: error.path, diskText: disk?.content ?? null, message: 'The document changed on disk before the restore.' }
      }
      throw error
    }
  })

  // ---- Sources (Task 21, PRD S30) --------------------------------------------------------------
  // Reference material under research/ (recursively), surfaced beside Scraps. Unlike files.list this
  // includes PDFs/images, so it reads the dir directly under the Workspace guard (listSources). md
  // sources open in a tab (renderer); every other kind reveals in the OS file manager via
  // app:show-item. Folio-manifest `source` dirs join the list in Task 24 (Workspace.SOURCE_DIRS seam).
  ipcMain.handle('sources:list', async (event) =>
    requireWorkspace(stateForSender(event.sender.id)).listSources())
  // Reveal a Workspace file in the OS file manager (salvaged v3 channel, re-added in Task 21).
  // Relative paths stay behind Workspace.absolute; B5's one absolute-path case is admitted only
  // when SkillsRegistry confirms the exact path is a load error currently visible in the manager.
  ipcMain.handle('app:show-item', async (event, raw: unknown) => {
    const path = fileMutationName(raw, 'the item path')
    const absolute = isAbsolute(path)
      ? await skills.resolveRevealErrorSource(path)
      : requireWorkspace(stateForSender(event.sender.id)).absolute(fileMutationPath(path, 'the item path'))
    shell.showItemInFolder(absolute)
  })

  ipcMain.handle('file:read', async (event, raw: unknown) => {
    const path = fileMutationPath(raw, 'the document path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const result = await workspace.readFile(path)
    if (state.workspace !== workspace) throw new Error('The folder changed while reading the document.')
    return result
  })

  ipcMain.handle('file:read-editor', async (event, raw: unknown, root: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = state.workspace
    if (!workspace || workspace.root !== root) return { kind: 'stale' }
    let path: string
    try { path = fileMutationPath(raw, 'the document path') } catch { return { kind: 'unavailable' } }
    const bound = state.bindGeneration
    const reading = readEditorFile(workspace, path)
    state.cloudFiles?.opening(path)
    const result = await (state.textFirst?.reading(reading) ?? reading)
    if (state.bindGeneration !== bound || state.workspace !== workspace) return { kind: 'stale' }
    if (result.kind === 'read') {
      state.workspaceWatcher?.noteRead(result.file.path, result.content, async () =>
        (await workspace.readFile(path)).content)
      state.cloudFiles?.read(result.file.path)
    }
    return result
  })

  // ---- Collections (Task 23, ADR-0008) ---------------------------------------------------------
  // A folder is a Collection: its pieces as a sortable metadata table under an Index-Note cover. `dir`
  // is a workspace-relative directory ('' = the workspace root); a non-empty dir is boundary-validated
  // (the empty root subpath is allowed, mirroring jumps:scan's whole-workspace case). create-index and
  // new-piece are the ONLY write channels here — both user-initiated — and each pushes a tree refresh
  // (collection:changed) so the new file surfaces in the sidebar the moment it lands.
  const collectionDir = (input: { dir?: string } | undefined): string => {
    const dir = input?.dir ?? ''
    if (dir !== '') assertRelativeWorkspacePath(dir)
    return dir
  }
  ipcMain.handle('menu:model', (event, commands: MenuCommand[], focus: MenuFocus = 'other') => {
    stateForSender(event.sender.id)
    receiveCommandMenu(event.sender, commands, focus)
  })
  ipcMain.handle('menu:native-command', (event, id: string) => {
    invokeNativeMenuCommand(id, stateForSender(event.sender.id).window)
  })
  ipcMain.handle('menu:collection-active', (event, input: { active: boolean; folio?: boolean; canStart?: boolean }) => {
    const state = stateForSender(event.sender.id)
    state.collectionPageActive = input?.active === true
    state.collectionPageFolio = state.collectionPageActive && input?.folio === true
    state.collectionPageCanStartFolio = state.collectionPageActive && input?.canStart !== false
    router.refreshMenu?.()
  })
  ipcMain.handle('collection:begin-batch', event => {
    const state = stateForSender(event.sender.id)
    const finish = () => {
      collectionMoveBatches.delete(state)
      const paths = collectionBatches.finish(state)
      if (paths) notifyCollectionChanged(state, paths)
    }
    collectionBatches.begin(state, () => {
      event.sender.removeListener('did-start-loading', finish)
      event.sender.removeListener('render-process-gone', finish)
    })
    collectionMoveBatches.set(state, new RenameBatch())
    event.sender.once('did-start-loading', finish)
    event.sender.once('render-process-gone', finish)
  })
  ipcMain.handle('collection:end-batch', event => {
    const state = stateForSender(event.sender.id)
    collectionMoveBatches.delete(state)
    const paths = collectionBatches.finish(state)
    if (paths) notifyCollectionChanged(state, paths)
  })
  ipcMain.handle('collection:list', async (event, input: { dir?: string; includeSearchText?: boolean }) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    // A vault's works and Writing only hidden set decide which subfolders the Folder dashboard lists.
    const vault = vaultIndexService ? await vaultIndexService.get(workspace) : null
    const dir = collectionDir(input)
    const listing = await workspace.listFilesAndFolders(dir)
    return listCollection(workspace, dir, vault, { includeSearchText: input?.includeSearchText === true, listing })
  })
  ipcMain.handle('collection:status', async (event, input: { dir?: string }) =>
    collectionStatus(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  ipcMain.handle('collection:pattern', async (event, input: { dir?: string }) =>
    collectionPattern(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  ipcMain.handle('collection:query', async (event, input: { dir?: string; source?: string }) => {
    if (typeof input?.source !== 'string') throw new Error('Invalid collection:query source.')
    const parsed = parseQuery(input.source)
    if (parsed.ok && parsed.query.diary) {
      const root = settings.get(DIARY_FOLDER_SETTING)
      if (typeof root !== 'string' || !root.trim()) return { ok: false, source: input.source, error: { line: 1, message: 'No Diary designated.', humanReadable: 'Choose a Diary in Settings → Diary.' } }
      return evaluateCollectionQuery(new Workspace(root), '', input.source)
    }
    return evaluateCollectionQuery(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input), input.source)
  })
  ipcMain.handle('collection:unresolved-folder-pieces', async (event, input: { dir?: string }) =>
    unresolvedFolderPieces(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  // User metadata edits use the same local History store without waiting for model boot.
  const checkpointCollectionFile = async (state: WindowState, path: string) => {
    const workspace = requireWorkspace(state)
    if (workspace.classifyPath(path) !== 'document') throw new Error('Choose a document in this workspace.')
    assertCollectionWritable(workspace.root)
    const snapshots = gatedSnapshots(workspace.root, await SnapshotStore.open({ dir: join(workspace.root, '.bridle'), root: workspace.root }))
    await snapshots.snapshotFile(workspace.absolute(path), { sessionId: 'writeflex-user-metadata', capability: 'user.checkpoint', origin: 'host' })
  }
  const collectionPieceInput = (raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const dir = fileMutationPath(input.dir === undefined ? '' : input.dir, 'the Collection folder', true)
    if (!isUnderDir(path, dir)) {
      throw new Error('The document is outside this Collection. Check the Collection folder and document path.')
    }
    return { input, path, dir }
  }
  ipcMain.handle('collection:add-tags', async (event, raw: unknown) => {
    const { input, path, dir } = collectionPieceInput(raw)
    const { tags } = input
    assertCollectionTags(tags)
    const state = stateForSender(event.sender.id)
    await checkpointCollectionFile(state, path)
    let saved
    try {
      saved = await addCollectionPieceTags(requireWorkspace(state), dir, path, tags)
    } catch (error) {
      if (error instanceof DiskChangedUnderBuffer) {
        throw new Error('This document changed on disk. Review the disk changes, then try adding the tags again.')
      }
      throw error
    }
    notifyCollectionChanged(state, [saved.file.path])
    return saved
  })
  ipcMain.handle('collection:set-status', async (event, raw: unknown) => {
    const { input, path, dir } = collectionPieceInput(raw)
    let status: string
    try { status = normaliseCollectionStatus(input.status) }
    catch { throw new Error('Invalid status request. Check the Collection status.') }
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    await checkpointCollectionFile(state, path)
    let saved
    try {
      saved = await setCollectionPieceStatus(workspace, dir, path, status)
    } catch (error) {
      // D-STA-1: the file changed (or went) between the read the status was planned from and the commit, so
      // nothing was written; the caller gets the app's existing answer for a refused save.
      if (error instanceof DiskChangedUnderBuffer) throw new Error(STATUS_SAVE_REFUSED)
      throw error
    }
    notifyCollectionChanged(state, [saved.file.path])
    return saved
  })
  ipcMain.handle('collection:set-piece-mode', async (event, input: { dir?: string; folderPath?: string; mode?: string }) => {
    if (typeof input?.folderPath !== 'string') throw new Error('Invalid Folder Piece path.')
    assertRelativeWorkspacePath(input.folderPath)
    if (input.mode !== 'one' && input.mode !== 'many') throw new Error('Invalid Folder Piece mode.')
    const state = stateForSender(event.sender.id)
    const saved = await setCollectionPieceMode(requireWorkspace(state), collectionDir(input), input.folderPath, input.mode)
    notifyCollectionChanged(state, [saved.file.path])
    return saved
  })
  ipcMain.handle('collection:links', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const dir = fileMutationPath(input.dir === undefined ? '' : input.dir, 'the Collection folder', true)
    let override
    if (input.from !== undefined || input.content !== undefined) {
      const from = fileMutationPath(input.from, 'the source document path')
      if (typeof input.content !== 'string') throw new Error('Invalid Collection link request. Check the document text.')
      override = { from, content: input.content }
    }
    return collectionLinks(requireWorkspace(stateForSender(event.sender.id)), dir, override)
  })
  ipcMain.handle('collection:targets', (event) => allStates().flatMap((candidate) => candidate.workspace
    ? [{ windowId: candidate.window.webContents.id, name: candidate.workspace.root.split('/').at(-1) ?? candidate.workspace.root, current: candidate.window.webContents.id === event.sender.id }]
    : []))
  ipcMain.handle('collection:focus-piece', async (_event, input: { windowId?: number; path?: string }) => {
    if (typeof input?.windowId !== 'number' || typeof input?.path !== 'string') throw new Error('Invalid Collection Piece focus request.')
    assertRelativeWorkspacePath(input.path)
    const target = allStates().find((candidate) => candidate.window.webContents.id === input.windowId)
    if (!target?.workspace || !(await target.workspace.listFiles()).some((file) => file.path === input.path)) throw new Error('The selected Piece is no longer available.')
    focusFile(target, input.path)
    focusWindow(target.window)
  })
  const stubTarget = (event: Electron.IpcMainInvokeEvent, input: StubInput & { windowId?: number }): { state: WindowState; stub: StubInput } => {
    validateCollectionStubIpcInput(input)
    const state = input.windowId === undefined
      ? stateForSender(event.sender.id)
      : allStates().find((candidate) => candidate.window.webContents.id === input.windowId)
    if (!state?.workspace) throw new Error('The selected Collection window is no longer open.')
    const dir = collectionDir({ dir: input.dir })
    if (input.from) assertRelativeWorkspacePath(input.from)
    if (input.path) assertRelativeWorkspacePath(input.path)
    return {
      state,
      stub: {
        dir,
        title: input.title,
        gist: input.gist,
        ...(input.path ? { path: input.path } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.bodyLead !== undefined ? { bodyLead: input.bodyLead } : {}),
        ...(input.titleInFrontmatter !== undefined ? { titleInFrontmatter: input.titleInFrontmatter } : {}),
        ...(input.suppressBacklink !== undefined ? { suppressBacklink: input.suppressBacklink } : {}),
        ...(input.from ? { from: input.from } : {}),
        ...(input.createAnyway ? { createAnyway: true } : {}),
      },
    }
  }
  ipcMain.handle('collection:stub-preview', async (event, input: StubInput & { windowId?: number }) => {
    const { state, stub } = stubTarget(event, input)
    return previewCollectionStub(requireWorkspace(state), stub)
  })
  ipcMain.handle('collection:stub-create', async (event, input: StubInput & { windowId?: number }) => {
    const { state, stub } = stubTarget(event, input)
    const result = await createCollectionStub(requireWorkspace(state), stub)
    if (result.created) {
      notifyCollectionChanged(state, [result.path])
      if (state.agentReady) await (await requireAgent(state)).checkpointFile(result.path)
    }
    return result
  })
  ipcMain.handle('collection:create-index', async (event, input: { dir?: string }) => {
    const state = stateForSender(event.sender.id)
    // Refused in main for a folder inside another Folio or one whose Index Note is there (collection.ts `createIndexNote`).
    const path = await createIndexNote(requireWorkspace(state), collectionDir(input))
    notifyCollectionChanged(state, [path]) // the new Index Note appears in the tree and projections refresh
    return path
  })
  type CreatedPiece = { created: string; identity: PathIdentity; preference?: ReturnType<typeof preferredCollectionTitle>; saved?: AutoNameSave; revision: number }
  const createdPieces = new WeakMap<Workspace, Map<string, CreatedPiece>>()
  const autoNameUndos = new WeakMap<Workspace, Map<string, { oldPath: string; identity: PathIdentity }>>()
  const sameFileIdentity = (left: PathIdentity | undefined, right: PathIdentity) => left?.dev === right.dev && left.ino === right.ino
  const stopAutoName = (workspace: Workspace, path: string, piece: CreatedPiece) => {
    const pieces = createdPieces.get(workspace)
    if (pieces?.get(path) === piece) pieces.delete(path)
  }
  let namingCandidateId = 0

  ipcMain.handle('collection:new-piece', async (event, input: { dir?: string }) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const path = await workspace.exclusiveAll(async () => {
      const path = await createPiece(workspace, collectionDir(input))
      const identity = await lstat(workspace.absolute(path)).catch(() => null)
      if (identity?.isFile()) {
        const created = createdPieces.get(workspace) ?? new Map()
        created.set(path, { created: localCalendarDate(), identity, revision: 0 })
        createdPieces.set(workspace, created)
      }
      return path
    })
    notifyCollectionChanged(state, [path]) // the new piece appears in the tree and projections refresh
    return path
  })

  // ---- Folio (Task 24, ADR-0008) ---------------------------------------------------------------
  // A Folio is a folder declared to compile to one output via a `_report-structure.json` manifest.
  // folio:read parses it (null when the folder is a plain Collection). folio:create is the USER's
  // "Make Folio" — it drafts a manifest from the folder's numbered parts and, after a native confirm
  // showing that draft, writes it (only when absent). The AGENT's equivalent is folio.create_manifest,
  // staged/allowed through the capability pipeline; this direct path is the writer's own act.
  ipcMain.handle('folio:declaration', (event, input: { dir?: string }) => folioDeclarationReady(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  ipcMain.handle('folio:undo-turn-back', async (event, input: { dir?: string }) => {
    const state = stateForSender(event.sender.id)
    const dir = collectionDir(input)
    await prepareFolioInstructions(state, dir)
    const paths = await restoreTurnedBackFolio(requireWorkspace(state), dir)
    if (!paths) return false
    notifyCollectionChanged(state, paths)
    sendSafe(state, 'file:changed-on-disk', paths)
    return true
  })
  ipcMain.handle('folio:read', async (event, input: { dir?: string }) =>
    readManifest(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  // The same manifest, resolved: the pieces an export will write, in order, and the listed entries it
  // will leave out (file not found, or outside the Folio's folder). Null for a folder with no manifest.
  ipcMain.handle('folio:pieces', async (event, input: { dir?: string }) =>
    folioPieces(requireWorkspace(stateForSender(event.sender.id)), collectionDir(input)))
  // Which Folio a file belongs to and where it sits in it (line above the text, title-bar button).
  ipcMain.handle('folio:place', async (event, input: { path?: unknown }) =>
    typeof input?.path === 'string' ? folioPlace(requireWorkspace(stateForSender(event.sender.id)), input.path) : null)
  // The Folio a folder belongs to (same rule and cache as folio:place): the folder the Folio page opens on.
  ipcMain.handle('folio:dir', async (event, input: { dir?: unknown }) =>
    typeof input?.dir === 'string' ? folioDirOf(requireWorkspace(stateForSender(event.sender.id)), input.dir) : null)
  // Part titles (ticket 0.23-09): a part's title is its `#` heading. Parts with no heading get pending changes
  // in the ledger, never an edit (a title that differs from the heading is fixed by the title-conflict buttons). A Folio is checked once per window
  // when opened, when it is made and whenever a part is added; a proposal already in the ledger is not made twice.
  const checkedFolios = new WeakMap<WindowState, Set<string>>()
  const proposeTitlesFor = async (state: WindowState, dir: string): Promise<void> => {
    try {
      const workspace = requireWorkspace(state)
      const checked = checkedFolios.get(state) ?? new Set<string>()
      checkedFolios.set(state, checked)
      checked.add(`${workspace.root}\0${dir}`)
      const result = await proposePartTitles(workspace, requireChanges(state), dir)
      if (result.proposed > 0 || result.withdrawn > 0) sendSafe(state, 'changes:changed', null)
    } catch (error) {
      recordMainProcessDiagnostic('folio.part-titles.failed', { dir, message: error instanceof Error ? error.message : String(error) })
    }
  }
  ipcMain.handle('folio:check-part-titles', async (event, input: { path?: unknown }) => {
    if (typeof input?.path !== 'string') return null
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const folio = await folioContaining(workspace, input.path)
    if (!folio) return null
    if (checkedFolios.get(state)?.has(`${workspace.root}\0${folio.dir}`)) return { proposed: 0 }
    await proposeTitlesFor(state, folio.dir)
    return { proposed: 0 }
  })
  // The Outline's Folio part: the same Folio, with each piece and the folder's other files and their headings.
  ipcMain.handle('folio:outline', async (event, input: { path?: unknown }) =>
    typeof input?.path === 'string' ? folioOutline(requireWorkspace(stateForSender(event.sender.id)), input.path) : null)
  ipcMain.handle('folio:flush-result', (event, input: { id: string; saved: boolean }) => {
    const pending = folioFlushRequests.get(input?.id)
    if (!pending || pending.sender !== event.sender.id) return
    pending.done(input.saved === true)
  })
  ipcMain.handle('folio:create-nested', async (event, input: { dir?: string }) => {
    const state = stateForSender(event.sender.id)
    const dir = await createNestedFolio(requireWorkspace(state), collectionDir(input), async (path) => {
      if (state.agentReady) await (await requireAgent(state)).checkpointFile(path)
    })
    notifyCollectionChanged(state, [dir])
    return dir
  })
  ipcMain.handle('folio:turn-back', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const dir = fileMutationPath(input.dir === undefined ? '' : input.dir, 'the Folio folder', true)
    const requestId = typeof input.requestId === 'number' && Number.isSafeInteger(input.requestId) ? input.requestId : undefined
    const state = stateForSender(event.sender.id)
    const ws = requireWorkspace(state)
    const declaration = folioDeclaration(ws, dir)
    if (!declaration.isFolio && !declaration.repairNeeded) throw new Error('This folder is not a Folio.')
    const confirmed = process.env.WRITEFLEX_E2E === '1'
      ? process.env.WRITEFLEX_E2E_FOLIO !== 'cancel'
      : await askConfirm(state.window, {
        title: `Turn ${dir || 'this Folio'} back into a collection?`,
        detail: TURN_BACK_DESCRIPTION,
        recover: 'Undo restores the current Folio.', confirmLabel: 'Turn back into a collection',
      })
    if (!confirmed) return false
    // Re-check after the card: the folder must still be this window's and still a Folio.
    assertSameWorkspaceAfterConfirm(state, ws)
    const after = folioDeclaration(ws, dir)
    if (!after.isFolio && !after.repairNeeded) throw new Error('This folder stopped being a Folio while the card was open. Nothing was changed.')
    await prepareFolioInstructions(state, dir)
    const paths = await turnBackIntoCollection(ws, dir)
    notifyCollectionChanged(state, paths)
    sendSafe(state, 'file:changed-on-disk', paths)
    sendSafe(state, 'folio:turn-back-finished', requestId)
    const retired = paths.find(path => path.includes('.folio-turn-back-retired-'))
    return retired ? `Turned back into a collection. Earlier parked bytes are kept in ${retired}. Undo restores the current Folio.` : true
  })
  ipcMain.handle('folio:create', async (event, input: { dir?: string }): Promise<string | null> => {
    const state = stateForSender(event.sender.id)
    const ws = requireWorkspace(state)
    const dir = collectionDir(input)
    await assertManifestAbsent(ws, dir, message => sendSafe(state, 'window:status', message))
    await prepareFolioInstructions(state, dir)
    let { draft, warning, receiptSource } = await prepareMakeFolio(ws, dir)
    const confirmed = await confirmMakeFolio(state, dir, draft, warning)
    if (!confirmed) return null
    assertSameWorkspaceAfterConfirm(state, ws)
    // Re-check after the (blocking) confirm: the writer may have sat on the dialog while the agent
    // declared the same folder a Folio. Never clobber a manifest that appeared in the meantime.
    await assertManifestAbsent(ws, dir, message => sendSafe(state, 'window:status', message))
    await prepareFolioInstructions(state, dir)
    const restored = receiptSource === undefined ? null : await restoreTurnedBackFolio(ws, dir, { expectedSource: receiptSource, fallback: true })
    if (restored && !folioDeclaration(ws, dir).repairNeeded) {
      await activateFolioDeclaration(ws, dir)
      const added = await writeRestoredFolioInstructions(ws, dir, async (path) => {
        if (state.agentReady) await (await requireAgent(state)).checkpointFile(path)
      })
      restored.push(...added)
      notifyCollectionChanged(state, restored)
      sendSafe(state, 'file:changed-on-disk', restored)
      sendSafe(state, 'window:status', restoredFolioMessage(added))
      return folioDeclaration(ws, dir).manifest ? (dir ? `${dir}/${MANIFEST_NAME}` : MANIFEST_NAME) : indexNotePath(ws, dir)
    }
    if (!restored && receiptSource !== undefined) {
      ({ draft, warning } = await prepareMakeFolio(ws, dir))
      if (!await confirmMakeFolio(state, dir, draft, warning)) return null
      assertSameWorkspaceAfterConfirm(state, ws)
      await assertManifestAbsent(ws, dir, message => sendSafe(state, 'window:status', message))
      await prepareFolioInstructions(state, dir)
    }
    // Checked again inside the write turn and created exclusively: the awaits above leave room for another manifest.
    const saved = await createFolioManifest(ws, dir, draft, message => sendSafe(state, 'window:status', message))
    // The Folio's agent instructions (ticket 0.23-08). The manifest is the Folio; a failure here leaves
    // it made, and the Agent instructions row offers to write what is missing.
    let instructions: string[] = []
    try {
      if (!restored) instructions = await writeFolioAgentInstructions(ws, dir, async (path) => {
        if (state.agentReady) await (await requireAgent(state)).checkpointFile(path)
      })
      await recordFolioInstructionOwnership(ws, dir, instructions)
    } catch (error) {
      recordMainProcessDiagnostic('folio.agent-instructions.failed', { dir, message: error instanceof Error ? error.message : String(error) })
    }
    notifyCollectionChanged(state, [saved.file.path, ...(restored ?? []), ...instructions]) // the Folio badge + ordering pick it up
    if (instructions.length || restored?.length) sendSafe(state, 'file:changed-on-disk', [...(restored ?? []), ...instructions])
    if (warning) sendSafe(state, 'window:status', warning)
    await proposeTitlesFor(state, dir) // parts without a heading get a pending change (ticket 0.23-09)
    return saved.file.path
  })
  registerFolioAgentInstructionsIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    checkpointFile: async (state, path) => {
      if (!state.agentReady) return
      await (await requireAgent(state)).checkpointFile(path)
    },
    notifyCollectionChanged,
    notifyChangedOnDisk: (state, paths) => sendSafe(state, 'file:changed-on-disk', paths),
  })

  // ---- Tab groups (direction D) ------------------------------------------------------------
  // Read-only: which group (nearest Folio → nearest Index Note folder → own folder) each open tab
  // belongs to. The renderer derives the strip from it; nothing is stored for tabs.
  ipcMain.handle('tabs:groups', async (event, input: { paths?: unknown }) =>
    resolveTabGroups(requireWorkspace(stateForSender(event.sender.id)), tabGroupPaths(input)))

  // ---- Archive search (WF-4B) ------------------------------------------------------------
  // The scout CLI adapter and the in-draft writeflex:// link opener; see scout-ipc.ts.
  registerScoutIpcHandlers(ipcMain, {
    stateForSender,
    openFile: (state, filePath, line) => router.openFile(state, filePath, line),
  })

  // The floating Scratchpad (ADR-0050): answered for the calling window's bound folder only; see scratchpad-ipc.ts.
  registerScratchLiveReads(ipcMain, () => allStates().flatMap(state => state.workspace ? [{
    sender: state.window.webContents.id, root: state.workspace.root,
    send: (request) => sendSafe(state, 'scratchpad:read-buffers', request),
  }] : []))
  registerCloudFilesIpc(ipcMain)
  registerScratchpadIpc(ipcMain, {
    // The optional-source service reads the two Settings switches live from this store; its
    // onChange subscription kills outstanding result handles the moment a switch moves.
    external: bindScratchpadExternalSettings(settings),
    stateForSender,
    checkpointFile: async (sender, path) => {
      const state = stateForSender(sender)
      if (!state.agentReady) return
      await (await requireAgent(state)).checkpointFile(path)
    },
    announce: (root) => {
      // Legacy done/colour edits change SCRAPS.md files too, so the scraps listeners re-list as well.
      for (const other of allStates()) {
        if (other.workspace?.root !== root) continue
        sendSafe(other, 'scratchpad:changed', null)
        sendSafe(other, 'scraps:changed', null)
      }
    },
  })

  // Capture to research: the sheet's call into the one verb that spawns `scout capture`; see research-capture-ipc.ts.
  registerResearchCaptureIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    filed: (state, path) => notifyCollectionChanged(state, [path]),
  })

  // ---- Plan -------------------------------------------------------------------------------
  // Plan handlers live behind a narrow executable seam so their write ordering, validation,
  // checkpoint and invalidation behaviour can be exercised without booting all Electron IPC.
  registerPlanIpcHandlers(ipcMain, {
    identityStore: settings,
    stateForSender,
    requireWorkspace,
    proposePartTitles: proposeTitlesFor,
    checkpointFile: async (state, path) => {
      if (!state.agentReady) return
      await (await requireAgent(state)).checkpointFile(path)
    },
    notifyCollectionChanged,
    notifyChangedOnDisk: (state, paths) => sendSafe(state, 'file:changed-on-disk', paths),
    // Show bin in Finder (the Folio bin, folio-bin.ts): opens the pinned bin folder; the app never deletes a binned file.
    // A harness run opens nothing on screen.
    revealFolder: async (absolute) => {
      if (process.env.WRITEFLEX_E2E === '1') return
      const failure = await shell.openPath(absolute)
      if (failure) throw new Error(failure)
    },
  })
  // The Folio outline's Details card (0.26 ticket 4): one write for its seven fields, into the Folio's Index Note,
  // with the same checkpoint and the same buffer and collection notices as the Plan writes above.
  registerFolioDetailsIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    checkpointFile: async (state, path) => {
      if (!state.agentReady) return
      await (await requireAgent(state)).checkpointFile(path)
    },
    notifyCollectionChanged,
    notifyChangedOnDisk: (state, paths) => sendSafe(state, 'file:changed-on-disk', paths),
    writerName: async (_state, workspace) => (await humanAuthorForWorkspace(workspace.root)).name,
  })

  // The Folio room (ADR-0048): a read-only model of the Folio, and its UI state kept in app state, never in the Folio.
  registerFolioRoomIpc(ipcMain, { stateForSender, requireWorkspace, store: settings })
  // The Versions tab (Folio versions ticket 05): read-only lists of a Folio's versions and what one holds.
  registerFolioVersionsIpc(ipcMain, { stateForSender, requireWorkspace, requireChanges, afterTake: (state) => sendSafe(state, 'changes:changed', null), requireScratchpad: (state) => state.scratchpad ?? null, afterSend: announceScratchpad })
  // Versions of an inserted file (Folio versions ticket 19): list, compare, save a version, restore, save as a copy. Each runs over the Collection the window
  // held when the call began (`live`, and `windowOwner` before every write) and judges the path again in main.
  registerFileVersionsIpc(ipcMain, {
    context: async (event) => {
      const state = stateForSender(event.sender.id)
      const workspace = requireWorkspace(state)
      const versions = requireVersions(state)
      const bound = state.bindGeneration
      const live = (): boolean => state.bindGeneration === bound && state.workspace === workspace
      return {
        workspace, versions, confirmOwner: windowOwner(live),
        binding: {
          workspace, versions, live,
          agent: async () => (state.bindGeneration === bound ? state.agentReady ?? null : null),
          author: () => humanAuthorForWorkspace(workspace.root),
          onSaved: () => sendSafe(state, 'versions:changed', null),
          onFileWritten: (path: string) => notifyCollectionChanged(state, [path]),
        },
      }
    },
  })

  // Save Folio version (Folio versions ticket 04). The sheet's facts are read only; the save is the writer's go-ahead
  // (folioVersionSaveWithApproval: it accepts the writer's own waiting changes first, as the sheet says). Neither is a
  // request or a command: those never settle (requestedFolioVersionSave). The ⇧⌘S answer is app state, not a setting.
  const folioSheetDir = (input: { dir?: unknown } | undefined): string => {
    const dir = input?.dir
    if (typeof dir !== 'string' || dir.includes('\\') || dir.includes('\u0000')) throw new Error('Invalid Folio folder.')
    return collectionDir({ dir })
  }
  const folioSheetStores = async (state: ReturnType<typeof stateForSender>): Promise<FolioSheetStores> => {
    const workspace = requireWorkspace(state)
    return {
      workspace, versions: requireVersions(state), changes: requireChanges(state), folioVersions: new FolioVersionStore(workspace),
      snapshotHash: (snapshotId) => verifiedSnapshotHash(workspace.root, snapshotId), readBytes: (path) => readBytes(workspace, path),
      author: await humanAuthorForWorkspace(workspace.root),
    }
  }
  ipcMain.handle('folio-version-save:sheet', async (event, input: { dir?: unknown }) => {
    const state = stateForSender(event.sender.id)
    requireWorkspace(state)
    return folioSaveSheetFacts(await folioSheetStores(state), folioSheetDir(input))
  })
  ipcMain.handle('folio-version-save:save', async (event, raw: unknown) => {
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const input = fileMutationRecord(raw)
    const dir = fileMutationPath(input.dir, 'the Folio folder', true)
    if (dir.includes('\\')) throw new Error('Check the Folio folder before saving.')
    const { name, note, includeUnlisted, expect } = input
    if (typeof name !== 'string' || !name.trim()) throw new Error('Check the version name before saving.')
    // A supplied preview must still be matched under the Folio's lock.
    if (expect !== undefined && typeof expect !== 'string') throw new Error('Check the version preview. Reopen the save sheet and try again.')
    const bound = state.bindGeneration
    const agent = await requireAgent(state)
    const author = await humanAuthorForWorkspace(workspace.root)
    try {
      const saved = await folioVersionSaveWithApproval({
        workspace, versions: requireVersions(state), changes: requireChanges(state),
        live: () => state.bindGeneration === bound && state.workspace === workspace,
        agent: async () => agent, settleAgent: async () => agent,
        author: async () => author,
      })({
        dir, name, includeUnlisted: includeUnlisted !== false,
        ...(typeof note === 'string' && note.trim() !== '' ? { note } : {}),
        ...(expect !== undefined ? { expectFingerprint: expect } : {}),
      }, async () => {})
      sendSafe(state, 'changes:changed', null)
      sendSafe(state, 'versions:changed', null)
      return saved
    } catch (error) {
      if (!(error instanceof FolioSaveChanged)) throw error
      // Nothing was written. The sheet is given the Folio as it is now and says what moved; the writer decides again.
      const answer: FolioSaveChangedAnswer = { changed: true, facts: await folioSaveSheetFacts(await folioSheetStores(state), dir) }
      return answer
    }
  })
  ipcMain.handle('folio-version-save:choice', () => settings.folioSaveChoice())
  ipcMain.handle('folio-version-save:set-choice', (_event, input: { choice?: unknown }) =>
    input?.choice === 'folio' || input?.choice === 'part' ? settings.setFolioSaveChoice(input.choice) : false)

  // Import a co-author's Word revision, steps 1 and 2 (Folio versions ticket 14). Only the commit writes (the safety version, her objects, one record),
  // and only on the writer's "Bring changes into the Folio". The window never names a file: the system dialog does (under the e2e fence, the environment).
  registerFolioVersionImportIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    chooseFile: async (event) => {
      const state = stateForSender(event.sender.id)
      if (process.env.WRITEFLEX_E2E === '1') {
        const scripted = process.env.WRITEFLEX_E2E_IMPORT
        return !scripted || scripted === 'cancel' ? null : scripted
      }
      const result = await dialog.showOpenDialog(state.window, {
        title: 'Choose the Word file',
        properties: ['openFile'],
        filters: [{ name: 'Word document', extensions: ['docx'] }],
      })
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    deps: async (event, workspace) => {
      const state = stateForSender(event.sender.id)
      const bound = state.bindGeneration
      const agent = await requireAgent(state)
      const author = await humanAuthorForWorkspace(workspace.root)
      const stores = await folioSheetStores(state)
      const save = requestedFolioVersionSave({
        workspace, versions: requireVersions(state), changes: requireChanges(state),
        live: () => state.bindGeneration === bound && state.workspace === workspace,
        agent: async () => agent, author: async () => author,
      })
      return {
        workspace, folioVersions: new FolioVersionStore(workspace), reader: defaultReaderSources(workspace), compare: defaultCompareSources(workspace),
        // Her changes are staged in this window's review ledger (ticket 15): one batch write, over the parts as the guarded reader finds them.
        changes: requireChanges(state), readWorking: (path) => readBytes(workspace, path).catch(() => null),
        sheetFacts: (dir) => folioSaveSheetFacts(stores, dir),
        // Asked before every write: the window must still hold the Collection it held when this import began.
        confirmOwner: windowOwner(() => state.bindGeneration === bound && state.workspace === workspace),
        // The app's own Folio save, which settles nothing: the writer's own waiting changes make it refuse, and the import says so.
        save: ({ dir, name }) => save({ dir, name }, async () => {}),
      }
    },
    versionsChanged: (event) => sendSafe(stateForSender(event.sender.id), 'versions:changed', null),
  })

  // The decide step of Import (Folio versions ticket 16): the list is read only; a structure decision (add her new section as a part, her order or
  // mine, take a part out of the running order) writes only on the writer's click, through the Outline's own guarded routes, and records itself in the Folio journal.
  registerFolioVersionDecideIpc(ipcMain, {
    stateForSender,
    requireWorkspace,
    deps: async (event, workspace) => {
      const state = stateForSender(event.sender.id)
      const bound = state.bindGeneration
      return {
        workspace, folioVersions: new FolioVersionStore(workspace), reader: defaultReaderSources(workspace), changes: requireChanges(state),
        readWorking: (path) => readBytes(workspace, path).catch(() => null),
        confirmOwner: windowOwner(() => state.bindGeneration === bound && state.workspace === workspace),
        // The same checkpoint every Outline write takes before it touches the Index Note or the manifest.
        planOptions: {
          beforeIndexWrite: async (path) => { if (state.agentReady) await (await requireAgent(state)).checkpointFile(path) },
          beforeManifestWrite: async (path) => { if (state.agentReady) await (await requireAgent(state)).checkpointFile(path) },
        },
        published: (paths) => {
          notifyCollectionChanged(state, paths)
          sendSafe(state, 'file:changed-on-disk', paths)
        },
      }
    },
    changed: (event) => { const state = stateForSender(event.sender.id); sendSafe(state, 'versions:changed', null); sendSafe(state, 'changes:changed', null) },
  })

  // Widgets (interactive-widgets-in-documents, ticket 02): the HTML of an embed line's file, resolved
  // inside this window's workspace and read here; the renderer runs it in a sealed frame.
  const widgetWatches = createWidgetWatches({
    watchFolder: (folder, listener, failed) => watchSharedFolder(folder, {}, (_event, name) => { if (name) listener(String(name)) }).on('error', failed),
    notify: (windowId, paths) => {
      const state = allStates().find((candidate) => !candidate.window.isDestroyed() && candidate.window.webContents.id === windowId)
      if (state) sendSafe(state, 'file:changed-on-disk', paths)
    },
  })
  registerWidgetIpcHandlers(ipcMain, {
    workspaceRootFor: (event) => requireWorkspace(stateForSender(event.sender.id)).root,
    watches: widgetWatches,
  })
  registerWidgetInsertHandlers(ipcMain, { workspaceRootFor: (event) => requireWorkspace(stateForSender(event.sender.id)).root })
  registerWidgetOpenHandler(ipcMain, {
    workspaceRootFor: (event) => requireWorkspace(stateForSender(event.sender.id)).root,
    // Hidden e2e must not bring a browser to the foreground (same rule as windows.ts).
    openExternal: (url) => { if (process.env.WRITEFLEX_E2E !== '1') void shell.openExternal(url) },
  })

  // Standard widgets (ticket 04a): create and insert (a document in no Folio gets its own folder, as the writer chose in the sheet), update a
  // recipe, build, and undo the step. Main reads and writes; the renderer names workspace paths only.
  // Files kept in sync with an original outside the Workspace (ticket 04c): the app-local grant store, in the app's
  // data folder, never inside a Workspace. Only the picker's intake writes it; the build reads it.
  setAppSyncGrantStore(new SyncGrantStore(join(app.getPath('userData'), 'widget-sync-grants.json')))
  registerStandardWidgetHandlers(ipcMain, {
    workspaceFor: (event) => requireWorkspace(stateForSender(event.sender.id)),
    // The native picker (Choose file… in the widget workbench). Called through `dialog` at the moment of the pick.
    pickDialog: (event) => (options) => dialog.showOpenDialog(stateForSender(event.sender.id).window, options),
    notifyChanged: (event, paths) => {
      const state = stateForSender(event.sender.id)
      invalidateFolioPlaces(requireWorkspace(state).root)
      notifyCollectionChanged(state, paths)
      sendSafe(state, 'file:changed-on-disk', paths)
    },
    // An undecided Change from outside filed for a moved document follows it, as on a rename (never fails the step).
    followMoves: async (event, moves) => {
      const state = stateForSender(event.sender.id)
      for (const { from, to } of moves) {
        try {
          if (await state.changes?.followRename(from, to)) sendSafe(state, 'changes:changed', null)
        } catch (error) {
          void recordMainProcessDiagnostic('outside-changes.rename-not-followed', { from, to, message: error instanceof Error ? error.message : String(error) })
        }
      }
    },
  })

  // Running-order proposals (ticket 09): the Agent pane's proposal card.
  registerPlanProposalIpcHandlers(ipcMain, {
    stateForSender,
    requireAgent,
    notifyCollectionChanged,
    notifyChangedOnDisk: (state, paths) => sendSafe(state, 'file:changed-on-disk', paths),
  })

  // The Board's material steps (scraps tickets 02 and 03): offcut to idea, drawer scrap to the end of
  // its piece, a source attached to a piece, and their undo. One desk per agent instance: its restore points live in that agent's
  // snapshot journal, beside the agent's own, so one ⌘⇧Z restores both files the step wrote.
  const boardDesks = new WeakMap<object, BoardMaterialDesk>()
  // The vault of the window's own root (vaults ticket 01): read, create, pins, whole save, change push.
  const unsubscribeVault = registerVaultIpcHandlers(ipcMain, {
    stateForSender,
    rootOf: (state) => state.workspace?.root ?? null,
    allStates,
    send: sendSafe,
    onWindowReleased,
  })
  // The vault switcher (vaults ticket 06): the menu's lists, and replacing this window by one on another root.
  registerSwitcherIpcHandlers(ipcMain, {
    stateForSender,
    rootOf: (state) => state.workspace?.root ?? null,
    lists: () => {
      const lists = startScreenLists(settings)
      return { pinned: lists.pinned, recents: lists.recents.map((recent) => recent.root) }
    },
    presence: (roots) => rootPresences(roots, { cacheDir: vaultIndexDir }),
    home: app.getPath('home'),
    isKnownRoot: async (root) => (await router.isKnownRoot?.(root)) === true,
    pickRoot: async (state) => {
      const result = await dialog.showOpenDialog(state.window, {
        title: 'Open Folder or Markdown File',
        properties: ['openFile', 'openDirectory'],
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }],
      })
      if (result.canceled || result.filePaths.length === 0) return null
      const picked = normaliseRoot(result.filePaths[0]!)
      if (statSync(picked).isDirectory()) return { root: picked, focusFile: null }
      // A file opens its resolved Workspace root at that file, as windows.ts openFile does.
      if (!isMarkdownPath(picked)) {
        await dialog.showMessageBox(state.window, { type: 'info', message: 'Cannot open file', detail: 'WriteFlex opens Markdown files and folders.' })
        return null
      }
      try {
        const root = resolveWorkspaceRoot(picked)
        return { root, focusFile: picked.slice(root.length + 1) }
      } catch (error) {
        if (!(error instanceof WorkspaceRootError)) throw error
        await dialog.showMessageBox(state.window, { type: 'info', message: 'Cannot open file', detail: error.message })
        return null
      }
    },
    switchWindow: async (state, root, focusFile) => {
      if (!router.switchWindow) throw new Error('Switching folders is not available.')
      return router.switchWindow(state, root, focusFile)
    },
  })
  // Any change to a root's vault.json (own write or outside) can move the hidden set, so each window on
  // that root drops its index and gets a fresh `vault:index-changed` once the burst settles.
  const unsubscribeVaultIndex = onVaultChanged((root) => {
    for (const state of allStates()) if (state.workspace?.root === root) scheduleVaultIndexRecompute(state, [])
  })
  registerBoardMaterialIpcHandlers(ipcMain, {
    stateForSender,
    deskFor: async (state) => {
      const agent = await requireAgent(state)
      let desk = boardDesks.get(agent)
      if (!desk) {
        desk = new BoardMaterialDesk(requireWorkspace(state), agent.hostSnapshots(), requireScraps(state))
        boardDesks.set(agent, desk)
      }
      return desk
    },
    listSources: (state, input) => readPieceSources(requireWorkspace(state), input),
    publish: (state, paths) => {
      notifyCollectionChanged(state, paths)
      sendSafe(state, 'file:changed-on-disk', paths)
      sendSafe(state, 'scraps:changed', null)
    },
  })

  // ---- Frontmatter organ (Task 22, ADR-0008) ---------------------------------------------------
  // READ-ONLY: parse a Workspace file's leading YAML frontmatter into a typed shape (null when the
  // file is bare — frontmatter is never auto-inserted). The renderer-supplied path is boundary +
  // symlink validated by Workspace.readFile before any disk access. There is deliberately no write
  // channel here — agent-staged normalisation arrives in T24 through the suggestion pipeline.
  ipcMain.handle('metadata:values', async (event, exclude: unknown) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    return workspaceMetadataValues(workspace, typeof exclude === 'string' && exclude.length < 4096 ? exclude : undefined)
  })
  ipcMain.handle('frontmatter:read', async (event, raw: unknown) => {
    const path = fileMutationPath(raw, 'the document path')
    const { content } = await requireWorkspace(stateForSender(event.sender.id)).readFile(path)
    return parseFrontmatter(content)
  })
  // Writing goals (Round A T5, ADR-0002/0019/0028): a DIRECT frontmatter write — the writer's own
  // act through the "Set writing goal…" command, deliberately NOT the staged `frontmatter.set`
  // agent capability (no agent, no review queue; the ADR-0019 pattern: the writer states an intent,
  // a capture path writes the fields). `target: null` clears both keys; the body bytes never change.
  ipcMain.handle('goal:set', async (event, input: { path?: string; target?: number | null; due?: string | null; basis?: unknown }) => {
    if (typeof input?.path !== 'string') throw new Error('Invalid document path.')
    assertRelativeWorkspacePath(input.path)
    // The goal is written into the open document: like every editor write it says which version of the
    // file it was based on, and main writes only over that version (document-owner plan, parcel 2a).
    if (!isSaveBasis(input.basis)) throw new SaveWithoutBasis(input.path)
    const basis = input.basis
    const target = input.target ?? null
    const due = input.due ?? null
    if (target !== null && (!Number.isSafeInteger(target) || target <= 0)) {
      throw new Error('A writing goal must be a positive whole number of words.')
    }
    if (due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
      throw new Error('A due date must be an ISO date (YYYY-MM-DD).')
    }
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const { content } = await workspace.readFile(input.path)
    if (!basisAllows(basis, content)) {
      return { refused: 'disk-changed' as const, path: input.path, diskText: content, message: new DiskChangedUnderBuffer(input.path, content).message }
    }
    const next = target === null
      ? removeFrontmatterKeys(content, ['goal', 'due'], input.path)
      : removeFrontmatterKeys(
          setFrontmatterKeys(content, { goal: String(target), ...(due ? { due } : {}) }, input.path),
          due ? [] : ['due'],
          input.path,
        )
    if (next === content) return workspace.readFile(input.path) // no-op: clearing an absent goal
    let saved: Awaited<ReturnType<Workspace['saveFile']>>
    try {
      // Compared again in the tick of the rename: a version written meanwhile is not replaced.
      saved = await workspace.saveFile(input.path, next, { beforeCommit: workspace.commitOnlyOver(input.path, basis) })
    } catch (error) {
      if (error instanceof DiskChangedUnderBuffer) {
        return { refused: 'disk-changed' as const, path: error.path, diskText: error.diskText, message: error.message }
      }
      throw error
    }
    notifyCollectionChanged(state, [saved.file.path])
    return saved
  })
  // Contents depth kept with the Folio (its Index Note) or the document: `toc_depth` in its frontmatter.
  // The Export sheet reads it when it opens; it is saved only by an HTML export (export:document and
  // export:bundle above). The sheet names a scope (a document, or a Folio's folder), never a file: main
  // derives the file itself. export-toc-depth.ts owns the rules.
  ipcMain.handle('export:toc-depth:read', async (event, input: unknown) =>
    readTocDepthSource(requireWorkspace(stateForSender(event.sender.id)), input))
  // e2e only (WRITEFLEX_E2E_SAVE_OUTSIDE_WRITE, a JSON object of path → text): the outside text for a
  // path's next save, taken once. Read when a save asks, never at registration (review S2): a malformed
  // value fails that save in an e2e run, not the app's start.
  const e2eSaveOutsideTaken = new Set<string>()
  const takeE2eSaveOutsideWrite = (path: string): string | undefined => {
    if (!e2eHooksAllowed() || e2eSaveOutsideTaken.has(path)) return undefined
    const raw = process.env.WRITEFLEX_E2E_SAVE_OUTSIDE_WRITE
    if (!raw) return undefined
    const text = (JSON.parse(raw) as Record<string, string>)[path]
    if (text === undefined) return undefined
    e2eSaveOutsideTaken.add(path)
    return text
  }
  ipcMain.handle('file:save', async (event, raw: unknown) => {
    const input = parseFileSaveInput(raw)
    // Autosave keeps local recovery and replica versions for OneDrive Collections. Agent snapshots
    // elsewhere still follow ADR-0013's explicit checkpoint policy.
    const state = stateForSender(event.sender.id)
    // The Change journal is ChangeStore's alone: a proposal's record (the new file it shows) is not editable here.
    if (isChangeJournalPath(input.path)) throw new Error('The change journal cannot be saved from the editor.')
    // This save's editor receipt (backup-helper/receipt-service.ts): null unless the backup trial is enabled for
    // this window's folder and the save says which epoch and gen it carries (`receipt`, checked there).
    let receipt: MainSaveReceipt | null = null
    try {
      // The editor's text is LF; saveEditorText writes nothing for an unchanged document and restores
      // the file's own line endings and BOM for an edited one (bug 01).
      const workspace = requireWorkspace(state)
      // Pin the recovery owner across awaits: a window may close or bind another Collection meanwhile.
      const replicas = state.syncReplicas
      receipt = await saveReceiptPort().beginSave(event.sender.id, workspace.root, input.path, input.receipt)
      // A synced Collection (OneDrive): the text this save replaces is kept as a version first.
      // Local and synchronous: never waits for OneDrive (replica-save-cycles.ts). Keep mine refuses here if
      // the other copy cannot be kept.
      replicas?.beforeSave(input.path, input.basis)
      const piece = input.basis.kind === 'disk' ? createdPieces.get(workspace)?.get(input.path) : undefined
      const undo = autoNameUndos.get(workspace)?.get(input.path)
      let pieceIdentity: PathIdentity | undefined
      let undoIdentity: PathIdentity | undefined
      const saved = await workspace.saveEditorText(input.path, input.content, input.basis, {
        ...(receipt ? { receipt } : {}),
        ...(undo || piece ? { beforeCommit: (target?: CommitTarget) => {
          if (!target) return
          const standing = lstatSync(workspace.absolute(input.path), { throwIfNoEntry: false })
          const staged = { dev: Number(target.staged.dev), ino: Number(target.staged.ino) }
          if (piece && sameFileIdentity(standing, piece.identity)) pieceIdentity = staged
          if (undo && sameFileIdentity(standing, undo.identity)) undoIdentity = staged
        } } : {}),
      })
      if (undo && undoIdentity && saved.content === saved.written) undo.identity = undoIdentity
      let naming: AutoNameSave['candidate'] | undefined
      let nameError: string | undefined
      if (piece && createdPieces.get(workspace)?.get(input.path) === piece) {
        piece.identity = pieceIdentity ?? piece.identity
        const revision = ++piece.revision
        piece.saved = undefined
        if (saved.written === saved.content && hasNewCollectionTitle('', input.content)) {
          try {
            const preference = await (piece.preference ??= preferredCollectionTitle(workspace, input.path))
            const title = collectionNamingTitle('', input.content, preference)
            if (title && piece.revision === revision && createdPieces.get(workspace)?.get(input.path) === piece) {
              naming = { ...title, id: ++namingCandidateId }
              piece.saved = { content: saved.written, created: piece.created, candidate: naming }
            }
          } catch (error) {
            if (createdPieces.get(workspace)?.get(input.path) === piece) {
              stopAutoName(workspace, input.path, piece)
              nameError = error instanceof Error ? error.message : 'The Collection title could not be read.'
            }
          }
        }
      }
      replicas?.saved(saved.file.path, saved.written, input.basis)
      if (saved.written) gitSyncSaved(workspace.root, saved.file.path)
      // Durable only after the file and its folder are synced and read back (never a claim of backup).
      if (receipt) await receipt.saved(workspace.absolute(input.path), saved.written)
      // Saved in place: the renderer patches this one listing entry instead of re-listing the folder.
      if (state.workspace === workspace) notifyCollectionChanged(state, [saved.file.path], saved.file.path === input.path ? saved.file : undefined)
      // e2e only: another program writes the file between this save's commit and its readback, once per
      // path named in WRITEFLEX_E2E_SAVE_OUTSIDE_WRITE (a JSON object of path → text).
      const outside = takeE2eSaveOutsideWrite(input.path)
      if (outside !== undefined) {
        await writeFile(workspace.absolute(input.path), outside, 'utf8')
        return { ...(await workspace.readFile(input.path)), written: saved.written, seq: saved.seq }
      }
      return { ...saved, ...(naming ? { naming } : {}), ...(nameError ? { nameError } : {}) }
    } catch (error) {
      if (receipt) await receipt.failed()
      if (error instanceof DiskChangedUnderBuffer) {
        return { refused: 'disk-changed' as const, path: error.path, diskText: error.diskText, message: error.message }
      }
      if (error instanceof NameTaken) return { refused: 'name-taken' as const, path: error.path, message: error.message }
      if (!isRescuedEmptyWriteRefusal(error)) throw error
      return {
        refused: true as const,
        path: error.path,
        message: error.message,
        rescueDirectory: error.rescueDirectory,
        previousRescuePath: error.previousRescuePath,
        rejectedRescuePath: error.rejectedRescuePath,
      }
    }
  })
  // Deliberate emptying is a distinct, confirmation-gated main-process operation. It first takes the
  // guarded path so both sides are rescued, then offers the one explicit override ADR-0031 requires.
  // A retry through ordinary file:save can never turn into an implicit success.
  ipcMain.handle('file:clear', async (event, input: { path: string }) => {
    if (typeof input?.path !== 'string') throw new Error('Invalid document path.')
    assertRelativeWorkspacePath(input.path)
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    let refusal: RescuedEmptyWriteRefusal | undefined
    // A file found with no text is emptied without asking, but only over the text found (saveFile checks it
    // in the rename tick). Text written there meanwhile refuses that write; the next try finds the text and
    // takes the guarded path below (rescue, then the confirmation). Final review round 1, finding 2.
    let changedMeanwhile: DiskChangedUnderBuffer | undefined
    for (let attempt = 0; attempt < 3 && refusal === undefined; attempt++) {
      try {
        const alreadyEmpty = await workspace.saveFile(input.path, '')
        notifyCollectionChanged(state, [alreadyEmpty.file.path])
        return { file: alreadyEmpty, rescueDirectory: null }
      } catch (error) {
        if (error instanceof DiskChangedUnderBuffer) { changedMeanwhile = error; continue }
        if (!isRescuedEmptyWriteRefusal(error)) throw error
        refusal = error
      }
    }
    if (refusal === undefined) {
      // Changed under every try: nothing was cleared, and the renderer re-reads the disk.
      const error = changedMeanwhile!
      return { refused: 'disk-changed' as const, path: error.path, diskText: error.diskText, message: error.message }
    }
    const response = process.env.WRITEFLEX_E2E === '1'
      ? (process.env.WRITEFLEX_E2E_CLEAR_DOCUMENT === 'confirm' ? 1 : 0)
      : (await askConfirm(state.window, {
          title: `Clear ${input.path}?`,
          detail: 'This removes all text from the document. Clear it only if you meant to remove everything.',
          recover: `The previous content is still intact, and rescue copies are in ${refusal.rescueDirectory}.`,
          confirmLabel: 'Clear document',
          cancelLabel: 'Keep previous content',
        })) ? 1 : 0
    if (response !== 1) return null
    assertSameWorkspaceAfterConfirm(state, workspace)
    // The writer confirmed clearing the version that was rescued before the dialog. Another version on
    // disk now (written while the dialog was up) is not cleared: compared in the tick of the rename.
    let cleared: Awaited<ReturnType<Workspace['saveFile']>>
    try {
      cleared = await workspace.saveFile(input.path, '', {
        allowExplicitEmpty: true,
        beforeCommit: workspace.commitOnlyOver(input.path, { kind: 'disk', text: refusal.previousText }),
      })
    } catch (error) {
      if (error instanceof DiskChangedUnderBuffer) {
        return { refused: 'disk-changed' as const, path: error.path, diskText: error.diskText, message: error.message }
      }
      throw error
    }
    notifyCollectionChanged(state, [cleared.file.path])
    return { file: cleared, rescueDirectory: refusal.rescueDirectory }
  })
  // Tier-2 checkpoint (ADR-0013): snapshot a file's current on-disk state as a returnable point. `auto`
  // marks a checkpoint the app made on the writer's behalf (on close): those are suppressed when the
  // "checkpoint on close" setting is off ('manual'). An explicit ⌘S checkpoint (auto:false) always fires.
  // Auto-save has already put the latest text on disk, so this snapshots exactly what the writer sees.
  // One document's checkpoint, for the IPC call below (⌘S, closing a tab) and for a closing window's
  // run (close-checkpoints.ts), which resolves the agent and the author once for all of its documents.
  const checkpointDocument = async (state: WindowState, agent: Awaited<ReturnType<typeof requireAgent>>, path: string, auto: boolean, author?: AuthorIdentity): Promise<boolean> => {
    // A spec makes every checkpoint slow to show that a closing window does not wait for them.
    const e2eDelay = process.env.WRITEFLEX_E2E === '1' ? Number(process.env.WRITEFLEX_E2E_CHECKPOINT_DELAY_MS ?? 0) : 0
    if (e2eDelay > 0) await new Promise((resolve) => setTimeout(resolve, e2eDelay))
    const recorded = auto && settings.get('snapshots.frequency') === 'manual'
      ? false
      : await agent.checkpointFile(path)
    // The same close event creates ADR-0031's one foundation version. This is independent of the
    // close-checkpoint preference: that setting suppresses tier 2, not the one automatic tier-3 floor.
    if (auto) {
      const workspace = requireWorkspace(state)
      const initial = await saveInitialVersionOnClose({
        path,
        workspace,
        agent,
        versions: requireVersions(state),
        author: author ?? await humanAuthorForWorkspace(workspace.root),
      })
      if (initial) sendSafe(state, 'versions:changed', null)
    }
    return recorded
  }
  ipcMain.handle('snapshot:checkpoint', async (event, raw: unknown) => {
    const input = agentMutationRecord(raw)
    const path = agentMutationPath(input.path, 'the document path')
    // Only true marks an automatic checkpoint. Anything else keeps the explicit checkpoint path.
    const auto = input.auto === true
    // Checkpoints are a data-safety tier: if the agent is still booting, WAIT for it rather than
    // silently dropping the snapshot; only a window with no Workspace at all skips (agentReady null).
    const state = stateForSender(event.sender.id)
    if (!state.agentReady) return false
    const startedAt = Date.now()
    try {
      return await checkpointDocument(state, await requireAgent(state), path, auto)
    } finally {
      void recordMainProcessDiagnostic('snapshot.checkpoint.settled', { auto, elapsedMs: Date.now() - startedAt })
    }
  })
  // Keep one exact version before it is replaced (Merge on the changed-on-disk banner): the receipt names
  // the History entry whose sha256 equals `text` (preserve-version.ts). With no agent there is no History,
  // and the request is refused: nothing is kept elsewhere and nothing is written.
  ipcMain.handle('snapshot:preserve', async (event, input: { path: string; text: string }) => {
    if (typeof input?.path !== 'string' || typeof input.text !== 'string') throw new Error('Invalid preserve request.')
    assertRelativeWorkspacePath(input.path)
    const state = stateForSender(event.sender.id)
    // A spec makes keeping slow, to press keys while the Merge sheet is writing.
    const e2eDelay = process.env.WRITEFLEX_E2E === '1' ? Number(process.env.WRITEFLEX_E2E_PRESERVE_DELAY_MS ?? 0) : 0
    if (e2eDelay > 0) await new Promise((resolve) => setTimeout(resolve, e2eDelay))
    // A OneDrive Collection: the replica store keeps it (same hash check), never waiting for an agent that is
    // still starting. Elsewhere History through the agent, as before (sync-replica-session.ts).
    const result = await preserveDocumentVersion({
      path: input.path, text: input.text, replicas: state.syncReplicas ?? null,
      liveAgent: state.agent ?? null, pendingAgent: state.agentReady ?? null, preserveVersion,
    })
    void recordMainProcessDiagnostic('snapshot.preserve.settled', { kept: result.kept, store: result.kept ? result.receipt.store : result.refused })
    return result
  })
  // ---- User file management (ADR-0017, the Quiet Menu) ------------------------------------------
  // Sidebar-driven operations keep the TYPED name (sanitiseFileName strips only path separators) —
  // a person gets exactly what they typed or a refusal, never a silent slug transformation. Deletes
  // are shell.trashItem ONLY (recoverable from Finder); hard delete does not exist in this app.
  ipcMain.handle('file:create', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const requestedName = fileMutationName(input.name, 'the document name')
    const directory = input.directory === undefined ? '' : fileMutationPath(input.directory, 'the directory', true)
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const name = sanitiseFileName(requestedName)
    const path = directory ? `${directory}/${name}` : name
    const nameProblem = markdownNameProblem(requestedName) ?? newPathNameProblem(workspace, path, { markdown: true })
    if (nameProblem) throw new Error(nameProblem)
    const created = await workspace.createFile(path, '')
    notifyCollectionChanged(state, [created.file.path])
    // Step two of the Guide's first steps: a file of the person's own (never one made in the example).
    if (!(await router.example?.context(state))?.here) await guide.stepDone('file', basename(created.file.path))
    return created
  })

  const renameDoors = (state: WindowState): RenameDoorDeps => {
    const workspace = requireWorkspace(state)
    return {
      workspace,
      follow: renameFollow(state),
      checkpointer: {
        current: () => state.agent ?? (state.agentReady ? 'starting' : null),
        ready: async () => state.agentReady ? requireAgent(state) : null,
      },
      notify: {
        collectionChanged: (paths) => notifyCollectionChanged(state, paths),
        changedOnDisk: (paths) => sendSafe(state, 'file:changed-on-disk', paths),
      },
      forget: (path) => {
        createdPieces.get(workspace)?.delete(path)
        autoNameUndos.get(workspace)?.delete(path)
      },
    }
  }

  const pendingCollectionName = async (workspace: Workspace, path: string, piece: CreatedPiece, id: number, collisions: readonly string[]) => {
    const saved = piece.saved
    if (!saved || saved.candidate.id !== id || !isUntitledPiece(basename(path))) return null
    const identity = await lstat(workspace.absolute(path))
    if (!sameFileIdentity(identity, piece.identity)) throw new Error('The untitled document was replaced before it could be named.')
    const current = await readDocumentBytesGuarded(workspace, path)
    if (piece.saved !== saved) return null
    if (!current.bytes.equals(Buffer.from(saved.content))) throw new Error('The document changed before it could be named.')
    const name = await planCollectionName(workspace, path, saved, collisions)
    return name && piece.saved === saved ? { name, saved } : null
  }
  const autoNameInput = (input: Record<string, unknown>) => {
    const path = fileMutationPath(input.path, 'the document path')
    const { id, collisions } = input
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid name request. Check the name suggestion ID.')
    if (!Array.isArray(collisions) || collisions.length > 5) throw new Error('Invalid name request. Check the names already taken.')
    return { path, id, collisions: Array.from(collisions, name => reviewName(name, 'the names already taken')) }
  }
  ipcMain.handle('file:auto-name-plan', async (event, raw: unknown) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    let input
    try { input = autoNameInput(fileMutationRecord(raw)) } catch { return null }
    const { path, id, collisions } = input
    const piece = createdPieces.get(workspace)?.get(path)
    if (!piece) return null
    try {
      const suggestion = await pendingCollectionName(workspace, path, piece, id, collisions)
      if (!suggestion) return null
      const newPath = workspace.relative(workspace.renameTarget(path, suggestion.name))
      const plan = await planRenameRepair(workspace, path, newPath)
      return { newPath, repairPaths: plan.writes.map(write => write.path) }
    } catch (error) {
      stopAutoName(workspace, path, piece)
      throw error
    }
  })
  const STALE_NAMING_CANDIDATE = Symbol('stale naming candidate')
  ipcMain.handle('file:auto-name', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const { path, id, collisions } = autoNameInput(input)
    const newPath = fileMutationPath(input.newPath, 'the new document path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const piece = createdPieces.get(workspace)?.get(path)
    if (!piece) return null
    try {
      const suggestion = await pendingCollectionName(workspace, path, piece, id, collisions)
      if (!suggestion) return null
      if (workspace.relative(workspace.renameTarget(path, suggestion.name)) !== newPath) return { kind: 'collision' as const }
      const renamed = await renameFile(renameDoors(state), path, newPath, async () => {
        if (state.workspace !== workspace || createdPieces.get(workspace)?.get(path) !== piece || piece.saved !== suggestion.saved) throw STALE_NAMING_CANDIDATE
        const current = await readDocumentBytesGuarded(workspace, path)
        if (!current.bytes.equals(Buffer.from(suggestion.saved.content))) throw new Error('The document changed before it could be named.')
        return piece.identity
      })
      const identity = await lstat(workspace.absolute(newPath)).catch(() => null)
      if (identity?.isFile()) {
        const undos = autoNameUndos.get(workspace) ?? new Map()
        undos.set(newPath, { oldPath: path, identity })
        autoNameUndos.set(workspace, undos)
      }
      return { kind: 'renamed' as const, renamed }
    } catch (error) {
      if (error instanceof NameTaken) return { kind: 'collision' as const }
      if (error === STALE_NAMING_CANDIDATE) return null
      stopAutoName(workspace, path, piece)
      throw error
    }
  })
  ipcMain.handle('file:undo-auto-name', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const oldPath = fileMutationPath(input.oldPath, 'the original document path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const undos = autoNameUndos.get(workspace)
    const undo = undos?.get(path)
    if (!undo || undo.oldPath !== oldPath) throw new Error('This rename is no longer available to undo.')
    const renamed = await renameFile(renameDoors(state), path, './' + undo.oldPath, async () => {
      if (state.workspace !== workspace || undos?.get(path) !== undo) throw new Error('This rename is no longer available to undo.')
      return undo.identity
    })
    return renamed
  })

  ipcMain.handle('file:rename-repair-paths', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const newName = fileMutationName(input.newName, 'the new document name')
    const directory = input.directory === undefined || input.directory === null
      ? input.directory : fileMutationPath(input.directory, 'the destination folder', true)
    return previewRename(requireWorkspace(stateForSender(event.sender.id)), { path, newName, directory })
  })
  ipcMain.handle('file:rename', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const newPath = fileMutationPath(input.newPath, 'the new path')
    return renameFile(renameDoors(stateForSender(event.sender.id)), path, newPath)
  })
  ipcMain.handle('file:move', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the document path')
    const newPath = fileMutationPath(input.newPath, 'the destination path')
    const dir = input.collectionDir === undefined ? undefined : fileMutationPath(input.collectionDir, 'the Collection directory', true)
    const state = stateForSender(event.sender.id)
    // A slash-free path from the move picker names the workspace root.
    const destination = newPath.includes('/') ? { to: 'folder' as const, path: newPath } : { to: 'root' as const, name: newPath }
    const collection = dir === undefined ? undefined : { dir, batch: collectionMoveBatches.get(state) }
    return moveFile(renameDoors(state), path, destination, collection)
  })
  ipcMain.handle('file:duplicate', async (event, raw: unknown) => {
    const path = fileMutationPath(fileMutationRecord(raw).path, 'the document path')
    const state = stateForSender(event.sender.id)
    const duplicated = await requireWorkspace(state).duplicateFile(path)
    notifyCollectionChanged(state, [duplicated.file.path])
    return duplicated
  })
  ipcMain.handle('file:trash', async (event, raw: unknown) => {
    const path = fileMutationPath(fileMutationRecord(raw).path, 'the document path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    // One turn of the Collection's write turn, the write gate asked inside it (Workspace.moveToTrash).
    const trashed = await workspace.moveToTrash(path, (absolute) => writing(shell.trashItem(absolute)))
    notifyDocumentsTrashed(state, [path])
    notifyCollectionChanged(state, [path])
    return trashed
  })
  ipcMain.handle('file:reveal', async (event, raw: unknown) => {
    const path = fileMutationPath(fileMutationRecord(raw).path, 'the item path')
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    shell.showItemInFolder(workspace.absolute(path))
  })
  ipcMain.handle('file:open-location', async (event, input: DocumentLocationRequest) => {
    const workspace = requireWorkspace(stateForSender(event.sender.id))
    await openDocumentLocation(workspace, input, shell)
  })
  ipcMain.handle('folder:create', async (event, raw: unknown) => {
    const path = fileMutationPath(fileMutationRecord(raw).path, 'the folder path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const nameProblem = newPathNameProblem(workspace, path)
    if (nameProblem) throw new Error(nameProblem)
    const created = await workspace.createFolder(path, { refuseExisting: true })
    notifyCollectionChanged(state, [created.path])
    return created
  })
  ipcMain.handle('folder:rename', async (event, raw: unknown) => {
    const input = fileMutationRecord(raw)
    const path = fileMutationPath(input.path, 'the folder path')
    const newName = fileMutationName(input.newName, 'the new folder name')
    return renameFolder(renameDoors(stateForSender(event.sender.id)), path, newName)
  })
  ipcMain.handle('folder:trash', async (event, raw: unknown) => {
    const path = fileMutationPath(fileMutationRecord(raw).path, 'the folder path')
    const state = stateForSender(event.sender.id)
    const workspace = requireWorkspace(state)
    const trashed = await workspace.moveToTrash(path, (absolute) => writing(shell.trashItem(absolute))) // as file:trash
    notifyDocumentsTrashed(state, [path])
    notifyCollectionChanged(state, [path])
    return trashed
  })

  // ---- E2E agent double (Task 15) --------------------------------------------------------------
  // Live model turns need usability review (a signed-in provider), so under the e2e flag a spec REGISTERS a
  // scripted capability sequence here; the window's NEXT agent:prompt consumes it (one-shot).
  // The per-window queue is bound to Bridle's F8 scripted provider when the Workspace opens. A stub
  // validates and appends exactly one turn for the next prompt; no host-side executor bypass remains.
  const e2eScripts = new Map<number, { steps: ScriptedStep[]; reply?: string }>()
  if (process.env.WRITEFLEX_E2E === '1') {
    ipcMain.handle('agent:stub', (event, steps: unknown, reply?: unknown) => {
      const state = stateForSender(event.sender.id)
      if (!state.e2eScriptQueues || !state.threads) throw new Error('The e2e scripted queue is unavailable until a Workspace is bound.')
      if (reply !== undefined && typeof reply !== 'string') throw new Error('Invalid e2e TurnScript: the final reply must be text.')
      buildE2EScriptedTurn(steps, reply) // validate NOW; queueing is deferred
      // LATE BINDING: the script joins the queue of whichever thread the next agent:prompt runs on
      // (a chord-fired run activates a NEW thread after the stub registered — push-at-stub-time
      // would strand the script on the old thread). Re-stubbing replaces the pending script.
      e2eScripts.set(event.sender.id, { steps: steps as ScriptedStep[], ...(reply === undefined ? {} : { reply }) })
    })
  }
  // ---- end E2E agent double --------------------------------------------------------------------

  ipcMain.handle('agent:state', async (event) => agentState(stateForSender(event.sender.id)))
  ipcMain.handle('agent:digest', async (event, input: { dir?: string }) =>
    (await requireAgent(stateForSender(event.sender.id))).collectionDigest(collectionDir(input)))
  ipcMain.handle('agent-notes:list', async (event, input?: { dir?: string }) =>
    (await requireAgent(stateForSender(event.sender.id))).agentNotes(collectionDir(input)))
  // The Agent notes pane's tick (checkbox-lists ticket 04): one character, written into the NOTE's
  // file only (toggleAgentNoteTask refuses anything that is not an agent note). `checked` is the state
  // the pane showed, so a stale pane never flips a box the other way. The pushes are the ones every
  // disk write outside the editor makes: the pane re-lists, an open tab of the note reconciles.
  ipcMain.handle('agent-notes:toggle-task', async (event, input: { path?: string; line?: number; checked?: boolean }) => {
    if (typeof input?.path !== 'string' || !Number.isInteger(input?.line) || typeof input?.checked !== 'boolean') {
      throw new Error('Agent note path, line and the box state are required.')
    }
    assertRelativeWorkspacePath(input.path)
    const state = stateForSender(event.sender.id)
    const toggled = await toggleAgentNoteTask(requireWorkspace(state), input.path, input.line as number, input.checked)
    const path = toggled.saved.file.path
    notifyCollectionChanged(state, [path])
    sendSafe(state, 'file:changed-on-disk', [path])
    sendSafe(state, 'agent-notes:changed', null)
    return { path, line: toggled.line, checked: toggled.checked }
  })
  ipcMain.handle('agent-notes:restage', async (event, input: { path?: string; sourceDocument?: string; insertAfter?: string; anchor?: { from: number; to: number } }) => {
    if (typeof input?.path !== 'string' || typeof input?.sourceDocument !== 'string') throw new Error('Agent note and source document paths are required.')
    assertRelativeWorkspacePath(input.path)
    assertRelativeWorkspacePath(input.sourceDocument)
    if (input.insertAfter !== undefined && typeof input.insertAfter !== 'string') throw new Error('Invalid Agent note insertion anchor.')
    if (input.anchor !== undefined && (!Number.isInteger(input.anchor.from) || !Number.isInteger(input.anchor.to) || input.anchor.from !== input.anchor.to || input.anchor.from < 0)) {
      throw new Error('Invalid Agent note cursor position.')
    }
    return (await requireAgent(stateForSender(event.sender.id))).restageAgentNote(input.path, {
      sourceDocument: input.sourceDocument,
      ...(input.insertAfter !== undefined ? { insertAfter: input.insertAfter } : {}),
      ...(input.anchor ? { anchor: input.anchor } : {}),
    })
  })
  ipcMain.handle('ambient:set', (event, snapshot: AmbientSnapshot) => {
    const state = stateForSender(event.sender.id)
    state.ambient?.set(snapshot)
  })

  ipcMain.handle('agent:prompt', async (event, raw: unknown) => {
    const input = parseAgentPromptInput(raw)
    const state = stateForSender(event.sender.id)
    const threads = state.threads
    const target = input.paletteSkill
    const run = target && threads?.paletteSkillRun(target.id, target.threadId)
    if (target && !run) return null
    const agent = await requireAgent(state)
    const current = () => !target || (state.threads === threads && threads?.activeAgent() === agent
      && threads.paletteSkillIsCurrent(target.id, target.threadId))
    if (!current()) return null
    const threadId = target?.threadId ?? state.threads?.activeThreadId() ?? null
    // Ask first refuses before naming, digest preparation or dispatch.
    state.threads?.assertMaySend(agent, threadId)
    const activeFile = run ? run.activeFile : input.activeFile
    const activeCollectionDir = run?.activeCollectionDir ?? input.activeCollectionDir ?? ''
    const folder = run ? run.runOnFolder
      : input.text === '' ? input.runOnFolder : undefined
    const text = run || input.text === '' ? runAsIsInstruction(folder) : input.text
    // The first thing the writer says names the active thread in Recent (B1); failure is cosmetic.
    if (!target) void state.threads?.noteUserText(isRunAsIsInstruction(text) ? '' : text).catch(() => {})
    const scripted = e2eScripts.get(event.sender.id) // only ever populated under the e2e fence above
    await agent.primeCollectionDigest(activeCollectionDir).catch(() => {})
    if (!current()) return null
    const send = () => {
      // Consume the automatic send before entering the agent. Later navigation leaves this turn alone.
      if (target) threads?.retirePaletteSkill(target.id)
      if (!scripted) return agent.prompt(text, activeFile, activeCollectionDir, run?.ambient)
      e2eScripts.delete(event.sender.id)
      // The pending script joins this prompt's own thread queue at dispatch.
      const activeId = target?.threadId ?? state.threads?.activeThreadId()
      if (state.e2eScriptQueues && activeId) queueForThread(state.e2eScriptQueues, activeId).push(agent.scriptedTurn(scripted.steps, scripted.reply))
      return agent.runScriptedTurn(text, scripted.steps, activeFile, activeCollectionDir, run?.ambient)
    }
    return state.threads ? state.threads.sendGuarded(agent, target?.threadId ?? state.threads.activeThreadId(), send) : send()
  })
  ipcMain.handle('agent:abort', async (event) => (await requireAgent(stateForSender(event.sender.id))).abort())
  ipcMain.handle('agent:set-model', async (event, raw: unknown) => {
    const request = agentMutationRecord(raw)
    const input = {
      provider: agentMutationId(request.provider, 'the model provider'),
      modelId: agentMutationId(request.modelId, 'the model ID'),
    }
    const state = stateForSender(event.sender.id)
    if (!state.threads) throw new Error('No active thread.')
    if (state.threads.activeModelChoice()) {
      // "Ask first": the user's pick for a waiting chat is persisted, then the chat starts on it.
      await state.threads.chooseModel(input.provider, input.modelId)
      await requireAgent(state)
      return agentState(state)
    }
    const agent = await requireAgent(state)
    const catalogue = agent.modelCatalogue()
    const models = process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
      ? catalogue
      : agent.availableModels()
    void recordMainProcessDiagnostic('agent.models.assembled', {
      trigger: 'model-switch-attempt',
      requestedProvider: input.provider,
      requestedModelId: input.modelId,
      ...modelRegistryDiagnostic(authFilePath, catalogue, models),
    })
    try {
      await state.threads.setModel(input.provider, input.modelId)
      const next = await agentState(state)
      if (next.model?.provider !== input.provider || next.model.id !== input.modelId) {
        const actual = next.model ? `${next.model.provider}/${next.model.id}` : 'no model'
        throw new Error(`The model switch was ignored: ${actual} remains in force.`)
      }
      return next
    } catch (error) {
      const inForce = agent.currentModel() ?? state.threads.activeRecord()?.model ?? null
      void recordMainProcessDiagnostic('agent.model-switch.failed', {
        provider: input.provider,
        modelId: input.modelId,
        inForceProvider: inForce?.provider ?? null,
        inForceModelId: inForce?.id ?? null,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  })
  ipcMain.handle('agent:set-thinking', async (event, level: unknown) => {
    if (!isThinkingLevel(level)) throw invalidAgentRequest('the thinking level')
    const state = stateForSender(event.sender.id)
    if (!state.threads) throw new Error('No active thread.')
    await state.threads.setThinking(level)
    return agentState(state)
  })
  ipcMain.handle('agent:set-default-model', async (event, input: { provider: string; modelId: string }) => {
    await modelServiceReady
    const state = stateForSender(event.sender.id)
    const catalogue = registryModels(modelService).all
    const known = catalogue.some((model) => model.provider === input?.provider && model.id === input?.modelId)
    if (!known) throw new Error(`Unknown model: ${input?.provider}/${input?.modelId}`)
    if (!isSettingsSender(event)) throw new Error('Change assistant defaults in Settings.')
    await settings.setPersisted('agent.model', `${input.provider}::${input.modelId}`, 'Model')
    return true
  })
  ipcMain.handle('agent:set-default-thinking', async (event, level: ThinkingLevel) => {
    if (!(['minimal', 'low', 'medium', 'high'] as const).includes(level)) throw new Error(`Unknown reasoning level: ${String(level)}`)
    if (!isSettingsSender(event)) throw new Error('Change assistant defaults in Settings.')
    await settings.setPersisted('agent.thinkingLevel', level, 'Thinking')
    return true
  })
  ipcMain.handle('agent:turns:list', async (event) => (await requireAgent(stateForSender(event.sender.id))).turnState())
  ipcMain.handle('agent:turns:get', async (event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid turn.')
    return (await requireAgent(stateForSender(event.sender.id))).getTurn(id)
  })
  ipcMain.handle('agent:turns:undo', async (event, input: { id?: unknown; includingLater?: unknown }) => {
    if (typeof input?.id !== 'string' || (input.includingLater !== undefined && typeof input.includingLater !== 'boolean')) throw new Error('Invalid turn undo.')
    const state = stateForSender(event.sender.id)
    const result = await (await requireAgent(state)).undoTurn(input.id, input.includingLater === true)
    // A refused, partially completed restore can still have changed files.
    if (result.undone) notifyCollectionChanged(state, result.paths)
    else if (result.reason === 'partially-undone') notifyCollectionChanged(state)
    return result
  })
  ipcMain.handle('agent:restore-last-turn', async (event) => {
    const state = stateForSender(event.sender.id)
    let paths: string[]
    try {
      paths = await (await requireAgent(state)).restoreLastTurn()
    } catch (error) {
      // A restore that stopped part-way changed some files: every projection of those is refreshed
      // before the writer is told, in the error's own words, what was and was not put back.
      if (error instanceof RestoreNotCompletedError && error.failure.restored.length > 0) notifyCollectionChanged(state, error.failure.restored)
      throw error
    }
    notifyCollectionChanged(state, paths)
    return paths
  })

  ipcMain.handle('suggestions:apply', async (event, raw: unknown) => {
    const id = agentMutationId(raw, 'the suggestion ID')
    const state = stateForSender(event.sender.id)
    const agent = await requireAgent(state)
    const outcome = await agent.applySuggestion(id)
    const details = outcome.details as { file?: { file: { path: string } } } | undefined
    const file = details?.file ? await requireWorkspace(state).readFile(details.file.file.path) : undefined
    if (file?.file.path) notifyCollectionChanged(state, [file.file.path])
    return { outcome: { text: outcome.text, isError: outcome.isError }, workspace: await workspaceState(state), file }
  })
  ipcMain.handle('suggestions:discard', async (event, raw: unknown) => {
    const id = agentMutationId(raw, 'the suggestion ID')
    return (await requireAgent(stateForSender(event.sender.id))).discardSuggestion(id)
  })
  ipcMain.handle('approvals:respond', async (event, raw: unknown) => {
    const input = agentMutationRecord(raw)
    const id = agentMutationId(input.id, 'the approval ID')
    const { approved } = input
    if (typeof approved !== 'boolean') throw invalidAgentRequest('the approval decision')
    const state = stateForSender(event.sender.id)
    // Route to the OWNING thread's agent: an approval raised by a background run must be answered
    // where it is pending — resolving through the active agent would leave the owner hanging.
    const ownerThreadId = state.approvalOwners.get(id)
    state.approvalOwners.delete(id)
    const owner = ownerThreadId ? state.threads?.agentFor(ownerThreadId) : null
    ;(owner ?? await requireAgent(state)).resolveApproval(id, approved)
  })

  // auth:* handlers replaced by @bridle/electron's registerAuthIpc (bridle.auth:* channels) above.

  ipcMain.handle('web:fetch-title', (_event, url: unknown) => typeof url === 'string' ? fetchLinkTitle(url) : null)

  // Renderer-initiated proceed: the last tab closed, or a guarded close resolved (every dirty buffer
  // flushed). Mark it resolved so the 'close' guard passes it straight through. Saving is automatic
  // (ADR-0012), so there is no native confirm sheet on tab- or window-close any more.
  // The renderer received a close-request and is alive (it acks before its flush): cancel the dead-renderer
  // safety-net timer so a slow flush is never force-closed. From here the renderer owns the close, ending
  // it with window:close (proceed) or window:cancel-close (a failed save, kept open).
  // The app's script has started in this page (the preload saw its first close listener). From here
  // the page may hold text, so a close it does not acknowledge is never forced as "still loading".
  // Main frame only, as every channel here (ipc-main-frame-only.ts).
  ipcMain.handle('window:app-started', (event) => {
    stateForSender(event.sender.id).closing?.appStarted()
  })
  ipcMain.handle('window:close-ack', (event) => {
    stateForSender(event.sender.id).closing?.acked()
  })
  // For the log of a close that does not finish (window-close.ts): one of its own words, and a count.
  ipcMain.handle('window:close-step', (event, step: unknown, unsaved: unknown) => {
    const known = CLOSE_STEPS.find((name) => name === step)
    if (known && Number.isSafeInteger(unsaved)) stateForSender(event.sender.id).closing?.step(known, unsaved as number)
  })
  // The close request reached a page in which no script of the app has run (the preload saw no
  // listener at all: a blank shell). There was never an editor in it, so no text; the window goes at
  // once. A page whose app ran and then broke keeps a listener of its own (renderer unsaved-text.ts).
  // The page has dropped a close main called off (window:abandon-close, the vault switcher's bound):
  // its close answers are its own again.
  ipcMain.handle('window:abandon-close-ack', (event) => {
    stateForSender(event.sender.id).closing?.abandonAcked()
  })
  // The page has loaded and shows `root` (or the start screen, null): the vault switcher shows a new
  // window only once this matches the root main bound it to (window-switch.ts, `whenReady`).
  ipcMain.handle('renderer:ready', (event, root: unknown) => {
    const state = stateForSender(event.sender.id)
    state.rendererRoot = typeof root === 'string' ? root : null
    state.onRendererReady?.()
  })
  ipcMain.handle('window:close-unattended', (event) => {
    stateForSender(event.sender.id).closing?.unattended()
  })
  // The app in the page has stopped and it holds text it could not write: the person is asked, and the
  // window closes only if they say so. A page can cause the question, never the close.
  ipcMain.handle('window:close-unsaved', (event) => {
    stateForSender(event.sender.id).closing?.unsaved()
  })
  // The renderer has written every dirty buffer (or asked to close with nothing open): the window
  // goes NOW. The checkpoints the close owes — the documents the renderer names, changed ones first —
  // run here in main afterwards, best-effort and bounded (close-checkpoints.ts), instead of holding
  // the window open one IPC call per tab. They are tracked so will-quit's cleanup bound covers them.
  ipcMain.handle('window:close', (event, input: unknown) => {
    const state = stateForSender(event.sender.id)
    // Sent before this page heard that its close was called off (window:abandon-close): the answer to
    // a close that no longer exists. The window stays and owes no checkpoints for it.
    if (state.closing?.abandoning) {
      void recordMainProcessDiagnostic('window.close.dropped-abandoned', { windowId: event.sender.id, answer: 'close' })
      return
    }
    const paths = parseCloseCheckpointPaths(input, (path) => { assertRelativeWorkspacePath(path); return true })
    if (paths.length > 0 && state.agentReady && state.workspace && !state.closeWork) {
      const root = state.workspace.root
      state.closeWork = startCloseCheckpoints(paths, {
        prepare: async () => {
          const [agent, author] = await Promise.all([requireAgent(state), humanAuthorForWorkspace(root)])
          return async (path) => { await checkpointDocument(state, agent, path, true, author) }
        },
        record: (name, details) => { void recordMainProcessDiagnostic(name, details) },
        now: () => Date.now(),
      })
      trackPendingDisposal(state.closeWork.done)
    }
    if (state.closing) state.closing.proceed()
    else {
      state.forceClose = true
      state.window.close()
    }
  })
  // The renderer abandoned a guarded close (a save failed, so the window stays open). Clear any ⌘Q
  // intent so a later ordinary close can't inherit it and quit the whole app (Codex review P2).
  ipcMain.handle('window:cancel-close', (event) => {
    const state = stateForSender(event.sender.id)
    if (state.closing?.abandoning) return // the answer to a close already called off
    setQuitting(false)
    state.closing?.cancelled()
    state.onCloseCancelled?.()
  })
  ipcMain.handle('window:set-title', (event, title: string) => {
    if (typeof title !== 'string' || title.length === 0 || title.length > 300 || /[\r\n]/.test(title)) {
      throw new Error('Invalid window title.')
    }
    const state = stateForSender(event.sender.id)
    if (!state.window.isDestroyed()) state.window.setTitle(title)
  })
  // The app version (package.json), shown in the status bar. Static, so the renderer fetches it once.
  ipcMain.handle('app:version', () => hooks?.appVersionLabel ?? app.getVersion())
  ipcMain.handle('app:runtime-info', () => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    macOS: process.getSystemVersion(),
  }))

  // Auth is now one app-wide broker (no per-window map to evict); only the e2e
  // script map is window-keyed. WindowManager calls this on close.
  // ---- The Settings window's own pages (settings-pages.tsx) -----------------------------------
  // Answered only for the Settings window's page; the prefix is WriteFlex's, never `settings:` or
  // `bridle-settings:` (the shared package owns those).
  const settingsWindowChannels = new Set<string>()
  const settingsWindowOnly = (channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    settingsWindowChannels.add(channel)
    ipcMain.handle(channel, (event, ...args) => {
      if (!isSettingsSender(event)) throw new Error('Only the Settings window may ask for this.')
      return listener(event, ...args)
    })
  }
  settingsWindowOnly('wf-settings-window:git-sync', async (_event, input: unknown) => {
    const request = !Array.isArray(input) ? input as { id?: unknown; value?: unknown } | null : null
    const id = request?.id
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Check which vault to change. Open it in WriteFlex and try again.')
    if (!request?.value || typeof request.value !== 'object' || Array.isArray(request.value)) throw new Error('Check the Git sync setting.')
    const { enabled, wait } = request.value as { enabled?: unknown; wait?: unknown }
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('Check whether sync should be on or off.')
    if (wait !== undefined && wait !== 1 && wait !== 3 && wait !== 10) throw new Error('Choose 1, 3 or 10 minutes.')
    if (enabled === undefined && wait === undefined) throw new Error('Check the Git sync setting. Choose whether to sync or when to send.')
    await changeGitSyncPreference(id, { ...(enabled !== undefined ? { enabled } : {}), ...(wait !== undefined ? { wait } : {}) })
    return { ok: true }
  })
  settingsWindowOnly('wf-settings-window:git-tools', async (_event, action: unknown) => {
    if (action !== 'status') throw new Error('Check the Git tools action and try again.')
    // WriteFlex's own sync tools (developer-tools.ts): when one is missing or cannot run, the sentence names it.
    return await developerToolsPresent() ? { present: true } : { present: false, message: await missingToolsMessage() }
  })
  settingsWindowOnly('wf-settings-window:set', async (_event, input: unknown) => {
    const request = requireSettingsPagePreference(input)
    await settings.setPersisted(request.key, request.value, request.key)
    return { value: settings.get(request.key), changelog: settings.changelog() }
  })
  settingsWindowOnly('wf-settings-window:source-status', async (_event, input: unknown) => {
    const source = (input as { source?: unknown })?.source
    if (source !== 'talkweaver' && source !== 'slidewell') throw new Error('Choose a Scratchpad source.')
    return { ok: true, status: await bindScratchpadExternalSettings(settings).status(source) }
  })
  settingsWindowOnly('wf-settings-window:get-started', () => ({ removed: settings.exampleState() === 'removed', canRestore: settings.exampleState() === 'removed' || settings.exampleState() === 'incomplete' }))
  settingsWindowOnly('wf-settings-window:restore-example', restoreExample)
  settingsWindowOnly('wf-settings-window:models', async () => {
    await modelServiceReady
    return { ...projectModels(), defaults: resolvedDefaults() }
  })
  settingsWindowOnly('wf-settings-window:counted', () => knownCountedCollections())
  settingsWindowOnly('wf-settings-window:counted-changes', () => settings.changelog().map((entry, index) => ({ ...entry, index })).filter(entry => parseCountedSettingKey(entry.key)))
  settingsWindowOnly('wf-settings-window:counted-reset', async (_event, input: unknown) => {
    const request = input as { index?: unknown; key?: unknown; at?: unknown }
    const candidate = typeof request?.index === 'number' ? settings.revertCandidate(request.index) : null
    if (!candidate || !parseCountedSettingKey(candidate.key) || candidate.key !== request.key || candidate.at !== request.at) throw new Error('That change is no longer the one shown. Refresh Counted Collections and try again.')
    await revertSetting(request.index as number)
    return knownCountedCollections()
  })
  settingsWindowOnly('wf-settings-window:uncount', async (_event, input: unknown) => {
    const request = input as { root?: unknown; dir?: unknown } | null
    if (typeof request?.root !== 'string' || (request.dir !== undefined && typeof request.dir !== 'string')) throw new Error('Invalid Counted Collection request.')
    const requestedRoot = normaliseRoot(request.root)
    const allowedRoots = new Set([...settings.recents().map((recent) => recent.root), ...allStates().flatMap((candidate) => candidate.workspace ? [candidate.workspace.root] : [])])
    if (!allowedRoots.has(requestedRoot) || !existsSync(requestedRoot) || !statSync(requestedRoot).isDirectory()) {
      throw new Error('A Counted Collection can only be changed inside an open or recent Workspace.')
    }
    const workspace = allStates().find((candidate) => candidate.workspace?.root === requestedRoot)?.workspace ?? new Workspace(requestedRoot)
    const dir = collectionDir({ dir: request.dir as string | undefined })
    if (!(await isCountedCollection(workspace, dir))) return knownCountedCollections()
    const saved = await setCollectionCounted(workspace, dir, false)
    if (!saved) return knownCountedCollections()
    collectionRevision += 1
    await settings.set(countedSettingKey(workspace.root, dir), false, `Counted Collection: ${dir ? basename(dir) : basename(workspace.root)}`)
    const openState = allStates().find((candidate) => candidate.workspace?.root === workspace.root)
    if (openState) {
      notifyCollectionChanged(openState, [saved.file.path])
      sendSafe(openState, 'file:changed-on-disk', [saved.file.path])
    }
    return knownCountedCollections()
  })

  const preferencesChanged = (keys: readonly string[]): void => {
    for (const key of keys) {
      if (key === 'workspace.watchExternalChanges') syncWorkspaceWatcherSetting(settings)
      hooks?.onSettingChanged?.(key)
      broadcastSettingChange(key)
    }
  }

  return {
    auth,
    preferencesChanged,
    gitSync,
    evictWindow: (webContentsId: number) => { e2eScripts.delete(webContentsId); widgetWatches.disposeWindow(webContentsId) },
    dispose: () => {
      disposeConfirmIpc()
      unsubscribeFolioIdentityMoves()
      unsubscribeModels()
      unsubscribeVault()
      unsubscribeVaultIndex()
      authRegistration.dispose()
      ipcMain.removeHandler('agent:models-picker-opened')
      ipcMain.removeHandler('agent:models-refresh')
      for (const channel of settingsWindowChannels) ipcMain.removeHandler(channel)
      settingsWindowChannels.clear()
      return SearchIndex.flushPending()
    },
  }
}

/**
 * Bind a workspace to a window: create Workspace + WorkspaceAgent, wire push channels. Used by the
 * WindowManager. Takes the SettingsStore whole (Task 17) — model defaults, the live Agent
 * Permissions filter, and snapshot retention all read from it at (or after) this moment.
 */
export async function bindWorkspace(
  state: WindowState, root: string, settings: SettingsStore,
  /** Whether this app still has `root` open on this computer (open-collections.ts `isOpen`). */
  ownsRoot: (root: string) => boolean,
): Promise<void> {
  const previousWorkspace = state.workspace
  state.workspaceWatcher?.dispose()
  state.workspaceWatcher = null
  // A request the old binding was carrying out is refused and what it wrote put back, before
  // anything of the new Collection exists in this window.
  const previousRequests = state.requestInbox
  state.requestInbox = null
  // The previous Collection's pending save versions are kept before this window leaves it.
  const previousReplicas = state.syncReplicas
  state.syncReplicas = null
  await previousReplicas?.dispose().catch(() => {})
  state.readerNotes?.dispose()
  state.readerNotes = null
  await previousRequests?.dispose()
  if (state.threads) {
    const windowId = state.window.webContents.id
    const startedAt = Date.now()
    recordMainProcessDiagnostic('workspace.rebind-dispose.started', { windowId, root })
    await state.threads.disposeAll()
    recordMainProcessDiagnostic('workspace.rebind-dispose.settled', { windowId, root, elapsedMs: Date.now() - startedAt })
  }
  state.threads = null
  state.agent = null
  state.agentReady = null
  state.approvalOwners.clear() // owners of the old manager's approvals died with its agents
  state.bindGeneration += 1
  const generation = state.bindGeneration
  // What the Collection's opening starts by itself waits for the window's document (text-first.ts).
  state.textFirst?.shown()
  const textFirst = state.textFirst = new TextFirst()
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
    const diaryWorkspace = allStates().find((candidate) => candidate.workspace?.root === state.diaryRoot)?.workspace ?? undefined
    const result = await persistDiarySession(state.diaryRoot, diaryRecord, {
      ...(previousWorkspace ? { sourceWorkspace: previousWorkspace } : {}),
      ...(diaryWorkspace ? { diaryWorkspace } : {}),
    })
    if (result.error) sendSafe(state, 'diary:error', result.error)
  }
  state.diaryCapture?.reset()
  state.explicitSession = null
  sendSafe(state, 'diary:session', null)
  state.diaryRoot = null
  // Opening or re-opening a workspace starts from fresh Folio-place answers, for the root left and the root opened.
  if (previousWorkspace) invalidateFolioPlaces(previousWorkspace.root)
  if (previousWorkspace) invalidateFolioOrderFacts(previousWorkspace.root)
  if (previousWorkspace) invalidateFolioOutlines(previousWorkspace.root)
  invalidateFolioPlaces(root)
  invalidateFolioOrderFacts(root)
  invalidateFolioOutlines(root)
  if (previousWorkspace) clearFolioDeclarations(previousWorkspace.root)
  // The Collection left behind hears of no more changes: save its search cache now, not minutes later.
  void previousWorkspace?.searchIndex.close()
  const storage = new Workspace(root, { searchCacheDir: join(app.getPath('userData'), 'search-index'), areaImageJournal })
  state.workspace = withFolioTitleIdentity(storage, {
    beforeIndexWrite: async path => { if (state.agent) await state.agent.checkpointFile(path) },
    onLinked: result => {
      // A title write links only its own file; it does not complete the whole-Folio opening migration.
      for (const open of allStates().filter(candidate => candidate.workspace?.root === root)) {
        notifyCollectionChanged(open, [result.indexPath])
        sendSafe(open, 'file:changed-on-disk', [result.indexPath])
        sendSafe(open, 'plan:identity-linked', result)
      }
    },
    onWarning: message => sendSafe(state, 'window:status', message),
  })
  for (const listener of workspaceBoundListeners) {
    try { listener(state.window.webContents.id) } catch { /* a listener never breaks opening a Collection */ }
  }
  const workspace = state.workspace
  // Storage announces commits, including a Day Entry's capture written from another window: the
  // native watcher suppresses that own write, so its saved editor must learn the new disk baseline here.
  // Folio notifications cover commands, restores, agents and Undo, including partial structural commits.
  workspace.onDocumentWritten = path => {
    if (state.workspace !== workspace) return
    const diaryRoot = settings.get(DIARY_FOLDER_SETTING)
    const diaryDay = /^\d{4}-\d{2}-\d{2}\.md$/.test(path)
      && typeof diaryRoot === 'string' && diaryRoot.trim() !== ''
      && isInsideDiaryRoot(diaryRoot, workspace.absolute(path))
    if (!announcesFolioDocumentWrite(path) && !diaryDay) return
    sendSafe(state, 'file:changed-on-disk', [path])
  }
  // A write that succeeded with a note (a temporary file left as a second name for a document): logged here and
  // shown in this window's status line, as other notices from the main process are.
  workspace.onWriteNotice = (message) => {
    void recordMainProcessDiagnostic('workspace.write.leftover', { root, message })
    sendSafe(state, 'window:status', message)
  }
  // The root left may now be held by no window: its vault watcher stops.
  if (previousWorkspace && previousWorkspace.root !== root) notifyWindowReleased()
  // A rebind starts from the NEW root's recorded focus (or none); a folder gone since is dropped.
  state.folderFocus = restoreFolderFocus(settings, workspace)
  configureWorkspaceWatcher(state, settings.get('workspace.watchExternalChanges') !== false)
  /** This binding is still the window's: not bound to another Collection since, and not closed. */
  const stillBound = (): boolean => state.workspace === workspace && state.bindGeneration === generation
  const onceTextIsShown = (work: () => void): void => { void textFirst.opened.then(() => { if (stillBound() && !state.window.isDestroyed()) work() }) }
  onceTextIsShown(() => {
    for (const listener of workspaceOpenedListeners) {
      try { listener(workspace.root) } catch { /* a listener never breaks opening a Collection */ }
    }
  })
  // The Scraps store shares the Workspace guard; scraps/ is created on the first cut (ADR-0008).
  state.scraps = new ScrapStore(state.workspace)
  const scraps = state.scraps
  // The floating Scratchpad reads those scraps files unchanged and keeps new text as exact payloads (ADR-0050).
  // A put-back is confirmed by its editor's anchor; uses recorded by a window that is gone are unverified.
  configureScratchpadHolders((root) => allStates().filter((other) => other.workspace?.root === root && !other.window.isDestroyed()).map((other) => other.window.webContents.id))
  state.scratchpad = new ScratchpadStore(state.workspace, scraps)
  // Temporary files a killed command-line write left beside documents (older than ten minutes, its own names only).
  onceTextIsShown(() => void removeStaleTemporaryFiles(workspace.root).then((removed) => {
    if (removed.length) void recordMainProcessDiagnostic('command-line.stale-temporary-files-removed', { root: workspace.root, removed })
  }))
  // The Change Ledger store shares the same guard; .writeflex/changes.jsonl on the first captured change.
  state.changes = new ChangeStore(state.workspace)
  const changes = state.changes
  // In a OneDrive Collection, texts held only in local recovery are listed too (sync-replica-session.ts).
  state.versions = new VersionStore(state.workspace, { extra: () => (state.workspace === workspace ? state.syncReplicas?.localVersions() ?? [] : []) })
  const versions = state.versions
  // A Collection in a synced folder (OneDrive): replica versions and automatic reconciliation of copies
  // sync made, on opening now and on every arrival and wake (sync-replica-session.ts). Null elsewhere.
  state.syncReplicas = SyncReplicaSession.for(workspace, {
    versionsChanged: () => { if (state.workspace === workspace && !state.window.isDestroyed()) sendSafe(state, 'versions:changed', null) },
    reconciled: (_report, changed) => {
      if (state.workspace !== workspace || state.window.isDestroyed()) return
      const paths = [...new Set([...changed.written, ...changed.moved])]
      if (!paths.length) return
      workspace.searchIndex.invalidate(paths)
      notifyCollectionChanged(state, paths)
      // An open document WriteFlex updated: the editor re-reads it (or, with unsaved edits, shows the banner).
      if (changed.written.length) sendSafe(state, 'file:changed-on-disk', changed.written)
    },
    divergent: (pairs) => {
      if (state.workspace !== workspace) return
      for (const pair of pairs) workspace.announceWriteNotice(`Sync kept two different copies of ${pair.original}: ${pair.copy} is left beside it, and both texts are in ${pair.original}'s Versions.`)
    },
    report: (event, details) => { void recordMainProcessDiagnostic(event, { root: workspace.root, ...details }) },
  }, { recoveryDir: replicaRecoveryDir(app.getPath('userData')) })
  const replicas = state.syncReplicas
  storage.cloud = openCloudFiles(state, root, replicas, e2eHooksAllowed() ? process.env.WRITEFLEX_E2E_CLOUD : undefined)
  onceTextIsShown(() => void replicas?.reconcile())
  // With "watch outside changes" off, the watcher made above was none: a OneDrive Collection still gets its
  // arrivals-only watcher.
  if (state.syncReplicas && settings.get('workspace.watchExternalChanges') === false) configureWorkspaceWatcher(state, false)
  const fileServices = agentFileServices(state)
  onceTextIsShown(() => void areaImageJournal?.sweep(workspace, () => stillBound() && !state.window.isDestroyed()).then((removed) => {
    if (removed.length) void recordMainProcessDiagnostic('area-images.abandoned-removed', { root, removed })
  }))
  // The command line's writes while this Collection is open here: carried out by the app, on request.
  // The executor is bound to THIS Collection for its life: everything it is given here was made for
  // this root above, and it is disposed when the window is bound again or closed.
  // Watched whatever the "watch for outside changes" setting says (specification section 5).
  outsideLooks.delete(state)
  // The active thread's agent boots in the background after a bind and waits on model discovery; the
  // author comes from a child process. A request that saves a version needs both, and waits for them
  // no longer than the limit; every other request does not wait.
  const beforeRequest = readyBeforeTurn(async () => ({
    agent: stillBound() ? state.agent ?? (state.agentReady ? await state.agentReady.catch(() => null) : null) : null,
    author: await humanAuthorForWorkspace(workspace.root),
  }), (work) => queueThenTurn(scraps, workspace, work), { needs: (operation) => OPERATIONS_SAVING_A_VERSION.has(operation), limitMs: REQUEST_READINESS_WAIT_MS })
  state.requestInbox = watchRequestInbox(new RequestExecutor({
    workspace,
    // Receipts, undelivered answers and the undo journal: in this app's own folder, outside the Collection.
    appData: app.getPath('userData'),
    replyKey: () => readReplyKey(join(app.getPath('userData'), REPLY_KEY_FOLDER), workspace.root),
    // A request is carried out only while this window still has the Collection open here (no lock: open-collections.ts).
    ownsCollection: () => stillBound() && ownsRoot(workspace.root),
    // Putting back what a request in flight wrote, when the window closes under it: the Collection stays open here until then (windows.ts).
    holdsLock: () => ownsRoot(workspace.root),
    trash: (absolute) => writing(shell.trashItem(absolute)),
    // Sharing (ticket 04): a requested move or Trash tells the publisher as the app's own does.
    sharing: {
      moved: async (moves) => { for (const move of moves) tellDocumentMoved(workspace.root, move.from, move.to); return null },
      trashed: async (paths) => { tellDocumentsTrashed(workspace.root, paths); return null },
    },
    // One request at a time, as the only writer in this app while it runs: the scrap store's queue,
    // then the Collection's write turn (the one order), and only once what a request may need that
    // can wait on a model service or the network is in hand (collection-write-order.ts).
    exclusive: beforeRequest.exclusive,
    // Shown-first requests become pending Changes in THIS Collection's review ledger (made just above).
    changes,
    onLook: (look) => { if (stillBound()) outsideLooks.set(state, look) },
    onReviewChanged: (pass) => {
      if (!stillBound()) return
      sendSafe(state, 'changes:changed', null)
      if (pass) void recordMainProcessDiagnostic('request-inbox.review', { root: workspace.root, filed: pass.filed, changes: pass.changes, closed: pass.closed, unrecorded: pass.unrecorded, repeats: pass.repeats, left: pass.left, limits: pass.limits, ...(pass.failed ? { failed: pass.failed } : {}) })
    },
    // A requested version save, bound to this Collection (requested-version-save.ts): the stores
    // made for it just above, never "the window's current" ones looked up when the save runs.
    onVersionHistoryChanged: () => { if (stillBound()) sendSafe(state, 'versions:changed', null) },
    saveVersion: requestedVersionSave({
      workspace, versions, changes, live: stillBound,
      // The active thread's agent; it boots in the background after a bind, so a request that
      // arrives first waits for it. It is used only if it is of this Collection.
      // Both were waited for before the request's turn was taken; neither waits inside it. With no
      // agent in hand (still starting and failed, or none), the save is refused: "no history store open yet".
      agent: async () => (stillBound() ? beforeRequest.had()?.agent ?? null : null),
      author: async () => beforeRequest.had()?.author ?? humanAuthorForWorkspace(workspace.root),
      onSaved: () => { if (stillBound()) sendSafe(state, 'versions:changed', null) },
    }),
    // A requested Folio version save (ticket 03): the same binding, the same agent. It settles nothing.
    saveFolioVersion: requestedFolioVersionSave({
      workspace, versions, changes, live: stillBound,
      agent: async () => (stillBound() ? beforeRequest.had()?.agent ?? null : null),
      author: async () => beforeRequest.had()?.author ?? humanAuthorForWorkspace(workspace.root),
      onSaved: () => { if (stillBound()) sendSafe(state, 'versions:changed', null) },
    }),
    // A requested revision import and its withdrawal (ticket 15): the same binding, the same agent. The import saves the writer's text as a version
    // (settling nothing) and stages her changes as suggestions in THIS Collection's ledger; the margins refresh when it is done.
    importRevision: requestedRevisionImport({
      workspace, versions, changes, live: stillBound,
      agent: async () => (stillBound() ? beforeRequest.had()?.agent ?? null : null),
      author: async () => beforeRequest.had()?.author ?? humanAuthorForWorkspace(workspace.root),
      onSaved: () => { if (stillBound()) { sendSafe(state, 'versions:changed', null); sendSafe(state, 'changes:changed', null) } },
    }),
    withdrawRevision: requestedRevisionWithdraw({
      workspace, versions, changes, live: stillBound,
      agent: async () => (stillBound() ? beforeRequest.had()?.agent ?? null : null),
      author: async () => beforeRequest.had()?.author ?? humanAuthorForWorkspace(workspace.root),
      onSaved: () => { if (stillBound()) { sendSafe(state, 'versions:changed', null); sendSafe(state, 'changes:changed', null) } },
    }),
    onChanged: (paths) => {
      if (!stillBound()) return
      notifyCollectionChanged(state, paths)
      sendSafe(state, 'file:changed-on-disk', paths)
    },
  }), { report: (event, details) => { void recordMainProcessDiagnostic(`request-inbox.${event}`, details) } })

  // Readers' notes and proposed edits (0.24 ticket 07): into THIS Collection's ledger, through the
  // outside-changes door, only while this window has the Collection open. Never a write to a piece.
  onceTextIsShown(() => { state.readerNotes = startReaderNotesCollection({
    workspace, changes,
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    onFocusChanged: (changed) => {
      app.on('browser-window-focus', changed)
      app.on('browser-window-blur', changed)
      return () => { app.off('browser-window-focus', changed); app.off('browser-window-blur', changed) }
    },
    owns: () => stillBound() && ownsRoot(workspace.root),
    onCollected: () => { if (stillBound()) { sendSafe(state, 'changes:changed', null); sendSafe(state, 'sharing:changed', null) } },
    // Ticket 08: the service confirmed outcomes or replies; the cards' "Sent" marks follow.
    onHeard: () => { if (stillBound()) sendSafe(state, 'changes:changed', null) },
    report: (event, details) => { void recordMainProcessDiagnostic(event, { root: workspace.root, ...details }) },
    ...(e2eHooksAllowed() && process.env.WRITEFLEX_E2E_READER_NOTES_MS ? { intervalMs: Math.max(200, Number(process.env.WRITEFLEX_E2E_READER_NOTES_MS) || 1000) } : {}),
  }) })

  // E2E ONLY — Bridle ADR-0009 upstream parcel: runtime-fed scriptedSessionFactory queue. Bridle's
  // routeFor captures this ARRAY by reference and indexes it lazily, so agent:stub can push a validated
  // TurnScript after handle creation. This host proving ground is intended to fold upstream as an
  // explicit queue option; production windows never receive a factory or retain this parcel.
  const scriptedQueues: WindowState['e2eScriptQueues'] = process.env.WRITEFLEX_E2E === '1' ? new Map() : null
  state.e2eScriptQueues = scriptedQueues

  // Threads (0.7b B1): the window's agent world is a ThreadManager — one skill-bound (or chat)
  // Bridle instance per thread, each on its own appDataDir so Pi resumes per-thread transcripts.
  // `state.agent`/`state.agentReady` stay the ACTIVE thread's views, so every agent:* handler above
  // keeps working untouched. The manager boots the restored thread in the BACKGROUND: binding
  // returns as soon as the stores exist, agent-needing IPC awaits `agentReady`, and `agent:ready`
  // re-hydrates the panel when a boot (or a thread switch) lands. A rebind or window close bumps
  // the generation, and a stale manager's events are ignored on arrival.
  const deps = sharedDeps()
  const ambient = new AmbientState(workspace.root)
  state.ambient = ambient
  const manager: ThreadManager = new ThreadManager({
    ambient,
    userDataDir: app.getPath('userData'),
    workspaceRoot: root,
    index: deps.threadIndex,
    skills: deps.skills,
    defaults: () => {
      const defaults = deps.resolvedDefaults()
      return { provider: defaults.model.provider, modelId: defaults.model.id, thinkingLevel: defaults.thinking }
    },
    // Preferences resolve after the startup discovery, never against the pre-discovery bundled list.
    modelsReady: () => deps.modelServiceReady,
    modelService: deps.modelService,
    // Bridle's list decides which models a chat may start on; unlisted ones fall back (fix 04).
    listedModels: () => {
      const { all, available } = registryModels(deps.modelService)
      const ref = (model: { provider: string; id: string }) => ({ provider: model.provider, id: model.id })
      return { listed: all.map(ref), available: available.map(ref) }
    },
    ...(process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
      ? { isModelAvailable: (provider: string, modelId: string) => registryModels(deps.modelService).all.some((model) => model.provider === provider && model.id === modelId) }
      : {}),
    applyModel: process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
      ? async () => {
          const reason = process.env.WRITEFLEX_E2E_FAIL_MODEL_SWITCH
          if (reason) throw new Error(reason)
        }
      : undefined,
    currentModelAfterApply: process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
      ? (_agent, provider, modelId) => ({ provider, id: modelId })
      : undefined,
    createAgent: async ({ threadId, appDataDir, defaults, composition }): Promise<WorkspaceAgent> => {
      // Background threads keep RUNNING but must not narrate over the active thread's panel: traces
      // and suggestion pushes forward only while their thread is active (a switch re-hydrates from
      // the instance, so nothing is lost); approvals ALWAYS forward — a background run waiting on
      // one must never hang silently (review finding B1 P1).
      const isActiveThread = () => state.threads?.activeThreadId() === threadId
      // Snapshot retention (Task 17): sweep aged-out journal entries + orphaned objects BEFORE an
      // agent opens the store. Unset = the default, Forever: only an explicit '30' or '90' sweeps, because
      // the sweep does not yet spare snapshots that named versions depend on. The
      // sweep runs before every thread boot — it is idempotent and the store is workspace-scoped —
      // and a failed sweep must never block the boot.
      const retention = settings.get('snapshots.retention')
      // The sweep rewrites the journal inside the Collection, so not while another owner holds it.
      if ((retention === '30' || retention === '90') && !collectionWritesPaused(root)) {
        await sweepSnapshots(join(root, '.bridle'), Number(retention), settings).catch(() => {})
      }
      let checkpointCreated: (path: string) => Promise<void>
      await deps.modelServiceReady
      const created = await WorkspaceAgent.create({
        workspace,
        appDataDir,
        getMode: () => settings.get(ASSISTANT_MODE_KEY),
        subscribeMode: (update) => settings.onChange((key) => { if (key === ASSISTANT_MODE_KEY) update() }),
        // Per-thread data dirs would each grow their own auth.json; pin the ONE app-wide broker file.
        auth: deps.auth,
        modelService: deps.modelService,
        defaults,
        // Live read on every policy decision, so an Agent Permissions toggle bites mid-session too.
        isCapabilityEnabled: (name) => capabilityEnabled(name, (key) => settings.get(key)),
        // The agent's scrap capabilities (Task 24) share the window's ONE ScrapStore, so agent + user
        // writes serialise through the same mutex; a scrap add pushes scraps:changed so the pane re-lists.
        services: {
          scraps,
          // This window's own editor-session holder, for an accepted Scratchpad put-back's use record.
          scratchpadHolder: () => scratchpadHolder(state.window.webContents.id),
          onScrapsChanged: () => sendSafe(state, 'scraps:changed', null),
          checkpointFile: (path) => checkpointCreated(path),
          // Sharing ticket 04 (R-H): the agent's rename tells the publisher before any save signal.
          ...fileServices,
        },
        // The window's ONE ChangeStore: staged prose edits ingest as pending agent Changes, accept/reject
        // moves their status, and each push re-lists the dock (Task 3, ADR-0011).
        changes,
        onChangesChanged: () => sendSafe(state, 'changes:changed', null),
        onAgentNotesChanged: (path) => {
          sendSafe(state, 'agent-notes:changed', null)
          notifyCollectionChanged(state, [path])
        },
        getCollectionRevision: (dir) => collectionDigestRevision(root, dir),
        onTurnComplete: (paths, activeCollectionDir) => {
          if (stillBound()) notifyCollectionChanged(state, [...paths, activeCollectionDir])
        },
        onTurnRecorded: async (execution): Promise<void> => manager.recordTurn(threadId, execution),
        onTurnActivity: (activity) => { if (isActiveThread()) sendSafe(state, 'agent:turn-activity', activity) },
        onTrace: (e) => { if (isActiveThread()) sendSafe(state, 'agent:trace', e) },
        onApprovalRequest: (req) => {
          // Record ownership BEFORE the push: approvals always forward (a background run waiting on
          // one must never hang silently), and the response routes back to the owning thread.
          state.approvalOwners.set(req.id, threadId)
          sendSafe(state, 'agent:approval', req)
        },
        onSuggestionsChanged: (s) => { if (isActiveThread()) sendSafe(state, 'agent:suggestions', s) },
        // One scripted factory + queue per THREAD: each factory owns one Cache-Law session, so a
        // shared factory across differently-composed threads would (rightly) trip the Law.
        ...(scriptedQueues ? { sessionFactory: scriptedSessionFactory(queueForThread(scriptedQueues, threadId)) } : {}),
        ...(composition ? { composition } : {}),
      })
      checkpointCreated = async (path) => { await created.checkpointFile(path) }
      const catalogue = created.modelCatalogue()
      const models = process.env.WRITEFLEX_E2E === '1' && process.env.WRITEFLEX_E2E_AVAILABLE_MODELS === '1'
        ? catalogue
        : created.availableModels()
      void recordMainProcessDiagnostic('agent.models.assembled', {
        trigger: 'agent-boot',
        threadId,
        ...modelRegistryDiagnostic(deps.authFilePath, catalogue, models),
      })
      return created
    },
    onActiveChanged: (agent, ready) => {
      if (state.bindGeneration !== generation) return // a newer bind (or close) superseded this manager
      state.agent = agent
      state.agentReady = ready
      // The rejection is consumed by whichever requireAgent awaits it; this guard only prevents an
      // unhandled-rejection crash when nothing ever asks for the agent (e.g. a failed skill boot).
      ready?.catch(() => {})
      if (agent) sendSafe(state, 'agent:ready', null)
    },
    onRunComplete: (payload) => sendSafe(state, 'threads:run-complete', payload),
    // A failed active boot is still a state change: the renderer re-pulls and finds threadError.
    onBootFailed: () => sendSafe(state, 'agent:ready', null),
    trackDisposal: trackPendingDisposal,
  })
  state.threads = manager
  // agentReady must exist SYNCHRONOUSLY from bind (requireAgent's contract since 0.2): seed it with
  // the first activation's boot; onActiveChanged repoints it as threads switch.
  // It starts once the document's text is shown.
  const firstReady = textFirst.opened.then(() => manager.bind()).then(() => {
    const ready = manager.activeReady()
    // "Ask first": the first chat waits for a model choice; say so instead of "no agent".
    if (!ready && manager.activeModelChoice()) throw new Error(manager.activeModelNotice() ?? 'Choose a model to continue.')
    if (!ready) throw new Error('No agent for this window (open a Workspace first).')
    return ready
  })
  firstReady.catch((error: unknown) => {
    recordMainProcessDiagnostic('threads.bind.failed', { root, message: error instanceof Error ? error.message : String(error) })
  })
  if (state.bindGeneration === generation) state.agentReady = firstReady
  if (!state.window.isDestroyed()) state.window.setTitle(`${root.split('/').at(-1)} — WriteFlex`)
}
