/**
 * One launch of WriteFlex on "Mac A" for the two-clone proof (git-vault-sync-two-clones.test.ts). The real controller
 * (`registerGitSync`), engine and SettingsStore run in this process with `electron` stood in, as in the quit and
 * save-burst probes; a second launch is a second process on the same settings file and profile folder.
 *
 * Injected: the clock (`Date.now` and the system time) and the controller's one-second interval, which this probe
 * calls by hand after moving the clock. Git's own subprocess bounds stay real. Every Git process the controller starts
 * runs under an OS deny-read profile for the large payloads (ticket 03's observer), and Node reads of them are counted.
 * The wrapper logs every call, and a deliberate read through the engine's own transport is the positive control.
 *
 * Input: WF_PROBE (JSON). Output: one JSON line of observations; the test file makes the assertions.
 */
import { mock, setSystemTime, spyOn } from 'bun:test'
import { EventEmitter } from 'node:events'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as syncFs from 'node:fs'
import { join } from 'node:path'
import { electronMainStandIn } from '../helpers/electron-main-stand-in'
import { bundledGit, bundledEnv, linkBundledHelpers } from '../helpers/bundled-git'
import { trackGitSyncAttempts } from './git-sync-attempts'
import { trackProbeAuditDeadlines } from './git-sync-probe-deadlines'

type Input = { mode: 'opening' | 'focused' | 'offline-1' | 'offline-2' | 'held-cleaned'; base: string; vault: string; remote: string; profile: string; now: number; payloads: string[]; blobs: string[] }
const input: Input = JSON.parse(process.env.WF_PROBE!)
const { base, vault, remote, profile, mode } = input
const handlers = new Map<string, (...args: any[]) => any>()
mock.module('electron', () => ({ ...electronMainStandIn, app: { getPath: () => profile, getVersion: () => '0.0.0-test', isPackaged: false }, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn), removeHandler: (name: string) => handlers.delete(name) } }))

const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledEnv, HOME: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
/** Observation only, outside the measured boundary: never a command that reads the working tree. */
const git = (cwd: string, ...args: string[]) => execFileSync(bundledGit, args, { cwd, env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trimEnd()
Object.assign(process.env, { HOME: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' })

// The clock. Only the controller's one-second interval is taken over; every other timer stays real.
let now = input.now
const realNow = Date.now, realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval
Date.now = () => now
setSystemTime(new Date(now))
let tick: (() => void) | undefined
const fakeTimer = { unref() {}, ref() {} }
globalThis.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms === 1000 && !tick) { tick = fn; return fakeTimer }
  return realSetInterval(fn as any, ms, ...rest as [])
}) as typeof setInterval
globalThis.clearInterval = ((timer: unknown) => { if (timer === fakeTimer) tick = undefined; else realClearInterval(timer as any) }) as typeof clearInterval
const advance = (ms: number) => { now += ms; setSystemTime(new Date(now)) }

// Ticket 03's observer: Git children may not read the payloads or the big blob's body; a deliberate read must fail.
// A vault with no large payloads (ticket 14's scenes) has nothing to deny and no control to run.
const deny = (paths: string[]) => paths.length ? `(version 1) (allow default) (deny file-read-data ${paths.map(p => `(literal ${JSON.stringify(p)})`).join(' ')})` : '(version 1) (allow default)'
const noPayload = join(base, 'probe-no-payload-reads.sb'), metadataOnly = join(base, 'probe-metadata-only.sb')
await fs.writeFile(noPayload, deny([...input.payloads, ...input.blobs]))
await fs.writeFile(metadataOnly, deny(input.payloads))
const control = input.payloads.length ? spawnSync('/usr/bin/sandbox-exec', ['-f', noPayload, bundledGit, '-C', vault, 'hash-object', input.payloads[0]!], { encoding: 'utf8', env: gitEnv }) : { status: 0, stderr: '' }
const controlDenied = control.status !== 0 && /[Pp]ermission denied|[Oo]peration not permitted/.test(control.stderr)
const developer = join(base, `Developer-${mode}`), wrapper = join(developer, 'bin/git')
await linkBundledHelpers(developer)
const q = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
// Every call through the wrapper is logged, so the test can see that the controller's own Git ran under the profile.
const calls = join(base, `probe-git-calls-${mode}.txt`)
await fs.writeFile(wrapper, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${q(calls)}\nprofile=${q(noPayload)}\nfor arg do\n  if [ "$arg" = '--batch-check=%(objectname) %(objecttype) %(objectsize)' ]; then profile=${q(metadataOnly)}; fi\ndone\nGIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 exec /usr/bin/sandbox-exec -f "$profile" ${q(bundledGit)} "$@"\n`)
await fs.chmod(wrapper, 0o755)
const { developerToolsSeams, recheckDeveloperTools } = await import('../../src/main/developer-tools')
developerToolsSeams.git = developer; developerToolsSeams.platform = 'darwin'; await recheckDeveloperTools()
// The positive control for the controller's own Git: the same transport its engine uses (`syncGit`, which resolves the
// wrapper through `systemGit`), in this process. Reading a payload must fail; the same read of a small document must
// succeed. A controller that ran Git some other way would neither be denied here nor appear in the call log.
const { syncGit } = await import('../../src/main/git-vault-sync-git')
const viaEngine = syncGit(vault)
const engineControl = input.payloads.length ? {
  // The ordinary large file, raw (no LFS clean filter is involved in either read).
  payload: (await viaEngine.run(['hash-object', '--no-filters', join(vault, 'large.bin')])).code,
  allowed: (await viaEngine.run(['hash-object', '--no-filters', join(vault, 'draft.md')])).code,
  logged: (await fs.readFile(calls, 'utf8')).split('\n').filter(line => line.includes('hash-object')).length,
} : { payload: 0, allowed: 0, logged: 0 }
await fs.writeFile(calls, '')
let nodePayloadReads = 0
const count = (path: unknown) => { if (input.payloads.includes(String(path))) nodePayloadReads++ }
const readFile = fs.readFile, open = fs.open, readFileSync = syncFs.readFileSync
spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => { count(args[0]); return readFile(...args) }) as typeof fs.readFile)
spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof fs.open>) => { count(args[0]); return open(...args) }) as typeof fs.open)
spyOn(syncFs, 'readFileSync').mockImplementation(((...args: Parameters<typeof syncFs.readFileSync>) => { count(args[0]); return readFileSync(...args) }) as typeof syncFs.readFileSync)

const { SettingsStore } = await import('../../src/main/settings')
const { registerWindow } = await import('../../src/main/state')
const { registerGitSync, gitSyncSaved } = await import('../../src/main/git-sync-app')
const settings = new SettingsStore(join(base, 'a-settings.json'))
const key = 'git-sync.wait.' + createHash('sha256').update(vault).digest('hex')
let focused = mode !== 'opening'
const sender = Object.assign(new EventEmitter(), { id: 707, send: (channel: string, request: any) => {
  if (channel === 'git-sync:prepare') queueMicrotask(() => handlers.get('git-sync:buffers')!({ sender }, { ...request, paths: [] }))
} })
const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false, isFocused: () => focused } as any)
state.workspace = { root: vault, recordOwnWrite: () => {}, exclusiveAll: (work: () => unknown) => work() } as any
const attempts = trackGitSyncAttempts()
const finishAuditDeadlines = trackProbeAuditDeadlines()
const lifecycle = registerGitSync(settings, () => {}, attempts.observe)
lifecycle.start()
const call = (action: string, value?: unknown) => handlers.get('git-sync:call')!({ sender }, { action, value })
async function settle(until: (view: any) => boolean = () => true) {
  let view: any
  for (let i = 0; i < 3000; i++) {
    view = await call('status')
    if (!view.busy && until(view)) return view
    await Bun.sleep(10)
  }
  // Idle but the awaited outcome never came (no send): hand the view to the test, whose assertion then names it.
  if (!view.busy) return view
  throw new Error('The controller did not settle')
}
const step = async (ms: number, until?: (view: any) => boolean) => { advance(ms); tick!(); return settle(until) }
const offline = () => git(vault, 'remote', 'set-url', 'origin', 'ssh://127.0.0.1:1/writing.git')
const online = () => git(vault, 'remote', 'set-url', 'origin', remote)
/** What the writer and the other copy would see now. */
const observe = (view: any, label: string) => ({
  label, at: now, remoteHead: git(remote, 'rev-parse', 'main'), state: view.result.state, reason: view.result.reason?.code,
  pending: view.result.pending.map((d: { path: string; kind: string }) => `${d.kind}:${d.path}`).sort(), internalPending: [...view.result.internalPending].sort(),
  pairs: view.result.pairs.length, editedAt: view.editedAt ?? null, leftAtQuit: view.leftAtQuit ?? null, lastSentAt: view.result.lastSentAt ?? null,
  // The vault's real index after every send and receive: nothing may be left staged there (plan README, added requirement).
  staged: git(vault, 'diff', '--cached', '--name-only'),
})
const seen: unknown[] = []
const extra: Record<string, unknown> = {}

const opened = await call('open')
const leftAtQuitOnOpen = opened.leftAtQuit ?? null
await attempts.finished('open')
seen.push(observe(await settle(), 'opened'))

if (mode === 'opening') {
  // Written while WriteFlex was closed. The selected wait is one minute: no send a millisecond before it.
  seen.push(observe(await step(59_999), 'just before the wait'))
  seen.push(observe(await step(1, v => v.result.lastSentAt !== undefined), 'after the wait'))
} else if (mode === 'focused') {
  // An outside tool writes while the app is open; the app is not told (no save hook).
  advance(60_000)
  await fs.writeFile(join(vault, 'draft.md'), 'Edited by an outside tool while WriteFlex was open.\n')
  await fs.writeFile(join(vault, 'outside-open.md'), 'Created by an outside tool while WriteFlex was open.\n')
  seen.push(observe(await step(539_000), 'one second before the ten-minute check'))
  focused = false
  seen.push(observe(await step(1_000), 'ten minutes, window not focused'))
  focused = true
  tick!()
  seen.push(observe(await settle(), 'ten minutes, window focused'))
  seen.push(observe(await step(179_999), 'one millisecond before the send wait'))
  seen.push(observe(await step(1, v => v.result.lastSentAt !== undefined), 'after the send wait'))
} else if (mode === 'offline-1') {
  offline()
  // The writer saves prose; the app records a restore point for it. Neither can be sent today.
  advance(60_000)
  await fs.writeFile(join(vault, 'draft.md'), 'Written on Mac A during the offline day.\n')
  gitSyncSaved(vault, 'draft.md')
  const { SnapshotStore } = await import('@bridle/core')
  const store = await SnapshotStore.open({ dir: join(vault, '.bridle'), root: vault })
  extra.point = await store.beginRestorePoint('Offline point on Mac A', 'offline-a')
  extra.shot = (await store.snapshotFile(join(vault, 'draft.md'), { sessionId: 'offline-a' })).id
  // A Changes entry and a saved version made on this Mac after the common point (they travel with the offline send).
  const { Workspace } = await import('../../src/main/workspace')
  const { ChangeStore } = await import('../../src/main/changes')
  const { VersionStore } = await import('../../src/main/versions')
  const ws = new Workspace(vault)
  extra.change = (await new ChangeStore(ws).add({ path: 'draft.md', provenance: 'agent', editClass: 'content', summary: 'Change on Mac A during the offline day', oldText: 'Before', newText: 'After', isCorrection: false })).id
  extra.version = (await new VersionStore(ws).append({ id: 'v_offline_a', path: 'draft.md', name: 'Offline version on Mac A', author: { name: 'Mac A' }, ts: now, snapshotId: extra.shot as string, versionId: extra.point as string })).id
  seen.push(observe(await settle(), 'saved offline'))
  // Past the quiet deadline, then hourly through the first half of the day: every attempt crosses a retry deadline.
  seen.push(observe(await step(180_000), 'first automatic attempt'))
  for (let hour = 1; hour <= 11; hour++) seen.push(observe(await step(3_600_000), `offline hour ${hour}`))
} else if (mode === 'held-cleaned') {
  // Ticket 14, R6: a document held for the secret check was cleaned in another editor before this launch. The opening
  // finds it waiting; the chosen wait (one minute, set by the test) sends it.
  seen.push(observe(await step(60_000, v => v.result.lastSentAt !== undefined), 'after the wait'))
} else if (mode === 'offline-2') {
  // Restarted on the same settings, still offline: the opening send and the next twelve hours fail too.
  for (let hour = 1; hour <= 12; hour++) seen.push(observe(await step(3_600_000), `restarted offline hour ${hour}`))
  extra.offlineUntil = now
  online()
  // No new save since the evening before: the reconnected send must not be suppressed by the failures.
  seen.push(observe(await step(600_000, v => v.result.lastSentAt !== undefined), 'reconnected'))
}

// A normal quit. In the offline launch its bounded send fails too and leaves the next-open mark.
await lifecycle.stop()
await attempts.finished('quit')
const after = new SettingsStore(join(base, 'a-settings.json'))
const logged = (await fs.readFile(calls, 'utf8')).split('\n').filter(Boolean)
// `core.hooksPath=/dev/null` is the first option `syncGit` passes: these are the engine's calls, not the probe's.
const controllerGit = logged.filter(line => line.includes('core.hooksPath=/dev/null'))
const gitCalls = { count: controllerGit.length, pushes: controllerGit.filter(line => / push( |$)/.test(line)).length }
console.log(JSON.stringify({ ...extra, seen, leftAtQuitOnOpen, nodePayloadReads, controlDenied, engineControl, gitCalls, now,
  resume: after.get(key + '.resume') ?? null, pendingSince: after.get(key + '.pendingSince') ?? null }))
Date.now = realNow
finishAuditDeadlines()
process.exit(0)
