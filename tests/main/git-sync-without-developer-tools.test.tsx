/**
 * Ticket 13 (docs/plans/disk-writes-2026-11/tickets/13-writeflex-ships-its-own-git.md), tests 3 and 4. On macOS WriteFlex
 * runs only its own Git, Git LFS and gitleaks. When one of them is missing or cannot run, the app's whole Git sync
 * journey (open the vault at launch, the Sync tab's checks, every button, saves, the once-a-second tick, Settings and
 * quit) starts no Git process at all, falls back to no other Git, and the Sync tab names the tool. With them in place
 * the journey runs the bundled Git and never Apple's `/usr/bin` stubs (git, xcrun, python3) or `xcode-select`. Each
 * case runs in its own Bun process because the probe mocks `electron` and `node:child_process` for it.
 */
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { GitMark, GitPanel } from '../../src/renderer/src/sync/GitSync'
import { bundledToolSentence, pendingUnknownSentence, type GitView } from '../../src/shared/git-sync-view'
import { gitRefusal } from '../../src/backup-helper/git-refusal'
import { bundledGit, bundledEnv, bundledGitleaksFolder, standInGitFolder } from '../helpers/bundled-git'

const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
const git = (cwd: string, ...args: string[]) => execFileSync(bundledGit, args, { cwd, env: { ...gitEnv, ...bundledEnv }, stdio: 'pipe' }).toString().trim()

const probe = String.raw`
  import { mock } from 'bun:test'
  import * as original from 'node:child_process'
  // A copy: the mock below updates the module namespace in place, and the spy must reach the real functions.
  const real = { ...original }
  import { EventEmitter } from 'node:events'
  import { createHash } from 'node:crypto'
  import { renameSync } from 'node:fs'
  import { join } from 'node:path'
  import { electronMainStandIn } from './tests/helpers/electron-main-stand-in.ts'
  const { scratch, vault, gitFolder, gitleaksFolder, wrapper, mode } = JSON.parse(process.env.WF_PROBE)
  const started = [], marks = {}
  const spy = (name) => (...args) => { started.push([String(args[0]), ...(Array.isArray(args[1]) ? args[1].map(String) : [])]); return real[name](...args) }
  const child = { ...real, spawn: spy('spawn'), spawnSync: spy('spawnSync'), execFile: spy('execFile'), execFileSync: spy('execFileSync'), exec: spy('exec'), execSync: spy('execSync') }
  mock.module('node:child_process', () => ({ ...child, default: child }))
  mock.module('child_process', () => ({ ...child, default: child }))
  const handlers = new Map()
  mock.module('electron', () => ({ ...electronMainStandIn, app: { getPath: () => scratch, getVersion: () => '0.0.0-test', isPackaged: false }, ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) } }))
  const tools = await import('./src/main/developer-tools.ts')
  tools.developerToolsSeams.git = gitFolder
  tools.developerToolsSeams.gitleaks = gitleaksFolder
  tools.developerToolsSeams.platform = 'darwin'
  const { SettingsStore } = await import('./src/main/settings.ts')
  const { registerWindow } = await import('./src/main/state.ts')
  const { registerGitSync, gitSyncSaved, changeGitSyncPreference } = await import('./src/main/git-sync-app.ts')
  const { humanAuthorForWorkspace } = await import('./src/main/versions.ts')
  const { createGitVaultSync } = await import('./src/main/git-vault-sync.ts')
  const settings = new SettingsStore(join(scratch, 'settings.json'))
  await settings.set('experimental.gitVaultSync', true, 'test', { log: false })
  const id = createHash('sha256').update(vault).digest('hex')
  // Sync was on for this vault before (another session, or a bundle damaged since): it must still not run.
  await settings.set('git-vault-sync.enabled.' + id, mode !== 'vanish', 'test')
  await settings.updateSyncVault(id, { path: vault, enabled: mode !== 'vanish' })
  if (mode === 'no-scanner') {
    const enabled = await createGitVaultSync({ settings }).setEnabled(vault, true)
    if (!enabled.enabled || enabled.reason) throw new Error('The scanner-outage fixture could not pin the vault')
  }
  const sender = Object.assign(new EventEmitter(), { id: 41, send(channel, input) {
    if (channel === 'git-sync:prepare') queueMicrotask(() => handlers.get('git-sync:buffers')({ sender }, { ...input, paths: [] }))
  } })
  const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false, isFocused: () => true })
  state.workspace = { root: vault, recordOwnWrite: () => {}, exclusiveAll: (work) => work() }
  const lifecycle = registerGitSync(settings, () => {})
  lifecycle.start()
  const call = (action, value) => handlers.get('git-sync:call')({ sender }, { action, value })
  const summary = (v) => ({ discovery: v.discovery.state, gitFolder: v.gitFolder, enabled: v.result.enabled, paused: v.paused === true })
  const views = {}, out = { started, marks, views }
  const opened = await call('open')
  views.open = summary(opened); out.reason = opened.discovery.reason
  if (mode === 'missing' || mode === 'unrunnable') {
    views.status = summary(await call('status'))
    for (const action of ['enable', 'fetch', 'send', 'wait', 'check-large-files']) views[action] = summary(await call(action, action === 'wait' ? 10 : undefined))
    gitSyncSaved(vault, 'draft.md')
    try { await changeGitSyncPreference(id, { enabled: true }); out.turnOn = 'accepted' } catch (error) { out.turnOn = error.message }
    out.author = await humanAuthorForWorkspace(vault)
    await new Promise((resolve) => setTimeout(resolve, 1300))
    // Neither surface can complete the history handover without Git.
    try { await changeGitSyncPreference(id, { enabled: false }); out.settingsOff = 'accepted' } catch (error) { out.settingsOff = error.message }
    out.enabledAfterSettings = settings.get('git-vault-sync.enabled.' + id)
    // No preference is changed while the handover is impossible.
    const off = await call('disable')
    out.turnOffProblem = off.turnOffProblem
    views.afterOff = summary(off); out.unsentAtDisable = off.unsentAtDisable
    out.enabledAfterOff = settings.get('git-vault-sync.enabled.' + id)
    out.pendingAfterOff = settings.get('git-vault-sync.release-pending.' + id)
    await lifecycle.stop()
  } else if (mode === 'no-scanner') {
    out.reason = opened.toolFault
    const send = await call('send')
    out.sendReason = send.result.reason
    const off = await call('disable-keep')
    out.enabledAfterOff = settings.get('git-vault-sync.enabled.' + id)
    out.unsentAtDisable = off.unsentAtDisable
    await lifecycle.stop()
  } else if (mode === 'present') {
    views.status = summary(await call('status'))
    out.author = await humanAuthorForWorkspace(vault)
    await lifecycle.stop()
  } else {
    out.authorBefore = await humanAuthorForWorkspace(vault)
    await new Promise((resolve) => setTimeout(resolve, 300))
    // WriteFlex's own Git disappears while the app runs (a damaged or half-replaced app): the earlier answer must not be trusted.
    renameSync(wrapper, wrapper + '.gone')
    marks.vanished = started.length
    out.author = await humanAuthorForWorkspace(vault)
    const after = await call('status')
    views.after = summary(after); out.reasonAfter = after.discovery.reason
    views.enable = summary(await call('enable'))
    await lifecycle.stop()
  }
  console.log(JSON.stringify(out))
  process.exit(0)
`

type Probe = {
  started: string[][]; marks: Record<string, number>; views: Record<string, { discovery: string; gitFolder: boolean; enabled: boolean; paused: boolean }>
  reason?: string; reasonAfter?: string; turnOn?: string; settingsOff?: string; turnOffProblem?: string; sendReason?: unknown; author: { name: string }; authorBefore?: { name: string }
  enabledAfterSettings?: unknown; enabledAfterOff?: unknown; pendingAfterOff?: unknown; unsentAtDisable?: { unknown?: boolean }
}

async function journey(mode: 'missing' | 'unrunnable' | 'no-scanner' | 'present' | 'vanish') {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wf-bundled-git-')))
  try {
    const vault = join(scratch, 'vault'), remote = join(scratch, 'remote.git')
    git(scratch, 'init', '--bare', '--initial-branch=main', remote)
    git(scratch, 'clone', remote, vault)
    git(vault, 'config', 'user.name', 'Test Mac'); git(vault, 'config', 'user.email', 'test@example.invalid')
    await writeFile(join(vault, 'draft.md'), '# Draft\n'); git(vault, 'add', '.'); git(vault, 'commit', '-m', 'Initial'); git(vault, 'push', '-u', 'origin', 'main')
    await writeFile(join(vault, 'draft.md'), '# Draft\n\nUnsent writing.\n')
    // A stand-in for WriteFlex's own Git folder whose git hands over to the bundled one, and its gitleaks folder.
    const { folder: gitFolder, wrapper } = await standInGitFolder(join(scratch, 'Resources', 'git'))
    let gitleaksFolder = bundledGitleaksFolder
    if (mode === 'missing') await rm(wrapper)
    if (mode === 'unrunnable') await writeFile(wrapper, '#!/bin/sh\nexit 126\n')
    if (mode === 'no-scanner') { gitleaksFolder = join(scratch, 'Resources', 'gitleaks'); await mkdir(gitleaksFolder, { recursive: true }); await writeFile(join(gitleaksFolder, 'gitleaks'), 'not a program'); await chmod(join(gitleaksFolder, 'gitleaks'), 0o644) }
    const child = Bun.spawn([process.execPath, '-e', probe], {
      cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
      env: { ...gitEnv, HOME: join(scratch, 'home'), TMPDIR: scratch, WF_PROBE: JSON.stringify({ scratch, vault, gitFolder, gitleaksFolder, wrapper, mode }) },
    })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (code !== 0) throw new Error(`Probe failed (${code}): ${err}`)
    return { ...(JSON.parse(out.trim().split('\n').pop()!) as Probe), wrapper }
  } finally { await rm(scratch, { recursive: true, force: true }) }
}

/** Any Git, Git LFS or gitleaks process, wherever it lives. */
const runsGit = (command: string[]) => /(^|\/)(git|git-lfs|gitleaks|xcrun)$/.test(command[0]!)
/** Apple's stubs and other machine tools the sync path must never touch (ticket 13, test 4). */
const forbidden = (command: string[]) => command[0]!.startsWith('/usr/bin/') || /xcode-select$/.test(command[0]!) || /^\/(?:opt\/homebrew|usr\/local)\//.test(command[0]!) || command[0] === 'git'

for (const [mode, tool] of [['missing', 'Git'], ['unrunnable', 'Git']] as const) {
  test.skipIf(process.platform !== 'darwin')(`${tool} ${mode === 'unrunnable' ? 'that cannot run' : 'missing'} from WriteFlex's own tools: sync stops with the named fault and never runs another Git`, async () => {
    const r = await journey(mode)
    const fault = bundledToolSentence(tool)
    // Only the version check may touch the bundled tools before Git is refused.
    const versionCheck = (c: string[]) => c.length === 2 && (c[1] === '--version' || c[1] === 'version')
    expect(r.started.filter(runsGit).filter(c => !versionCheck(c))).toEqual([])
    expect(r.started.filter(forbidden)).toEqual([])
    expect(r.reason).toBe(fault)
    for (const name of ['open', 'status', 'enable', 'fetch', 'send', 'wait', 'check-large-files']) expect(r.views[name]).toEqual({ discovery: 'tools-missing', gitFolder: true, enabled: false, paused: true })
    expect(r.turnOn).toBe(fault)
    expect(r.author.name).not.toBe('Test Mac')
    expect(r.settingsOff).toBe(fault)
    expect(r.enabledAfterSettings).toBe(true)
    expect(r.views.afterOff!.paused).toBe(true)
    expect(r.turnOffProblem).toBe(fault)
    expect(r.unsentAtDisable).toBeUndefined()
    expect(r.enabledAfterOff).toBe(true)
    expect(r.pendingAfterOff).not.toBe(true)
  }, 90000)
}

test.skipIf(process.platform !== 'darwin')('the missing scanner names its fault and refuses the send while Git can still turn sync off', async () => {
  const r = await journey('no-scanner')
  const fault = bundledToolSentence('gitleaks')
  expect(r.views.open!.discovery).toBe('ready')
  expect(r.reason).toBe(fault)
  expect(r.sendReason).toMatchObject({ code: 'tools-missing', message: fault })
  expect(r.enabledAfterOff).toBe(false)
  expect(r.unsentAtDisable).toMatchObject({ documents: ['draft.md'] })
}, 90000)

test.skipIf(process.platform !== 'darwin')('with WriteFlex\'s own tools the journey runs the bundled Git, never a /usr/bin stub, xcode-select or Homebrew', async () => {
  const r = await journey('present')
  expect(r.started.some(c => c[0] === r.wrapper)).toBe(true)
  expect(r.started.filter(forbidden)).toEqual([])
  expect(r.views.open!.discovery).toBe('ready')
  expect(r.views.open!.gitFolder).toBe(true)
  expect(r.author.name).toBe('Test Mac')
}, 90000)

test.skipIf(process.platform !== 'darwin')('the bundled Git removed while the app runs: the earlier answer is not trusted and no Git starts', async () => {
  const r = await journey('vanish')
  expect(r.authorBefore!.name).toBe('Test Mac')
  expect(r.started.slice(r.marks.vanished).filter(runsGit)).toEqual([])
  expect(r.started.filter(forbidden)).toEqual([])
  expect(r.author.name).not.toBe('Test Mac')
  expect(r.reasonAfter).toBe(bundledToolSentence('Git'))
  expect(r.views.after).toMatchObject({ discovery: 'tools-missing', enabled: false })
  expect(r.views.enable).toMatchObject({ discovery: 'tools-missing', enabled: false })
}, 90000)

test.skipIf(process.platform !== 'darwin')('Backup never runs Apple\'s stub, also through a link, and never Git looked up on PATH', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wf-backup-stub-')))
  try {
    const link = join(scratch, 'git'), config = (tools?: object) => { const file = join(scratch, `config-${Math.random()}.json`); return writeFile(file, JSON.stringify({ configVersion: tools ? 2 : 1, ...(tools ? { tools } : {}) })).then(() => file) }
    await symlink('/usr/bin/git', link)
    expect(gitRefusal(['run', '--config', await config({ git: link, gitleaks: '/opt/homebrew/bin/gitleaks' })])).toContain('stub')
    expect(gitRefusal(['preview', `--config=${await config({ git: '/usr/bin/git', gitleaks: 'x' })}`, '--vault', 'v'])).toContain('stub')
    expect(gitRefusal(['run', '--config', await config()])).toContain('names its Git program')
    expect(gitRefusal(['run', '--config', await config({ git: bundledGit, gitleaks: 'x' })])).toBeNull()
    expect(gitRefusal(['status', '--runtime-dir', scratch])).toBeNull()
  } finally { await rm(scratch, { recursive: true, force: true }) }
})

test('the Sync tab names the missing tool, offers no installer, and shows that it cannot tell what is unsent', () => {
  const calls: string[] = []
  const view: GitView = {
    root: '/vault', gitFolder: true, busy: false, wait: 3, paused: true,
    discovery: { state: 'tools-missing', reason: bundledToolSentence('Git') },
    result: { state: 'off', enabled: false, computerName: '', pending: [], incoming: [], pairs: [], warnings: [], internalPending: [] },
  }
  const html = renderToStaticMarkup(<GitPanel controller={{ view, call: async (action) => { calls.push(action) } }} open={() => {}} />)
  expect(html).toContain(bundledToolSentence('Git').replace("'", '&#x27;'))
  expect(html).toContain('Sync has stopped')
  expect(html).toContain(pendingUnknownSentence)
  expect(html).toContain('Turn sync off')
  expect(html).not.toContain('Command Line Tools')
  expect(html).not.toContain('Install')
  expect(html).not.toContain('Check again')
  expect(html).not.toContain('Turn on sync for this vault')
  const after = renderToStaticMarkup(<GitPanel controller={{ view: { ...view, paused: false, unsentAtDisable: { documents: [], history: false, held: [], unknown: true } }, call: async () => {} }} open={() => {}} />)
  expect(after).toContain(pendingUnknownSentence)
  expect(after).not.toContain('Sync has stopped')
})

test('the status-bar mark names a faulty tool when sync is on and nothing else has stopped it', () => {
  // gitleaks or Git LFS missing with sync on: status and a clean receive carry no stop reason, only the tool fault.
  const fault = bundledToolSentence('gitleaks')
  const view: GitView = {
    root: '/vault', gitFolder: true, busy: false, wait: 3, toolFault: fault,
    discovery: { state: 'ready', host: 'local', repository: 'remote', branch: 'main', localPath: '/remote.git' } as GitView['discovery'],
    result: { state: 'up-to-date', enabled: true, computerName: 'Test Mac', pending: [], incoming: [], pairs: [], warnings: [], internalPending: [] },
  }
  const html = renderToStaticMarkup(<GitMark controller={{ view, call: async () => {} }} onOpen={() => {}} />)
  expect(html).toContain('Sync stopped: needs attention')
  expect(html).toContain(('Sync stopped: ' + fault).replace("'", '&#x27;'))
})
