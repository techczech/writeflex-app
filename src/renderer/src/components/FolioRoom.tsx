import { useMenuCommandChecks } from '../commands/use-menu-command-state'
import { visibleSectionRange } from '../../../shared/folio-sections'
import { samePlanCard, type PlanPartKey } from '../../../shared/folio-running-order'
import { AMBIGUOUS_DRAG_MESSAGE, OUTLINE_DRAG_CHANGED_MESSAGE } from './folio-outline-drag'
import { roomPartRenderKey } from '../../../shared/folio-room'
import { confirmRoomOrder } from '../plan/folio-room-store'
import { useFolioHeadingNavigation } from './useFolioHeadingNavigation'
import { FolioRoomMap } from './FolioRoomMap'
import { archiveLinkMarkdown } from '../editor/archive-insert'
import { registerEvidenceAttachmentTarget, evidenceFromDrag, isEvidenceDrag } from '../folio-evidence-transfer'
import type { EvidenceTransfer } from '../../../shared/folio-evidence-transfer'
import { FolioEvidenceView, noEvidence } from './FolioRoomEvidence'
import { quotedCitation, citationChip } from '../editor/citation'
import type { RoomEvidenceRow } from '../../../shared/folio-evidence'
import { FolioRoomFlags, useRoomFlags, type RoomEditorRef, type ShownFlag } from './FolioRoomFlags'
import { findFlags } from '../../../shared/markdown/flags'
import { clearFlagSpec } from '../editor/flag-actions'
import { livePreviewBlocks, setOpenLivePreviewBlock } from '../editor/live-preview'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Columns2, Columns3, Flag, FolderOpen, LayoutGrid, Library, Lightbulb, ListTree, Network, FileText, History, PanelRight } from 'lucide-react'
import type { FolioRoomModel, RoomPart, RoomState, RoomView } from '../../../preload'
import {
  DEFAULT_ROOM_STATE, PRIORITY_LABELS, ROOM_AVAILABLE_VIEWS, ROOM_VIEWS, ROOM_VIEW_LABELS, metaLine, neighbourPart, resolveSelection, shownSelection, stageClass, textBeside, textPaneKind, wordsText,
} from '../../../shared/folio-room'
import { FolioRoomInspector, type RoomAuthor } from './FolioRoomInspector'
import type { RoomAuthoringRequest } from '../../../shared/folio-room-authoring'
import { registryCommand } from '../commands/registry'
import type { OverrideMap } from '../commands/chords'
import { PLAN_COMMAND_EVENT, planCommandIsShortcut, type PlanCommandName } from '../plan/plan-commands'
import { planCommandForEvent } from '../plan/plan-shortcuts'
import type { FolioRunningOrder } from '../app/folio-running-order'
import { roomOrderLine } from '../../../shared/folio-room-order'
import { useExportOrderCheck } from './ExportOrderNotice'
import { FolioRoomOutline } from './FolioRoomOutline'
import { findCollectionControl, focusCollectionControl, type CollectionControl } from './collection-control-focus'
import { FolioRoomText } from './FolioRoomText'
import { FolioRoomVersions, OPEN_EXPORT_EVENT, OPEN_MARK_SENT_EVENT, type VersionsEntry, type VersionsMemory } from './FolioRoomVersions'
import { FolioVersionSheetHost, type VersionSheet } from './FolioVersionExport'
import { READER_TABS, ReadingSession, type ReaderTab } from './FolioVersionReader'
import { COMPARE_WORKING } from '../../../shared/folio-version-compare'
import { folioRoomEscapeGoesBack } from './BackControl'
import { READ_ONLY_REFUSAL, type FolioVersionRow, type ReadingVersion } from '../../../shared/folio-versions-view'
import { OPEN_VERSION_NUDGE_EVENT, pendingOpenVersionFor, retireOpenVersionRequest, setReadingVersion, takeWaitingOpenVersion, type OpenVersionRequest } from '../plan/folio-reading'
import { NewCard, RoomOrderBanner, RoomOrderSource, RoomLeftOut, chordOf, roomMoveChord, usePartDrag, type PartDrag } from './FolioRoomOrder'
import { announceUndoToast, onOtherUndoToast, refreshRoom, subscribeRoom, type RoomAnswer } from '../plan/folio-room-store'
import type { RoomAuthoringResult } from '../../../shared/folio-room-authoring'
import { columnOrder } from './board-view-state'
import { FolioOpenButton } from './FolioOpenButton'
import { pressedInSidebar, removeKeyApplies, roomKeysIgnored } from './folio-room-keys'
import { WORKSPACE_TAB_CHORDS } from '../../../shared/folio-room'
import { groupByStatus, laneOrder, neighbourLaneStatus, workspaceOpenParts, LANE_MOVE_CHORDS, OPEN_SELECTED_CHORD } from '../../../shared/folio-surface'
import { FolioBinderText } from './FolioBinderText'
import { useFolioPlanTools } from './FolioPlanTools'
import { useTitleConflictContext } from '../app/title-conflict-actions'
import { activateSidebar, dispatchSidebar, releaseSidebar, useSidebarSlot, useSidebarState } from '../plan/folio-sidebar'

/**
 * The Folio room (ADR-0048): a Folio opens as one room. Middle pane with the view switch (Cards, Outline and Text; Map,
 * Flags and Evidence are present but disabled until their tickets), Split (the selected card's text beside the cards), and the room's own inspector column
 * beside the Panels pane (D-UI-1). Opening and reading write nothing (I-4). The room's own writes (ticket 11) are the
 * running order's: a card or Outline row dragged, ⌥↑↓, New card, and the export-order banner's repair; each is one
 * request through the app's running-order hook, which keeps the Undo step, and main decides (folio-room-writes.ts).
 * The last view and the selected part are kept in app state under the Folio's key (I-8), and the selection is the
 * part's Plan key, re-resolved after every read (interaction 3).
 */

/**
 * The Folio commands the workspace runs itself. There is no Folio page to hand the others to (ADR-0049): add-all and sort
 * show the Outline tab, whose toolbar holds them; details, role and the agent-instruction commands open the inspector.
 */
export const ROOM_OWN_COMMANDS: ReadonlySet<PlanCommandName> = new Set<PlanCommandName>(['move-up', 'move-down', 'add', 'remove', 'add-all', 'sort', 'details', 'role', 'open-part', 'agents-both', 'agents-agents', 'agents-claude', 'adopt', 'adopt-front-matter', 'front-matter-choose', 'not-in-outline-toggle', 'title-heading-to-title', 'title-title-to-heading', 'titles-heading-to-title', 'titles-title-to-heading'])

/** The commands that change a working part's order, existence or title; the Versions tab leaves them alone unless the Binder has focus. */
const VERSIONS_BLOCKED_COMMANDS: ReadonlySet<PlanCommandName> = new Set<PlanCommandName>(['move-up', 'move-down', 'remove', 'add', 'add-all', 'sort', 'adopt', 'adopt-front-matter', 'front-matter-choose', 'role', 'agents-both', 'agents-agents', 'agents-claude', 'title-heading-to-title', 'title-title-to-heading', 'titles-heading-to-title', 'titles-title-to-heading'])

/** A part's identity for the screen: its Plan key as one string. */
const EMPTY_ROOM_PARTS: RoomPart[] = []
const VIEW_FOCUSABLE = 'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]'
const ROOM_DIALOG = '.pal, .overlay.open, .cv-sheet, [role="dialog"], [role="alertdialog"], [aria-modal="true"]'

function viewFocusBlocked(element: Element | null): boolean {
  // CodeMirror belongs to the view being switched. Fields inside it (such as Find) keep their focus.
  return Boolean(element?.closest('input, textarea, select, [contenteditable="true"]:not(.cm-content)'))
}

function firstViewControl(root: HTMLElement | null | undefined): HTMLElement | undefined {
  return Array.from(root?.querySelectorAll<HTMLElement>(VIEW_FOCUSABLE) ?? []).find(control =>
    control.tabIndex >= 0 && !control.matches(':disabled') && !control.closest('[inert]') &&
    control.getClientRects().length > 0 && getComputedStyle(control).visibility === 'visible')
}
const partKey = (part: Pick<RoomPart, 'key'>): string => `${part.key.title}\u0000${part.key.path ?? ''}`

/** The removal toast (drawing 4A): its sentence, its Undo token, and the parts it hid before main answered. */
type RemovalToast = { message: string; token: string | null; keys: string[] }

type RoomTextAction = { kind: 'citation'; text: string } | { kind: 'flag'; flag: ShownFlag; clear: boolean }
type PendingTextAction = {
  room: object
  part: string
  path: string
  view: RoomView
  split: boolean
  action: RoomTextAction
}

type PartFocusTarget = { key: PlanPartKey | null; select?: true; status?: string; afterRead?: number }
type PartFocusAction = {
  room: object
  view: RoomView
  origin: Element | null
  restore: boolean
  target?: PartFocusTarget
}

/** Whether keyboard focus is in a place that types (a field or the editor): the room's move keys leave it alone. */
function focusTypes(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && (active.closest('input, textarea, select, [contenteditable="true"], .cm-editor') !== null)
}

export const ROOM_VIEW_EVENT = 'writeflex:folio-room-view'
/** Folio versions ticket 07: Back to Working Draft reaches the room as this event's `detail` (Open Folio Version Read-only goes to the Versions tab, `OPEN_READ_ONLY_EVENT`). */
export const FOLIO_VERSION_COMMAND_EVENT = 'writeflex:folio-version-command'
export type FolioVersionCommand = 'back-to-working-draft'
/** A view, status lanes, Split, or a heading navigation target in the open workspace. */
/** `keepView`: the part is chosen in the view and Split shown now. */
type RoomPathRequest = { path: string; keepView?: boolean; owner?: { current: () => boolean; cancel: () => void } }
type RoomFilesControlRequest = { dir: string; control: CollectionControl; current: () => boolean }
export type RoomViewCommand = RoomView | 'split' | 'status-lanes' | RoomPathRequest | RoomFilesControlRequest

const VIEW_ICONS: Record<RoomView, typeof LayoutGrid> = { cards: LayoutGrid, outline: ListTree, map: Network, flags: Flag, text: FileText, evidence: Library, files: FolderOpen, versions: History }

/** The chord a view's command (or `split`) answers to, as the registry holds it; undefined for one with no command yet. */
function viewChord(view: RoomViewCommand): string | undefined {
  try {
    const keys = registryCommand(`folio.room.${view}`).keys
    return Array.isArray(keys) ? keys[0] : keys
  } catch {
    return undefined
  }
}

export type FolioRoomProps = {
  dir: string
  editor?: RoomEditorRef
  /** Open a part's file in the editor. */
  onOpenPiece: (path: string) => void
  onOpenFolio?: (path: string) => void
  /** The existing cross-file heading navigator, hosted in Outline. */
  headingOutline?: ReactNode
  /** The Files tab's content: the Collection view of the Folio's folder, embedded (CollectionView builds it, only while Files shows). */
  files?: () => ReactNode
  /** The Board for this Folio, drawn inside the Cards tab (the Board's capabilities stay reachable until the folders tree arrives). */
  board?: (folio: { dir: string; name: string; onLeave: () => void; onOutline: () => void }) => ReactNode
  /** Whether the Board is showing inside Cards (the app enables the Board's palette commands then). */
  onBoardShown?: (shown: boolean) => void
  /** The tab on screen, for the wrapper (the Files tab reads the folder again when it is shown). */
  onViewChange?: (view: RoomView) => void
  /** A route within this room supersedes a pending Board-open command in the app. */
  onNavigate?: () => void
  /** The Versions tab's Save Folio version… (the save sheet, Folio versions ticket 04). Absent: the tab shows the button disabled. */
  onSaveFolioVersion?: (suggestedName?: string) => void
  /** Whether a part has typed text not yet saved: Compare's "Take that text" is refused while it has (ticket 09). Absent: no take buttons. */
  partIsUnsaved?: (path: string) => boolean
  /** Ticket 17: accepts or declines a suggestion through the document owner's route, for the three texts of the decide step. Absent: the three texts cannot apply a choice. */
  resolveSuggestion?: (change: { id: string; path: string }, action: 'accept' | 'reject') => Promise<{ applied: boolean; message?: string }>
  /** The app's status line. */
  onStatus?: (message: string) => void
  /** Kept up to date with the shown selected part's Plan key, for a Folio command handed to the page. */
  selectionRef?: { current: { title: string; path: string | null } | null }
  /** The buttons the page header shares (the Collection menu), drawn at the right of the crumb. */
  headerActions?: React.ReactNode
  /** The app shows this file in its own editor, over the room's text pane (null: none wanted). */
  onShowText?: (path: string | null) => void
  /** The file the app's editor holds now. */
  textLoaded?: string | null
  /** The app's running-order hook: the room's order writes go through it (one Undo step, the flash). Absent: the room does not reorder. */
  runningOrder?: Pick<FolioRunningOrder, 'moveInRoom' | 'reorderInRoom' | 'addRoomCard' | 'write' | 'undo' | 'canUndo' | 'roomMoveUndoSequence' | 'sortPlan' | 'addToPlan' | 'removeToBin'>
  /** The user's chord overrides, for N (New card) as the Folio page reads it. */
  shortcutOverrides?: OverrideMap
}

function StageChip({ status, written }: { status: string; written: boolean }): JSX.Element {
  const cls = status.startsWith('Missing') || status === 'Ambiguous link' ? 'missing' : written || status === 'idea' ? stageClass(status) : 'idea'
  return <span className={`fr-stage ${cls}`}><span className="sd" />{status.toLowerCase() === 'unsorted' ? 'Unsorted' : status}</span>
}

function Card({ part, selected, focusable, onSelect, onOpen, compact, drag, onEvidenceDrop, onEvidenceOver }: { onEvidenceDrop?: (event: React.DragEvent) => boolean; onEvidenceOver?: (event: React.DragEvent) => boolean; part: RoomPart; selected: boolean; focusable: boolean; onSelect: (event: React.MouseEvent) => void; onOpen: () => void; compact?: boolean; drag: PartDrag }): JSX.Element {
  const moveChord = roomMoveChord()
  const dragProps = drag.props(part.index)
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={focusable ? 0 : -1}
      data-part-index={part.index}
      data-written={part.written}
      className={`fr-card${part.written ? '' : ' unw'}${part.titleClash ? ' clash' : ''}${part.label ? ` fr-lbl-${part.label.colour}` : ''}${drag.dragged === part.index ? ' dragging' : ''}${drag.over === part.index && drag.dragged !== part.index ? ' drop' : ''}`}
      onClick={onSelect}
      onDoubleClick={onOpen}
      {...dragProps}
      onDragOver={event => { if (!onEvidenceOver?.(event)) dragProps.onDragOver?.(event) }}
      onDrop={event => { if (!onEvidenceDrop?.(event)) dragProps.onDrop?.(event) }}
    >
      <div className="fr-strip" />
      <div className="fr-ct"><span className="n">{part.index + 1}</span>{!part.written && !part.resolution && <Lightbulb className="icon idea" aria-hidden="true" />}<span>{part.title}</span></div>
      <div className={`fr-cs${part.synopsis ? '' : ' none'}`}>{part.synopsis ?? ''}</div>
      {part.titleClash && <div className="fr-clash" role="note">{part.titleClash}</div>}
      {part.tags.length > 0 && <div className="fr-tags" data-testid="card-tags">{part.tags.map((tag) => <span key={tag} className="fr-tag">#{tag}</span>)}</div>}
      <div className="fr-cf"><StageChip status={part.status} written={part.written} /><span className="g" /><span className="w">{wordsText(part)}</span></div>
    </div>
  )
}


const NO_TEXT = (): void => undefined
const NO_STATUS = (): void => undefined

export function FolioRoom({ dir, onOpenPiece, onOpenFolio, files, board, onBoardShown, headingOutline = null, onViewChange, onNavigate, onStatus = NO_STATUS, selectionRef, headerActions, onShowText = NO_TEXT, textLoaded = null, editor, runningOrder, shortcutOverrides = {}, onSaveFolioVersion, partIsUnsaved, resolveSuggestion }: FolioRoomProps): JSX.Element {
  const holdOrder = useRef(false)
  const outlinePress = useRef(false)
  // A saved version open read-only (ticket 07). Held apart from the room's own state (`state`, `model`): opening, browsing and leaving it
  // change none of them, so Back to working draft is exactly the part, tab and scroll the writer left. While it is set the room offers no write.
  const [reading, setReading] = useState<{ version: ReadingVersion; tab: ReaderTab; startAt?: string } | null>(null)
  const readingRef = useRef(reading)
  readingRef.current = reading
  const readingOpen = reading !== null
  const viewEntry = useRef<{ origin: Element | null; view?: RoomView; filesControl?: RoomFilesControlRequest } | null>(null)
  const versionsEntry = useRef<VersionsEntry | null>(null)
  const versionsMemory = useRef<VersionsMemory>({ chosen: null, rows: 0, main: 0 })
  const closeVersionCompare = useRef<(() => void) | null>(null)
  // Ticket 11: the export or mark-as-sent sheet for one version (from the Versions tab, the read-only banner, the palette or the menu).
  const [versionSheet, setVersionSheet] = useState<VersionSheet | null>(null)
  const [toolsHost, setToolsHost] = useState<HTMLElement | null>(null)
  const versionSheetRef = useRef(versionSheet)
  versionSheetRef.current = versionSheet
  const openVersionSheet = useCallback((kind: VersionSheet['kind'], row: Pick<FolioVersionRow, 'id'>): void => setVersionSheet((held) => held ?? { kind, id: row.id }), [])
  // While a version is open read-only (the Versions tab is not drawn), the two commands act on it.
  useEffect(() => {
    const on = (kind: VersionSheet['kind']) => (event: Event): void => {
      const held = readingRef.current
      if (!held) return
      ;(event as CustomEvent<{ handled: boolean }>).detail.handled = true
      openVersionSheet(kind, held.version)
    }
    const onExport = on('export')
    const onMark = on('mark-sent')
    window.addEventListener(OPEN_EXPORT_EVENT, onExport)
    window.addEventListener(OPEN_MARK_SENT_EVENT, onMark)
    return () => { window.removeEventListener(OPEN_EXPORT_EVENT, onExport); window.removeEventListener(OPEN_MARK_SENT_EVENT, onMark) }
  }, [openVersionSheet])
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus
  const heldAnswer = useRef<RoomAnswer | null>(null)
  const readHeldAnswer = (): RoomAnswer | null => heldAnswer.current
  const [model, setModel] = useState<FolioRoomModel | null | undefined>(undefined)
  // The Board shown inside Cards; and whether the inspector has been shown (it then stays mounted while hidden, so no draft is lost).
  const [boardShown, setBoardShown] = useState(false)
  const [inspectorMounted, setInspectorMounted] = useState(false)
  const [state, setState] = useState<RoomState | null>(null)
  const [error, setError] = useState(false)
  const pendingTextAction = useRef<PendingTextAction | null>(null)
  const evidenceSession = useMemo(() => crypto.randomUUID(), [dir, model?.stateKey])
  const flags = useRoomFlags(model, editor)
  const stateRef = useRef<RoomState | null>(null)
  const loadedDir = useRef<string | null>(null)
  const roomLoad = useRef<object | null>(null)
  const versionOpen = useRef<OpenVersionRequest | null>(null)
  const retireRoomVersionOpen = useCallback((): void => {
    versionOpen.current = null
    retireOpenVersionRequest(pendingOpenVersionFor(dir))
  }, [dir])
  useLayoutEffect(() => () => {
    const request = versionOpen.current
    versionOpen.current = null
    loadedDir.current = null
    roomLoad.current = null
    pendingTextAction.current = null
    retireOpenVersionRequest(request)
    setReadingVersion(dir, null)
  }, [dir])
  const roomRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [composing, setComposing] = useState(false)
  const [busy, setBusy] = useState(false)
  const authorTail = useRef<Promise<void>>(Promise.resolve())
  const [editMessage, setEditMessage] = useState('')
  const [undoToken, setUndoToken] = useState<string | null>(null)
  const [multi, setMulti] = useState<ReadonlySet<number>>(new Set())
  const anchor = useRef<number | null>(null)
  const multiBasis = useRef('')
  const partFocus = useRef<PartFocusAction | null>(null)
  const acceptedRoomRead = useRef(0)
  const [, setFocusCompletion] = useState(0)
  // Parts removed on screen before main answered (spec folio-workspace I-7: the card goes at once); a refusal shows them again.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [toast, setToast] = useState<RemovalToast | null>(null)
  const removing = useRef(false)
  // The room's own writes that have finished, and how many had when the model on screen arrived: a removal asked
  // from a model older than the room's last write reads the room again before it writes (its cards would be stale).
  const ownWrites = useRef(0)
  const ownWritesAtModel = useRef(0)

  const pendingViewPath = useRef<RoomPathRequest | null>(null)
  const roomJumpOwner = useRef<RoomPathRequest['owner']>(undefined)

  // One shared read of the room (folio-room-store.ts): the room, the binder and the wrapper take the same answer.
  const reload = useCallback((): void => { refreshRoom(dir) }, [dir])

  useEffect(() => {
    holdOrder.current = false; heldAnswer.current = null; outlinePress.current = false
    const origin = document.activeElement
    viewEntry.current = viewFocusBlocked(origin) ? null : { origin }
    versionsEntry.current = null
    versionsMemory.current = { chosen: null, rows: 0, main: 0 }
    setReading(null)
    loadedDir.current = dir
    const load = {}
    roomLoad.current = load
    partFocus.current = null
    acceptedRoomRead.current = 0
    setModel(undefined)
    setBusy(false)
    setState(null)
    setMulti(new Set())
    setUndoToken(null)
    setEditMessage('')
    setHidden(new Set())
    setToast(null)
    activateSidebar(dir)
    setBoardShown(false); setInspectorMounted(false)
    setLooseOpen(false); setLooseSelected(null)
    stateRef.current = null
    void window.writeflex.folioRoom.getState(dir).catch(() => DEFAULT_ROOM_STATE).then((stored) => {
      if (roomLoad.current !== load || stateRef.current !== null) return
      const intent = viewEntry.current
      if (stored.view === 'versions' && intent) {
        viewEntry.current = null
        if (!document.querySelector(ROOM_DIALOG)) versionsEntry.current = { dir, origin: intent.origin }
      }
      stateRef.current = stored
      setState(stored)
    })
    const retireFocus = (event: Event): void => {
      const intent = viewEntry.current
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape' && intent?.filesControl) viewEntry.current = null
        return
      }
      const destination = event.target
      if (!(destination instanceof Node)) return
      const left = (origin: Element | null): boolean => event.type === 'pointerdown' ? !origin?.contains(destination) : destination !== origin
      if (intent && (left(intent.origin) || (intent.filesControl && event.type === 'pointerdown'))) viewEntry.current = null
      if (partFocus.current && left(partFocus.current.origin)) partFocus.current = null
      if (versionsEntry.current && left(versionsEntry.current.origin)) versionsEntry.current = null
    }
    document.addEventListener('focusin', retireFocus, true)
    document.addEventListener('keydown', retireFocus, true)
    document.addEventListener('pointerdown', retireFocus, true)
    const unsubscribe = subscribeRoom(dir, (answer) => {
      if (roomLoad.current !== load) return
      if ('model' in answer) acceptedRoomRead.current += 1
      if (holdOrder.current) { heldAnswer.current = answer; return }
      if ('error' in answer) { setError(true); return }
      ownWritesAtModel.current = ownWrites.current
      setModel(answer.model)
      setError(false)
    })
    return () => {
      roomJumpOwner.current?.cancel()
      roomJumpOwner.current = undefined
      partFocus.current = null
      viewEntry.current = null
      versionsEntry.current = null
      document.removeEventListener('focusin', retireFocus, true)
      document.removeEventListener('keydown', retireFocus, true)
      document.removeEventListener('pointerdown', retireFocus, true)
      pendingViewPath.current = null; unsubscribe(); releaseSidebar(dir)
    }
  }, [dir])

  // A part hidden by a removal is shown by the model no longer once main has written: it leaves the hidden set then.
  useEffect(() => {
    if (!model || hidden.size === 0) return
    const present = new Set(model.parts.map(partKey))
    if ([...hidden].some((key) => !present.has(key))) setHidden((previous) => new Set([...previous].filter((key) => present.has(key))))
  }, [model, hidden])

  const update = useCallback((patch: Partial<RoomState>, owner?: RoomPathRequest['owner']): void => {
    if (patch.view !== undefined) {
      if (patch.view !== viewEntry.current?.view) viewEntry.current = null
      if (patch.view !== 'versions') versionsEntry.current = null
    }
    const changesRoute = patch.view !== undefined || patch.split !== undefined || patch.selected !== undefined
    if (changesRoute) pendingTextAction.current = null
    if (changesRoute || patch.cardsByStatus !== undefined) onNavigate?.()
    if (viewEntry.current?.filesControl && (patch.split !== undefined || patch.selected !== undefined || patch.cardsByStatus !== undefined || patch.surface !== undefined)) {
      viewEntry.current = null
    }
    if (changesRoute || patch.cardsByStatus !== undefined || patch.surface !== undefined) partFocus.current = null
    if (changesRoute) {
      retireRoomVersionOpen()
      if (roomJumpOwner.current !== owner) roomJumpOwner.current?.cancel()
      roomJumpOwner.current = owner
    }
    if (patch.split === true) setBoardShown(false)
    const next = { ...(stateRef.current ?? DEFAULT_ROOM_STATE), ...patch }
    stateRef.current = next
    setState(next)
    void window.writeflex.folioRoom.setState(dir, patch).catch(() => undefined)
  }, [dir, onNavigate, retireRoomVersionOpen])

  const beginPartFocus = useCallback((source: 'list' | 'composer' | 'command' = 'list'): PartFocusAction | null => {
    const room = roomLoad.current
    const view = stateRef.current?.view
    if (!room || !view || loadedDir.current !== dir) return null
    const origin = document.activeElement
    const list = gridRef.current
    const onList = origin && list?.contains(origin) && (origin === list || origin.matches('[role="option"][data-part-index]'))
    // The palette closes to the app shell or the editor behind the room before dispatching an explicit command.
    const parkedByCommand = source === 'command' && (origin === document.body || origin?.matches('.app-shell.window')
      || (origin?.closest('.cm-editor') && !origin.closest('.editor-wrap[data-room-text]')))
    const restore = source === 'composer'
      ? Boolean(origin?.closest('[data-testid="room-new-card-composer"]') && roomRef.current?.contains(origin))
      : Boolean(onList || parkedByCommand)
    const action = { room, view, origin, restore }
    partFocus.current = action
    return action
  }, [dir])

  const finishPartFocus = useCallback((action: PartFocusAction | null, target: PartFocusTarget | null): void => {
    if (!action || partFocus.current !== action || roomLoad.current !== action.room) return
    if (!target) { partFocus.current = null; return }
    action.target = target
    setFocusCompletion(previous => previous + 1)
  }, [])

  const queueTextAction = (part: RoomPart, action: RoomTextAction, route: Partial<Pick<RoomState, 'view' | 'split'>>): void => {
    const room = roomLoad.current
    const path = part.key.path
    if (!room || loadedDir.current !== dir || readingRef.current || !part.written || !path) return
    // The action owns the destination established by its own navigation.
    update({ selected: part.key, ...route })
    const next = stateRef.current
    if (next) pendingTextAction.current = { room, part: partKey(part), path, view: next.view, split: next.split, action }
  }

  const insertEvidence = (part: RoomPart, row: RoomEvidenceRow, quote?: string): void => {
    if (!part.written || !part.key.path) return
    let link = row.target
    if (row.path) {
      const from = part.key.path.split('/').slice(0, -1), to = row.path.split('/')
      while (from.length && to.length && from[0] === to[0]) { from.shift(); to.shift() }
      link = [...from.map(() => '..'), ...to].join('/')
    }
    const citation = { authorYear: row.citationLabel ?? row.title.replace(/^⟨|⟩$/g, ''), link }
    const text = row.kind === 'archive'
      ? archiveLinkMarkdown({ title: row.title, link: row.target, publicUrl: null })
      : quote ? quotedCitation(quote, citation) : citationChip(citation)
    queueTextAction(part, { kind: 'citation', text }, stateRef.current?.view === 'text' ? {} : { view: 'cards', split: true })
  }

  const author: RoomAuthor = useCallback((request: RoomAuthoringRequest): Promise<boolean> => {
    const queued = authorTail.current.then(async () => {
    if (!runningOrder) return false
    const asked = dir
    setBusy(true)
    try {
      const roomRequest = request.op === 'evidence' || request.op === 'attachEvidence' || (request.op === 'undo' && request.token.startsWith('ev:')) ? { ...request, session: evidenceSession } : request
      const written = await runningOrder.write(dir, () => window.writeflex.folioRoom.author(dir, roomRequest))
      const answer = written.ok ? written.value : { ok: false as const, message: written.message }
      if (answer.ok) ownWrites.current += 1
      if (loadedDir.current !== asked) return answer.ok
      setEditMessage(answer.message)
      if (answer.ok) { setUndoToken(answer.token); if (request.op === 'remove') setMulti(new Set()) }
      reload()
      return answer.ok
    } catch (error) {
      if (loadedDir.current === asked) setEditMessage(error instanceof Error ? error.message : 'The Folio could not be saved.')
      return false
    } finally { if (loadedDir.current === asked) setBusy(false) }
    })
    authorTail.current = queued.then(() => undefined, () => undefined)
    return queued
  }, [dir, runningOrder, reload, evidenceSession])

  const jumpToFlag = (part: RoomPart, flag: ShownFlag): void => {
    queueTextAction(part, { kind: 'flag', flag, clear: false }, { view: 'text', split: false })
  }
  const clearFlag = (part: RoomPart, flag: ShownFlag): void => {
    pendingTextAction.current = null
    if (flag.live) queueTextAction(part, { kind: 'flag', flag, clear: true }, { view: 'text', split: false })
    else void author({ op: 'clearFlag', index: part.index, expected: part.card, from: flag.from, fingerprint: flag.fingerprint })
  }

  const parts = model?.parts ?? EMPTY_ROOM_PARTS
  const roomLoading = model === undefined || state === null
  // Front matter is not drawn as a card, so the selection lives among the cards: a selection that names front matter (or nothing) shows the first card.
  // A part being removed is not drawn either (optimistic, I-7).
  const cards = useMemo(() => parts.filter((part) => !part.frontMatter && !hidden.has(partKey(part))), [parts, hidden])
  const selectionBasis = JSON.stringify(parts.map(part => part.card))
  useEffect(() => { setMulti(new Set()); anchor.current = null; multiBasis.current = '' }, [selectionBasis])
  const chosen = model && state ? shownSelection(parts, state.selected) : null
  const shown = chosen === null ? null : parts[chosen]?.frontMatter && !state?.selected ? cards[0]?.index ?? chosen : chosen
  const selectedPart = shown === null ? null : parts[shown] ?? null
  const navigateHeading = useFolioHeadingNavigation(dir, textLoaded, editor, selectedPart?.key.path ?? null, state?.view === 'text')
  const selectedPartRef = useRef<RoomPart | null>(null)
  selectedPartRef.current = selectedPart
  const [looseOpen, setLooseOpen] = useState(false)
  const [looseSelected, setLooseSelected] = useState<string | null>(null)
  const statusDragSource = useRef<RoomPart | null>(null)
  const runOwnRef = useRef<(command: PlanCommandName, explicit?: boolean) => void>(() => undefined)
  const attachSource = useCallback(async (part: RoomPart, source: EvidenceTransfer): Promise<boolean> => {
    if (!model) return false
    if (source.kind === 'file' && model.dir && !source.path.startsWith(model.dir + '/')) {
      const sourcePath = source.path
      const candidate = model.evidence?.candidates.find(candidate => candidate.path === sourcePath && candidate.kind === 'note')
      if (!candidate) { setEditMessage('Choose a source inside this Folio, or attach a workspace note.'); return false }
      source = { kind: 'note', title: candidate.title }
    }
    return author({ op: 'attachEvidence', part: part.title, source, session: evidenceSession, stateKey: model.stateKey })
  }, [model, author, evidenceSession])
  useEffect(() => {
    if (!model || !selectedPart) return
    return registerEvidenceAttachmentTarget({ owner: model.stateKey, part: selectedPart.title, attach: source => attachSource(selectedPart, source) })
  }, [model, selectedPart, attachSource])
  const evidenceOver = (event: React.DragEvent): boolean => {
    if (!isEvidenceDrag(event.dataTransfer)) return false
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; return true
  }
  const evidenceDrop = (event: React.DragEvent, part: RoomPart): boolean => {
    if (!model || !isEvidenceDrag(event.dataTransfer)) return false
    event.preventDefault(); event.stopPropagation()
    const source = evidenceFromDrag(event.dataTransfer, model)
    if (source) void attachSource(part, source)
    else setEditMessage('That drop did not contain a source WriteFlex could attach.')
    return true
  }

  // What the Folio commands act on if one is run from here: the shown selection.
  if (selectionRef) selectionRef.current = selectedPart?.key ?? null

  const selectIndex = useCallback((index: number): void => {
    const part = cards[index]
    if (!part) return
    update({ selected: part.key })
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-part-index="${part.index}"]`)?.focus())
  }, [cards, update])

  const setView = useCallback((view: RoomView, filesControl?: RoomFilesControlRequest): void => {
    if (!ROOM_AVAILABLE_VIEWS.includes(view)) return
    const origin = document.activeElement
    const wantsFocus = filesControl !== undefined || (!viewFocusBlocked(origin) && !origin?.closest(ROOM_DIALOG))
    if (filesControl) pendingViewPath.current = null
    viewEntry.current = wantsFocus && view !== 'versions' ? { origin, view, ...(filesControl ? { filesControl } : {}) } : null
    if (view === 'versions' && stateRef.current?.view !== 'versions' && loadedDir.current === dir && wantsFocus) {
      versionsEntry.current = { dir, origin }
    }
    setBoardShown(false)
    if (view === 'map') setMulti(new Set())
    update({ view, ...(view === 'cards' ? { cardsByStatus: false } : {}) })
  }, [dir, update])

  // Split is the Cards view with the selected card's text beside it. From another view it goes to Cards with the text beside; in Cards it toggles.
  const toggleSplit = useCallback((): void => {
    const current = stateRef.current ?? DEFAULT_ROOM_STATE
    update(current.view === 'cards' ? { split: !current.split } : { view: 'cards', split: true })
  }, [update])

  const openRoomPath = useCallback((request: RoomPathRequest): void => {
    const { path, owner } = request
    if (owner && !owner.current()) return
    pendingTextAction.current = null
    retireRoomVersionOpen()
    if (roomLoading) {
      onNavigate?.()
      if (viewEntry.current?.filesControl) viewEntry.current = null
      if (roomJumpOwner.current !== owner) roomJumpOwner.current?.cancel()
      roomJumpOwner.current = owner
      pendingViewPath.current = request
      return
    }
    if (!parts.some(part => part.key.path === path)) { onOpenPiece(path); return }
    update({ ...(request.keepView ? {} : { view: 'text', split: false }), selected: { title: '', path } }, owner)
  }, [roomLoading, parts, onOpenPiece, onNavigate, update, retireRoomVersionOpen])
  useEffect(() => {
    const onView = (event: Event): void => {
      const command = (event as CustomEvent<RoomViewCommand>).detail
      if (typeof command === 'object' && 'control' in command && command.dir !== dir) return
      // Reading a saved version: the three tabs it has switch the reader (the room's own tab, selection and Split stay as they were); nothing else moves.
      if (readingRef.current) {
        if (command === 'outline' || command === 'text' || command === 'cards') setReading((held) => (held ? { ...held, tab: command } : held))
        else onStatusRef.current('Go back to the working draft first: a saved version has only Table, Text and Cards.')
        return
      }
      if (typeof command === 'object') {
        if ('control' in command) setView('files', command)
        else openRoomPath(command)
      } else if (command === 'split') toggleSplit()
      else if (command === 'status-lanes') { setBoardShown(false); update({ view: 'cards', split: false, cardsByStatus: true }) }
      else setView(command)
    }
    window.addEventListener(ROOM_VIEW_EVENT, onView)
    return () => window.removeEventListener(ROOM_VIEW_EVENT, onView)
  }, [dir, setView, toggleSplit, update, openRoomPath])
  useEffect(() => {
    if (roomLoading || pendingViewPath.current === null) return
    const request = pendingViewPath.current
    pendingViewPath.current = null
    openRoomPath(request)
  }, [roomLoading, openRoomPath])

  const columns = (): number => {
    const cards = [...(gridRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    if (cards.length === 0) return 1
    const top = cards[0].offsetTop
    return Math.max(1, cards.filter((card) => card.offsetTop === top).length)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"], .cm-editor'))) return
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && lanes && selectedPart) { event.preventDefault(); moveLane(event.key === 'ArrowRight' ? 1 : -1); return }
    if (event.metaKey || event.ctrlKey || event.altKey || cards.length === 0) return
    const at = Math.max(0, cards.findIndex((part) => part.index === shown))
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? columns() : event.key === 'ArrowUp' ? -columns() : 0
    const choose = (target: number): void => {
      if (event.shiftKey) {
        multiBasis.current = selectionBasis
        const first = anchor.current ?? shown ?? cards[at].index
        anchor.current = first
        const last = cards[target].index
        setMulti(new Set(cards.filter(part => part.index >= Math.min(first, last) && part.index <= Math.max(first, last)).map(part => part.index)))
      } else if (!multi.size) anchor.current = cards[target].index
      selectIndex(target)
    }
    if (event.key === ' ') {
      event.preventDefault(); multiBasis.current = selectionBasis
      partFocus.current = null
      const index = cards[at].index
      setMulti(previous => { const next = new Set(previous); if (next.has(index)) next.delete(index); else next.add(index); return next })
      anchor.current ??= index
      return
    }
    if (step !== 0) { event.preventDefault(); choose(Math.min(cards.length - 1, Math.max(0, at + step))); return }
    if (event.key === 'Home') { event.preventDefault(); choose(0) }
    else if (event.key === 'End') { event.preventDefault(); choose(cards.length - 1) }
    else if (event.key === 'Enter' && !event.shiftKey && selectedPart) { event.preventDefault(); if (view === 'outline') update({ view: 'text' }); else update({ split: true }) }
    else if (event.key === 'Escape' && beside) { event.preventDefault(); event.stopPropagation(); update({ split: false }) }
  }

  const view = state?.view ?? 'outline'
  const beside = state ? textBeside(state.view, state.split) : false
  const byStatus = state?.cardsByStatus === true
  const statusBoardOn = view === 'cards' && byStatus && !beside && !boardShown
  const boardOn = boardShown && board !== undefined && view === 'cards' && !beside
  // Group by status draws every status as a lane, in the order the Board saved for this folder (empty lanes take drops).
  const lanes = byStatus && !beside && !boardOn ? groupByStatus(cards, laneOrder(columnOrder(dir))) : null
  useEffect(() => { onBoardShown?.(boardOn); return () => onBoardShown?.(false) }, [boardOn, onBoardShown])
  /** ⌥← / ⌥→: the selected card to the lane on its left or right (the Board's keyboard lane move). */
  const moveLane = (step: 1 | -1): void => {
    if (!lanes || !selectedPart) return
    const target = neighbourLaneStatus(lanes, selectedPart.status, step)
    if (target === null) return
    const action = beginPartFocus()
    const key = selectedPart.key
    void author({ op: 'status', index: selectedPart.index, expected: selectedPart.card, status: target }).then(ok =>
      finishPartFocus(action, ok ? { key, status: target, afterRead: acceptedRoomRead.current } : null))
  }
  const before = neighbourPart(cards, shown, -1)
  const after = neighbourPart(cards, shown, 1)
  const selectPart = (part: RoomPart, event?: Pick<React.MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>, visible?: readonly number[]): void => {
    setEditMessage('')
    setLooseSelected(null)
    dispatchSidebar('select-part')
    multiBasis.current = selectionBasis
    if (visible && event?.shiftKey && anchor.current === null) anchor.current = shown ?? part.index
    if (event?.shiftKey && anchor.current !== null) {
      const lo = Math.min(anchor.current, part.index), hi = Math.max(anchor.current, part.index)
      setMulti(new Set(visible ? visibleSectionRange(visible, lo, hi) : cards.filter(item => item.index >= lo && item.index <= hi).map(item => item.index)))
    } else if (event?.metaKey || event?.ctrlKey) {
      setMulti(previous => { const next = new Set(previous.size ? previous : shown === null ? [] : [shown]); if (next.has(part.index)) next.delete(part.index); else next.add(part.index); return next })
      anchor.current = part.index
    } else { setMulti(new Set()); anchor.current = part.index }
    update({ selected: part.key })
  }

  /** A part opened from the workspace (a double click, Enter, a second click in the binder, the Map): its text, in the Text tab. A planned part has no file: it is only selected. */
  const openPart = (part: RoomPart): void => {
    if (!part.written || !part.key.path) { selectPart(part); return }
    setMulti(new Set()); anchor.current = part.index
    dispatchSidebar('select-part')
    update({ selected: part.key, view: 'text', split: false })
  }
  /** A file opened by path (the Map, Evidence): a part opens in the Text tab, any other file in the editor as before. */
  const openPath = (path: string): void => {
    const part = parts.find((candidate) => candidate.key.path === path)
    if (part) openPart(part); else onOpenPiece(path)
  }

  // ---- The running order's writes (ticket 11) ----
  const canWrite = runningOrder !== undefined && model !== null && model !== undefined && !model.startAPlan
  // New card also works in a "Start a plan" room (its first card writes the Running order heading): the palette's
  // "Add a Folio outline part" and N open its field there too (review T-2).
  const canAdd = runningOrder !== undefined && model !== null && model !== undefined
  const startAPlan = model?.startAPlan === true
  useEffect(() => {
    const pending = pendingTextAction.current
    if (!pending || state !== stateRef.current) return
    if (pending.room !== roomLoad.current || loadedDir.current !== dir || readingOpen || startAPlan
      || pending.view !== view || pending.split !== state?.split || (view !== 'text' && !beside)
      || !selectedPart || !selectedPart.written || partKey(selectedPart) !== pending.part) {
      pendingTextAction.current = null
      return
    }

    const handle = editor?.current
    const textView = handle?.view()
    if (textLoaded !== pending.path || handle?.path() !== pending.path || !textView?.dom.isConnected
      || !textView.dom.closest('.editor-wrap[data-room-text]')) return

    // Dispatch and focus can trigger renderer updates. Consume before either.
    pendingTextAction.current = null
    const { action } = pending
    if (textView.state.readOnly) {
      if (action.kind === 'citation') setEditMessage('This part is read-only. The citation was not inserted.')
      return
    }
    if (action.kind === 'citation') {
      handle.insertText(action.text, { block: true })
      return
    }

    const expected = action.flag
    const found = findFlags(textView.state.doc.toString()).find(flag => flag.from === expected.from && flag.words === expected.words && flag.kind === expected.kind)
    if (!found) {
      setEditMessage('That flag changed. Select it again from the refreshed list.')
      return
    }
    const block = found.inTable ? livePreviewBlocks(textView.state).find(block => block.from <= found.from && block.to >= found.to) : null
    const effects = block ? [setOpenLivePreviewBlock.of(block)] : []
    if (action.clear) {
      textView.dispatch(clearFlagSpec(found), { effects, scrollIntoView: true })
      setEditMessage('Cleared the flag; its words are kept. Use Undo in the text to restore it.')
    } else {
      textView.dispatch({ selection: { anchor: found.wordsFrom, head: found.wordsTo }, effects, scrollIntoView: true })
    }
    textView.focus()
  }, [dir, state, readingOpen, startAPlan, view, beside, selectedPart, textLoaded, editor])
  const keys = useMemo(() => parts.map((part) => part.key), [parts])
  /** Move the part at running-order index `from` to `to` (both among the cards: front matter never moves here). */
  const move = useCallback(async (from: number, to: number, sourceKey?: string, explicit = false): Promise<void> => {
    const askedRoom = roomLoad.current
    const current = (): boolean => askedRoom !== null && roomLoad.current === askedRoom && loadedDir.current === dir
    if (!current()) return
    if (sourceKey === undefined && outlinePress.current) return
    if (!runningOrder || !model || busy || from === to) return
    const part = parts[from]
    if (!part || !parts[to] || part.frontMatter || parts[to].frontMatter) return
    if (sourceKey !== undefined && JSON.stringify(part.card) !== sourceKey) {
      setEditMessage(OUTLINE_DRAG_CHANGED_MESSAGE)
      return
    }
    if (sourceKey !== undefined && parts.filter(other => samePlanCard(other.card, part.card)).length > 1) {
      setEditMessage(AMBIGUOUS_DRAG_MESSAGE)
      return
    }
    const action = beginPartFocus(explicit ? 'command' : 'list')
    holdOrder.current = true; heldAnswer.current = null
    const reordered = [...parts]
    reordered.splice(to, 0, reordered.splice(from, 1)[0])
    setModel({ ...model, parts: reordered.map((item, index) => ({ ...item, index })) })
    setBusy(true)
    try {
      const left = await runningOrder.moveInRoom(dir, keys, from, to)
      if (!current()) return
      if (left) {
        confirmRoomOrder(dir, left)
        finishPartFocus(action, { key: part.key, select: true })
        const answer = readHeldAnswer()
        if (answer && 'model' in answer) { ownWritesAtModel.current = ownWrites.current; setModel(answer.model) }
      } else {
        finishPartFocus(action, null)
        setModel(model); reload()
      }
    } catch (error) {
      if (!current()) return
      finishPartFocus(action, null)
      setModel(model); reload(); setEditMessage(error instanceof Error ? error.message : 'The part could not be moved.')
    } finally {
      if (current()) {
        holdOrder.current = false; heldAnswer.current = null
        setBusy(false)
      }
    }
  }, [beginPartFocus, busy, dir, finishPartFocus, keys, model, parts, reload, runningOrder])
  const drag = usePartDrag(canWrite && !busy && view !== 'text' && view !== 'map', (from, to) => { void move(from, to) })
  const renderedRoom = roomLoad.current
  const outlineDragActive = (active: boolean): void => {
    if (loadedDir.current !== dir || roomLoad.current !== renderedRoom) return
    outlinePress.current = active
    if (active) { holdOrder.current = true; heldAnswer.current = null; return }
    holdOrder.current = false
    const answer = readHeldAnswer(); heldAnswer.current = null
    if (answer && 'model' in answer) { ownWritesAtModel.current = ownWrites.current; setModel(answer.model) }
    else if (answer) setError(true)
  }
  const refuseOutlineDrag = (message: string): void => {
    if (loadedDir.current === dir && roomLoad.current === renderedRoom) setEditMessage(message)
  }
  const moveSelected = useCallback((step: 1 | -1, explicit: boolean): void => {
    if (outlinePress.current) return
    if (shown === null) return
    const at = cards.findIndex((part) => part.index === shown)
    const target = cards[at + step]
    if (at < 0 || !target) return
    void move(shown, target.index, undefined, explicit)
  }, [cards, move, shown])
  const addCard = useCallback(async (title: string): Promise<boolean> => {
    if (!runningOrder) return false
    const askedRoom = roomLoad.current
    if (!askedRoom || loadedDir.current !== dir) return false
    const action = beginPartFocus('composer')
    setBusy(true)
    try {
      const left = await runningOrder.addRoomCard(dir, keys, title)
      if (!left || roomLoad.current !== askedRoom) return false
      const added = left.find((part) => part.path === null && part.title === title.trim())
      finishPartFocus(action, { key: added ?? null, select: true, afterRead: acceptedRoomRead.current })
      return true
    } finally {
      if (!action?.target) finishPartFocus(action, null)
      if (roomLoad.current === askedRoom) setBusy(false)
    }
  }, [beginPartFocus, dir, finishPartFocus, keys, runningOrder])
  const openComposer = useCallback((): void => {
    if (!canAdd) return
    partFocus.current = null
    if (view !== 'cards' && view !== 'outline') update({ view: 'cards' })
    setComposing(true)
  }, [canAdd, update, view])
  const closeComposer = useCallback((): void => {
    const action = partFocus.current
    if (!action?.target && action?.origin?.closest('[data-testid="room-new-card-composer"]')) partFocus.current = null
    setComposing(false)
  }, [])

  /**
   * Remove the parts at `indices` from the Folio (spec folio-workspace § 1): at once, no question asked. The cards go
   * from the screen now; main moves written parts' files into the Folio bin and answers with the toast's sentence and
   * its Undo; a refusal shows the cards again with main's sentence. One removal at a time: another Delete pressed before
   * the room has read the first one's result does nothing.
   */
  const removeParts = useCallback((indices: number[]): void => {
    if (!model || !runningOrder || removing.current || hidden.size > 0) return
    const chosen = [...new Set(indices)].map((index) => model.parts[index]).filter((part): part is RoomPart => Boolean(part))
    if (chosen.length === 0) return
    const keys = chosen.map(partKey)
    const gone = new Set(keys)
    const at = cards.findIndex((part) => gone.has(partKey(part)))
    const last = cards.reduce((found, part, index) => (gone.has(partKey(part)) ? index : found), -1)
    const next = cards.slice(last + 1).find((part) => !gone.has(partKey(part))) ?? [...cards.slice(0, Math.max(0, at))].reverse().find((part) => !gone.has(partKey(part))) ?? null
    const seen = model
    const asked = dir
    removing.current = true
    setHidden(new Set(keys))
    setMulti(new Set())
    setToast(null)
    setEditMessage('')
    if (next) {
      update({ selected: next.key })
      requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-part-index="${next.index}"]`)?.focus())
    }
    const queued = authorTail.current.then(async () => {
      let answer: RoomAuthoringResult
      try {
        // A write of the room's own (a synopsis just entered) finished after the model this removal was chosen from:
        // read the room again and find the chosen parts by title and path, so main's stale-card check sees this
        // room's cards. Parts that are gone leave the removal to main's refusal.
        const current = ownWrites.current !== ownWritesAtModel.current ? (await window.writeflex.folioRoom.read(dir)) ?? seen : seen
        const at = new Map(current.parts.map((part) => [partKey(part), part.index]))
        const indices = keys.map((key) => at.get(key) ?? -1)
        const expected = current.parts.map((part) => part.card)
        const written = indices.includes(-1)
          ? { ok: true as const, value: { ok: false as const, message: 'The Folio outline changed. Select the parts again; nothing was removed.' } }
          : await runningOrder.write(dir, () => window.writeflex.folioRoom.author(dir, { op: 'remove', indices, expected }))
        answer = written.ok ? written.value : { ok: false, message: written.message }
        if (answer.ok) ownWrites.current += 1
      } catch (error) {
        answer = { ok: false, message: error instanceof Error ? error.message : 'The Folio could not be saved.' }
      }
      removing.current = false
      if (loadedDir.current !== asked) return
      if (answer.ok) {
        setToast({ message: answer.message, token: answer.token, keys })
        if (answer.token) announceUndoToast(asked, 'room')
      }
      else {
        // Refused: nothing was written. The cards come back, the selection with them.
        setHidden(new Set())
        update({ selected: chosen[0].key })
        setEditMessage(answer.message)
      }
      reload()
    })
    authorTail.current = queued.then(() => undefined, () => undefined)
  }, [model, runningOrder, hidden, cards, dir, update, reload])

  const removeSelected = useCallback((): void => {
    if (!model) return
    const indices = multi.size ? [...multi] : selectedPart ? [selectedPart.index] : []
    if (indices.length) removeParts(indices)
  }, [model, multi, selectedPart, removeParts])

  /**
   * Open a saved Folio version read-only (ticket 07). It reads and shows; it writes nothing and does not touch `state`, `model` or the
   * dirty state of any open document. Only from the Versions tab, where the version is chosen. The working draft's toast, composer
   * and selection are put away so no key or command can reach them while the version is open.
   */
  const openReading = useCallback((row: Pick<FolioVersionRow, 'id' | 'name' | 'ts' | 'author'>): void => {
    if (readingRef.current || !model || stateRef.current?.view !== 'versions') return
    pendingTextAction.current = null
    retireRoomVersionOpen()
    setToast(null); setComposing(false); setMulti(new Set()); setEditMessage(''); setLooseOpen(false); setLooseSelected(null)
    dispatchSidebar('show-binder')
    // Focus leaves anything that could type before the version appears: the reader takes it once it has read the version.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const version: ReadingVersion = { id: row.id, name: row.name, ts: row.ts, author: row.author }
    setReadingVersion(dir, version)
    setReading({ version, tab: 'text' })
  }, [dir, model, retireRoomVersionOpen])
  /**
   * Open a saved version read-only on a given part (a Scratchpad card's "Open in that version", ticket 10). The room's own state (view,
   * selection, scroll) is not touched, so Back to working draft returns to exactly where the writer was. Reads and shows; writes nothing.
   */
  const openVersionAt = useCallback(async (request: OpenVersionRequest): Promise<void> => {
    const load = roomLoad.current
    if (!load || loadedDir.current !== dir) return
    pendingTextAction.current = null
    versionOpen.current = request
    const current = (): boolean =>
      roomLoad.current === load && versionOpen.current === request && pendingOpenVersionFor(dir) === request
    const finish = (): void => {
      versionOpen.current = null
      retireOpenVersionRequest(request)
    }

    const listing = await window.writeflex.folioVersions.list(dir).catch(() => null)
    if (!current()) return
    const row = listing?.versions.find((version) => version.id === request.versionId)
    if (!row) {
      finish()
      onStatusRef.current('That Folio version is not in this Folio any more.')
      return
    }

    dispatchSidebar('show-binder')
    if (!current()) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (!current()) return
    finish()
    setToast(null); setComposing(false); setEditMessage('')
    const version: ReadingVersion = { id: row.id, name: row.name, ts: row.ts, author: row.author }
    setReadingVersion(dir, version)
    setReading({ version, tab: 'text', startAt: request.path })
  }, [dir])
  // A request waiting for this Folio is taken once the room has loaded, and again whenever the app nudges the room.
  const roomReadyForReader = !roomLoading && model !== null
  useEffect(() => {
    if (!roomReadyForReader || loadedDir.current !== dir) return
    const take = (): void => {
      if (!roomLoad.current || loadedDir.current !== dir) return
      const request = takeWaitingOpenVersion(dir)
      if (request) void openVersionAt(request)
    }
    window.addEventListener(OPEN_VERSION_NUDGE_EVENT, take)
    take()
    return () => window.removeEventListener(OPEN_VERSION_NUDGE_EVENT, take)
  }, [dir, roomReadyForReader, openVersionAt])
  const backToWorkingDraft = useCallback((): void => {
    retireRoomVersionOpen()
    if (!readingRef.current) return
    setReadingVersion(dir, null)
    setReading(null)
  }, [dir, retireRoomVersionOpen])
  // Compare with working (the reader's banner, ticket 08): leave the version for the Versions tab with a comparison of it against the working draft open.
  const compareFromReading = useCallback((): void => {
    const held = readingRef.current
    if (!held) return
    retireRoomVersionOpen()
    versionsMemory.current = { ...versionsMemory.current, chosen: held.version.id, compare: { from: held.version.id, to: COMPARE_WORKING, openedFrom: held.version.id } }
    setReadingVersion(dir, null)
    setReading(null)
  }, [dir, retireRoomVersionOpen])
  // Compare and the read-only version can take Esc even when focus is outside the room.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (closeVersionCompare.current) {
        if (!versionSheetRef.current && folioRoomEscapeGoesBack(event, true) && roomEscapeRef.current()) event.preventDefault()
        return
      }
      if (!readingOpen) return
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || focusTypes()) return
      if (document.querySelector(ROOM_DIALOG)) return
      event.preventDefault()
      backToWorkingDraft()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [readingOpen, backToWorkingDraft])
  useEffect(() => {
    const onCommand = (event: Event): void => {
      const command = (event as CustomEvent<FolioVersionCommand>).detail
      if (command === 'back-to-working-draft') backToWorkingDraft()
    }
    window.addEventListener(FOLIO_VERSION_COMMAND_EVENT, onCommand)
    return () => window.removeEventListener(FOLIO_VERSION_COMMAND_EVENT, onCommand)
  }, [backToWorkingDraft])
  // The sidebar's Details column belongs to the working Folio: with a version open the Binder stays, whatever asked for the inspector.
  const sidebarMode = useSidebarState(dir).mode
  useEffect(() => { if (readingOpen && sidebarMode === 'inspector') dispatchSidebar('show-binder') }, [readingOpen, sidebarMode])

  /** A Folio command the workspace runs (the palette, a chord, or a key on the room). */
  const runOwn = (command: PlanCommandName, explicit = false): void => {
    // A version sheet is up (export, mark as sent, ticket 11): whatever reached the room is not for the working Folio.
    if (versionSheetRef.current) return
    // A saved version is open read-only: no command may add, move, remove, retitle, adopt or change anything in the working Folio.
    if (readingRef.current) { onStatusRef.current(READ_ONLY_REFUSAL); return }
    // The file-versions panel in the Inspector has keys of its own (arrows through the versions, Return in its fields): whatever reaches the room while
    // focus is inside it is not a command on a part, so no chord pressed there moves, adds or bins one (Folio versions ticket 19).
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-own-keys="file-versions"]')) return
    // The Versions tab is read only: a key or command that arrives while a version is in view must never move, bin or retitle the working part
    // (the timeline's rows, the contents pane, a menu or palette command). Only the Binder, with focus in it, still edits the parts it lists.
    if (view === 'versions' && VERSIONS_BLOCKED_COMMANDS.has(command) && !pressedInSidebar(document.activeElement instanceof HTMLElement ? document.activeElement : null)) { setEditMessage('Open Outline or Cards to change the parts. Versions only shows saved text.'); return }
    if (view === 'map' && (command === 'move-up' || command === 'move-down' || command === 'remove')) { setEditMessage('Use Cards or Outline to change the running order, or Use this order for the map path.'); return }
    if (command === 'add') openComposer()
    else if (command === 'remove') removeSelected()
    else if (command === 'move-up' || command === 'move-down') { if (view !== 'text') moveSelected(command === 'move-up' ? -1 : 1, explicit) }
    else if (command === 'not-in-outline-toggle') { dispatchSidebar('show-binder'); setLooseOpen(open => !open) }
    else if (command === 'open-part') { if (looseSelected) onOpenPiece(looseSelected); else if (selectedPart?.written) openPart(selectedPart); else if (selectedPart) tools.runCommand(command, selectedPart.key, null) }
    else {
      if (command.startsWith('titles-')) setView('outline')
      else if (command === 'add-all' || command === 'sort') update({ view: 'outline' })
      tools.runCommand(command, selectedPart?.key ?? null, looseSelected)
    }
  }
  runOwnRef.current = runOwn
  const titleActions = useTitleConflictContext()

  /** The toast's Undo and ⌘Z: the last removal, exactly, or main's refusal (nothing written). */
  const undoRemoval = useCallback((): void => {
    const held = toast
    if (!held?.token) return
    setToast(null)
    setHidden(new Set())
    void author({ op: 'undo', token: held.token })
  }, [toast, author])
  // The binder's Restore toast is newer: this one closes (one Undo toast at a time).
  useEffect(() => onOtherUndoToast(dir, 'room', () => setToast(null)), [dir])
  useEffect(() => {
    if (!toast?.token) return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (readingRef.current || versionSheetRef.current) return
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z' || focusTypes()) return
      event.preventDefault()
      undoRemoval()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toast, undoRemoval])

  // ⌥↑ / ⌥↓ (plan.moveUp / plan.moveDown) and N (plan.addPart) reach the room as Folio commands; it runs them itself.
  useEffect(() => {
    const onCommand = (event: Event): void => {
      // A version sheet (export, mark as sent) is up: nothing it receives is a command on the working Folio (ticket 11).
      if (versionSheetRef.current) return
      const command = (event as CustomEvent<PlanCommandName>).detail
      // From the palette or the app's chord table; never while typing in the text the room shows (Text, or Split). The
      // palette hands focus back to the editor before it runs a command, so focus in an editor the room is not showing
      // (the file open behind the room) does not stop it (review T-2).
      const textShown = !startAPlan && (view === 'text' || beside)
      const shortcut = planCommandIsShortcut(event)
      if (!ROOM_OWN_COMMANDS.has(command) || (shortcut && textShown && !command.startsWith('title') && document.activeElement?.closest('.cm-editor'))) return
      runOwnRef.current(command, !shortcut)
    }
    window.addEventListener(PLAN_COMMAND_EVENT, onCommand)
    return () => window.removeEventListener(PLAN_COMMAND_EVENT, onCommand)
  }, [view, beside, startAPlan])

  useLayoutEffect(() => {
    const intent = viewEntry.current
    const room = roomRef.current
    if (!intent || !room || roomLoading || loadedDir.current !== dir) return
    const active = document.activeElement
    if (readingOpen || versionSheet || boardOn || document.querySelector(ROOM_DIALOG)
      || (active !== intent.origin && active !== document.body && active !== document.documentElement)) {
      viewEntry.current = null
      return
    }

    const filesControl = intent.filesControl
    if (filesControl) {
      if (view !== 'files' || !filesControl.current()) {
        viewEntry.current = null
        return
      }
      const control = findCollectionControl(room.querySelector('[data-testid="room-files"]'), filesControl.control)
      if (!control) return
      viewEntry.current = null
      focusCollectionControl(control)
      return
    }

    let destination: HTMLElement | undefined
    if (view === 'outline' || view === 'cards') {
      const list = gridRef.current
      destination = list?.querySelector<HTMLElement>(`[role="option"][data-part-index="${shown}"]`)
        ?? list?.querySelector<HTMLElement>('[role="option"]') ?? undefined
    } else if (view === 'text' && textPaneKind(selectedPart) === 'editor') {
      const handle = editor?.current
      const path = selectedPart?.key.path
      const editorView = handle?.view()
      if (textLoaded !== path || handle?.path() !== path || !editorView?.dom.closest('.editor-wrap[data-room-text]')) return
      viewEntry.current = null
      editorView.focus()
      return
    } else {
      if (model?.enrichment === 'pending' && (view === 'map' || view === 'evidence')) return
      const surface = room.querySelector<HTMLElement>(`[data-testid="room-${view}"]`)
        ?? room.querySelector<HTMLElement>('.fr-body > .fr-empty')
      destination = firstViewControl(surface)
    }
    viewEntry.current = null
    ;(destination ?? room).focus()
  })

  useLayoutEffect(() => {
    const action = partFocus.current
    if (!action) return
    if (action.room !== roomLoad.current || loadedDir.current !== dir || action.view !== view
      || model === null || readingOpen || versionSheet || boardOn) {
      partFocus.current = null
      return
    }
    const target = action.target
    if (!target) return

    const index = resolveSelection(parts, target.key)
    // A duplicate Plan key cannot name a focus destination, even if only one duplicate is drawn.
    const part = index !== null && resolveSelection(parts.slice(index + 1), target.key) === null ? parts[index] : null
    const ready = part && (target.status === undefined || part.status.toLowerCase() === target.status.toLowerCase())
    // A write can resolve before the refresh, or the watcher can publish its result first.
    if (!ready && target.key && target.afterRead === acceptedRoomRead.current) return

    const list = gridRef.current
    const active = document.activeElement
    partFocus.current = null
    // A lane remount or the disabled composer can leave focus at the body during the commit.
    if (active !== action.origin && active !== document.body && active !== document.documentElement) return
    if (ready && target.select) update({ selected: part.key })
    if (!action.restore || !list?.getClientRects().length) return
    const row = ready ? list.querySelector<HTMLElement>(`[role="option"][data-part-index="${part.index}"]`) : null
    const destination = row?.getClientRects().length ? row : list
    if (active !== destination) destination.focus()
  })

  // The export-order banner: read with the room and again after every read of it (a read writes nothing, I-4).
  const hasWritten = parts.some((part) => part.written)
  const order = useExportOrderCheck(model ? dir : null, model, (check) => roomOrderLine(check, hasWritten))

  /**
   * N, ⌥↑ and ⌥↓ on the room, read as the Folio page reads them (its own keydown, `planCommandForEvent`): while the
   * Collection overlay is up the app's chord table passes only the room's view chords, so these reach the room here.
   * A key the app's table already ran (default prevented) is not run twice; the field and the editor keep their keys.
   */
  const onRoomKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // A saved version is open read-only: no key in it (the reader, the Binder's list, the banner) may reach a part-editing command of the
    // working Folio. (Esc, which goes back to the working draft, is the window listener below, so it works wherever focus is.)
    if (readingRef.current || versionSheetRef.current) return
    // Esc leaves Split from the text beside the cards too (the editor's own Esc, which prevents default, is left alone).
    if (event.key === 'Escape' && beside && !event.defaultPrevented && event.target instanceof HTMLElement && event.target.closest('.cm-editor')) {
      event.preventDefault(); update({ split: false }); return
    }
    if (event.defaultPrevented || focusTypes()) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if ((view === 'outline' || view === 'cards')
      && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z'
      && target?.matches('[role="option"][data-part-index]') && gridRef.current?.contains(target)
      && !document.querySelector(ROOM_DIALOG)) {
      const moveSequence = runningOrder?.roomMoveUndoSequence ?? 0
      const undo = titleActions && titleActions.undoSequence > moveSequence
        ? titleActions.undo
        : moveSequence > 0 ? runningOrder?.undo : undefined
      if (undo) {
        event.preventDefault()
        void undo()
        return
      }
    }
    // The Board shown in Cards has its own keys; the room's act on its own lists and chords.
    if (target?.closest('.fr-boardhost')) return
    // Files and Versions buttons use native Enter activation, including their retry controls.
    if (target?.closest('.fr-files button, .fr-versions button') && event.key === 'Enter'
      && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return
    // Selection keys leave a key pressed on a sidebar control (the binder's and the inspector's portals bubble through here) alone.
    const mine = !roomKeysIgnored(target)
    // ⌘↵ (Open Folio, at its first part) and ⇧⌘↵ (Open at…) belong to the Open Folio button; ⇧↵ opens the selected part's text.
    if (mine && event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); if (selectedPart) openPart(selectedPart); return }
    if (mine && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a' && (view === 'cards' || view === 'outline')) {
      event.preventDefault(); partFocus.current = null; multiBasis.current = selectionBasis; setMulti(new Set(cards.map(part => part.index))); return
    }
    // Compare takes Esc through the window listener, which yields to open menus and sheets.
    if (mine && !closeVersionCompare.current && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && roomEscapeRef.current()) { event.preventDefault(); return }
    // Delete or Backspace on the chosen part(s) in Cards or Outline: removed at once, with Undo (drawing 4A). ⌘⌫ is the
    // Folio command below (plan.removePart).
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey && (view === 'cards' || view === 'outline') && !startAPlan) {
      // Only with focus on the cards or Outline list: a button in the binder or inspector is not the part list.
      if (removeKeyApplies(target)) { event.preventDefault(); removeSelected() }
      return
    }
    const command = planCommandForEvent(event, shortcutOverrides)
    if (command === null || !ROOM_OWN_COMMANDS.has(command)) return
    event.preventDefault()
    runOwn(command)
  }
  const sidebar = useSidebarState(dir)
  useMenuCommandChecks({ 'folio.room.inspector': sidebar.mode === 'inspector', 'folio.room.split': state?.split === true, 'plan.toggleNotInOutline': looseOpen })
  const textSlot = useSidebarSlot(dir, 'text')
  const inspectorSlot = useSidebarSlot(dir, 'inspector')
  // The inspector stays mounted once it has been shown: closing it hides it, so a field's unsaved draft is never discarded.
  if (sidebar.mode === 'inspector' && !inspectorMounted) setInspectorMounted(true)
  const tools = useFolioPlanTools({ dir, active: view === 'outline' || sidebar.mode === 'inspector' || looseOpen, model, ...(runningOrder ? { runningOrder } : {}), onStatus, onOpenPiece, focusOutline: () => setView('outline'), onSelectPart: index => { const part = parts[index]; if (part) selectPart(part) }, onLeave: () => {
    update({ view: 'outline' }); dispatchSidebar('select-part')
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus())
  } })
  useEffect(() => { if (state) onViewChange?.(state.view) }, [state?.view, onViewChange])
  const openParts = useMemo(() => workspaceOpenParts(parts), [parts])
  // The room's Esc order is Compare, Split, selection, then Back to the part.
  const roomEscapeRef = useRef<() => boolean>(() => false)
  roomEscapeRef.current = () => {
    if (closeVersionCompare.current) { closeVersionCompare.current(); return true }
    // Split closed by Esc from outside the cards: the focus goes to the shown card, as from the cards themselves, so the
    // next Esc is the room's (not the app editor's, which the closed text pane leaves behind).
    if (beside) { update({ split: false }); requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus()); return true }
    if (multi.size) { setMulti(new Set()); return true }
    return false
  }
  const roomEscape = useCallback(() => roomEscapeRef.current(), [])
  const frontMatter = useMemo(() => [
    ...parts.filter((part) => part.frontMatter).map((part) => ({ path: part.key.path, title: part.title })),
    ...(model?.frontMatterFiles ?? []).map((file) => ({ path: file.path, title: file.title })),
  ], [parts, model])

  if (model === undefined || state === null) return <div className="fr-room" aria-busy={error ? undefined : true} data-testid="folio-room">{error && <div className="fr-empty"><b>This Folio could not be read.</b>Close and reopen the folder, then try again.</div>}</div>
  if (model === null) return <div className="fr-room" data-testid="folio-room"><div className="fr-empty"><b>This folder is not a Folio.</b>The room opens on a Folio.</div></div>

  return (
    <div ref={roomRef} className="fr-room" tabIndex={-1} data-testid="folio-room" data-view={view} onKeyDown={onRoomKeyDown}>
      {versionSheet && <FolioVersionSheetHost dir={dir} sheet={versionSheet} onClose={() => setVersionSheet(null)} />}
      <div className="fr-mid">
        <div className="fr-head fr-bar" data-testid="folio-bar">
          <div className="fr-viewrow">
            {openParts.length > 0 && !reading && <span className="fr-open" data-testid="room-open-folio"><FolioOpenButton returnPath={selectedPart?.key.path ?? null} parts={openParts} onOpen={onOpenFolio ?? onOpenPiece} roomEscape={roomEscape} /></span>}
            <div className="fr-crumb" title={model.title}><Library className="icon" aria-hidden="true" /><b>{model.name}</b><span className="fr-kind sr-only">Folio</span><h1 className="sr-only">{model.title}</h1><span className="fr-info sr-only" data-testid="room-meta">{metaLine(model.meta)}{[...flags.values()].flat().length ? ` · ${[...flags.values()].flat().length} flags` : ''}{model.enrichment ? (model.enrichment === 'pending' ? ' · sources loading…' : ' · sources could not be loaded') : model.evidence && (model.evidence.state === 'unreadable' ? ' · evidence file cannot be read' : ` · ${model.parts.filter(part => !part.frontMatter && noEvidence(model, part)).length} with no evidence`)}</span></div>
            {reading ? (
              <div className="seg-view fr-views" role="tablist" aria-label={`Views of ${reading.version.name}, read-only`} data-testid="reading-tabs">
                {ROOM_VIEWS.map((name) => {
                  const Icon = VIEW_ICONS[name]
                  const here = (READER_TABS as readonly string[]).includes(name)
                  const chord = viewChord(name) ?? WORKSPACE_TAB_CHORDS[name]
                  return (
                    <button key={name} type="button" role="tab" aria-selected={here && reading.tab === name} aria-pressed={here && reading.tab === name} disabled={!here} title={here ? `${ROOM_VIEW_LABELS[name]}${chord ? ` (${chord})` : ''}` : 'A saved version has only Table, Text and Cards. Go back to the working draft for this tab.'} data-view={name}
                      onClick={() => here && setReading({ ...reading, tab: name as ReaderTab })}>
                      <Icon aria-hidden="true" /><span className="fr-vl">{ROOM_VIEW_LABELS[name]}</span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="seg-view fr-views" role="tablist" aria-label="Views of this Folio">
                {ROOM_VIEWS.map((name) => {
                  const Icon = VIEW_ICONS[name]
                  const available = ROOM_AVAILABLE_VIEWS.includes(name)
                  const chord = available ? viewChord(name) ?? WORKSPACE_TAB_CHORDS[name] : undefined
                  return (
                    <button key={name} type="button" role="tab" aria-selected={view === name && !statusBoardOn} aria-pressed={view === name && !statusBoardOn} disabled={!available} title={available ? `${ROOM_VIEW_LABELS[name]}${chord ? ` (${chord})` : ''}` : 'Arrives in a later release'} data-view={name} onClick={() => { setBoardShown(false); setView(name) }}>
                      <Icon aria-hidden="true" /><span className="fr-vl">{ROOM_VIEW_LABELS[name]}</span>
                    </button>
                  )
                })}
                <button type="button" role="tab" data-view="board" aria-selected={statusBoardOn} aria-pressed={statusBoardOn} onClick={() => { setBoardShown(false); update({ view: 'cards', split: false, cardsByStatus: true }) }}><Columns3 aria-hidden="true" /><span className="fr-vl">Board</span></button>
              </div>
            )}
          </div>
          {!reading && headerActions}
          {!reading && <div className="fr-view-controls">
            {view === 'cards' && !beside && board && <button type="button" className={`fr-tb${boardOn ? ' on' : ''}`} aria-pressed={boardOn} data-testid="cards-board-toggle" title="Sources, offcuts and column order" onClick={() => { retireRoomVersionOpen(); onNavigate?.(); setBoardShown(!boardShown) }}><Columns3 aria-hidden="true" />Sources and offcuts</button>}
            <button type="button" className="fr-tb" data-testid="folio-details-toggle" aria-pressed={sidebar.mode === 'inspector'} title="Details for the selected part" onClick={() => dispatchSidebar('toggle-inspector')}><PanelRight aria-hidden="true" /><span className="fr-vl">Details</span></button>
            {view === 'cards' && !beside && !boardOn && <button type="button" className={`fr-tb${byStatus ? ' on' : ''}`} aria-pressed={byStatus} data-testid="group-by-status" title="Group the cards in the Board’s status lanes" onClick={() => update({ cardsByStatus: !byStatus })}>Group by status</button>}
            <button type="button" className={`fr-tb${beside ? ' on' : ''}`} aria-pressed={beside} title={`Text beside the cards${viewChord('split') ? ` (${viewChord('split')})` : ''}`} data-split onClick={toggleSplit}><Columns2 aria-hidden="true" /><span className="fr-vl">Split</span></button>
            <span className="fr-tools" data-testid="folio-bar-tools" ref={setToolsHost} />
          </div>}
        </div>
        <div className={`fr-body${reading || view === 'text' || view === 'versions' || beside ? ' fixed' : ''}`}>
          {reading ? (
            <ReadingSession key={`${reading.version.id}:${reading.startAt ?? ''}`} dir={dir} version={reading.version} tab={reading.tab} startAt={reading.startAt ?? null} onTab={(tab) => setReading((held) => (held ? { ...held, tab } : held))} working={selectedPart ? { path: selectedPart.key.path, title: selectedPart.title } : null} binderSlot={textSlot} onBack={backToWorkingDraft} onCompare={compareFromReading} onExport={() => openVersionSheet('export', reading.version)} />
          ) : (<>
          {!model.startAPlan && view !== 'text' && view !== 'versions' && !beside && <RoomOrderBanner state={order} />}
          <RoomLeftOut entries={model.leftOut ?? []} />
          {editMessage && <div className="fr-edit-message" role="status" data-testid="room-edit-message">{editMessage} {undoToken && <button type="button" disabled={busy} onClick={() => void author({ op: 'undo', token: undoToken })}>Undo</button>}</div>}
          {multi.size > 0 && <div className="fr-selection-bar"><b>{multi.size} parts selected</b><button type="button" disabled={busy} onClick={removeSelected}>Remove from Folio</button><button type="button" onClick={() => setMulti(new Set())}>Clear</button></div>}
          {model.startAPlan ? (
            <div className="fr-empty" data-testid="room-start-plan"><b>Start a plan</b>This Folio’s Index Note has no running order yet. Add a “## Running order” list of parts to it and they appear here as cards.
              {canAdd && composing && <NewCard open parts={keys} folio={model.newCardFolio} busy={busy} onOpen={openComposer} onClose={closeComposer} onAdd={addCard} />}</div>
          ) : (view === 'map' || view === 'evidence') && model.enrichment ? (
            <div className="fr-empty" role="status">{model.enrichment === 'pending' ? 'Loading sources…' : 'Sources could not be loaded.'}</div>
          ) : view === 'map' ? (
            <FolioRoomMap model={model} state={state} update={update} flags={flags} author={author} onOpen={openPath} onSelect={selectPart} runningOrder={runningOrder} />
          ) : view === 'flags' ? (
            <FolioRoomFlags model={model} flags={flags} filter={state.flagsFilter ?? 'all'} onFilter={flagsFilter => update({ flagsFilter })} onJump={jumpToFlag} onClear={clearFlag} busy={busy} />
          ) : view === 'evidence' ? (
            <FolioEvidenceView model={model} author={author} busy={busy} gaps={state.evidenceGaps??false} onGaps={evidenceGaps=>update({evidenceGaps})} onSelect={selectPart} onEvidenceDrop={evidenceDrop} onEvidenceOver={evidenceOver} />
          ) : view === 'versions' ? (
            <div className="fr-versions" data-testid="room-versions-host">{loadedDir.current === dir && <FolioRoomVersions key={dir} dir={dir} memory={versionsMemory} entry={versionsEntry} closeVersionCompare={closeVersionCompare} actions={{ 'open-read-only': openReading, export: (row) => openVersionSheet('export', row), 'mark-sent': (row) => openVersionSheet('mark-sent', row) }} {...(onSaveFolioVersion ? { onSaveVersion: onSaveFolioVersion } : {})} {...(partIsUnsaved ? { take: { isUnsaved: partIsUnsaved, openPart: onOpenFolio ?? onOpenPiece, ...(resolveSuggestion ? { resolveSuggestion } : {}) } } : {})} />}</div>
          ) : view === 'files' ? (
            <div className="fr-files" data-testid="room-files">{files?.() ?? <div className="fr-empty"><b>Files</b>The Folio’s folder is listed here.</div>}</div>
          ) : view === 'text' ? (
            <FolioRoomText part={selectedPart} prev={before} next={after} onSelect={selectPart} onShowText={onShowText} textLoaded={textLoaded} />
          ) : (
            <>
              {frontMatter.length > 0 && !beside && (
                <div className="fr-front" data-testid="room-front-matter"><span className="lbl">Front matter</span>
                  {frontMatter.map((file) => <button key={file.path ?? file.title} type="button" onClick={event => {
                    const part = parts.find(part => part.frontMatter && (part.key.path === file.path || (!file.path && part.title === file.title)))
                    if (part) selectPart(part, event); else if (file.path) onOpenPiece(file.path)
                  }} onDoubleClick={() => file.path && onOpenPiece(file.path)}>{file.title}</button>)}
                </div>
              )}
              {view === 'outline' && toolsHost && createPortal(<span className="fr-otools-inline" data-testid="outline-tools">{tools.toolbar}</span>, toolsHost)}
              {view === 'outline' ? (
                <FolioRoomOutline toolsHost={toolsHost} onMove={move} onDragActive={outlineDragActive} onDragRefuse={refuseOutlineDrag} titleWidth={state.outlineTitleWidth} onTitleWidth={width => { update({ outlineTitleWidth: width ?? undefined }); if (width === null) void window.writeflex.folioRoom.setState(dir, { outlineTitleWidth: null } as unknown as Partial<RoomState>) }} expanded={state.outlineExpanded} onExpanded={outlineExpanded => update({ outlineExpanded })} onHeading={target => { const part = parts.find(part => part.key.path === target.path); if (part) { openPart(part); navigateHeading(target) } }} parts={cards} shown={shown} listRef={gridRef} onSelect={selectPart} onKeyDown={onKeyDown} drag={drag} model={model} author={author} busy={busy} multi={multi} flags={flags}
                  newCard={canWrite ? <NewCard row open={composing} parts={keys} folio={model.newCardFolio} busy={busy} onOpen={openComposer} onClose={closeComposer} onAdd={addCard} /> : null} />
              ) : boardOn ? (
                <div className="fr-boardhost" data-testid="cards-board">{board!({ dir, name: model.name, onLeave: () => { retireRoomVersionOpen(); onNavigate?.(); setBoardShown(false) }, onOutline: () => { setBoardShown(false); update({ view: 'outline' }) } })}</div>
              ) : (
                <div className={beside ? 'fr-split' : 'fr-plain'}>
                  <div className={beside ? 'fr-cards fr-scol' : byStatus ? 'fr-cards fr-bystatus' : 'fr-cards'} role="listbox" aria-label="Parts, in running order" aria-multiselectable="true" tabIndex={-1} ref={gridRef} onKeyDown={onKeyDown}>
                    {(lanes ?? [{ status: '', parts: cards }]).map((lane) => {
                      const drawn = lane.parts.map((part) => (
                        <Card key={roomPartRenderKey(part, parts)} part={part} selected={multi.size ? multi.has(part.index) : shown === part.index} focusable={shown === part.index} compact={beside} drag={byStatus && !beside ? { ...drag, props: index => ({ ...drag.props(index), onDragStart: event => { statusDragSource.current = parts[index] ?? null; drag.props(index).onDragStart(event) }, onDragEnd: () => { statusDragSource.current = null; drag.props(index).onDragEnd() }, onDragOver: () => undefined, onDrop: () => undefined }) } : drag} onEvidenceDrop={event => evidenceDrop(event, part)} onEvidenceOver={evidenceOver}
                          onSelect={(event) => selectPart(part, event)} onOpen={() => openPart(part)} />
                      ))
                      return lanes
                        ? <section key={lane.status} className="fr-lane" data-lane={lane.status.toLowerCase()}
                          onDragOver={event => { if (drag.dragged !== null && event.dataTransfer.types.includes('application/x-writeflex-room-part')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
                          onDrop={event => {
                            if (drag.dragged === null || !event.dataTransfer.types.includes('application/x-writeflex-room-part')) return
                            event.preventDefault(); event.stopPropagation()
                            const part = statusDragSource.current
                            statusDragSource.current = null
                            drag.props(drag.dragged).onDragEnd()
                            if (part && part.status.toLowerCase() !== lane.status.toLowerCase()) void author({ op: 'status', index: part.index, expected: part.card, status: lane.status })
                          }}><h3>{lane.status}<small>{lane.parts.length}</small></h3><div className="fr-lane-cards">{drawn}</div></section>
                        : drawn
                    })}
                    {!beside && canWrite && <NewCard open={composing} parts={keys} folio={model.newCardFolio} busy={busy} onOpen={openComposer} onClose={closeComposer} onAdd={addCard} />}
                  </div>
                  {beside && <FolioRoomText part={selectedPart} prev={before} next={after} onSelect={selectPart} onShowText={onShowText} textLoaded={textLoaded} />}
                </div>
              )}
            </>
          )}
          </>)}
        </div>
      </div>
      {toast && (
        <div className="fr-toast" role="status" data-testid="room-toast" ref={element => {
          // The editor sits above the collection overlay; the toast needs the top layer so Undo stays clickable in Split.
          if (element && !element.matches(':popover-open')) { element.setAttribute('popover', 'manual'); element.showPopover() }
        }}>
          <span>{toast.message}</span>
          {toast.token && <button type="button" className="fr-toast-undo" aria-label="Undo" title="Undo (⌘Z)" onClick={undoRemoval}>Undo <kbd aria-hidden="true">⌘Z</kbd></button>}
          <button type="button" className="fr-toast-close" aria-label="Dismiss" onClick={() => setToast(null)}>×</button>
        </div>
      )}
      {textSlot && !reading && createPortal(
        <FolioBinderText showParts={false} model={model} shown={shown} titleRow={sidebar.titleRow} hidden={hidden} canAdopt={runningOrder !== undefined}
          onTitle={() => dispatchSidebar('select-title-row')} onPart={(part) => { setLooseSelected(null); selectPart(part) }} onOpenPart={openPart} onAdopt={tools.adopt} unlistedPlan={tools.unlisted} onHeadingMode={tools.chooseHeading} onOpenFile={onOpenPiece} loose={looseOpen} onLoose={setLooseOpen} onLooseSelect={setLooseSelected} />, textSlot)}
      {inspectorSlot && !reading && (inspectorMounted || sidebar.mode === 'inspector') && createPortal(
        sidebar.titleRow
          ? <aside className="fr-insp" aria-label="Inspector" data-subject="folio"><div className="fr-ih"><span className="lbl">Folio</span></div><div className="fr-iscroll">{tools.folioInspector}</div></aside>
          : <FolioRoomInspector onRemove={(part) => removeParts([part.index])} part={selectedPart} model={model} author={author} busy={busy || !runningOrder} flags={selectedPart ? flags.get(selectedPart.index) ?? [] : []} onFlag={flag => selectedPart && jumpToFlag(selectedPart, flag)} onOpenEvidence={onOpenPiece} onInsertEvidence={insertEvidence} onEvidenceDrop={evidenceDrop} onEvidenceOver={evidenceOver} extras={selectedPart ? tools.partExtras(selectedPart.index) : null} />, inspectorSlot)}
      {tools.overlays}
    </div>
  )
}
