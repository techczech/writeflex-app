import { expect, test } from 'bun:test'

const channels = [
  'file:save', 'file:create', 'file:rename', 'file:move', 'file:duplicate',
  'file:trash', 'folder:create', 'folder:rename', 'folder:trash',
] as const

// Isolate the Electron stand-in and use the real IPC registrations and workspace.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { EventEmitter } from 'node:events'
  import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
  import { tmpdir } from 'node:os'
  import { join } from 'node:path'
  import { electronMainStandIn, registerIpcForTest, settingsForIpcTest } from './tests/helpers/electron-main-stand-in.ts'

  const profile = await mkdtemp(join(tmpdir(), 'wf-file-mutation-ipc-'))
  const handlers = new Map()
  let trashCalls = 0
  let notifications = 0
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => profile, getVersion: () => '0.0.0-test', isPackaged: false },
    dialog: {}, clipboard: {},
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
    shell: { trashItem: async () => { trashCalls++ } },
  }))

  async function tree(root, dir = '') {
    const entries = await readdir(join(root, dir), { withFileTypes: true })
    return (await Promise.all(entries.map(async entry => {
      const path = join(dir, entry.name)
      return entry.isDirectory()
        ? [[path, 'directory'], ...await tree(root, path)]
        : [[path, await readFile(join(root, path), 'base64')]]
    }))).flat().sort(([a], [b]) => a.localeCompare(b))
  }

  try {
    const [{ registerIpc }, { registerWindow }, { Workspace }] = await Promise.all([
      import('./src/main/ipc.ts'), import('./src/main/state.ts'), import('./src/main/workspace.ts'),
    ])
    const sender = Object.assign(new EventEmitter(), { id: 73, send: () => { notifications++ } })
    const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false })
    const router = { openFolder: async () => {}, openFile: async () => {}, recents: () => [], openRecent: async () => {} }
    await registerIpcForTest(registerIpc, router, await settingsForIpcTest(profile), {})

    const original = '# Original\n'
    const basis = { kind: 'disk', text: original }
    const cases = [
      ['file:save', () => ({ path: '../note.md', content: 'Replacement', basis })],
      ['file:save', () => ({ path: 'note.md', content: 1, basis })],
      ['file:create', () => ({ name: 'x'.repeat(4097) })],
      ['file:create', () => ({ name: 'new.md', directory: 7 })],
      ['file:rename', () => ({ path: 'note.md' })],
      ['file:move', () => ({ path: 'note.md', newPath: 'folder/note.md', collectionDir: '../folder' })],
      ['file:duplicate', root => ({ path: join(root, 'note.md') })],
      ['file:trash', root => ({ path: join(root, 'note.md') })],
      ['folder:create', () => ({ path: '../elsewhere' })],
      ['folder:rename', () => ({ path: 'folder', newName: 7 })],
      ['folder:trash', root => ({ path: join(root, 'folder') })],
    ]
    const result = {}
    for (const [index, [channel, payload]] of cases.entries()) {
      const root = join(profile, 'workspace-' + index)
      await mkdir(join(root, 'folder'), { recursive: true })
      await writeFile(join(root, 'note.md'), original)
      await writeFile(join(root, 'folder', 'keep.md'), 'Keep this\n')
      state.workspace = new Workspace(root)
      const before = await tree(profile)
      const startingTrash = trashCalls
      const startingNotifications = notifications
      let error = null
      try { await handlers.get(channel)({ sender }, payload(root)) }
      catch (caught) { error = caught.message }
      const entry = {
        error,
        unchanged: JSON.stringify(await tree(profile)) === JSON.stringify(before),
        trash: trashCalls - startingTrash,
        notifications: notifications - startingNotifications,
      }
      ;(result[channel] ??= []).push(entry)
    }
    console.log(JSON.stringify(result))
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
`

type Outcome = { error: string | null; unchanged: boolean; trash: number; notifications: number }
let outcomes: Promise<Record<string, Outcome[]>> | undefined

async function exerciseHandlers(): Promise<Record<string, Outcome[]>> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`File mutation IPC probe failed: ${stderr}`)
  return JSON.parse(stdout)
}

for (const channel of channels) {
  test(`${channel} refuses malformed input before any write or Trash call`, async () => {
    const results = await (outcomes ??= exerciseHandlers())
    expect(results[channel].length).toBeGreaterThan(0)
    for (const result of results[channel]) {
      expect(result).toEqual({
        error: expect.stringMatching(/^Invalid file operation request\./),
        unchanged: true,
        trash: 0,
        notifications: 0,
      })
    }
  })
}
