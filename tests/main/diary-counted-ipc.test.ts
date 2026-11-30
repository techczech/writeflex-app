import { expect, test } from 'bun:test'

// Isolate the Electron module stand-in from other Bun tests while exercising the actual IPC handlers.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { electronMainStandIn, registerIpcForTest, settingsForIpcTest } from './tests/helpers/electron-main-stand-in.ts'
  import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
  import { join } from 'node:path'
  import { tmpdir } from 'node:os'
  import { EventEmitter } from 'node:events'
  const root = await mkdtemp(join(tmpdir(), 'wf-counted-ipc-'))
  const handlers = new Map()
  const sent = []
  const sender = Object.assign(new EventEmitter(), { id: 71, send: (channel, value) => sent.push([channel, value]) })
  const settingsSender = { id: 72 }
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => root, getVersion: () => '0.0.0-test', isPackaged: false },
    clipboard: {}, dialog: {}, shell: {},
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
  }))
  try {
    const [{ registerIpc }, { registerWindow }, { Workspace, atomicWriteSeams }, { countedSettingKey }] = await Promise.all([
      import('./src/main/ipc.ts'), import('./src/main/state.ts'), import('./src/main/workspace.ts'), import('./src/main/diary.ts'),
    ])
    const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false })
    state.workspace = new Workspace(root)
    const settings = await settingsForIpcTest(root)
    await registerIpcForTest(registerIpc, { openFolder: async () => {}, openFile: async () => {}, recents: () => [], openRecent: async () => {} }, settings, {}, {
      isSettingsSender: event => event.sender === settingsSender,
    })
    const changes = () => sent.filter(([channel]) => channel === 'collection:changed').length
    const results = []
    for (const [dir, channel, counted] of [
      ['command', 'diary:set-counted', false],
      ['undo', 'wf-settings-window:counted-reset', true],
      ['uncount', 'wf-settings-window:uncount', true],
    ]) {
      const path = join(root, dir, '_' + dir + '_INDEX.md')
      const key = countedSettingKey(root, dir)
      const original = (counted ? '---\r\ndiary: counted\r\n---\r\n\r\n' : '') + '# Index\r\n'
      const external = Buffer.from(original + '\r\nProse from another writer.\r\n')
      await mkdir(join(root, dir))
      await writeFile(path, original)
      if (counted) await settings.set(key, true, 'Counted Collection: ' + dir)
      const history = settings.changelog()
      const index = history.findIndex(entry => entry.key === key)
      const params = channel === 'wf-settings-window:counted-reset'
        ? { index, key, at: history[index].at } : { root, dir, counted: !counted }
      const invoke = async () => handlers.get(channel)({ sender: counted ? settingsSender : sender }, params)
      const notifications = changes()
      let staged = 0
      atomicWriteSeams.afterStage = async target => {
        if (target !== path || staged++) return
        await writeFile(path, external)
      }
      let failure = null
      try { await invoke() } catch (error) { failure = error.message } finally { delete atomicWriteSeams.afterStage }
      const refused = {
        bytes: (await readFile(path)).equals(external), failure, staged,
        history: JSON.stringify(settings.changelog()) === JSON.stringify(history),
        marked: settings.get(key) === true,
        notifications: changes() - notifications,
      }
      await invoke().catch(() => {})
      const disk = await readFile(path, 'utf8')
      const succeeded = {
        prose: disk.endsWith('# Index\r\n\r\nProse from another writer.\r\n'),
        marked: settings.get(key) === true,
        counted: disk.includes('diary: counted'),
        undone: settings.changelog().some(entry => entry.key === key && entry.reverted),
        notifications: changes() - notifications,
      }
      results.push({ dir, refused, succeeded })
    }
    console.log(JSON.stringify(results))
  } finally { await rm(root, { recursive: true, force: true }) }
`

test('Counted Collection IPC records and notifies only after a successful command, Settings reset or uncount', async () => {
  const child = Bun.spawn([process.execPath, '-e', probe], { cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe' })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  if (code !== 0) throw new Error(`Counted Collection IPC probe failed: ${stderr}`)
  expect(JSON.parse(stdout)).toEqual(['command', 'undo', 'uncount'].map(dir => ({
    dir,
    refused: {
      bytes: true, failure: expect.stringMatching(/Index Note changed on disk.*try again/i), staged: 1,
      history: true, marked: dir !== 'command', notifications: 0,
    },
    succeeded: { prose: true, marked: dir === 'command', counted: dir === 'command', undone: dir === 'undo', notifications: 1 },
  })))
})
