import { expect, test } from 'bun:test'

// The real main-process registrations, with isolated stand-ins at the effect boundaries.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { EventEmitter } from 'node:events'
  import { mkdtemp, rm, writeFile } from 'node:fs/promises'
  import { tmpdir } from 'node:os'
  import { join } from 'node:path'
  import { electronMainStandIn, registerIpcForTest, settingsForIpcTest } from './tests/helpers/electron-main-stand-in.ts'

  const root = await mkdtemp(join(tmpdir(), 'wf-remaining-ipc-'))
  const handlers = new Map()
  let effects = []
  const effect = (...args) => effects.push(args)
  const registrar = { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) }
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => root, getVersion: () => '0.0.0-test', isPackaged: false },
    dialog: { showSaveDialog: async () => { effect('dialog'); return { canceled: true } } },
    clipboard: {}, shell: {}, ipcMain: registrar,
  }))
  try {
    const sync = await import('./src/main/git-sync-app.ts')
    mock.module('./src/main/git-sync-app.ts', () => ({
      ...sync,
      changeGitSyncPreference: async (id, value) => { effect('sync', id, value) },
    }))
    const tools = await import('./src/main/developer-tools.ts')
    mock.module('./src/main/developer-tools.ts', () => ({
      ...tools,
      developerToolsPresent: async () => { effect('status'); return true },
    }))
    const folio = await import('./src/main/requested-folio-version-save.ts')
    mock.module('./src/main/requested-folio-version-save.ts', () => ({
      ...folio,
      folioVersionSaveWithApproval: () => async (input) => { effect('save', input); return {} },
    }))

    const [{ registerIpc }, { registerWindow }, { Workspace }, { registerScratchpadIpc }, { registerSharingPieceIpc }] = await Promise.all([
      import('./src/main/ipc.ts'), import('./src/main/state.ts'), import('./src/main/workspace.ts'),
      import('./src/main/scratchpad-ipc.ts'), import('./src/main/sharing-piece-ipc.ts'),
    ])
    delete process.env.WRITEFLEX_E2E
    await writeFile(join(root, 'note.md'), '# Note\n')
    const sender = Object.assign(new EventEmitter(), { id: 76, send: () => {} })
    const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false })
    const workspace = new Workspace(root)
    const readFile = workspace.readFile.bind(workspace)
    workspace.readFile = (path) => { effect('read', path); return readFile(path) }
    state.workspace = workspace
    state.agent = {}
    state.versions = {}
    state.changes = {}
    const router = { openFolder: async () => {}, openFile: async () => {}, recents: () => [], openRecent: async () => {} }
    await registerIpcForTest(registerIpc, router, await settingsForIpcTest(root), {}, { isSettingsSender: event => event.sender === sender })
    const { configureScratchLiveReader } = await import('./src/main/scratchpad-inventory.ts')
    configureScratchLiveReader(null) // This fixture has no live editor buffers.
    registerScratchpadIpc(registrar, {
      stateForSender: () => ({
        workspace,
        scratchpad: {
          addText: async input => { effect('addText', input); return {} },
          get: async id => { effect('get', id); return {} },
          prepareWidgetPreview: async () => ({ ok: true }),
        },
      }),
      announce: () => effect('announce'),
    })
    const shareId = 'example-share'
    const success = { ok: true, view: { links: [] } }
    registerSharingPieceIpc(registrar, {
      records: () => [{ kind: 'piece', root, path: 'note.md', shareId }],
      effectiveAccess: () => ({}),
      view: () => success.view,
      make: async (_root, _path, input) => { effect('make', input); return success },
      setComments: async (id, comments) => { effect('comments', id, comments); return success },
    }, { isAppWindow: () => true, rootFor: () => root, openExternal: () => {} })
    const invoke = (channel, payload) => handlers.get(channel)({ sender }, payload)
    await invoke('sharing:open', 'note.md')
    const id = 'a'.repeat(64)
    const cases = {
      'export:choose': ['export:choose', { scope: 'document', path: 'note.md', format: 'html' }],
      'folio-version-save:save': ['folio-version-save:save', { dir: '', name: 'Review', expect: 42 }],
      'scratchpad:send-text': ['scratchpad:send-text', { root, origin: '', markdown: 'Text' }],
      'scratchpad:prepare-widget-preview': ['scratchpad:prepare-widget-preview', { root, id: '' }],
      'sharing:make': ['sharing:make', { path: 'note.md', comments: 'yes' }],
      'sharing:set-comments': ['sharing:set-comments', { shareId, comments: 'off' }],
      'wf-settings-window:git-sync': ['wf-settings-window:git-sync', { id, value: { enabled: true, wait: '3' } }],
      'wf-settings-window:git-tools': ['wf-settings-window:git-tools', 'refresh'],
      widgetBadMatch: ['scratchpad:prepare-widget-preview', { root, id: 7, origin: 'note.md', markdown: 'Widget', from: 0, to: 6 }],
      widgetBadSpan: ['scratchpad:prepare-widget-preview', { root, origin: 'note.md', markdown: 'Widget', from: '0', to: 6 }],
      shareMissingComments: ['sharing:make', { path: 'note.md' }],
      exportPiece: ['export:choose', { scope: 'piece', path: 'note.md', format: 'html', dir: 7 }],
      folioOptions: ['folio-version-save:save', { dir: '', name: 'Review', note: 7, includeUnlisted: 'no' }],
      folioMatch: ['folio-version-save:save', { dir: '', name: 'Review', expect: 'seen' }],
      scratchOptions: ['scratchpad:send-text', { root, origin: 'note.md', markdown: 'Text', heading: 7 }],
      shareOptions: ['sharing:make', { path: 'note.md', comments: true, name: 7, notes: 'unknown' }],
      syncWait: ['wf-settings-window:git-sync', { id, value: { wait: 3 } }],
      toolsStatus: ['wf-settings-window:git-tools', 'status'],
      toolsCheck: ['wf-settings-window:git-tools', 'check'],
    }
    const results = {}
    for (const [name, [channel, payload]] of Object.entries(cases)) {
      effects = []
      let reply
      let error
      try { reply = await invoke(channel, payload) }
      catch (caught) { error = caught.message }
      results[name] = { effects, reply, error }
    }
    console.log(JSON.stringify(results))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
`

type Outcome = { effects: unknown[][]; reply?: unknown; error?: string }
let outcomes: Promise<Record<string, Outcome>> | undefined

async function runProbe(): Promise<Record<string, Outcome>> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`IPC input probe failed: ${stderr}`)
  return JSON.parse(stdout)
}

const resultFor = async (name: string) => (await (outcomes ??= runProbe()))[name]

const refusals: Record<string, Partial<Outcome>> = {
  'export:choose': { error: expect.stringContaining('Check what to export') },
  'folio-version-save:save': { error: expect.stringContaining('Check the version preview') },
  'scratchpad:send-text': { reply: { ok: false, error: expect.stringContaining('Check the document path') } },
  'scratchpad:prepare-widget-preview': { reply: { ok: false, error: expect.stringContaining('Check the Scratchpad item') } },
  'sharing:make': { reply: expect.objectContaining({ ok: false, problem: expect.objectContaining({ fix: expect.stringContaining('Check the comments setting') }) }) },
  'sharing:set-comments': { reply: expect.objectContaining({ ok: false, problem: expect.objectContaining({ fix: expect.stringContaining('Check the comments setting') }) }) },
  'wf-settings-window:git-sync': { error: expect.stringContaining('Choose 1, 3 or 10 minutes') },
  'wf-settings-window:git-tools': { error: expect.stringContaining('Check the Git tools action') },
}

for (const [channel, refusal] of Object.entries(refusals)) {
  test(`${channel} refuses malformed input before calling the operation`, async () => {
    expect(await resultFor(channel)).toEqual({ effects: [], ...refusal })
  })
}

test('valid requests retain existing routes, optional defaults and Folio matching', async () => {
  expect((await resultFor('exportPiece')).effects).toEqual([['read', 'note.md'], ['dialog']])
  expect((await resultFor('folioOptions')).effects).toEqual([['save', { dir: '', name: 'Review', includeUnlisted: true }]])
  expect((await resultFor('folioMatch')).effects).toEqual([['save', { dir: '', name: 'Review', includeUnlisted: true, expectFingerprint: 'seen' }]])
  expect((await resultFor('scratchOptions')).effects).toEqual([['addText', { origin: 'note.md', markdown: 'Text', how: 'copy', by: 'writer', heading: null }], ['announce']])
  expect((await resultFor('shareOptions')).effects).toEqual([['make', { name: null, comments: true, notes: 'private' }]])
  expect((await resultFor('syncWait')).effects).toEqual([['sync', 'a'.repeat(64), { wait: 3 }]])
  expect((await resultFor('toolsStatus')).effects).toEqual([['status']])
  // Ticket 13: no installer and no Check again; a fault clears only with a reinstalled or updated WriteFlex.
  expect((await resultFor('toolsCheck')).error).toContain('Check the Git tools action')
})

test('widget previews refuse a bad match or span before reading document inventory', async () => {
  expect(await resultFor('widgetBadMatch')).toEqual({
    effects: [], reply: { ok: false, error: expect.stringContaining('Check the Scratchpad item') },
  })
  expect(await resultFor('widgetBadSpan')).toEqual({
    effects: [], reply: { ok: false, error: expect.stringContaining('Check the widget text and selection') },
  })
})

test('making a link with the comments setting omitted still defaults to off', async () => {
  expect((await resultFor('shareMissingComments')).effects).toEqual([['make', { name: null, comments: false, notes: 'private' }]])
})
