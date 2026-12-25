/** What a window asks and is told about its vault's documents in OneDrive's cloud (cloud-files.ts). */
import { app, net, shell, type IpcMain } from 'electron'
import { join } from 'node:path'
import type { CloudAction, CloudFilesView, CloudWaitFacts } from '../shared/cloud-files'
import { CloudFiles } from './cloud-files'
import { macCloudPorts, scriptedCloudPorts } from './cloud-ports'
import { CloudPresence } from './cloud-presence'
import { allStates, stateForSender, trackPendingDisposal, type WindowState } from './state'
import type { SyncReplicaSession } from './sync-replica-session'

/** The one cloud folder WriteFlex recognises (sync-location.ts, asked once by SyncReplicaSession.for). */
const SERVICE = 'OneDrive'
const SERVICE_APP = '/Applications/OneDrive.app'
const STORAGE_SETTINGS = 'x-apple.systempreferences:com.apple.settings.Storage'

export function closeCloudFiles(state: WindowState): void {
  if (state.cloudFiles) trackPendingDisposal(state.cloudFiles.dispose())
  state.cloudFiles = null
}

/** Called as a window opens `root`; what it returns is for that root's `Workspace`. `replicas` is there only for a folder
 *  that OneDrive syncs, so nothing is asked of the disk here. `script` stands in for the Mac in e2e runs. */
export function openCloudFiles(state: WindowState, root: string, replicas: SyncReplicaSession | null, script?: string): CloudPresence | undefined {
  closeCloudFiles(state)
  const send = (view: CloudFilesView | null): void => { if (!state.window.isDestroyed()) state.window.webContents.send('cloud-files:changed', view) }
  if (!replicas) { send(null); return undefined }
  const presence = new CloudPresence()
  state.cloudFiles = new CloudFiles(root, {
    service: SERVICE,
    presence,
    ports: script ? scriptedCloudPorts(script) : macCloudPorts(() => net.isOnline()),
    memoryDir: join(app.getPath('userData'), 'cloud-files'),
    changed: send,
    textShown: state.textFirst?.opened,
    history: replicas.history,
    inFront: () => Boolean(script) || (!state.window.isDestroyed() && state.window.isFocused()),
  })
  send(state.cloudFiles.view())
  return presence
}

/** Coming back from Finder is when Always Keep has just been chosen. */
export function lookAtCloudSoon(window: Electron.BrowserWindow): void {
  allStates().find((state) => state.window === window)?.cloudFiles?.lookSoon()
}

export function registerCloudFilesIpc(ipc: Pick<IpcMain, 'handle'>): void {
  const cloudOf = (event: Electron.IpcMainInvokeEvent): CloudFiles | null => stateForSender(event.sender.id).cloudFiles ?? null
  ipc.handle('cloud-files:get', (event): CloudFilesView | null => cloudOf(event)?.view() ?? null)
  ipc.handle('cloud-files:hide', (event) => { cloudOf(event)?.hide() })
  ipc.handle('cloud-files:visible', (event, root: unknown, rows: unknown) => {
    const cloud = cloudOf(event)
    if (cloud && cloud.root === root && Array.isArray(rows)) cloud.onScreen(rows.filter((row): row is string => typeof row === 'string'))
  })
  ipc.handle('cloud-files:waiting', async (event): Promise<CloudWaitFacts> => await cloudOf(event)?.waiting() ?? { running: null, offline: false })
  ipc.handle('cloud-files:act', async (event, action: CloudAction) => {
    const cloud = cloudOf(event)
    if (!cloud) return
    if (action === 'show') shell.showItemInFolder(cloud.root)
    else if (action === 'open-service') await shell.openPath(SERVICE_APP)
    else if (action === 'storage') await shell.openExternal(STORAGE_SETTINGS)
  })
}
