// Git vault sync: the hand-over proof between two clones (plan disk-writes-2026-11, ticket 07; decisions B, C and D).
// Guards ADR-0055 "App integration (parcel 2)" and "Parcel 5": outside edits wait for the app and a normal opening sends
// them; focused windows find outside edits at the bounded ten-minute check; a day offline with a restart keeps saved
// writing, never stalls on failures and converges on reconnect; unchanged large files are never read; shared history
// stays valid through the real readers; machine-local files stay local; the real index is left with nothing staged.
//
// The app scheduling cases run the real controller (`registerGitSync`) in a child process per launch of the app
// (git-vault-sync-two-clone-probe.ts), with an injected clock and interval; "Mac B" uses the engine in this process.
// One combined fixture (git-vault-sync-combined-fixture.ts): about 9,800 tracked synthetic documents, shared app history,
// an unchanged hydrated Git LFS file and an unchanged ordinary file over 100 MB. Local bare remote only.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SnapshotStore } from '@bridle/core'
import { ChangeStore } from '../../src/main/changes'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { SettingsStore } from '../../src/main/settings'
import { bundledGitEnv, systemGit } from '../../src/main/developer-tools'
import { addChange, fixture, running, text } from './git-vault-sync-fixture'
import { combinedVaultForFile, LARGE_PATHS, type CombinedVault } from './git-vault-sync-combined-fixture'
import { missingSyncPrerequisite, testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const macTest = process.platform === 'darwin' ? testWithSafeSyncGitAndGitleaks : test.skip
/** A case that states a known product defect: it passes while the defect is present (see the report for ticket 07). */
const defectTest = process.platform !== 'darwin' || missingSyncPrerequisite ? test.skip : test.failing
const combined = combinedVaultForFile()
const limit = 300_000
/** 15 January 2027, 09:00 UTC: an injected clock, so day boundaries and retry deadlines do not depend on the run. */
const T0 = Date.UTC(2027, 0, 15, 9, 0, 0)

type Seen = { label: string; at: number; remoteHead: string; state: string; reason?: string; pending: string[]; internalPending: string[]; pairs: number; editedAt: number | null; leftAtQuit: string | null; lastSentAt: number | null; staged: string }
type Run = {
  seen: Seen[]; leftAtQuitOnOpen: string | null; nodePayloadReads: number; controlDenied: boolean; now: number; resume: unknown; pendingSince: unknown
  /** Exit codes of a payload read and a small-document read through the engine's own Git transport, and how many the wrapper logged. */
  engineControl: { payload: number; allowed: number; logged: number }
  /** The engine's Git calls the wrapper logged after the control. */
  gitCalls: { count: number; pushes: number }
  point?: string; shot?: string; change?: string; version?: string; offlineUntil?: number
}

const waitKey = (vault: string) => 'git-sync.wait.' + createHash('sha256').update(vault).digest('hex')

/** A launch still running after this is killed and reaped, and the case fails naming it, before its fixture is removed. */
const LAUNCH_DEADLINE = 120_000

async function launch(f: CombinedVault, mode: 'opening' | 'focused' | 'offline-1' | 'offline-2', now: number): Promise<Run> {
  const temp = join(f.base, 'tmp')
  await mkdir(temp, { recursive: true })
  const child = Bun.spawn([process.execPath, 'tests/main/git-vault-sync-two-clone-probe.ts'], {
    cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, TMPDIR: temp, WF_PROBE: JSON.stringify({ mode, base: f.base, vault: f.av, remote: f.remote, profile: join(f.base, 'profile-a'), now, payloads: f.payloads, blobs: f.blobs }) },
  })
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'hung'>(resolve => { timer = setTimeout(() => resolve('hung'), LAUNCH_DEADLINE) })
  const code = await Promise.race([child.exited, deadline]).finally(() => clearTimeout(timer))
  if (code === 'hung') {
    child.kill('SIGKILL')
    await child.exited
    const [, err] = await Promise.race([output, Bun.sleep(5_000).then(() => ['', '(no output)'])])
    throw new Error(`Launch ${mode} hung: the probe (pid ${child.pid}) did not exit within ${LAUNCH_DEADLINE / 1000} s and was killed.\n${err.slice(-4_000)}`)
  }
  const [out, err] = await output
  if (code !== 0) throw new Error(`Launch ${mode} failed (${code}):\n${err}\n${out}`)
  return JSON.parse(out.trim().split('\n').at(-1)!)
}

/** The machine-local sync event log the launches wrote (git-sync-events.ts), oldest first. */
async function events(f: CombinedVault): Promise<any[]> {
  const folder = join(f.base, 'profile-a', 'sync-events')
  const days = (await readdir(folder)).filter(name => name.endsWith('.jsonl')).sort()
  return (await Promise.all(days.map(day => readFile(join(folder, day), 'utf8')))).flatMap(t => t.split('\n').filter(Boolean).map(line => JSON.parse(line)))
}
const ends = (records: any[]) => records.filter(r => r.type === 'end')
const shape = (record: any) => `${record.op}:${record.trigger}:${record.outcome}`

/** Documents by path, as raw bytes: `latin1` maps each byte to one character, so nothing is decoded or trimmed. */
type Docs = Map<string, string>
/** Not documents: the app's own folders and the large files at the top of the vault. */
const notDocument = (path: string) => path.startsWith('.bridle/') || path.startsWith('.writeflex/') || (LARGE_PATHS as readonly string[]).includes(path)

/** Every document in a clone's working tree. */
async function documents(root: string): Promise<Docs> {
  const out: Docs = new Map()
  async function walk(folder: string, prefix: string) {
    for (const name of (await readdir(folder)).sort()) {
      if (name === '.git' || notDocument(prefix + name) || notDocument(prefix + name + '/')) continue
      const path = join(folder, name)
      if ((await lstat(path)).isDirectory()) await walk(path, prefix + name + '/')
      else out.set(prefix + name, (await readFile(path)).toString('latin1'))
    }
  }
  await walk(root, '')
  return out
}

/** Git as the fixture runs it, with the raw output (the fixture's own helper trims it). */
async function gitRaw(f: { gitEnv: Record<string, string> }, cwd: string, args: string[], input?: string): Promise<Buffer> {
  const git = await systemGit()
  if (!git) throw new Error('WriteFlex\'s own Git is missing')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledGitEnv(), ...f.gitEnv, GIT_TERMINAL_PROMPT: '0' }
  return execFileSync(git, args, { cwd, env, input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] })
}
const remoteFile = async (f: { gitEnv: Record<string, string>; remote: string }, path: string) =>
  (await gitRaw(f, f.remote, ['cat-file', 'blob', 'main:' + path])).toString('latin1')

/** Every document in the final tree of the bare remote's main. */
async function remoteDocuments(f: CombinedVault): Promise<Docs> {
  const entries = (await gitRaw(f, f.remote, ['ls-tree', '-r', '-z', 'main'])).toString('utf8').split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t'), [, type, oid] = line.slice(0, tab).split(' ')
    return { path: line.slice(tab + 1), type, oid: oid! }
  }).filter(e => !notDocument(e.path))
  const out = await gitRaw(f, f.remote, ['cat-file', '--batch'], entries.map(e => e.oid).join('\n') + '\n')
  const docs: Docs = new Map()
  let at = 0
  for (const entry of entries) {
    const end = out.indexOf(10, at), [oid, type, size] = out.subarray(at, end).toString().split(' ')
    if (entry.type !== 'blob' || oid !== entry.oid || type !== 'blob') throw new Error(`Unexpected remote entry ${entry.path}: ${entry.type} ${oid} ${type}`)
    docs.set(entry.path, out.subarray(end + 1, end + 1 + Number(size)).toString('latin1'))
    at = end + 1 + Number(size) + 1
  }
  return docs
}

function differences(expected: Docs, actual: Docs) {
  const show = (path: string) => ({ path, expected: JSON.stringify(expected.get(path)), actual: JSON.stringify(actual.get(path)) })
  return {
    missing: [...expected.keys()].filter(p => !actual.has(p)).slice(0, 10),
    extra: [...actual.keys()].filter(p => !expected.has(p)).slice(0, 10),
    changed: [...expected.keys()].filter(p => actual.has(p) && actual.get(p) !== expected.get(p)).slice(0, 10).map(show),
    count: actual.size,
  }
}
/** Exactly the expected documents, byte for byte, on both clones and in the remote's final tree: none missing, none extra. */
async function expectConverged(f: CombinedVault, expected: Docs) {
  const places = [['clone A', await documents(f.a)], ['clone B', await documents(f.b)], ['remote main', await remoteDocuments(f)]] as const
  for (const [where, docs] of places) expect({ where, ...differences(expected, docs) }).toEqual({ where, missing: [], extra: [], changed: [], count: expected.size })
}

/** Decision C: no LFS filter or transfer, no Node or Git read of the large payloads, no change to their files or entries. */
async function expectLargeFilesUntouched(f: CombinedVault, stats: string[], entries: string[], runs: Run[]) {
  expect(await f.lfsCalls()).toEqual([])
  expect(await f.payloadStats()).toEqual(stats)
  expect(f.largeEntries()).toEqual(entries)
  for (const run of runs) {
    expect(run.controlDenied).toBe(true)
    expect(run.nodePayloadReads).toBe(0)
    // The observer is armed for the controller's own Git: through the engine's transport a payload read fails while the
    // same read of a small document succeeds, both went through the wrapper, and so did the controller's calls after.
    const { payload, allowed, logged } = run.engineControl
    expect({ payloadDenied: payload !== 0, allowed, logged }).toEqual({ payloadDenied: true, allowed: 0, logged: 2 })
    expect(run.gitCalls.count).toBeGreaterThan(0)
  }
}
const noneStaged = (f: CombinedVault, runs: Run[]) => {
  for (const run of runs) for (const seen of run.seen) expect({ label: seen.label, staged: seen.staged }).toEqual({ label: seen.label, staged: '' })
  for (const root of [f.a, f.b]) expect(f.git(root, 'diff', '--cached', '--name-only')).toBe('')
}

macTest('writing an outside tool changed while WriteFlex was closed is found by a normal opening and sent after the chosen wait, with no save, button or quit mark', async () => {
  const f = await combined()
  try {
    const key = waitKey(f.av)
    await f.settingsA.set('experimental.gitVaultSync', true, 'test', { log: false })
    // The writer chose a one-minute wait in an earlier session; three minutes would be the default.
    await f.settingsA.set(key, 1, 'test', { log: false })
    const stats = await f.payloadStats(), entries = f.largeEntries()
    const head = f.git(f.remote, 'rev-parse', 'main')
    // Before any sync: every document with its bytes, then the outside tool's edits applied to that expectation.
    const expected = await documents(f.a)
    expect(expected.size).toBeGreaterThan(9_800)
    expected.set('draft.md', 'Edited by an outside tool while WriteFlex was closed.\n')
    expected.set('outside/created.md', 'Created by an outside tool while WriteFlex was closed.\n')
    expected.delete('second.md')
    // WriteFlex is closed. An outside tool changes, creates and removes writing, and adds app history.
    await f.put(f.a, 'draft.md', expected.get('draft.md')!)
    await f.put(f.a, 'outside/created.md', expected.get('outside/created.md')!)
    await rm(join(f.a, 'second.md'))
    const ws = new Workspace(f.a)
    const change = await addChange(new ChangeStore(ws), 'Outside change while closed')
    const snapshots = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
    const point = await snapshots.beginRestorePoint('Outside point', 'outside')
    const shot = await snapshots.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'outside' })
    await new VersionStore(ws).append({ id: 'v_outside', path: 'draft.md', name: 'Outside version', author: { name: 'Outside tool' }, ts: 400, snapshotId: shot.id, versionId: point })
    await f.put(f.a, '.writeflex/widget-step-outside.json', '{"local":"this Mac only"}\n')
    // Nothing is sent while closed, and neither a pending-since time nor a quit-resume mark exists.
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(head)
    const closed = new SettingsStore(join(f.base, 'a-settings.json'))
    expect({ pendingSince: closed.get(key + '.pendingSince'), resume: closed.get(key + '.resume') }).toEqual({ pendingSince: null, resume: null })

    const run = await launch(f, 'opening', T0)
    const [opened, early, sent] = run.seen
    // Opening finds the outside changes and does not send them yet.
    expect(run.leftAtQuitOnOpen).toBeNull()
    expect(opened.remoteHead).toBe(head)
    expect(opened.pending).toEqual(expect.arrayContaining(['changed:draft.md', 'new:outside/created.md', 'removed:second.md']))
    expect(opened.internalPending).toEqual(expect.arrayContaining(['.bridle/journal.jsonl', '.writeflex/changes.jsonl', '.writeflex/versions.jsonl']))
    expect(opened.editedAt).toBe(T0)
    expect(early.remoteHead).toBe(head)
    // At the chosen wait the controller sends them by itself.
    expect(sent.at).toBe(T0 + 60_000)
    expect(sent.remoteHead).not.toBe(head)
    expect({ reason: sent.reason, pending: sent.pending, internalPending: sent.internalPending, pairs: sent.pairs }).toEqual({ reason: undefined, pending: [], internalPending: [], pairs: 0 })
    expect(await remoteFile(f, 'draft.md')).toBe(expected.get('draft.md')!)
    // Machine-local state stays on this Mac.
    const remoteFiles = f.git(f.remote, 'ls-tree', '-r', '--name-only', 'main').split('\n')
    expect(remoteFiles).not.toContain('.writeflex/widget-step-outside.json')
    expect(await text(f.a, '.writeflex/widget-step-outside.json')).toBe('{"local":"this Mac only"}\n')
    // After the send and the quit: no quit-resume mark was ever written (null: the key is missing), and the send cleared the
    // pending-since time to the controller's stored 0 (git-sync-app.ts, `operate`). Exact values, not merely falsy.
    expect({ resume: run.resume, pendingSince: run.pendingSince }).toEqual({ resume: null, pendingSince: 0 })
    expect(run.gitCalls.pushes).toBeGreaterThan(0)
    // The event log records the opening's receive and one automatic send: no button, no quit.
    const recorded = ends(await events(f))
    expect(recorded.map(shape)).toEqual(['fetch:open:ok', 'send:automatic:ok'])
    expect(recorded[1].sent.paths).toEqual(expect.arrayContaining(['draft.md', 'outside/created.md', 'second.md']))

    // Mac B receives everything, and the real readers there read the outside history.
    running(await f.B.fetchAndIntegrate(f.bv))
    await expectConverged(f, expected)
    expect((await new ChangeStore(new Workspace(f.b)).list()).some(c => c.id === change.id)).toBe(true)
    expect((await new VersionStore(new Workspace(f.b)).list()).map(v => v.id)).toContain('v_outside')
    const reader = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
    expect(await reader.readSnapshotContent(shot.id)).toBe('Edited by an outside tool while WriteFlex was closed.\n')
    await expect(lstat(join(f.b, '.writeflex/widget-step-outside.json'))).rejects.toThrow()
    noneStaged(f, [run])
    await expectLargeFilesUntouched(f, stats, entries, [run])
  } finally { await f.close() }
}, limit)

macTest('a focused window finds outside changes at its ten-minute check, not sooner and not unfocused, and sends them after the wait', async () => {
  const f = await combined()
  try {
    await f.settingsA.set('experimental.gitVaultSync', true, 'test', { log: false })
    const stats = await f.payloadStats(), entries = f.largeEntries()
    const head = f.git(f.remote, 'rev-parse', 'main')
    // Before any sync; the probe makes the outside tool's two edits.
    const expected = await documents(f.a)
    expect(expected.size).toBeGreaterThan(9_800)
    expected.set('draft.md', 'Edited by an outside tool while WriteFlex was open.\n')
    expected.set('outside-open.md', 'Created by an outside tool while WriteFlex was open.\n')
    const run = await launch(f, 'focused', T0)
    const [opened, beforeCheck, unfocused, found, beforeSend, sent] = run.seen
    expect(opened.pending).toEqual([])
    // The outside edit (at one minute) is not looked for by a per-file query: nothing at 9:59, nor at 10:00 unfocused.
    for (const quiet of [beforeCheck, unfocused]) expect({ label: quiet.label, pending: quiet.pending, remote: quiet.remoteHead }).toEqual({ label: quiet.label, pending: [], remote: head })
    expect(unfocused.at).toBe(T0 + 600_000)
    // The focused check at ten minutes finds it; the three-minute wait then runs from there.
    expect(found.pending).toEqual(expect.arrayContaining(['changed:draft.md', 'new:outside-open.md']))
    expect(found.editedAt).toBe(T0 + 600_000)
    expect(beforeSend.remoteHead).toBe(head)
    expect(sent.at).toBe(T0 + 780_000)
    expect(sent.remoteHead).not.toBe(head)
    expect(sent.pending).toEqual([])
    expect({ resume: run.resume, pendingSince: run.pendingSince }).toEqual({ resume: null, pendingSince: 0 })
    expect(run.gitCalls.pushes).toBeGreaterThan(0)
    expect(ends(await events(f)).map(shape)).toEqual(['fetch:open:ok', 'fetch:automatic:ok', 'send:automatic:ok'])
    running(await f.B.fetchAndIntegrate(f.bv))
    await expectConverged(f, expected)
    noneStaged(f, [run])
    await expectLargeFilesUntouched(f, stats, entries, [run])
  } finally { await f.close() }
}, limit)

macTest('a day offline with a restart keeps saved writing, retries without stalling, and converges with the other Mac and both histories on reconnect', async () => {
  const f = await combined()
  try {
    const key = waitKey(f.av)
    await f.settingsA.set('experimental.gitVaultSync', true, 'test', { log: false })
    const stats = await f.payloadStats(), entries = f.largeEntries()
    const head = f.git(f.remote, 'rev-parse', 'main')
    const prose = 'Written on Mac A during the offline day.\n', proseB = 'Written on Mac B while Mac A was offline.\n'
    // Before any sync; Mac A's probe writes draft.md, Mac B writes second.md below.
    const expected = await documents(f.a)
    expect(expected.size).toBeGreaterThan(9_800)
    expected.set('draft.md', prose)
    expected.set('second.md', proseB)

    // First launch: offline from the start; one save and one restore point; twelve hours of failed attempts; quit.
    const first = await launch(f, 'offline-1', T0)
    for (const seen of first.seen) expect({ label: seen.label, remote: seen.remoteHead }).toEqual({ label: seen.label, remote: head })
    const attempts = first.seen.slice(2)
    for (const seen of attempts) expect({ label: seen.label, reason: seen.reason }).toEqual({ label: seen.label, reason: 'network-unavailable' })
    expect(first.seen[1].pending).toContain('changed:draft.md')
    expect(first.resume).toBe(true)
    expect(first.pendingSince).toBe(T0 + 60_000)
    expect(await text(f.a, 'draft.md')).toBe(prose)

    expect(first.version).toBe('v_offline_a')
    // Overnight, Mac B (reachable) changes another document and its own history (a change, a saved version) and sends.
    await f.put(f.b, 'second.md', proseB)
    const fromB = await addChange(new ChangeStore(new Workspace(f.b)), 'Change from Mac B during the offline day')
    const snapshotsB = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
    const pointB = await snapshotsB.beginRestorePoint('Offline-day point on Mac B', 'day-b')
    const shotB = await snapshotsB.snapshotFile(join(f.b, 'second.md'), { sessionId: 'day-b' })
    await new VersionStore(new Workspace(f.b)).append({ id: 'v_offline_b', path: 'second.md', name: 'Offline-day version on Mac B', author: { name: 'Mac B' }, ts: first.now + 1_800_000, snapshotId: shotB.id, versionId: pointB })
    running(await f.B.send(f.bv))
    const advanced = f.git(f.remote, 'rev-parse', 'main')
    expect(advanced).not.toBe(head)
    expect(await text(f.a, 'draft.md')).toBe(prose)

    // Second launch (a new process on the same settings), an hour later: still offline for the next twelve hours.
    const second = await launch(f, 'offline-2', first.now + 3_600_000)
    expect(second.leftAtQuitOnOpen).toBe('sending')
    const reconnected = second.seen.at(-1)!
    for (const seen of second.seen.slice(0, -1)) expect({ label: seen.label, remote: seen.remoteHead, reason: seen.reason }).toEqual({ label: seen.label, remote: advanced, reason: 'network-unavailable' })
    expect(second.offlineUntil! - T0).toBeGreaterThanOrEqual(24 * 3_600_000)
    // Reconnected, with no save since the evening before: sent at the next retry, nothing paired or left waiting.
    expect(reconnected.remoteHead).not.toBe(advanced)
    expect({ reason: reconnected.reason, pending: reconnected.pending, internalPending: reconnected.internalPending, pairs: reconnected.pairs, leftAtQuit: reconnected.leftAtQuit })
      .toEqual({ reason: undefined, pending: [], internalPending: [], pairs: 0, leftAtQuit: 'sent' })
    // The quit mark was written by the failed quit, so the confirmed send stores it as false; pending-since is cleared to 0.
    expect({ resume: second.resume, pendingSince: second.pendingSince }).toEqual({ resume: false, pendingSince: 0 })
    expect(second.gitCalls.pushes).toBeGreaterThan(0)

    // The event log across both launches: failures only, through the quit and the restart, then one automatic send.
    const records = await events(f), recorded = ends(records)
    expect(records.filter(r => r.type === 'session')).toHaveLength(2)
    const sends = recorded.filter(r => r.sent)
    expect(sends).toHaveLength(1)
    expect(recorded.at(-1)).toBe(sends[0])
    expect(shape(sends[0])).toBe('send:automatic:ok')
    const failures = recorded.slice(0, -1).filter(r => r.op === 'send')
    expect(failures.length).toBeGreaterThanOrEqual(24)
    for (const failure of failures) expect({ outcome: failure.outcome, reason: failure.reason }).toEqual({ outcome: 'failed', reason: 'network-unavailable' })
    expect(failures.map(r => r.trigger)).toEqual(expect.arrayContaining(['automatic', 'quit', 'open']))

    // Mac B receives. Exactly the expected documents on both clones and the remote, both Macs' edits included.
    running(await f.B.fetchAndIntegrate(f.bv))
    await expectConverged(f, expected)
    // Both Macs' history after the common point, through the real readers on both: every new id, and every saved version
    // resolving to its own snapshot with the exact bytes.
    const versionsExpected = [['v_common', undefined, 'The initial draft.\n'], ['v_offline_a', first.shot!, prose], ['v_offline_b', shotB.id, proseB]] as const
    for (const root of [f.a, f.b]) {
      const changes = await new ChangeStore(new Workspace(root)).list()
      expect(changes.map(c => c.summary)).toContain('Common change')
      const changeIds = changes.map(c => c.id)
      expect({ root, missing: [first.change!, fromB.id].filter(id => !changeIds.includes(id)) }).toEqual({ root, missing: [] })
      const versions = await new VersionStore(new Workspace(root)).list()
      const reader = await SnapshotStore.open({ dir: join(root, '.bridle'), root })
      for (const [id, shot, bytes] of versionsExpected) {
        const version = versions.find(v => v.id === id)
        const content = version ? await reader.readSnapshotContent(version.snapshotId) : 'version missing'
        expect({ root, id, snapshot: shot && version?.snapshotId, content }).toEqual({ root, id, snapshot: shot, content: bytes })
      }
      const recordsHere = await reader.entries()
      for (const [point, shot] of [[first.point!, first.shot!], [pointB, shotB.id]]) {
        const start = recordsHere.findIndex(e => e.id === point)
        expect(start).toBeGreaterThanOrEqual(0)
        expect(recordsHere.slice(start + 1).find(e => e.kind === 'snapshot')?.id).toBe(shot)
      }
    }
    noneStaged(f, [first, second])
    await expectLargeFilesUntouched(f, stats, entries, [first, second])
    const settled = new SettingsStore(join(f.base, 'a-settings.json'))
    expect({ resume: settled.get(key + '.resume'), pendingSince: settled.get(key + '.pendingSince') }).toEqual({ resume: false, pendingSince: 0 })
  } finally { await f.close() }
}, limit)

/** Ticket 14's scene: one note with a synthetic key and two ordinary notes, saved together, then one send from Mac A. */
async function flaggedSend(f: Awaited<ReturnType<typeof fixture>>) {
  const fake = 'ghp_' + randomBytes(18).toString('hex')
  const notes: Record<string, string> = {
    'secret.md': `Synthetic fixture only: ${fake}\n`,
    'draft.md': 'Ordinary prose saved beside the flagged document.\n',
    'notes/ordinary.md': 'A second ordinary note saved in the same session.\n',
  }
  for (const [path, body] of Object.entries(notes)) await f.put(f.a, path, body)
  return { fake, notes, result: await f.A.send(f.av) }
}
const remoteFileOrNull = (f: Awaited<ReturnType<typeof fixture>>, path: string) => remoteFile(f, path).catch(() => null)

// What is true at the candidate and must stay true: the flagged bytes reach no object of the remote, the send names the
// flagged document, every note is intact on Mac A, and no ordinary note is lost (it is waiting, or on the remote exactly).
macTest('a document the secret check flags reaches no remote object, is named, stays intact and waiting, and loses nothing beside it', async () => {
  const f = await fixture()
  try {
    const { fake, notes, result } = await flaggedSend(f)
    // Every object in the remote's store, reachable from a ref or not; the control shows the search reads object bodies.
    const objects = (await gitRaw(f, f.remote, ['cat-file', '--batch-all-objects', '--batch'])).toString('latin1')
    expect(objects.includes('The initial draft.\n')).toBe(true)
    expect(objects.includes(fake)).toBe(false)
    expect(result.reason).toMatchObject({ code: 'secret-found', document: 'secret.md' })
    for (const [path, body] of Object.entries(notes)) expect({ path, bytes: (await readFile(join(f.a, path))).toString('latin1') }).toEqual({ path, bytes: body })
    const waiting = result.pending.map(d => d.path)
    expect(waiting).toContain('secret.md')
    for (const path of ['draft.md', 'notes/ordinary.md']) {
      const where = waiting.includes(path) ? 'waiting' : await remoteFileOrNull(f, path) === notes[path] ? 'on the remote exactly' : 'lost'
      expect({ path, where }).not.toEqual({ path, where: 'lost' })
    }
    expect(f.git(f.a, 'diff', '--cached', '--name-only')).toBe('')
  } finally { await f.close() }
}, 120_000)

class FlaggedSendSetupError extends Error { override name = 'FlaggedSendSetupError' }

// DEFECT, one open assertion (plan README, "Added requirements": scanner-held change). Ticket 14
// (docs/plans/disk-writes-2026-11/tickets/14-a-flagged-document-is-held-not-a-stop.md) removes the `test.failing` mark.
// At the candidate the secret check stops the whole send (ADR-0055: "blocks the entire commit/send"), so the ordinary
// prose beside the flagged document stays on Mac A. When the product holds back only the flagged document, Bun reports
// this case as passing unexpectedly. The precondition is checked first and throws its own error, not an expectation
// failure; under `test.failing` that still counts as the expected failure, so the case above, which asserts the same
// precondition, is what turns the run red if the check stops firing.
defectTest('ticket 14 open: the ordinary prose beside a flagged document reaches the remote', async () => {
  const f = await fixture()
  try {
    const { notes, result } = await flaggedSend(f)
    if (result.reason?.code !== 'secret-found') throw new FlaggedSendSetupError(`Setup, not the open assertion: the send stopped with ${result.reason?.code ?? 'no reason'}, not secret-found`)
    expect({ 'draft.md': await remoteFileOrNull(f, 'draft.md'), 'notes/ordinary.md': await remoteFileOrNull(f, 'notes/ordinary.md') })
      .toEqual({ 'draft.md': notes['draft.md'], 'notes/ordinary.md': notes['notes/ordinary.md'] })
  } finally { await f.close() }
}, 120_000)
