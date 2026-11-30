import { expect, test } from 'bun:test'

const channels = [
  'agent:prompt', 'approvals:respond', 'suggestions:apply', 'suggestions:discard',
  'changes:resolve', 'threads:run-skill', 'snapshot:checkpoint',
] as const

// Run the real handlers with local effect probes in place of the model, ledger and history.
const probe = String.raw`
  import { mock } from 'bun:test'
  import { EventEmitter } from 'node:events'
  import { appendFileSync, existsSync } from 'node:fs'
  import { mkdtemp, rm, writeFile } from 'node:fs/promises'
  import { tmpdir } from 'node:os'
  import { join } from 'node:path'
  import { electronMainStandIn, registerIpcForTest, settingsForIpcTest } from './tests/helpers/electron-main-stand-in.ts'

  const root = await mkdtemp(join(tmpdir(), 'wf-agent-mutation-ipc-'))
  const handlers = new Map()
  mock.module('electron', () => ({
    ...electronMainStandIn,
    app: { getPath: () => root, getVersion: () => '0.0.0-test', isPackaged: false },
    dialog: {}, clipboard: {}, shell: {},
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
  }))

  try {
    const [{ registerIpc }, { registerWindow }, { Workspace }] = await Promise.all([
      import('./src/main/ipc.ts'), import('./src/main/state.ts'), import('./src/main/workspace.ts'),
    ])
    const sender = Object.assign(new EventEmitter(), { id: 74, send: () => {} })
    const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false })
    state.workspace = new Workspace(root)
    await writeFile(join(root, 'note.md'), '# Original\n')
    let marker
    let calls = []
    const effect = (method, ...args) => {
      appendFileSync(marker, method + '\n')
      calls.push([method, ...args])
    }
    const agent = {
      primeCollectionDigest: async () => {},
      prompt: async (text, activeFile, dir) => { effect('prompt', text, activeFile, dir); return {} },
      resolveApproval: (id, approved) => { effect('approval', id, approved); return true },
      applySuggestion: async id => { effect('apply', id); return { text: '', isError: false } },
      discardSuggestion: async id => { effect('discard', id); return { suggestions: [] } },
      resolveChange: async (id, action, options) => { effect('resolve', id, action, options); return { applied: false } },
      checkpointFile: async path => { effect('checkpoint', path); return true },
    }
    state.agent = agent
    state.agentReady = Promise.resolve(agent)
    state.threads = {
      activeThreadId: () => 'thread',
      agentFor: () => agent,
      assertMaySend: () => {},
      noteUserText: async () => {},
      sendGuarded: (_agent, _id, send) => send(),
      paletteSkillRun: () => null,
      runSkillAsIs: async (name, path) => { effect('skill', name, path); return { threadId: 'thread' } },
    }
    state.changes = { get: async () => null }
    const router = { openFolder: async () => {}, openFile: async () => {}, recents: () => [], openRecent: async () => {} }
    await registerIpcForTest(registerIpc, router, await settingsForIpcTest(root), {})
    const invoke = (name, payload) => handlers.get(name)({ sender }, payload)

    const cases = [
      ['agent:prompt', { text: 5 }],
      ['agent:prompt', { text: 'Review', activeFile: join(root, 'note.md') }],
      ['agent:prompt', { text: '', activeFile: null, activeCollectionDir: '', paletteSkill: { id: 'launch' } }],
      ['approvals:respond', { id: 'approval', approved: 'false' }],
      ['suggestions:apply', 'x'.repeat(4097)],
      ['suggestions:discard', { id: 'suggestion' }],
      ['changes:resolve', { action: 'accept' }],
      ['changes:resolve', { id: 'change', action: 'undo' }],
      ['threads:run-skill', { skillName: 'review', activeFile: 7 }],
      ['snapshot:checkpoint', { auto: false }],
      ['snapshot:checkpoint', { path: join(root, 'note.md') }],
    ]
    const result = {}
    for (const [index, [channel, payload]] of cases.entries()) {
      marker = join(root, 'case-' + index + '.log')
      calls = []
      state.approvalOwners.set('approval', 'thread')
      let error = null
      try { await invoke(channel, payload) }
      catch (caught) { error = caught.message }
      const entry = {
        error,
        dispatched: calls.length,
        wrote: existsSync(marker),
        approvalOwner: state.approvalOwners.get('approval') ?? null,
      }
      ;(result[channel] ??= []).push(entry)
    }
    marker = join(root, 'valid.log')
    calls = []
    await invoke('agent:prompt', { text: 'Review', activeFile: null, activeCollectionDir: '' })
    await invoke('approvals:respond', { id: 'approval', approved: false })
    await invoke('suggestions:apply', 'suggestion')
    await invoke('suggestions:discard', 'suggestion')
    await invoke('changes:resolve', { id: 'change', action: 'accept', sweep: false, batchPath: 'note.md' })
    await invoke('threads:run-skill', { skillName: 'review', activeFile: null })
    await invoke('snapshot:checkpoint', { path: 'note.md' })
    const valid = calls
    marker = join(root, 'optional-fields.log')
    calls = []
    const optionalErrors = []
    for (const [channel, payload] of [
      ['changes:resolve', { id: 'change', action: 'accept', sweep: 'false', batchPath: 42 }],
      ['changes:resolve', { id: 'change', action: 'accept', batchPath: '../stale.md' }],
      ['snapshot:checkpoint', { path: 'note.md', auto: 'false' }],
    ]) {
      try { await invoke(channel, payload) }
      catch (error) { optionalErrors.push(error.message) }
    }
    console.log(JSON.stringify({ result, valid, optional: calls, optionalErrors }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
`

type Refusal = { error: string | null; dispatched: number; wrote: boolean; approvalOwner: string | null }
type Outcomes = { result: Record<string, Refusal[]>; valid: unknown[]; optional: unknown[]; optionalErrors: string[] }
let outcomes: Promise<Outcomes> | undefined

async function exerciseHandlers(): Promise<Outcomes> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`Agent mutation IPC probe failed: ${stderr}`)
  return JSON.parse(stdout)
}

for (const channel of channels) {
  test(`${channel} refuses malformed input before dispatch or write`, async () => {
    const { result } = await (outcomes ??= exerciseHandlers())
    expect(result[channel].length).toBeGreaterThan(0)
    for (const refusal of result[channel]) {
      expect(refusal).toEqual({
        error: expect.stringMatching(/^Invalid agent operation request\./),
        dispatched: 0,
        wrote: false,
        approvalOwner: 'thread',
      })
    }
  })
}

test('the agent handlers keep the values of valid bridge requests', async () => {
  const { valid } = await (outcomes ??= exerciseHandlers())
  expect(valid).toEqual([
    ['prompt', 'Review', null, ''],
    ['approval', 'approval', false],
    ['apply', 'suggestion'],
    ['discard', 'suggestion'],
    ['resolve', 'change', 'accept', { sweep: false, batchPath: 'note.md' }],
    ['skill', 'review', null],
    ['checkpoint', 'note.md'],
  ])
})

test('optional checkpoint and change metadata keeps its previous fallback and batch predicate', async () => {
  const { optional, optionalErrors } = await (outcomes ??= exerciseHandlers())
  expect(optionalErrors).toEqual([])
  expect(optional).toEqual([
    ['resolve', 'change', 'accept', {}],
    ['resolve', 'change', 'accept', { sweep: false, batchPath: '../stale.md' }],
    ['checkpoint', 'note.md'],
  ])
})
