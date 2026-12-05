import { expect, test } from 'bun:test'

// Isolate Electron and Git stand-ins so they cannot leak into the suite.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { mkdtemp, rm } from 'node:fs/promises'
  import { tmpdir } from 'node:os'
  import { join } from 'node:path'
  import { electronMainStandIn } from './tests/helpers/electron-main-stand-in.ts'

  const root = await mkdtemp(join(tmpdir(), 'wf-registrar-input-'))
  const handlers = new Map()
  const effects = []
  const effect = (...args) => effects.push(args)
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => root, isPackaged: false },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
  }))
  try {
    mock.module('./src/main/backup-tool-adapter.ts', () => ({ BACKUP_TOOL_READER: null }))
    const tools = await import('./src/main/developer-tools.ts')
    mock.module('./src/main/developer-tools.ts', () => ({
      ...tools,
      developerToolsPresent: async () => { effect('tools'); return true },
    }))
    mock.module('./src/main/git-vault-discovery.ts', () => ({
      inspectGitVault: async () => ({ state: 'unavailable' }),
    }))
    const vaultSync = await import('./src/main/git-vault-sync.ts')
    mock.module('./src/main/git-vault-sync.ts', () => ({
      ...vaultSync,
      createGitVaultSync: () => ({
        status: async () => {
          effect('status')
          return { state: 'off', enabled: false, pending: [], internalPending: [], pairs: [] }
        },
      }),
    }))
    const git = await import('./src/main/git-vault-sync-git.ts')
    mock.module('./src/main/git-vault-sync-git.ts', () => ({
      ...git,
      syncGit: () => ({ run: async () => { effect('git'); return { code: 1 } } }),
    }))

    const { registerGitSync } = await import('./src/main/git-sync-app.ts')
    const { registerWindow } = await import('./src/main/state.ts')
    let ask
    const sender = { id: 18, send: (_channel, input) => { ask = input } }
    const window = { webContents: sender, on: () => {}, isDestroyed: () => false }
    registerWindow(window).workspace = { root }
    const event = { sender }
    const attempt = async (channel, ...args) => {
      effects.length = 0
      let reply, error
      try { reply = await handlers.get(channel)(event, ...args) }
      catch (caught) { error = caught.message }
      return { error, effects: [...effects], wait: reply?.wait }
    }
    const gitCall = input => attempt('git-sync:call', input)
    const settings = enabled => ({
      get: key => key === 'experimental.gitVaultSync' && enabled,
      set: async (_key, value) => effect('save wait', value),
    })
    registerGitSync(settings(false), () => {})
    const offUnknown = await gitCall({ action: 'other' })
    const offMalformedWait = await gitCall({ action: 'wait', value: [3] })
    const offStatus = await gitCall({ action: 'status' })
    const offInstall = await gitCall({ action: 'install-tools' })

    registerGitSync(settings(true), () => {})
    const onUnknown = await gitCall({ action: 'other' })
    const onMalformedWait = await gitCall({ action: 'wait', value: [3] })
    const onWait = await gitCall({ action: 'wait', value: 10 })

    const { askConfirm, registerConfirmIpc } = await import('./src/main/confirm-ask.ts')
    const unregister = registerConfirmIpc()
    const choice = askConfirm(window, {})
    const malformedDecision = await attempt('confirm:answer', ask.id, 'no')
    await attempt('confirm:answer', ask.id, true)
    const decided = await choice
    const choiceTwo = askConfirm(window, {})
    await attempt('confirm:answer', ask.id, false)
    const declined = await choiceTwo
    unregister()
    console.log(JSON.stringify({ offUnknown, offMalformedWait, offStatus, offInstall, onUnknown, onMalformedWait, onWait, malformedDecision, decided, declined }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
`

type Result = { effects: unknown[][]; error?: string; wait?: number }
type Probe = Record<'offUnknown' | 'offMalformedWait' | 'offStatus' | 'offInstall' | 'onUnknown' | 'onMalformedWait' | 'onWait' | 'malformedDecision', Result>
  & { decided: boolean; declined: boolean }

async function runProbe(): Promise<Probe> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error('Registrar IPC probe failed: ' + stderr)
  return JSON.parse(stdout)
}
let results: Promise<Probe> | undefined
const outcomes = () => results ??= runProbe()

test('Git sync rejects an invalid action before checking tools in both launch modes', async () => {
  const { offUnknown, onUnknown } = await outcomes()
  for (const result of [offUnknown, onUnknown]) {
    expect(result).toEqual({ error: expect.stringContaining('Check the Git sync action'), effects: [] })
  }
})

test('Git sync does not save a wait value received as a list', async () => {
  const { offMalformedWait, onMalformedWait, onWait } = await outcomes()
  for (const result of [onMalformedWait, offMalformedWait]) {
    expect(result).toEqual({ error: expect.stringContaining('Choose 1, 3 or 10 minutes'), effects: [] })
  }
  expect(onWait.wait).toBe(10)
  expect(onWait.effects).toContainEqual(['save wait', 10])
})

test('Git sync still reports status and has no installer to route to (ticket 13)', async () => {
  const { offStatus, offInstall } = await outcomes()
  expect(offStatus.wait).toBe(3)
  expect(offInstall).toEqual({ error: expect.stringContaining('Check the Git sync action'), effects: [], wait: undefined })
})

test('an ill-typed confirmation does not consume the pending decision', async () => {
  const { malformedDecision, decided, declined } = await outcomes()
  expect({ error: malformedDecision.error, decided, declined }).toEqual({
    error: expect.stringContaining('Check the confirmation answer'), decided: true, declined: false,
  })
})
