import { expect, test } from 'bun:test'

// Exercise the real main-process registrations in a subprocess isolated from other Electron mocks.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { EventEmitter } from 'node:events'
  import { mkdtemp, rm, writeFile } from 'node:fs/promises'
  import { tmpdir } from 'node:os'
  import { join } from 'node:path'
  import { electronMainStandIn, registerIpcForTest, settingsForIpcTest } from './tests/helpers/electron-main-stand-in.ts'

  const root = await mkdtemp(join(tmpdir(), 'wf-typed-ipc-'))
  const handlers = new Map()
  let effects = []
  const effect = (...args) => effects.push(args)
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => root, getVersion: () => '0.0.0-test', isPackaged: false },
    dialog: {}, clipboard: {}, shell: { showItemInFolder: path => effect('reveal', path) },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
  }))
  try {
    const named = await import('./src/main/save-version.ts')
    mock.module('./src/main/save-version.ts', () => ({
      ...named,
      saveNamedVersion: async ({ path, name, changeIds, note }) => { effect('save-version', { path, name, changeIds, note }); return {} },
    }))
    const diary = await import('./src/main/diary.ts')
    mock.module('./src/main/diary.ts', () => ({
      ...diary,
      isCountedCollection: async (_ws, dir) => { effect('counted', dir); return false },
      setCollectionCounted: async (_ws, dir, value) => { effect('set-counted', dir, value); return null },
    }))
    const moves = await import('./src/main/version-moves.ts')
    mock.module('./src/main/version-moves.ts', () => ({
      ...moves,
      waitingVersionHistory: () => { effect('waiting-history'); return [] },
      undoVersionMap: (_root, id) => effect('undo-history', id),
      pendingHistoryAttachment: (_root, path) => effect('pending-history', path),
    }))
    mock.module('./src/main/fetch-title.ts', () => ({
      fetchLinkTitle: async url => { effect('fetch-title', url); return null },
    }))
    const core = await import('@bridle/core')
    mock.module('@bridle/core', () => ({
      ...core, SnapshotStore: { open: async () => { effect('checkpoint'); throw new Error('Checkpoint reached in fixture.') } },
    }))
    const declarations = await import('./src/main/folio-declaration.ts')
    mock.module('./src/main/folio-declaration.ts', () => ({
      ...declarations, folioDeclaration: () => ({ isFolio: true }),
    }))
    const conversion = await import('./src/main/folio-conversion.ts')
    mock.module('./src/main/folio-conversion.ts', () => ({
      ...conversion, turnBackIntoCollection: async (_ws, dir) => { effect('turn-back', dir); return [] },
    }))
    const confirm = await import('./src/main/confirm-ask.ts')
    mock.module('./src/main/confirm-ask.ts', () => ({
      ...confirm, askConfirm: async () => true,
    }))
    const read = await import('./src/main/guarded-document-read.ts')
    const readBytes = read.readDocumentBytesGuarded
    mock.module('./src/main/guarded-document-read.ts', () => ({
      ...read,
      readDocumentBytesGuarded: async (...args) => {
        effect('naming-read', args[1])
        return readBytes(...args)
      },
    }))
    const [{ registerIpc }, { registerWindow }, { Workspace }, { AmbientState }] = await Promise.all([
      import('./src/main/ipc.ts'), import('./src/main/state.ts'), import('./src/main/workspace.ts'), import('./src/main/ambient.ts'),
    ])
    delete process.env.WRITEFLEX_E2E
    const text = '# Note\n'
    await writeFile(join(root, 'note.md'), text)
    const sender = Object.assign(new EventEmitter(), {
      id: 77,
      send: (channel, payload) => {
        effect(channel, payload)
        if (channel === 'folio:flush-requested') {
          handlers.get('folio:flush-result')({ sender }, { id: payload.id, saved: true })
        }
      },
    })
    const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false })
    const ws = new Workspace(root)
    state.workspace = ws
    state.ambient = new AmbientState(root)
    state.threads = {
      activate: async id => effect('activate', id),
      close: async id => effect('close', id),
      openSkillThread: async (name, launch) => { effect('open-skill', name, launch); return { id: 'thread' } },
      retirePaletteSkill: id => effect('retire-skill', id),
      paletteSkillIsCurrent: () => false,
      activeRecord: () => null,
      activeBootError: () => null,
      activeModelChoice: () => ({ candidates: [] }),
      activeModelNotice: () => null,
      chooseModel: async (...args) => effect('choose-model', ...args),
      setThinking: async level => effect('thinking', level),
    }
    state.agent = { readSnapshotContent: async id => { effect('snapshot', id); return null } }
    const validChange = {
      path: 'note.md', provenance: 'writer', editClass: 'content', summary: 'Your rewrite',
      oldText: 'Note', newText: 'A note', isCorrection: false,
    }
    const reached = (name) => async (...args) => { effect(name, ...args); throw new Error('Operation reached in fixture.') }
    state.changes = {
      add: reached('add-change'), updateWriterChange: reached('update-change'),
      setReviewStatus: reached('set-status'), setEditClass: reached('set-class'),
      list: async scope => { effect('list-changes', scope); return [] },
    }
    state.versions = {
      rename: reached('name-version'),
      list: async scope => { effect('list-versions', scope); return [] },
    }
    state.scraps = {
      add: reached('add-scrap'), remove: reached('remove-scrap'),
      toggleDone: reached('toggle-scrap'), setColour: reached('colour-scrap'), list: reached('list-scraps'),
    }
    const settings = await settingsForIpcTest(root)
    settings.pin = path => effect('pin', path)
    settings.unpin = path => effect('unpin', path)
    settings.isPinned = path => path === root
    settings.setPersisted = async (key, value, label, options) => effect('setting', key, value, label, options)
    const router = {
      openFolder: async () => {}, openFile: async () => {}, recents: () => [],
      openRecent: async (_state, ...args) => effect('open-recent', ...args),
    }
    await registerIpcForTest(registerIpc, router, settings, {})
    const invoke = (channel, ...args) => handlers.get(channel)({ sender }, ...args)
    const piece = await invoke('collection:new-piece', { dir: '' })
    const oldPiece = (await ws.readFile(piece)).content
    const { naming } = await invoke('file:save', {
      path: piece, content: '# A fresh title\n', basis: { kind: 'disk', text: oldPiece },
    })
    if (!naming) throw new Error('Fixture did not produce a naming candidate.')
    const readFile = ws.readFile.bind(ws)
    ws.readFile = path => { effect('read', path); return readFile(path) }
    ws.search = async (...args) => { effect('search', ...args); return [] }
    const basis = { kind: 'disk', text }

    const cases = {
      'agent:set-model': ['agent:set-model', { provider: 3, modelId: 'example' }],
      'agent:set-thinking': ['agent:set-thinking', 'maximum'],
      'threads:activate': ['threads:activate', 7],
      'threads:close': ['threads:close', false],
      'threads:open-skill': ['threads:open-skill', 7],
      'threads:open-skill launch': ['threads:open-skill', 'review', false],
      'threads:open-skill id': ['threads:open-skill', 'review', { id: 7, root }],
      'threads:open-skill root': ['threads:open-skill', 'review', { id: 'run://7', root: 7 }],
      'threads:open-skill scoped': ['threads:open-skill', 'review', { id: 'run://7', root, scope: { activeFile: 'note.md', activeCollectionDir: '' } }],
      'threads:open-skill stale': ['threads:open-skill', 'review', { id: 'run://7', root: join(root, 'previous') }],
      'threads:retire-palette-skill': ['threads:retire-palette-skill', 7],
      'threads:retire-palette-skill tab ID': ['threads:retire-palette-skill', 'run://7'],
      'workspace:open-recent': ['workspace:open-recent', 7],
      'workspace:open-recent options': ['workspace:open-recent', root, { newWindow: 'yes' }],
      'workspace:pin': ['workspace:pin', 7],
      'workspace:pin omitted': ['workspace:pin'],
      'workspace:unpin': ['workspace:unpin', false],
      'workspace:unpin omitted': ['workspace:unpin'],
      'web:fetch-title': ['web:fetch-title', 7],
      'wf-settings:set': ['wf-settings:set', { key: 'editor.typewriter', value: [], label: 'Typewriter' }],
      'wf-settings:set options': ['wf-settings:set', { key: 'editor.typewriter', value: true, label: 'Typewriter', log: 7 }],
      'diary:set-counted': ['diary:set-counted', { root: 7, dir: '', counted: true }],
      'diary:set-counted omitted': ['diary:set-counted', { counted: true }],
      'changes:add': ['changes:add', { ...validChange, summary: 7 }],
      'changes:add options': ['changes:add', { ...validChange, category: 7, reviewerLabel: false }],
      'changes:add anchor': ['changes:add', { ...validChange, anchor: { from: 7, to: '9' } }],
      'changes:update-writer': ['changes:update-writer', { id: 7, input: validChange }],
      'changes:set-status': ['changes:set-status', { id: 'change', status: 'done' }],
      'changes:classify': ['changes:classify', { id: 'change', editClass: 'style' }],
      'changes:save-version': ['changes:save-version', { path: 'note.md', changeIds: [7], name: 'Review' }],
      'changes:save-version options': ['changes:save-version', { path: 'note.md', changeIds: [], name: 'Review', note: 7 }],
      'versions:rename': ['versions:rename', { id: 'version', name: 7 }],
      'versions:restore': ['versions:restore', { path: 7, snapshotId: 'entry', basis }],
      'versions:restore selectors': ['versions:restore', { path: 'note.md', id: false, snapshotId: 'entry', basis }],
      'versions:attach': ['versions:attach', { from: 7, to: 'note.md' }],
      'versions:undo-attachment': ['versions:undo-attachment', 7],
      'collection:add-tags': ['collection:add-tags', { path: 'note.md', tags: ['draft', 7] }],
      'collection:add-tags scope': ['collection:add-tags', { dir: 'another-folder', path: 'note.md', tags: ['draft'] }],
      'collection:set-status': ['collection:set-status', { path: 'note.md', status: 7 }],
      'folio:turn-back': ['folio:turn-back', { dir: 7 }],
      'folio:turn-back options': ['folio:turn-back', { dir: '', requestId: '1' }],
      'scraps:add': ['scraps:add', { origin: 'note.md', text: 7 }],
      'scraps:remove': ['scraps:remove', 7],
      'scraps:set-colour': ['scraps:set-colour', { id: 'a', colour: 7 }],
      'scraps:toggle-done': ['scraps:toggle-done', 7],
      'file:auto-name': ['file:auto-name', { path: piece, id: naming.id, newPath: 7, collisions: [] }],
      'file:auto-name-plan': ['file:auto-name-plan', null],
      'file:undo-auto-name': ['file:undo-auto-name', { path: 7, oldPath: piece }],
      'file:rename-repair-paths': ['file:rename-repair-paths', { path: 'note.md', newName: 'draft.md', directory: 7 }],
      'app:show-item': ['app:show-item', 7],
      'file:read': ['file:read', 7],
      'file:read-editor': ['file:read-editor', 7, root],
      'file:read-editor stale': ['file:read-editor', 7, join(root, 'previous')],
      'file:reveal': ['file:reveal', { path: 7 }],
      'frontmatter:read': ['frontmatter:read', 7],
      'jumps:scan': ['jumps:scan', { scope: 'other' }],
      'collection:links': ['collection:links', { dir: '', from: 'note.md', content: 7 }],
      'scraps:list': ['scraps:list', { origin: 7 }],
      'versions:attachment-suggestions': ['versions:attachment-suggestions', 7],
      'versions:attachment-undo': ['versions:attachment-undo', 7],
      'versions:compare': ['versions:compare', { path: 'note.md', fromId: 7, toId: 'working' }],
      'versions:content': ['versions:content', { path: 7, snapshotId: 'entry' }],
      'workspace:search': ['workspace:search', 7],
    }
    const results = {}
    for (const [name, [channel, ...args]] of Object.entries(cases)) {
      effects = []
      let reply
      let error
      try { reply = await invoke(channel, ...args) }
      catch (caught) { error = caught.message }
      results[name] = { effects, reply, error }
    }
    console.log(JSON.stringify(results))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
`

type Outcome = { effects: unknown[][]; reply?: unknown; error?: string }

async function runProbe(): Promise<Record<string, Outcome>> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error('Typed IPC probe failed: ' + stderr)
  return JSON.parse(stdout)
}

let outcomes: Promise<Record<string, Outcome>> | undefined
const resultFor = async (name: string) => (await (outcomes ??= runProbe()))[name]

const refusals = {
  'agent:set-model': 'the model provider',
  'agent:set-thinking': 'the thinking level',
  'threads:activate': 'the thread ID',
  'threads:close': 'the thread ID',
  'threads:open-skill': 'the skill name',
  'threads:open-skill launch': 'the request',
  'threads:open-skill id': 'the palette run ID',
  'threads:open-skill root': 'the Workspace folder',
  'threads:retire-palette-skill': 'the palette run ID',
  'workspace:open-recent': 'the Workspace folder',
  'workspace:pin': 'the Workspace folder',
  'workspace:unpin': 'the Workspace folder',
  'wf-settings:set': 'the setting name, label and value',
  'diary:set-counted': 'the Workspace folder',
  'changes:add': 'the change text and edit details',
  'changes:add anchor': 'the edit selection',
  'changes:update-writer': 'the change ID',
  'changes:set-status': 'the review status',
  'changes:classify': 'the edit class',
  'changes:save-version': 'the selected changes',
  'versions:rename': 'the version name',
  'versions:restore': 'the document path',
  'versions:restore selectors': 'the version ID',
  'versions:attach': 'the source document path',
  'versions:undo-attachment': 'the attachment ID',
  'collection:add-tags': 'the tags',
  'collection:add-tags scope': 'the Collection folder and document path',
  'collection:set-status': 'the Collection status',
  'folio:turn-back': 'the Folio folder',
  'scraps:add': 'the scrap text',
  'scraps:remove': 'the scrap ID',
  'scraps:set-colour': 'the scrap colour',
  'scraps:toggle-done': 'the scrap ID',
  'file:auto-name': 'the new document path',
  'file:undo-auto-name': 'the document path',
  'file:rename-repair-paths': 'the destination folder',
  'app:show-item': 'the item path',
  'file:read': 'the document path',
  'file:reveal': 'the item path',
  'frontmatter:read': 'the document path',
  'collection:links': 'the document text',
  'versions:attachment-suggestions': 'the document path',
  'versions:attachment-undo': 'the document path',
  'versions:compare': 'the starting version',
} as const

for (const [channel, field] of Object.entries(refusals)) {
  test(channel + ' checks ' + field + ' before calling the operation', async () => {
    expect(await resultFor(channel)).toEqual({ effects: [], error: expect.stringContaining('Check ' + field + '.') })
  })
}

test('malformed optional change labels leave the edit itself intact', async () => {
  const result = await resultFor('changes:add options')
  expect(result.effects).toEqual([['add-change', expect.objectContaining({
    path: 'note.md', oldText: 'Note', newText: 'A note', category: null,
  })]])
  expect(result.effects[0][1]).not.toHaveProperty('reviewerLabel')
})

test('a malformed optional note still saves the requested version', async () => {
  expect(await resultFor('changes:save-version options')).toEqual({
    effects: [
      ['save-version', { path: 'note.md', name: 'Review', changeIds: [] }],
      ['changes:changed', null], ['versions:changed', null],
    ],
    reply: {},
  })
})

test('a malformed optional request ID still completes the Folio turn-back', async () => {
  const result = await resultFor('folio:turn-back options')
  expect(result.reply).toBe(true)
  expect(result.effects).toContainEqual(['turn-back', ''])
  expect(result.effects).toContainEqual(['folio:turn-back-finished', null])
})

test('omitted targets and malformed presentation or logging options retain their defaults', async () => {
  expect((await resultFor('workspace:open-recent options')).effects).toEqual([
    ['open-recent', expect.any(String), { newWindow: false }],
  ])
  expect((await resultFor('workspace:pin omitted')).effects).toEqual([['pin', expect.any(String)]])
  expect((await resultFor('workspace:unpin omitted')).effects).toEqual([['unpin', expect.any(String)]])
  expect((await resultFor('diary:set-counted omitted')).effects).toEqual([['counted', ''], ['set-counted', '', true]])
  expect((await resultFor('wf-settings:set options')).effects[0]).toEqual([
    'setting', 'editor.typewriter', true, 'Typewriter', { log: true },
  ])
})

test('palette launch and retirement accept URI-shaped IDs and leave stale launches untouched', async () => {
  expect((await resultFor('threads:open-skill scoped')).effects).toEqual([
    ['open-skill', 'review', { id: 'run://7', run: expect.objectContaining({ activeFile: 'note.md', activeCollectionDir: '' }) }],
  ])
  expect(await resultFor('threads:open-skill stale')).toEqual({ effects: [], reply: null })
  expect((await resultFor('threads:retire-palette-skill tab ID')).effects).toEqual([['retire-skill', 'run://7']])
})

for (const [name, reply] of Object.entries({
  'web:fetch-title': null,
  'file:auto-name-plan': null,
  'file:read-editor': { kind: 'unavailable' },
  'file:read-editor stale': { kind: 'stale' },
  'jumps:scan': [],
  'scraps:list': [],
  'versions:content': null,
  'workspace:search': { matches: [], total: 0 },
})) {
  test(name + ' preserves the empty or unavailable view result', async () => {
    expect(await resultFor(name)).toEqual({ effects: [], reply })
  })
}
