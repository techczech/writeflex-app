import type { RoomState, RoomView } from '../../../shared/folio-room'
import { createTargetDirectory } from '../sidebar-tree'
import { resolveCollectionDir } from './folio-routing'
import { readFolderOpenDestination, type FolderOpenReads } from './folder-open-navigation'
import { planDirFor } from './plan-dir'

export type RouteChoice = 'tab' | 'collection' | 'room' | 'scratchpad' | 'board' | 'other'

export type NavigationRoute = {
  /** Undefined during startup, null on the start screen, a fresh identity for each vault binding. */
  workspace: object | null | undefined
  hydrated: boolean
  activeTab: string | null
  piece: string | null
  folder: string | null
  fallbackFolder: string
  folderFocus: string | null
  collection: string | null
  room: string | null
  roomText: string | null
  /** Identity of the visible route apart from the room mount and its text. */
  surface: object
}

export type FolderOpenTarget =
  | { dir: string; restoration?: Promise<boolean> }
  | { focusedRow: Parameters<typeof createTargetDirectory>[0]['focusedRow'] }

type CreatedDestination = { kind: 'document' | 'folio'; path: string }

type FolderDestination = NonNullable<Awaited<ReturnType<typeof readFolderOpenDestination>>>

type NavigationEffects = {
  flushPiece: (path: string, mayAnnounceSaveFailure: () => boolean) => Promise<boolean>
  collectionStatus: (dir: string) => Promise<{ collection: boolean }>
  isFolio: (dir: string) => Promise<boolean>
  folioDirOf: (dir: string) => Promise<string | null>
  writeRoomPreference: (dir: string, patch: Partial<RoomState>) => Promise<unknown>
  openPlan: (dir: string, view: RoomView) => void
  openBoard: (dir: string) => void
  openFolioCards: (dir: string) => void
  folderReads: FolderOpenReads
  openFolder: (dir: string, destination: FolderDestination) => void
  reportSaveRefusal: (kind: ScopedCommand['kind']) => void
  reportFolderFailure: () => void
  writeFollowUps: {
    isListed: (destination: CreatedDestination) => boolean
    openCreated: (destination: CreatedDestination) => void
    openRenamed: (path: string, focusText: boolean) => void
    keepRenameFocus: (path: string) => void
    followTurnBack: (dir: string) => void
    reportCreateFailure: (message: string) => void
  }
}

type ActionResult = 'opened' | 'superseded' | 'save-refused' | 'unavailable'
type ScopedCommand =
  | { kind: 'board' }
  | { kind: 'folder'; target: FolderOpenTarget }
  | { kind: 'plan'; dir?: string; view: RoomView }
type CommittedRoute = { kind: 'route-committed'; route: NavigationRoute; effects: NavigationEffects }
type NavigationEvent = CommittedRoute
  | { kind: 'writer-choice'; choice: RouteChoice }
  | { kind: 'room-text-activating'; dir: string; path: string }
  | { kind: 'tab-relocated'; from: string; to: string }
  | { kind: 'window-disposed' }

type ActionRequest = {
  command: ScopedCommand
  started: boolean
  expectedTab: string | null
  resolve: (result: ActionResult) => void
  reject: (error: unknown) => void
}

function restoredDir(request: ActionRequest): string | undefined {
  const { command } = request
  if (command.kind === 'folder' && 'dir' in command.target && command.target.restoration) return command.target.dir
}

/** One owner per renderer window. A waiting request takes its source from a hydrated commit. */
export function createNavigationActions() {
  let committed: CommittedRoute | undefined
  let pending: ActionRequest | undefined
  let disposed = false
  let expectedRelocatedTab: string | undefined
  const writeClaims = new Set<object>()
  // A listing can lose the old path before the receipt arrives. Keep the tab even if its
  // optional follow-up has yielded to another route.
  const renamingTabs = new Set<{ workspace: object; path: string }>()
  let creation: { destination?: CreatedDestination } | undefined

  function retireWriteFollowUps() {
    writeClaims.clear()
    creation = undefined
  }

  function beginRename(path: string, wasOpen: boolean, focusText: boolean) {
    const workspace = committed?.route.workspace
    const rename = workspace && { workspace, path }
    if (rename) {
      renamingTabs.add(rename)
      if (wasOpen) writeClaims.add(rename)
    }
    return {
      complete(to: string) {
        if (!rename || !committed || committed.route.workspace !== workspace) return
        const { route, effects: { writeFollowUps } } = committed
        if (writeClaims.delete(rename)) writeFollowUps.openRenamed(to, focusText)
        else if (route.activeTab === path) writeFollowUps.keepRenameFocus(to)
      },
      release() {
        if (!rename) return
        writeClaims.delete(rename)
        renamingTabs.delete(rename)
      },
    }
  }

  function keepRenamingTab(path: string): boolean {
    for (const rename of renamingTabs) {
      if (rename.workspace === committed?.route.workspace && rename.path === path) return true
    }
    return false
  }

  function beginTurnBack(dir: string) {
    const claim = {}
    if (committed?.route.workspace) writeClaims.add(claim)
    return {
      complete(): boolean {
        if (!writeClaims.delete(claim) || !committed) return false
        committed.effects.writeFollowUps.followTurnBack(dir)
        return true
      },
      release() { writeClaims.delete(claim) },
    }
  }

  function beginCreate() {
    const workspace = committed?.route.workspace
    if (!workspace) return null
    // A previous creation can already have handed off to Manage Folio.
    if (pending?.command.kind === 'plan') retire()
    const request: NonNullable<typeof creation> = {}
    creation = request
    return {
      workspace,
      // Before dispatching a nested Folio write, its parent read must still belong to this creation.
      mayCreate: () => creation === request,
      complete(destination: CreatedDestination) {
        if (creation === request) request.destination = destination
      },
      fail(message?: string) {
        if (creation !== request) return
        creation = undefined
        if (message !== undefined) committed?.effects.writeFollowUps.reportCreateFailure(message)
      },
    }
  }

  function followListedCreation(event: CommittedRoute) {
    const destination = creation?.destination
    if (!destination || !event.route.hydrated || !event.effects.writeFollowUps.isListed(destination)) return
    creation = undefined
    event.effects.writeFollowUps.openCreated(destination)
  }

  function retire() {
    const request = pending
    pending = undefined
    request?.resolve('superseded')
  }

  function finish(request: ActionRequest, result: ActionResult, apply?: () => void) {
    // Consume the request before the adapter changes any route state.
    pending = undefined
    apply?.()
    request.resolve(result)
  }

  async function run({ route, effects }: CommittedRoute, request: ActionRequest): Promise<void> {
    const { command } = request
    const ownsRoute = () => pending === request
    if (command.kind === 'folder' && 'dir' in command.target && command.target.restoration) {
      const restored = await command.target.restoration
      if (!ownsRoute()) return
      if (!restored) {
        finish(request, 'unavailable')
        return
      }
    }

    // Preference writes must follow the outgoing save or the save can overwrite them.
    const saved = !route.piece || await effects.flushPiece(route.piece, ownsRoute)
    if (!ownsRoute()) return
    if (!saved) {
      finish(request, 'save-refused', () => effects.reportSaveRefusal(command.kind))
      return
    }

    if (command.kind === 'folder') {
      const { target } = command
      const dir = 'dir' in target ? target.dir : createTargetDirectory({
        focusedRow: target.focusedRow,
        activePath: route.piece,
        focus: route.folderFocus,
      })
      const destination = await readFolderOpenDestination(dir, ownsRoute, effects.folderReads)
      if (destination && ownsRoute()) finish(request, 'opened', () => effects.openFolder(dir, destination))
      return
    }

    const { piece, folder, fallbackFolder } = route
    if (command.kind === 'plan') {
      const { view } = command
      const source = folder !== null ? { folder } : piece ? { file: piece } : { folder: fallbackFolder }
      const dir = command.dir ?? await planDirFor(source, {
        folioDirOf: effects.folioDirOf,
        collectionDirFor: path => resolveCollectionDir(path, effects.collectionStatus, ownsRoute),
      })
      if (!ownsRoute()) return
      await effects.writeRoomPreference(dir, {
        view, split: false, ...(piece ? { selected: { title: '', path: piece } } : {}),
      }).catch(error => {
        if (ownsRoute()) console.warn('Could not remember the Folio view; opening Manage Folio anyway.', error)
      })
      if (!ownsRoute()) return
      finish(request, 'opened', () => effects.openPlan(dir, view))
      return
    }

    const dir = folder ?? (piece ? await resolveCollectionDir(piece, effects.collectionStatus, ownsRoute) : fallbackFolder)
    if (!ownsRoute()) return
    const isFolio = await effects.isFolio(dir)
    if (!ownsRoute()) return
    if (isFolio) {
      await effects.writeRoomPreference(dir, { view: 'cards', split: false, cardsByStatus: true }).catch(() => undefined)
      if (!ownsRoute()) return
    }
    finish(request, 'opened', () => {
      if (isFolio) effects.openFolioCards(dir)
      else effects.openBoard(dir)
    })
  }

  function startWhenReady() {
    const request = pending
    if (!request || request.started || !committed?.route.workspace || !committed.route.hydrated) return
    const source = committed
    request.started = true
    request.expectedTab = source.route.activeTab
    void run(source, request).catch(error => {
      if (pending === request && request.command.kind === 'folder') {
        finish(request, 'unavailable', source.effects.reportFolderFailure)
        return
      }
      if (pending === request) pending = undefined
      request.reject(error)
    })
  }

  function observe(event: NavigationEvent): void {
    if (disposed) return
    switch (event.kind) {
      case 'writer-choice':
        retire()
        retireWriteFollowUps()
        return
      case 'tab-relocated':
        // A move can remap the same live tab while a Folder or write follow-up is pending.
        if (pending?.command.kind === 'folder' && pending.expectedTab === event.from) pending.expectedTab = event.to
        if ((expectedRelocatedTab ?? committed?.route.activeTab) === event.from) expectedRelocatedTab = event.to
        return
      case 'room-text-activating':
        if (pending?.started && restoredDir(pending) === event.dir
          && committed?.route.collection === event.dir && committed.route.room === event.dir
          && committed.route.roomText === event.path) {
          pending.expectedTab = event.path
        }
        return
      case 'window-disposed':
        disposed = true
        retire()
        retireWriteFollowUps()
        renamingTabs.clear()
        committed = undefined
        return
      case 'route-committed': {
        const previous = committed?.route
        const { route } = event
        committed = event
        const workspaceChanged = route.workspace === null
          || (previous?.workspace !== undefined && previous.workspace !== route.workspace)
        if (workspaceChanged) {
          retire()
          retireWriteFollowUps()
          renamingTabs.clear()
          expectedRelocatedTab = undefined
        }
        if (!workspaceChanged && previous) {
          if (previous.surface !== route.surface
            || (previous.hydrated && previous.activeTab !== route.activeTab && expectedRelocatedTab !== route.activeTab)) {
            retireWriteFollowUps()
          }
          if (previous.activeTab !== route.activeTab) expectedRelocatedTab = undefined
        }
        if (previous && pending && (pending.started || pending.command.kind === 'board')) {
          const roomChanged = previous.room !== route.room || previous.roomText !== route.roomText
          const restored = restoredDir(pending)
          // Undo can remount the same Collection as a Folio and activate its remembered text.
          // Room controls and tab choices still retire the request at their entry points.
          const restoredRoomArrived = restored !== undefined && route.collection === restored && route.room === restored
            && (previous.room === null || previous.room === restored)
          const tabChanged = pending.started && previous.activeTab !== route.activeTab && pending.expectedTab !== route.activeTab
          const planPieceChanged = pending.command.kind === 'plan' && previous.piece !== route.piece
          if (previous.surface !== route.surface || (roomChanged && !restoredRoomArrived) || tabChanged || planPieceChanged) retire()
        }
        startWhenReady()
        followListedCreation(event)
      }
    }
  }

  function request(command: ScopedCommand): Promise<ActionResult> {
    retire()
    if (disposed || committed?.route.workspace === null) return Promise.resolve('unavailable')
    return new Promise((resolve, reject) => {
      pending = { command, started: false, expectedTab: null, resolve, reject }
      // Folder and Plan can be requested in the same turn as an app-owned route change.
      // The adapter requests a render so they start from that committed route.
      if (command.kind === 'board') startWhenReady()
    })
  }

  return { request, observe, beginRename, keepRenamingTab, beginTurnBack, beginCreate }
}
