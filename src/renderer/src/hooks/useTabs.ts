import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MarkdownFile } from '../../../preload'
import {
  activateTab,
  BOARD_TAB_ID,
  closeTab,
  isWidgetWorkbenchTabId,
  workbenchDocumentOf,
  cycleTab,
  emptyTabState,
  openTab,
  type OpenTabGroup,
  parseTabState,
  pinTab,
  reconcileTabs,
  reorderPinnedTab,
  replaceActiveTab,
  serializeTabState,
  tabStorageKey,
  tabStripView,
  type TabState,
} from './tab-state'
import { useTabGroups } from './useTabGroups'

export type UseTabs = {
  tabs: string[]
  active: string | null
  /** The current root's restored tabs are in the same render as this flag. */
  hydrated: boolean
  pinned: string[]
  recent: string[]
  /** What the top strip holds: pins, then the active file's group (tabStripView). */
  strip: string[]
  /** Open tabs → By folder: the strip group first, then the rest by last activity (pins excluded). */
  groups: OpenTabGroup[]
  open: (path: string) => void
  replaceActive: (path: string) => void
  renamed: (from: string, to: string) => void
  close: (path: string) => void
  activate: (path: string) => void
  cycle: (dir: 1 | -1) => void
  pin: (path: string, pinned: boolean) => void
  reorderPin: (path: string, before: string | null) => void
}

/**
 * React wrapper over the pure tab-state logic (tab-state.ts). Persists {tabs, active} per workspace
 * root in localStorage and reconciles saved paths against disk. The first bound window can
 * check just those paths while the Collection's full listing is still being built.
 *
 * `root`/`files` are ARGUMENTS, fed from App's single `useWorkspace` — never a private instance.
 * A private instance pulls `workspace:get` once on mount and never again, so a window that binds
 * its Workspace after mount (start screen → Open dialog / Open Recent refreshes only App's
 * instance) would leave this hook rootless forever: no hydration, and the pre-hydration guard
 * below would swallow every open() (fix wave 1). One workspace source, one truth.
 */
export function useTabs(root: string | null | undefined, files: MarkdownFile[], listingReady: boolean, canRestoreTabsEarly: boolean, boardDir = '', keepTab: (path: string) => boolean = () => false, onRestored?: (path: string) => void, mayShow: (path: string | null) => boolean = () => true): UseTabs {
  // A tab whose file left the tree is kept while `keepTab` says so (its buffer holds unsaved text that the
  // writer has to resolve: review round 1, Sol S6). Read when the file list changes.
  const restoredRef = useRef(onRestored)
  restoredRef.current = onRestored
  const keepTabRef = useRef(keepTab)
  keepTabRef.current = keepTab
  const [{ state, hydratedRoot }, setTabState] = useState(
    () => ({ state: emptyTabState, hydratedRoot: null as string | null }),
  )
  const mayShowRef = useRef(mayShow)
  mayShowRef.current = mayShow
  // The state as the last request left it: another request in the same turn starts from it, before anything is drawn.
  const latest = useRef(state)
  const setState = useCallback((update: (state: TabState) => TabState) => {
    const next = update(latest.current)
    if (next === latest.current) return
    latest.current = next
    setTabState(current => ({ ...current, state: next }))
  }, [])
  // The person goes to another tab: asked of the app first, which stops once over an open edit it cannot save.
  // One act may ask for several documents: a refusal holds for all of them.
  const refused = useRef(false)
  const show = useCallback((update: (state: TabState) => TabState) => {
    const { active } = update(latest.current)
    if (active !== latest.current.active && (refused.current || !mayShowRef.current(active))) {
      refused.current = true
      queueMicrotask(() => { refused.current = false })
    } else setState(update)
  }, [setState])
  // Callbacks can accept new opens as soon as hydration enqueues its state. Consumers that read
  // the restored active tab use hydratedRoot from that same state update instead.
  const loadedRoot = useRef<string | null>(null)
  // open() can't read the `root` prop (stable callback, stale closure), so mirror it in a ref.
  const rootRef = useRef(root)
  rootRef.current = root
  // A file-open focus or a held chord can arrive before hydration. Fold what was asked for into the
  // state for this root, in order, so restoring the saved tabs cannot wipe out a request.
  const pendingOpen = useRef<string[]>([])
  const [asked, setAsked] = useState(0)
  // Without a watcher the saved tabs wait for the full listing; a document asked for meanwhile does not. Until
  // the listing adds them they are kept here, and nothing is saved over them.
  const savedForListing = useRef<TabState | null>(null)
  // The strip follows the open file: groups are derived in main from each tab's path and never
  // stored, so the persisted TabState is exactly what it was before direction D.
  const groupOf = useTabGroups(root, state.tabs, files, boardDir)
  const groupOfRef = useRef(groupOf)
  groupOfRef.current = groupOf
  const view = useMemo(() => tabStripView(state, groupOf), [state, groupOf])

  useEffect(() => {
    if (typeof root !== 'string') return
    if (loadedRoot.current === root) {
      if (listingReady) {
        // Same workspace, file list changed (create/delete/rename) — prune any now-stale tabs.
        const known = files.map(file => file.path)
        const saved = savedForListing.current
        savedForListing.current = null
        setState((prev) => {
          const opened = prev.active === null ? prev.tabs : [...prev.tabs, prev.active] // the active one last
          const all = saved ? opened.reduce(openTab, { ...saved, pinned: [...new Set([...saved.pinned, ...prev.pinned])] }) : prev
          return reconcileTabs(all, [...known, ...prev.tabs.filter(tab => keepTabRef.current(tab))])
        })
      }
      return
    }

    let raw: string | null = null
    try {
      raw = localStorage.getItem(tabStorageKey(root))
    } catch {
      // Storage may be unavailable even when the workspace is readable.
    }
    const saved = parseTabState(raw)
    const hydrate = (known: Set<string>): void => {
      loadedRoot.current = root
      const complete = listingReady || canRestoreTabsEarly
      savedForListing.current = complete ? null : saved
      const hydrated = complete ? reconcileTabs(saved, known) : emptyTabState
      const queued = pendingOpen.current.filter(path => known.has(path) || path === BOARD_TAB_ID
        || (isWidgetWorkbenchTabId(path) && known.has(workbenchDocumentOf(path))))
      pendingOpen.current = []
      latest.current = queued.reduce(openTab, hydrated)
      setTabState({ state: latest.current, hydratedRoot: root })
      if (queued.length === 0) {
        if (hydrated.active) restoredRef.current?.(hydrated.active)
      }
    }
    if (listingReady) {
      hydrate(new Set(files.map(file => file.path)))
      return
    }
    if (!canRestoreTabsEarly && pendingOpen.current.length === 0) return

    let live = true
    const documentPath = (path: string): string => isWidgetWorkbenchTabId(path) ? workbenchDocumentOf(path) : path
    const restore = async (): Promise<void> => {
      const checked = new Set<string>()
      const known = new Set<string>()
      // A focus arriving during a check is still entitled to open: it is checked in its turn, so that
      // neither it nor the saved tabs wait for the full listing.
      for (;;) {
        const paths = [...new Set([...(canRestoreTabsEarly ? saved.tabs : []), ...pendingOpen.current].filter(path => path !== BOARD_TAB_ID).map(documentPath))]
          .filter(path => !checked.has(path))
        if (paths.length === 0) break
        for (const path of paths) checked.add(path)
        for (const path of await window.writeflex.checkStartupTabs(root, paths)) known.add(path)
        if (!live) return
      }
      // Asked for, but not a document of this folder: the listing decides, with the saved tabs.
      if (!canRestoreTabsEarly && known.size === 0 && !pendingOpen.current.includes(BOARD_TAB_ID)) return
      hydrate(known)
    }
    void restore().catch(() => { /* Fall back to hydration from the full listing. */ })
    return () => { live = false }
  }, [root, files, listingReady, canRestoreTabsEarly, canRestoreTabsEarly ? 0 : asked, setState])

  const hydrated = typeof root === 'string' && hydratedRoot === root
  useEffect(() => {
    if (!hydrated || savedForListing.current) return
    const serialized = serializeTabState(state)
    try {
      localStorage.setItem(tabStorageKey(root), serialized)
    } catch {
      // Persistence is best effort. The hydrated tabs are still usable in memory.
    }
  }, [root, state, hydrated])

  const open = useCallback((path: string) => {
    if (typeof rootRef.current !== 'string' || loadedRoot.current !== rootRef.current) {
      pendingOpen.current.push(path) // pre-hydration (see above): applied when this root hydrates
      setAsked((count) => count + 1)
      return
    }
    show((s) => openTab(s, path))
  }, [])
  const replaceActive = useCallback((path: string) => show((s) => replaceActiveTab(s, path)), [])
  const renamed = useCallback((from: string, to: string) => setState((state) => {
    if (from === to || !state.tabs.includes(from)) return state
    const move = (path: string) => path === from ? to : path
    const paths = (items: string[]) => [...new Set(items.map(move))]
    return { tabs: paths(state.tabs), active: state.active && move(state.active), pinned: paths(state.pinned), recent: paths(state.recent) }
  }), [])
  // ⌘W focuses a neighbour ON THE STRIP; an emptied group hands the strip to the most recent other one.
  const close = useCallback((path: string) => show((s) => closeTab(s, path, groupOfRef.current)), [])
  const activate = useCallback((path: string) => show((s) => activateTab(s, path)), [])
  // ⌃⇥ / ⇧⌘] cycle only the tabs on the strip.
  const cycle = useCallback((dir: 1 | -1) => show((s) => cycleTab(s, dir, tabStripView(s, groupOfRef.current).strip)), [])
  const pin = useCallback((path: string, pinned: boolean) => setState((s) => pinTab(s, path, pinned)), [])
  const reorderPin = useCallback((path: string, before: string | null) => setState((s) => reorderPinnedTab(s, path, before)), [])

  return { tabs: state.tabs, active: state.active, hydrated, pinned: state.pinned, recent: state.recent, strip: view.strip, groups: view.groups, open, replaceActive, renamed, close, activate, cycle, pin, reorderPin }
}
