import { spyOn } from 'bun:test'
import { join } from 'node:path'

/** Import surface for isolated main-process probes. Each probe supplies its own IPC, app and I/O seams. */
export const electronMainStandIn = {
  BrowserWindow: class {
    static getFocusedWindow(): null { return null }
    static getAllWindows(): never[] { return [] }
  },
  webFrameMain: { fromId: () => null },
  nativeTheme: { shouldUseDarkColors: false, on: () => {}, removeListener: () => {} },
  Menu: {},
  net: {},
  session: {},
}

/** Use the real settings contract with the probe's throwaway user-data directory. */
export async function settingsForIpcTest(profile: string) {
  const { SettingsStore } = await import('../../src/main/settings')
  return new SettingsStore(join(profile, 'settings.json'))
}

type RegisterIpc = typeof import('../../src/main/ipc').registerIpc

/** Let the real startup catalogue write and its notifications settle before probing handlers. */
export async function registerIpcForTest(registerIpc: RegisterIpc, ...args: Parameters<RegisterIpc>) {
  const { BridleModelService } = await import('@bridle/core')
  const refresh = spyOn(BridleModelService.prototype, 'refresh')
  try {
    const registration = registerIpc(...args)
    const startup = refresh.mock.results[0]
    if (startup?.type !== 'return') throw new Error('IPC registration did not start the model catalogue refresh.')
    await startup.value
    return registration
  } finally {
    refresh.mockRestore()
  }
}
