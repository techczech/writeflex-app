import { flushSync } from 'react-dom'
import { bindReaderEvents } from '../reading-room-events'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react'
import {
  createViewStatePersistence,
  type ReaderAnnotation,
  type ReaderHostChord,
  type ReaderLiveness,
  type ReaderSelectionAnnotation,
  type ViewStatePersistence,
} from '@readflex/reader-embed'
import type {
  HighlightRow,
  ReadingBookmarkRow,
  ReadingRoomDocument,
  ReadingRoomState,
  ReadingRoomWriteResult,
  RecentDocumentRow,
  RefusedHighlight,
  ShelfRow,
} from '../../../preload'
import { ReadingRoomShelf } from './ReadingRoomShelf'
import { ReadingRoomHighlights } from './ReadingRoomHighlights'
import { ReadingRoomRefused } from './ReadingRoomRefused'
import { ReadingRoomNotice } from './ReadingRoomNotice'
import { ReadingRoomRail, type ReadingRoomRailView } from './ReadingRoomRail'
import { ReadingRoomClient } from '../reading-room-client'
import { ReaderDisposals } from '../reading-room-disposals'
import {
  beginReadingRoomResize,
  ceilingForReadingRoom,
  clampReadingRoomWidth,
  MIN_ROOM_WIDTH,
  readingRoomWidthForKey,
  type ReadingRoomResizeSession,
  type ReadingRoomSide,
} from '../reading-room-resize'
import {
  completeAreaCapture,
  initialReadingRoomMarkState,
  leaveReadingRoomMarkMode,
  markStatus,
  readingRoomTool,
  selectAreaMode,
  selectHighlightColour,
  selectHighlightMode,
  type ReadingHighlightColour,
  type ReadingRoomMarkState,
} from '../reading-room-marks'
import { restoreReadingBookmark } from '../reading-room-bookmarks'
import { createHeldMarks } from '../reading-room-held-marks'

import type { ReadingRoomProps, ReaderSelection, RoomView, FrameSlot, PendingLoad } from './ReadingRoom.types'
export type { ReadingRoomProps, ReaderSelection } from './ReadingRoom.types'

function readingRoomError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ReadingRoom({
  citeRequest,
  draftPath,
  highlightsRequest,
  markRequest,
  onCite,
  onClose,
  onCommandState,
  registerLifetime,
  onOutboxChanged,
  onReaderSelection,
  onError,
  onHostChord,
  onSyncHighlights,
  onSyncHighlightsAutomatically,
  onWriteResult,
  outboxRefusal,
  outboxRefusalCode,
  outboxWaiting,
  shelfRequest,
  shelfShortcut,
  side,
}: ReadingRoomProps): JSX.Element {
  const frameRefs = useRef<Array<HTMLIFrameElement | null>>([null, null])
  const embeds = useRef<Array<ReadingRoomClient | null>>([null, null])
  const disposals = useRef(new ReaderDisposals())
  const persistence = useRef<Array<ViewStatePersistence | null>>([null, null])
  const pending = useRef<PendingLoad | null>(null)
  const readerStarts = useRef<[Promise<void> | null, Promise<void> | null]>([null, null])
  const activeIndexRef = useRef(-1)
  const mounted = useRef(true)
  const closingRoom = useRef(false)
  const paperOpen = useRef<{ draftPath: string | null } | null>(null)
  const frameToken = useRef(0)
  const [frames, setFrames] = useState<[FrameSlot, FrameSlot]>([null, null])
  const [activeIndex, setActiveIndex] = useState(-1)
  const [document, setDocument] = useState<ReadingRoomDocument | null>(null)
  const [evidenceBase, setEvidenceBase] = useState('')
  const [roomWidth, setRoomWidth] = useState(448)
  const roomWidthRef = useRef(448)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)
  const activeResizeRef = useRef<ReadingRoomResizeSession | null>(null)
  const updateRoomWidth = useCallback((width: number): void => {
    roomWidthRef.current = width
    setRoomWidth(width)
  }, [])
  /** The width the Room and the draft share, read off the live layout. Null when the draft is not on
   *  screen to be measured, which sends the clamp to the window instead. */
  const measureSpan = useCallback((): number | null => {
    const dock = dockRef.current
    const room = dock?.querySelector('.reading-room')
    const editor = dock?.parentElement?.querySelector('.editor-wrap')
    if (!room || !editor) return null
    const span = room.getBoundingClientRect().width + editor.getBoundingClientRect().width
    return span > 0 ? span : null
  }, [])
  /** The widest the Room may be right now — measured from the live window, announced on the splitter. */
  const [ceiling, setCeiling] = useState(() => ceilingForReadingRoom(null))
  const [liveness, setLiveness] = useState<ReaderLiveness | null>(null)
  // The Shelf is the entry state, so the Room opens on it and only leaves once a document is live.
  const [roomView, setRoomView] = useState<RoomView>('shelf')
  const [markState, setMarkState] = useState<ReadingRoomMarkState>(initialReadingRoomMarkState)
  const markStateRef = useRef(markState)
  const [colourPopoverOpen, setColourPopoverOpen] = useState(false)
  const bookmarkNavigation = useRef(0)
  const [bookmarkIndexOpen, setBookmarkIndexOpen] = useState(false)
  const [bookmarks, setBookmarks] = useState<ReadingBookmarkRow[]>([])
  const [shelfFocus, setShelfFocus] = useState(0)
  const [citing, setCiting] = useState(false)
  const [highlightsFocus, setHighlightsFocus] = useState(0)
  // The displayed reader can outlive its main-process selection. Reuse it only while its
  // lease may still own that selection, including the ordinary same-paper draft handoff.
  const authorisedDocument = useRef<ReadingRoomDocument | null>(null)
  useEffect(() => {
    markStateRef.current = markState
  }, [markState])

  /**
   * Hand Zotero whatever is still owed to it (ADR-0036, decision 2). Before this, a write refused
   * because Zotero was open waited for the NEXT highlight to trigger a drain — so a mark could sit
   * indefinitely and then arrive at an arbitrary moment. Called on opening the Room and on opening a
   * document: both are cheap, and both are moments the reader is already waiting.
   */
  // Opening the Room is the first of the two moments.
  useEffect(onSyncHighlightsAutomatically, [onSyncHighlightsAutomatically])

  const discardReader = useCallback(async (index: number, embed: ReadingRoomClient): Promise<void> => {
    await disposals.current.dispose(embed)
    if (embeds.current[index] === embed) {
      embeds.current[index] = null
      persistence.current[index] = null
    }
  }, [])

  const retirePaperOpen = useCallback((): void => {
    bookmarkNavigation.current += 1
    const load = pending.current
    if (paperOpen.current || load) authorisedDocument.current = null
    paperOpen.current = null
    pending.current = null
    if (!load) return
    const embed = embeds.current[load.index]
    // Before the client is installed, its lease reply is responsible for releasing itself.
    // ReaderDisposals keeps a failed teardown for the room's lifetime close.
    if (embed) void discardReader(load.index, embed).catch(() => {})
  }, [discardReader])

  const startPaperOpen = useCallback(() => {
    retirePaperOpen()
    if (!mounted.current || closingRoom.current) return null
    const request = { draftPath }
    paperOpen.current = request
    return request
  }, [draftPath, retirePaperOpen])

  /** A draft with no remembered paper returns to the Shelf and closes the previous reader. */
  const closeDocument = useCallback((width: number): void => {
    updateRoomWidth(clampReadingRoomWidth(width, measureSpan()))
    for (const [index, embed] of embeds.current.entries()) {
      if (embed) void discardReader(index, embed).catch(error => onError(readingRoomError(error)))
    }
    activeIndexRef.current = -1
    authorisedDocument.current = null
    setActiveIndex(-1)
    setDocument(null)
    setLiveness(null)
    setBookmarks([])
    setBookmarkIndexOpen(false)
    setColourPopoverOpen(false)
    setRoomView('shelf')
  }, [discardReader, measureSpan, onError, updateRoomWidth])

  const readLiveness = useCallback(async (embed: ReadingRoomClient): Promise<void> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (!mounted.current || embeds.current[activeIndexRef.current] !== embed) return
      try {
        const next = await embed.getLiveness()
        if (!mounted.current || embeds.current[activeIndexRef.current] !== embed) return
        setLiveness(next)
        if (next.canvas) return
      } catch {
        // The active view promise has settled; its page canvas may still be taking its first paint.
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }, [])

  const beginDocument = useCallback((state: ReadingRoomState, jump: string | null = null): void => {
    updateRoomWidth(clampReadingRoomWidth(state.roomWidth, measureSpan()))
    if (!state.document) return
    authorisedDocument.current = null
    const index = activeIndexRef.current === 0 ? 1 : 0
    const token = ++frameToken.current
    const load: PendingLoad = {
      citationBaseLink: state.citationBaseLink,
      document: state.document,
      index,
      jump,
      started: false,
      token,
      viewState: state.viewState,
    }
    pending.current = load
    setRoomView('document')
    // Main allows one live lease per slot, even before its reply reaches the renderer.
    const previousStart = readerStarts.current[index]
    const starting = (async () => {
      if (previousStart) await previousStart.catch(() => {})
      if (pending.current !== load) return
      const closing = embeds.current[index]
      if (closing) await discardReader(index, closing)
      if (pending.current !== load) return
      const lease = await window.writeflex.readingRoom.createReaderLease({ selection: state.selection, slot: index as 0 | 1 })
      if (pending.current !== load) {
        await window.writeflex.readingRoom.releaseReaderLease(lease.id)
        return
      }
      const client = new ReadingRoomClient(lease, () => frameRefs.current[index], () => {
        flushSync(() => setFrames(current => current.map((slot, i) => i === index && slot?.token === token ? null : slot) as [FrameSlot, FrameSlot]))
      })
      embeds.current[index] = client
      setFrames((current) => {
        const next: [FrameSlot, FrameSlot] = [...current]
        next[index] = { src: client.src, token }
        return next
      })
    })()
    readerStarts.current[index] = starting
    void starting.catch(error => {
      if (pending.current !== load) return
      pending.current = null
      onError(readingRoomError(error))
    }).finally(() => {
      if (readerStarts.current[index] === starting) readerStarts.current[index] = null
    })
  }, [discardReader, measureSpan, onError, updateRoomWidth])

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      retirePaperOpen()
      activeResizeRef.current?.dispose()
      void disposals.current.close(embeds.current).catch(error => onError(readingRoomError(error)))
    }
  }, [onError, retirePaperOpen])

  useLayoutEffect(() => {
    registerLifetime(async () => {
      closingRoom.current = true
      retirePaperOpen()
      try {
        await Promise.allSettled(readerStarts.current)
        await disposals.current.close(embeds.current)
      } catch (error) {
        closingRoom.current = false
        throw error
      }
    })
    return () => registerLifetime(null)
  }, [registerLifetime, retirePaperOpen])

  // Both mounting and switching drafts bind the bridge to the current draft before a Shelf click.
  useLayoutEffect(() => {
    const request = startPaperOpen()
    if (!request) return
    void window.writeflex.readingRoom.getState(request.draftPath).then((state) => {
      if (paperOpen.current !== request) return
      paperOpen.current = null
      if (!state.document) {
        closeDocument(state.roomWidth)
        return
      }
      const showing = authorisedDocument.current
      if (
        showing
        && showing.libraryId === state.document.libraryId
        && showing.attachmentKey === state.document.attachmentKey
        && showing.path === state.document.path
      ) {
        // Two drafts can share a paper; keep its live reading position.
        updateRoomWidth(clampReadingRoomWidth(state.roomWidth, measureSpan()))
        return
      }
      beginDocument(state)
    }).catch((error: unknown) => {
      if (paperOpen.current !== request) return
      paperOpen.current = null
      authorisedDocument.current = null
      onError(readingRoomError(error))
    })
  }, [beginDocument, closeDocument, measureSpan, onError, startPaperOpen, updateRoomWidth])

  const viewRequests = useRef<{ shelfRequest: number; citeRequest: number; highlightsRequest: number } | null>(null)
  useLayoutEffect(() => {
    const previous = viewRequests.current
    viewRequests.current = { shelfRequest, citeRequest, highlightsRequest }
    const shelf = shelfRequest !== 0 && shelfRequest !== previous?.shelfRequest
    const cite = citeRequest !== 0 && citeRequest !== previous?.citeRequest
    const highlights = highlightsRequest !== 0 && highlightsRequest !== previous?.highlightsRequest
    // App's counters survive a Room remount. Their initial values do not retire draft restoration.
    if (previous && (shelf || cite || highlights)) retirePaperOpen()
    if (shelf || cite) {
      setCiting(cite)
      setRoomView('shelf')
      setShelfFocus((token) => token + 1)
    }
    if (highlights) {
      setRoomView('highlights')
      setHighlightsFocus((token) => token + 1)
      onOutboxChanged()
    }
  }, [citeRequest, highlightsRequest, onOutboxChanged, retirePaperOpen, shelfRequest])

  const selectRoomView = useCallback((view: RoomView): void => {
    retirePaperOpen()
    setRoomView(view)
    if (view === 'highlights') setHighlightsFocus((token) => token + 1)
    if (view === 'shelf') setShelfFocus((token) => token + 1)
  }, [retirePaperOpen])

  const showDocument = useCallback(() => selectRoomView('document'), [selectRoomView])

  // A position can be resolved by the reader without an annotation key being loaded.
  const jumpToHighlight = useCallback(({ position }: Pick<HighlightRow, 'position'>): void => {
    showDocument()
    const embed = embeds.current[activeIndexRef.current]
    if (!embed) return
    void embed.navigateTo({ position }).catch((error: unknown) => {
      if (embeds.current[activeIndexRef.current] === embed) onError(readingRoomError(error))
    })
  }, [onError, showDocument])

  const activateMarkState = useCallback((next: ReadingRoomMarkState): void => {
    const embed = embeds.current[activeIndexRef.current]
    if (!embed) return
    try {
      void embed.setTool(readingRoomTool(next)).catch(error => onError(readingRoomError(error)))
      markStateRef.current = next
      setMarkState(next)
      if (next.mode !== 'highlight') setColourPopoverOpen(false)
    } catch (error) {
      onError(readingRoomError(error))
    }
  }, [onError])

  const chooseHighlightColour = useCallback((colour: ReadingHighlightColour): void => {
    activateMarkState(selectHighlightColour(markStateRef.current, colour))
    setColourPopoverOpen(false)
  }, [activateMarkState])

  const dropBookmark = useCallback((): void => {
    const embed = embeds.current[activeIndexRef.current]
    const navigation = bookmarkNavigation.current
    const isCurrent = (): boolean => mounted.current && !closingRoom.current
      && bookmarkNavigation.current === navigation && embeds.current[activeIndexRef.current] === embed
    void (async () => {
      const viewState = await embed?.saveViewState()
      if (!embed || !viewState) {
        if (isCurrent()) onError('The current reading position is not ready to bookmark yet.')
        return
      }
      const label = liveness?.page ? `p. ${liveness.page}` : 'Current reading position'
      const bookmark = await window.writeflex.readingRoom.addBookmark({ lease: embed.lease.id, label, position: viewState })
      if (!isCurrent()) return
      setBookmarks((current) => current.some((row) => row.id === bookmark.id)
        ? current
        : [...current, bookmark])
      setBookmarkIndexOpen(true)
    })().catch(error => { if (isCurrent()) onError(readingRoomError(error)) })
  }, [liveness?.page, onError])

  const goToBookmark = useCallback((bookmark: ReadingBookmarkRow): void => {
    const embed = embeds.current[activeIndexRef.current]
    if (!embed) return
    showDocument()
    void restoreReadingBookmark(embed, bookmark.position)
      .catch((error: unknown) => onError(readingRoomError(error)))
  }, [onError, showDocument])

  // The rail's Mark and bookmark handlers. The rail buttons and App's commands both run these, so a
  // command can never drift from what its button does (ADR-0032, Command discovery).
  const selectHighlight = useCallback((): void => {
    activateMarkState(selectHighlightMode(markStateRef.current))
  }, [activateMarkState])
  const selectArea = useCallback((): void => {
    activateMarkState(selectAreaMode(markStateRef.current))
  }, [activateMarkState])
  const toggleColourPopover = useCallback((): void => {
    if (markStateRef.current.mode !== 'highlight') {
      activateMarkState(selectHighlightMode(markStateRef.current))
    }
    setColourPopoverOpen((open) => !open)
  }, [activateMarkState])
  const toggleBookmarkIndex = useCallback((): void => {
    setBookmarkIndexOpen((open) => !open)
  }, [])

  // A command opens a chooser rather than toggling it shut, then hands it the keyboard so the choice
  // can be made without the mouse. Focus waits for the render that mounts the chooser.
  const [commandFocus, setCommandFocus] = useState<{ selector: string; token: number } | null>(null)
  const handledMarkRequest = useRef(markRequest?.token ?? 0)
  useEffect(() => {
    if (!markRequest || markRequest.token === handledMarkRequest.current) return
    handledMarkRequest.current = markRequest.token
    // A closing Room disposes its readers before it unmounts; a command in that window does nothing.
    if (closingRoom.current || !embeds.current[activeIndexRef.current]) return
    const focus = (selector: string): void => setCommandFocus((previous) => ({ selector, token: (previous?.token ?? 0) + 1 }))
    switch (markRequest.action) {
      case 'highlight': selectHighlight(); break
      case 'area': selectArea(); break
      case 'dropBookmark': dropBookmark(); break
      case 'colour':
        if (!colourPopoverOpen) toggleColourPopover()
        focus('.reading-room-colour-options button.selected')
        break
      case 'goToBookmark':
        if (!bookmarks.length) return
        if (!bookmarkIndexOpen) toggleBookmarkIndex()
        focus('.reading-room-bookmark-thumb')
        break
    }
  }, [bookmarkIndexOpen, bookmarks.length, colourPopoverOpen, dropBookmark, markRequest, selectArea, selectHighlight, toggleBookmarkIndex, toggleColourPopover])
  useEffect(() => {
    if (!commandFocus) return
    dockRef.current?.querySelector<HTMLElement>(commandFocus.selector)?.focus()
  }, [commandFocus])

  useEffect(() => {
    onCommandState({ documentOpen: !!document, bookmarkCount: bookmarks.length, colour: markState.colour, mode: markState.mode })
  }, [bookmarks.length, document, markState.colour, markState.mode, onCommandState])
  useEffect(() => () => onCommandState(null), [onCommandState])

  // Shelf, Recents and refused highlights all resolve the same keys through main.
  const openPaper = useCallback((
    target: Pick<RecentDocumentRow, 'attachmentKey' | 'itemKey' | 'libraryId'>,
    position: string | null = null,
  ): void => {
    const request = startPaperOpen()
    if (!request) return
    // Main can advance its epoch and remember this paper before this reply comes back.
    authorisedDocument.current = null
    void window.writeflex.readingRoom.openShelfItem({ ...target, draftPath: request.draftPath })
      .then((state) => {
        if (paperOpen.current !== request) return
        paperOpen.current = null
        const jump = state.document?.libraryId === target.libraryId
          && state.document.attachmentKey === target.attachmentKey ? position : null
        beginDocument(state, jump)
      })
      .catch((error: unknown) => {
        if (paperOpen.current !== request) return
        paperOpen.current = null
        onError(readingRoomError(error))
      })
  }, [beginDocument, onError, startPaperOpen])

  const openFromShelf = useCallback((row: ShelfRow, attachmentKey: string): void => {
    openPaper({ attachmentKey, itemKey: row.itemKey, libraryId: row.libraryId })
  }, [openPaper])

  const openRecent = useCallback(({ attachmentKey, itemKey, libraryId }: RecentDocumentRow): void => {
    openPaper({ attachmentKey, itemKey, libraryId })
  }, [openPaper])

  const openRefused = useCallback(({ open, position }: RefusedHighlight): void => {
    if (!open) return
    const shown = authorisedDocument.current
    if (shown?.libraryId === open.libraryId && shown.attachmentKey === open.attachmentKey) {
      if (position) jumpToHighlight({ position })
      else showDocument()
      return
    }
    openPaper(open, position)
  }, [jumpToHighlight, openPaper, showDocument])

  useEffect(() => {
    for (const client of embeds.current) void client?.request('side', side).catch(error => onError(readingRoomError(error)))
  }, [side, onError])

  const frameLoaded = useCallback(async (index: number, token: number): Promise<void> => {
    const load = pending.current
    const embed = embeds.current[index]
    if (!load || load.index !== index || load.token !== token || load.started || !embed) return
    load.started = true
    await embed.ready
    if (pending.current !== load) return
    const writer = createViewStatePersistence(async (viewState) => {
      // Frames can still emit positions during loading or a draft handoff. A stale refusal
      // would poison this frame's persistence queue and prevent its normal disposal.
      if (paperOpen.current || authorisedDocument.current !== load.document
        || embeds.current[activeIndexRef.current] !== embed) return
      const saved = await window.writeflex.readingRoom.saveViewState({
        lease: embed.lease.id,
        attachmentKey: load.document.attachmentKey,
        libraryId: load.document.libraryId,
        viewState,
      })
      if (!saved) throw new Error('The reader view state was not saved.')
    })
    const held = bindReaderEvents({ embed, writer, document: load.document, index, markStateRef, activeIndexRef, setMarkState, setColourPopoverOpen, setLiveness, onError, onReaderSelection, onHostChord, onWriteResult })
    persistence.current[index] = writer

    // Paint the paper's existing highlights without writing them back to Zotero.
    const painted = await window.writeflex.readingRoom
      .readHighlights(embed.lease.id)
      .then((result) => (result.error ? [] : result.forReader))
      .catch(() => [])
    if (pending.current !== load) return
    held.load(painted)
    onOutboxChanged()

    const bytes = await window.writeflex.readingRoom.readDocument({ lease: embed.lease.id })
    if (pending.current !== load) return
    await embed.openDocument({
      bytes, side, viewState: load.viewState, citationBaseLink: load.citationBaseLink,
      document: { attachmentKey: load.document.attachmentKey, authorYear: load.document.authorYear,
        itemKey: load.document.itemKey, libraryId: load.document.libraryId, shortTitle: load.document.shortTitle },
      annotations: painted,
      kind: load.document.kind,
    })
    if (pending.current !== load) return

    const previous = activeIndexRef.current
    const closing = embeds.current[previous]
    pending.current = null
    activeIndexRef.current = index
    authorisedDocument.current = load.document
    setActiveIndex(index)
    setDocument(load.document)
    setBookmarks([])
    setBookmarkIndexOpen(false)
    setEvidenceBase(load.citationBaseLink)
    setLiveness(null)
    const active = (): boolean => mounted.current && !closingRoom.current && embeds.current[activeIndexRef.current] === embed
    const reportActiveError = (error: unknown): void => {
      if (active()) onError(readingRoomError(error))
    }
    void embed.setTool(readingRoomTool(markStateRef.current)).catch(reportActiveError)
    void window.writeflex.readingRoom.listBookmarks().then((rows) => {
      if (active()) setBookmarks(rows)
    }).catch(reportActiveError)
    onSyncHighlightsAutomatically()
    void readLiveness(embed)
    if (load.jump) void embed.navigateTo({ position: load.jump }).catch(reportActiveError)
    if (closing && closing !== embed) {
      window.requestAnimationFrame(() => {
        void discardReader(previous, closing).catch(reportActiveError)
      })
    }
  }, [
    discardReader,
    onError,
    onHostChord,
    onOutboxChanged,
    onReaderSelection,
    onSyncHighlightsAutomatically,
    onWriteResult,
    readLiveness,
    side,
  ])

  const movePage = useCallback((direction: -1 | 1): void => {
    const embed = embeds.current[activeIndexRef.current]
    const page = liveness?.page
    const pageCount = liveness?.pageCount
    if (!embed || !page) return
    const target = Math.max(1, Math.min(pageCount ?? Number.POSITIVE_INFINITY, page + direction))
    if (target === page) return
    void embed.navigateTo({ page: target }).then(() => {
      window.setTimeout(() => {
        try {
          void embed.getLiveness().then(setLiveness).catch(error => onError(readingRoomError(error)))
        } catch {
          // A later view-state callback will refresh the locator.
        }
      }, 50)
    }).catch((error: unknown) => onError(readingRoomError(error)))
  }, [liveness, onError])

  useEffect(() => {
    const refresh = (): void => {
      if (draggingRef.current) return
      const span = measureSpan()
      setCeiling(ceilingForReadingRoom(span))
      // A window that has become too small to honour the stored width gives the draft its minimum
      // back rather than letting the Room hide it (ADR-0033).
      updateRoomWidth(clampReadingRoomWidth(roomWidthRef.current, span))
    }
    refresh()
    window.addEventListener('resize', refresh)
    return () => window.removeEventListener('resize', refresh)
  }, [measureSpan, updateRoomWidth])

  const startResize = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    activeResizeRef.current?.dispose()
    const span = measureSpan()
    const startWidth = clampReadingRoomWidth(roomWidthRef.current, span)
    setCeiling(ceilingForReadingRoom(span))
    updateRoomWidth(startWidth)
    activeResizeRef.current = beginReadingRoomResize(
      event.nativeEvent,
      event.currentTarget,
      {
        side,
        span,
        startWidth,
        onWidth: updateRoomWidth,
        onFinish: (dragWidth) => {
          const finalSpan = measureSpan()
          const width = clampReadingRoomWidth(dragWidth, finalSpan)
          setCeiling(ceilingForReadingRoom(finalSpan))
          updateRoomWidth(width)
          void window.writeflex.readingRoom.saveWidth(width).catch((error: unknown) => {
            onError(readingRoomError(error))
          })
        },
        onResizingChange: (resizing) => {
          draggingRef.current = resizing
          const dock = dockRef.current
          if (dock) {
            if (resizing) dock.dataset.resizing = 'true'
            else delete dock.dataset.resizing
          }
          if (!resizing) activeResizeRef.current = null
        },
      },
    )
  }, [measureSpan, onError, side, updateRoomWidth])

  const resizeWithKeyboard = useCallback((event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const span = measureSpan()
    const width = readingRoomWidthForKey(
      roomWidthRef.current,
      event.key,
      event.shiftKey,
      side,
      span,
    )
    setCeiling(ceilingForReadingRoom(span))
    updateRoomWidth(width)
    void window.writeflex.readingRoom.saveWidth(width).catch((error: unknown) => {
      onError(readingRoomError(error))
    })
  }, [measureSpan, onError, side, updateRoomWidth])

  const rail = (
    <ReadingRoomRail
      bookmarkIndexOpen={bookmarkIndexOpen}
      bookmarks={bookmarks}
      colourPopoverOpen={colourPopoverOpen}
      documentOpen={!!document}
      markState={markState}
      onClose={onClose}
      onDropBookmark={dropBookmark}
      onGoToBookmark={goToBookmark}
      onSelectArea={selectArea}
      onSelectColour={chooseHighlightColour}
      onSelectHighlight={selectHighlight}
      onSelectView={selectRoomView}
      onToggleBookmarkIndex={toggleBookmarkIndex}
      onToggleColourPopover={toggleColourPopover}
      pageCount={liveness?.pageCount ?? null}
      shelfShortcut={shelfShortcut}
      view={roomView}
    />
  )

  const activeMarkStatus = document ? markStatus(markState) : null

  return (
    <div className={`reading-room-dock side-${side}`} ref={dockRef}>
      <section
        className={`reading-room side-${side}`}
        aria-label="Reading Room"
        style={{ width: roomWidth }}
        data-reader-live={liveness?.canvas ? 'true' : 'false'}
        data-reader-canvas-width={liveness?.canvas?.width}
        data-reader-canvas-height={liveness?.canvas?.height}
        data-mark-mode={markState.mode ?? 'off'}
        data-highlight-colour={markState.colour}
        onKeyDownCapture={(event) => {
          if (event.key !== 'Escape' || markStateRef.current.mode === null) return
          activateMarkState(leaveReadingRoomMarkMode(markStateRef.current))
          setColourPopoverOpen(false)
        }}
      >
        {side === 'left' && rail}
        <div className="reading-room-paper">
          <header className="reading-room-locator">
            <span className="reading-room-author">{document?.authorYear ?? ''}</span>
            <span className="reading-room-title">{document?.shortTitle ?? 'Reading Room'}</span>
            <span className="reading-room-page">
              {liveness?.page
                ? `p. ${liveness.page}${liveness.pageCount ? ` of ${liveness.pageCount}` : ''}`
                : ''}
            </span>
            <button
              type="button"
              aria-label="Previous page"
              title="Previous page"
              disabled={!liveness?.page || liveness.page <= 1}
              onClick={() => movePage(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Next page"
              title="Next page"
              disabled={!liveness?.page || (!!liveness.pageCount && liveness.page >= liveness.pageCount)}
              onClick={() => movePage(1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
            <button
              type="button"
              className="reading-room-close"
              aria-label="Close Reading Room"
              title="Close Reading Room (⌃⌘R)"
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </header>
          {activeMarkStatus && (
            <div className="reading-room-mark-status" role="status">
              {activeMarkStatus}
              <kbd>Esc</kbd>
            </div>
          )}
          {/* A refused write, said out loud at the moment it is refused (ADR-0036). Deliberately NOT a
              modal and with nothing to dismiss — highlighting is a flow, and stopping it to explain a
              delay would be worse than the silence this replaces. It leads with where the mark IS,
              because the one thing it must never imply is that the highlight was lost: it is queued and
              painted, which ADR-0029 guarantees. It goes away when Zotero has taken the marks. The lead
              is reason-agnostic — a refusal can also be schema drift or a missing library — and the
              sentence that follows is the main process's own, never one the renderer invents. */}
          <ReadingRoomNotice
            waiting={outboxWaiting}
            refusal={outboxRefusal}
            refusalCode={outboxRefusalCode}
            onSync={onSyncHighlights}
            onShowPlugin={() => { void window.writeflex.readingRoom.showZoteroPlugin() }}
          />
          {roomView === 'shelf' && (
            <ReadingRoomShelf
              focusToken={shelfFocus}
              onCite={citing ? (row) => { setCiting(false); onCite(row) } : null}
              onDismiss={document ? showDocument : null}
              onError={onError}
              onOpen={openFromShelf}
              onOpenRecent={openRecent}
            />
          )}
          {roomView === 'highlights' && (
            <ReadingRoomHighlights
              authorYear={document?.authorYear ?? ''}
              evidenceSource={document && evidenceBase ? { label: document.authorYear, itemTarget: evidenceBase.replace('zotero://open-pdf/', 'zotero://select/').replace(/\/items\/[^/?]+(?:\?.*)?$/, `/items/${document.itemKey}`), baseLink: evidenceBase } : undefined}
              banner={(
                <ReadingRoomRefused
                  focusToken={highlightsFocus}
                  onError={onError}
                  onOpen={openRefused}
                  onOutboxChanged={onOutboxChanged}
                  onWriteResult={onWriteResult}
                />
              )}
              focusToken={highlightsFocus}
              onDismiss={document ? showDocument : null}
              onError={onError}
              onJump={jumpToHighlight}
            />
          )}
          {/* Kept mounted across views: the reader iframes hold the live document, and unmounting
              them to show the Shelf would tear down the view and lose the reading position. */}
          <div className={`reading-room-document${roomView === 'document' ? '' : ' hidden'}`}>
            {frames.map((frame, index) => frame && (
              <iframe
                key={frame.token}
                ref={(element) => { frameRefs.current[index] = element }}
                className={index === activeIndex ? 'active' : 'replacement'}
                src={frame.src}
                sandbox="allow-scripts allow-same-origin"
                title={index === activeIndex ? 'Reading Room document' : 'Reading Room replacement document'}
                onLoad={() => {
                  const failing = embeds.current[index]
                  void frameLoaded(index, frame.token).catch(async error => {
                    if (!failing) return
                    const current = (): boolean => mounted.current && embeds.current[index] === failing && pending.current?.token === frame.token
                    if (current()) onError(readingRoomError(error))
                    try { await disposals.current.dispose(failing) }
                    catch (failure) { onError(readingRoomError(failure)); return }
                    if (!current()) return
                    pending.current = null
                    persistence.current[index] = null
                    embeds.current[index] = null
                  })
                }}
              />
            ))}
            {!document && !pending.current && roomView === 'document' && <div className="reading-room-empty">No document open</div>}
          </div>
        </div>
        {side === 'right' && rail}
      </section>
      <div
        className="reading-room-resize"
        role="separator"
        aria-label="Resize Reading Room"
        aria-orientation="vertical"
        aria-valuemin={MIN_ROOM_WIDTH}
        aria-valuemax={ceiling}
        aria-valuenow={roomWidth}
        tabIndex={0}
        onKeyDown={resizeWithKeyboard}
        onPointerDown={startResize}
      />
    </div>
  )
}
