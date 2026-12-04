/** Real controller/engine/settings, fixture repositories, recording Git and settings, injected clock/tick. */
import { mock, spyOn } from 'bun:test'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { chmod, mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { electronMainStandIn } from '../helpers/electron-main-stand-in'

import { trackProbeAuditDeadlines } from './git-sync-probe-deadlines'

const handlers = new Map<string, (...args: any[]) => any>()
mock.module('electron', () => ({ ...electronMainStandIn, app: { getPath: () => scratch, getVersion: () => '0.0.0-test', isPackaged: false }, ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) } }))
const engineModule = await import('../../src/main/git-vault-sync')
const realCreate = engineModule.createGitVaultSync
let statusPasses = 0, sendPasses = 0
let holdStatus: Promise<void> | undefined
let statusStarted: (() => void) | undefined
let beforeTurnOff: (() => Promise<void>) | undefined
const active = new Set<Promise<unknown>>()
mock.module('../../src/main/git-vault-sync', () => ({ ...engineModule, createGitVaultSync: (...args: Parameters<typeof realCreate>) => {
  const engine = realCreate(...args)
  return { ...engine, setEnabled: (vault: string, on: boolean, off?: Parameters<typeof engine.setEnabled>[2]) => {
    if (on || !off || !beforeTurnOff) return engine.setEnabled(vault, on, off)
    return engine.setEnabled(vault, on, { ...off, finish: async complete => {
      await beforeTurnOff?.()
      return off.finish(complete)
    } })
  }, send: (...input: Parameters<typeof engine.send>) => {
    sendPasses++
    return engine.send(...input)
  }, status: (...input: Parameters<typeof engine.status>) => {
    statusPasses++
    const task = holdStatus ? holdStatus.then(() => engine.status(...input)) : engine.status(...input)
    statusStarted?.()
    active.add(task)
    void task.finally(() => active.delete(task))
    return task
  } }
} }))
const { fixture } = await import('./git-vault-sync-fixture')
const f = await fixture()
const scratch = f.base
const originalNow = Date.now
const originalInterval = globalThis.setInterval
const originalClearInterval = globalThis.clearInterval
const realWrite = fs.writeFileSync
let now = 1_800_000_000_000, tick: (() => void) | undefined
Date.now = () => now
// Only the controller's interval is injected; Git's bounded subprocess timers remain real.
globalThis.setInterval = ((fn: () => void) => { tick = fn; return { unref() {} } }) as typeof setInterval
globalThis.clearInterval = (() => { tick = undefined }) as typeof clearInterval
const key = 'git-sync.wait.' + createHash('sha256').update(f.av).digest('hex') + '.pendingSince'
let settingsWrites = 0, pendingWrites = 0, pendingRequests = 0, previousPending: unknown = f.settingsA.get(key)
const writes = spyOn(fs, 'writeFileSync').mockImplementation(((...args: Parameters<typeof fs.writeFileSync>) => {
  const data = typeof args[1] === 'string' ? args[1] : ''
  if (data.startsWith('{')) {
    try {
      const values = JSON.parse(data).values
      if (values) {
        settingsWrites++
        if (values[key] !== previousPending) { pendingWrites++; previousPending = values[key] }
      }
    } catch { /* not settings JSON */ }
  }
  return realWrite(...args)
}) as typeof fs.writeFileSync)
const log = join(scratch, 'git-processes.txt')
const developer = join(scratch, 'Developer'), wrapper = join(developer, 'usr/bin/git'), select = join(scratch, 'xcode-select')
const realGit = join(execFileSync('/usr/bin/xcode-select', ['-p']).toString().trim(), 'usr/bin/git')
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
let lifecycle: { start(): void; stop(): Promise<void> } | undefined
let proof: unknown
const finishAuditDeadlines = trackProbeAuditDeadlines()
try {
  await mkdir(join(developer, 'usr/bin'), { recursive: true })
  await writeFile(wrapper, `#!/bin/sh\nprintf 'git\\n' >> ${quote(log)}\nGIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 exec ${quote(realGit)} "$@"\n`)
  await writeFile(select, `#!/bin/sh\nprintf '%s\\n' ${quote(developer)}\n`)
  await chmod(wrapper, 0o755); await chmod(select, 0o755)
  const { developerToolsSeams, recheckDeveloperTools } = await import('../../src/main/developer-tools')
  developerToolsSeams.command = select; developerToolsSeams.platform = 'darwin'
  // The fixture already asked for Git. Forget that cached executable so the controller uses the recorder.
  await recheckDeveloperTools()
  process.env.HOME = scratch; process.env.GIT_CONFIG_GLOBAL = '/dev/null'; process.env.GIT_CONFIG_NOSYSTEM = '1'; process.env.GIT_TERMINAL_PROMPT = '0'
  const { SettingsStore } = await import('../../src/main/settings')
  const { registerWindow } = await import('../../src/main/state')
  const { registerGitSync, gitSyncSaved } = await import('../../src/main/git-sync-app')
  const { gitState } = await import('../../src/shared/git-sync-view')
  const sender = Object.assign(new EventEmitter(), { id: 710, send: (channel: string, input: any) => {
    if (channel === 'git-sync:prepare') queueMicrotask(() => handlers.get('git-sync:buffers')!({ sender }, { ...input, paths: [] }))
  } })
  const state = registerWindow({ webContents: sender, on: () => {}, isDestroyed: () => false, isFocused: () => false } as any)
  state.workspace = { root: f.av, recordOwnWrite: () => {}, exclusiveAll: (work: () => unknown) => work() } as any
  const start = async (settings: InstanceType<typeof SettingsStore>) => {
    const set = settings.set.bind(settings), durable = settings.setDurable.bind(settings)
    settings.set = async (...args) => { if (args[0] === key) pendingRequests++; return set(...args) }
    settings.setDurable = async (...args) => { if (args[0] === key) pendingRequests++; return durable(...args) }
    lifecycle = registerGitSync(settings, () => {}); lifecycle.start()
    return handlers.get('git-sync:call')!({ sender }, { action: 'status' })
  }
  const call = (action = 'status') => handlers.get('git-sync:call')!({ sender }, { action })
  const settle = async (until = (_v: any) => true) => {
    for (let i = 0; i < 1000; i++) {
      const view = await call()
      if (!view.busy && active.size === 0 && until(view)) return view
      await Bun.sleep(10)
    }
    throw new Error('Controller did not settle')
  }
  await f.settingsA.set('experimental.gitVaultSync', true, 'test', { log: false })
  await start(f.settingsA)
  // Opening's independent ignore audit is not work caused by the measured saves.
  await settle(v => v.ignored !== undefined)
  const initialHead = f.git(f.remote, 'rev-parse', 'HEAD')
  statusPasses = 0; settingsWrites = 0; pendingWrites = 0; pendingRequests = 0
  await writeFile(log, '')
  const expected: string[] = []
  let immediateState: number | undefined, durableWhenHookReturned = false
  const save = async (i: number) => {
    expected.push(`Edit ${i}`)
    await f.put(f.a, 'draft.md', expected.join('\n') + '\n')
    gitSyncSaved(f.av, 'draft.md')
    if (i === 1) durableWhenHookReturned = JSON.parse(fs.readFileSync(join(scratch, 'a-settings.json'), 'utf8')).values[key] === now
    // No elapsed fake time: this includes the first-save bookkeeping, but no delayed status.
    const view = await settle(v => v.editedAt === now)
    immediateState ??= gitState(view)
  }
  if (process.argv[2] === 'burst') {
    for (let i = 1; i <= 20; i++) { now += 500; await save(i); tick!(); await settle() }
    now += 5000; tick!(); await settle()
    const counts = { gitProcesses: (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).length, statusPasses, settingsWrites, pendingWrites, pendingRequests }
    now += 175_000 - 1000; tick!(); await settle()
    const beforeDeadline = f.git(f.remote, 'rev-parse', 'HEAD')
    now += 1000; tick!(); await settle(v => v.result.lastSentAt !== undefined)
    proof = { ...counts, gitProcessesThroughSend: (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).length, settingsWritesThroughSend: settingsWrites, initialHead, beforeDeadline, immediateState, remoteText: f.git(f.remote, 'show', 'HEAD:draft.md') + '\n', expectedText: expected.join('\n') + '\n', pendingAfterSend: f.settingsA.get(key) }
  } else if (process.argv[2] === 'queued-send') {
    now += 500; await save(1)
    const started = new Promise<void>(resolve => { statusStarted = resolve })
    let release!: () => void
    holdStatus = new Promise<void>(resolve => { release = resolve })
    now += 5000; tick!()
    await started
    const sent = (call('send') as Promise<any>).then(view => ({
      remoteText: f.git(f.remote, 'show', 'HEAD:draft.md') + '\n',
      pendingAtReply: view.result.pending,
      reasonAtReply: view.result.reason,
    }))
    try {
      now += 500
      await f.put(f.a, 'draft.md', 'Latest draft while status is busy.\n'); gitSyncSaved(f.av, 'draft.md')
      await f.put(f.a, 'second.md', 'Second save while status is busy.\n'); gitSyncSaved(f.av, 'second.md')
      if (!(await call()).busy) throw new Error('Status pass must still hold the slot')
    } finally {
      release()
    }
    const reply = await sent
    await settle(v => v.result.lastSentAt !== undefined)
    proof = { ...reply, sendPasses, second: f.git(f.remote, 'show', 'HEAD:second.md'), pendingAfterSend: f.settingsA.get(key) }
  } else if (process.argv[2] === 'save-during-turn-off') {
    const { SnapshotStore } = await import('@bridle/core')
    const journal = '.bridle/journal.jsonl', journalFile = join(f.a, journal)
    const a = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
    await a.beginRestorePoint('Shared unfinished point', 'shared')
    f.git(f.a, 'add', journal)
    f.git(f.a, 'commit', '-m', 'Shared unfinished point')
    f.git(f.a, 'push')
    f.git(f.b, 'pull', '--ff-only')
    const b = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
    await b.snapshotFile(join(f.b, 'second.md'), { sessionId: 'shared' })
    f.git(f.b, 'add', '--', '.bridle')
    f.git(f.b, 'commit', '-m', 'B finishes the point')
    f.git(f.b, 'push')
    await a.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'shared' })
    const live = await readFile(journalFile, 'utf8')
    if ((await f.A.send(f.av)).reason) throw new Error('Could not make a journal fork')
    const flag = () => f.git(f.a, 'ls-files', '-v', '--', journal)
    if (flag() !== 'S ' + journal) throw new Error('Fixture did not fork')
    const offMark = join(f.a, '.git/writeflex-live-history', createHash('sha256').update(journal).digest('hex') + '.off')
    const head = f.git(f.a, 'rev-parse', 'HEAD'), remote = f.git(f.remote, 'rev-parse', 'HEAD')
    let beforeGuard: unknown
    beforeTurnOff = async () => {
      beforeGuard = { live: await readFile(journalFile, 'utf8'), flag: flag(), off: fs.existsSync(offMark) }
      await f.put(f.a, 'draft.md', 'Saved during turn-off.\n')
      gitSyncSaved(f.av, 'draft.md')
    }
    const attempt = await call('disable')
    proof = {
      beforeGuard, original: { live, flag: 'S ' + journal, off: false },
      after: { live: await readFile(journalFile, 'utf8'), flag: flag(), off: fs.existsSync(offMark) },
      enabled: attempt.result.enabled, problem: attempt.turnOffProblem,
      warnings: attempt.result.warnings, pending: attempt.result.pending.map((file: { path: string }) => file.path),
      sameTips: head === f.git(f.a, 'rev-parse', 'HEAD') && remote === f.git(f.remote, 'rev-parse', 'HEAD'),
      staged: f.git(f.a, 'diff', '--cached', '--name-only'),
    }
  } else if (process.argv[2] === 'future-large-file') {
    await f.put(f.a, '.gitattributes', '*.lfs filter=lfs -text\n')
    await f.put(f.a, 'inspection.lfs', 'Inspection record.\n')
    const path = join(f.a, 'inspection.lfs'), future = new Date(originalNow() + 7_200_000)
    await utimes(path, future, future)
    f.git(f.a, 'add', '.'); f.git(f.a, 'commit', '-m', 'Inspection record'); f.git(f.a, 'push')
    now = originalNow(); await save(1)
    const stopped = await call('send')
    // Advance the scheduler past its quiet deadline while the recorded file date is still ahead.
    const retryAt = stopped.result.reason?.retryAt
    now = retryAt - 900_000; tick!(); await settle()
    // The direct gate must also release an otherwise identical repository when the date passes.
    const { retryBlockChanged } = await import('../../src/main/git-sync-progress')
    const beforeExpiry = await retryBlockChanged(f.av, stopped.result.retryBlock, f.gitEnv)
    now = retryAt
    const expired = await retryBlockChanged(f.av, stopped.result.retryBlock, f.gitEnv)
    // Restore the scheduler's clock to before expiry, and move only the real index with a corrected date.
    now = retryAt - 900_000
    const attemptsBeforeMovement = sendPasses
    const past = new Date(originalNow() - 10_000)
    await utimes(path, past, past)
    f.git(f.a, 'add', 'inspection.lfs')
    now = retryAt - 300_000; tick!(); await settle()
    proof = { beforeExpiry, expired, reason: stopped.result.reason, retryBlock: stopped.result.retryBlock, attemptsBeforeMovement,
      sendPasses, remoteText: f.git(f.remote, 'show', 'HEAD:draft.md') }
  } else {
    now += 500; await save(1)
    // Discard this controller without stop(): stop is a clean quit and would send, not crash.
    const settings = new SettingsStore(join(scratch, 'a-settings.json'))
    const durableBeforeStatus = durableWhenHookReturned && settings.get(key) === now && statusPasses === 0
    const reopened = await start(settings)
    // A real reopening fetches, then sends at the unchanged quiet deadline.
    await call('open'); await settle(v => v.ignored !== undefined)
    now += 180_000; tick!(); await settle(v => v.result.lastSentAt !== undefined)
    proof = { durableBeforeStatus, reopenedState: gitState(reopened), remoteText: f.git(f.remote, 'show', 'HEAD:draft.md') + '\n', expectedText: expected.join('\n') + '\n' }
  }
} finally {
  globalThis.clearInterval = originalClearInterval; globalThis.setInterval = originalInterval; Date.now = originalNow
  writes.mockRestore()
  await f.close()
}
console.log(JSON.stringify(proof))
finishAuditDeadlines()
