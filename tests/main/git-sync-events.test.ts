/**
 * Plan ticket 08, real path: the engine's own event writer on the real-Git two-clone fixture, read back by
 * `writeflex sync-report` in a fresh process whose child-process functions refuse (sync-report-child.ts).
 * Current main has no such command and its last-state record cannot give these totals.
 */
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSyncEventLog, parseSyncEvent, readSyncEvents, summariseSyncEvents, SYNC_EVENT_FOLDER, type SyncBeginRecord, type SyncEndRecord } from '../../src/main/git-sync-events'
import { fixture, snapshot, text } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const repository = process.cwd()
type Report = { ok: boolean; result: { coverage: Record<string, unknown> & { state: string }; counts?: Record<string, number>; failures: Array<{ op: string; reason: string; sent: boolean }>; vault: { path: string }; machine: { computer: string } } }
function report(profile: string, vault: string, ...extra: string[]): { status: number | null; json: Report; stderr: string } {
  const run = spawnSync(process.execPath, ['tests/main/sync-report-child.ts', '--root', vault, '--json', 'sync-report', ...extra], {
    cwd: repository, env: { ...process.env, WRITEFLEX_DATA_DIR: profile }, encoding: 'utf8', timeout: 60_000,
  })
  return { status: run.status, json: JSON.parse(run.stdout || '{}') as Report, stderr: run.stderr }
}
async function bytes(folder: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await readdir(folder, { recursive: true })).sort()) {
    try { out[name] = (await readFile(join(folder, name))).toString('base64') } catch { out[name] = 'directory' }
  }
  return out
}

testWithSafeSyncGitAndGitleaks('a week of sync is counted from the event log, in a fresh process that starts nothing', async () => {
  const f = await fixture()
  try {
    const profile = join(f.base, 'profile'), since = new Date(Date.now() - 60_000).toISOString()
    await mkdir(profile)
    // No log yet: coverage is unavailable, never a week of zero failures.
    const absent = report(profile, f.av, '--since', since)
    expect(absent.stderr).not.toContain('child processes')
    expect(absent.status).toBe(0)
    expect(absent.json.result.coverage).toEqual({ state: 'unavailable', why: 'no-log' })
    expect(absent.json.result.counts).toBeUndefined()
    // The spy is armed: a verb that does run Git is stopped and reported.
    const armed = spawnSync(process.execPath, ['tests/main/sync-report-child.ts', '--root', f.av, '--json', 'check-large-files'], { cwd: repository, env: { ...process.env, WRITEFLEX_DATA_DIR: profile }, encoding: 'utf8' })
    expect(armed.status).toBe(70); expect(armed.stderr).toContain('child processes')

    let log = createSyncEventLog(join(profile, SYNC_EVENT_FOLDER))
    let A = f.engineA({ events: log.write })
    const tip = () => f.git(f.remote, 'rev-parse', 'main')
    // 1. Ordinary prose is sent.
    let before = tip()
    await f.put(f.a, 'draft.md', 'Sent from A.\n')
    expect((await A.send(f.av)).reason).toBeUndefined()
    expect(tip()).not.toBe(before); expect(f.git(f.remote, 'show', 'main:draft.md')).toBe('Sent from A.')
    // 2. Another change is received.
    await f.B.fetchAndIntegrate(f.bv); await f.put(f.b, 'second.md', 'Changed on B.\n'); await f.B.send(f.bv)
    expect((await A.fetchAndIntegrate(f.av)).reason).toBeUndefined()
    expect(await text(f.a, 'second.md')).toBe('Changed on B.\n')
    // 3. A keep-both pair is created, then dismissed.
    await f.put(f.a, 'draft.md', 'A clash.\n'); await f.put(f.b, 'draft.md', 'B clash.\n'); await f.B.send(f.bv)
    const clash = await A.send(f.av)
    expect(clash.pairs).toHaveLength(1)
    expect((await A.dismissPair(f.av, clash.pairs[0]!.id)).pairs).toHaveLength(0)
    // 4. Offline: the send fails and the writing stays here.
    f.git(f.a, 'remote', 'set-url', 'origin', 'ssh://127.0.0.1:1/fixture.git')
    await f.put(f.a, 'draft.md', 'Written offline.\n')
    expect((await A.send(f.av)).reason?.code).toBe('network-unavailable')
    // 5. Restart (a new process: a new writer and engine) and recover.
    f.git(f.a, 'remote', 'set-url', 'origin', f.remote)
    log = createSyncEventLog(join(profile, SYNC_EVENT_FOLDER)); A = f.engineA({ events: log.write })
    before = tip()
    expect((await A.send(f.av)).reason).toBeUndefined()
    expect(tip()).not.toBe(before); expect(f.git(f.remote, 'show', 'main:draft.md')).toBe('Written offline.')
    // 6. The push succeeds and installing it here fails; then a retry.
    await f.B.fetchAndIntegrate(f.bv); await f.put(f.b, 'second.md', 'Changed on B again.\n'); await f.B.send(f.bv)
    await f.put(f.a, 'draft.md', 'Pushed before the fault.\n')
    before = tip()
    const faulted = await f.engineA({ events: log.write, checkpoint: async phase => { if (phase === 'after-write') throw new Error('Synthetic post-push fault') } }).send(f.av)
    expect(faulted.state).toBe('stopped')
    expect(tip()).not.toBe(before); expect(f.git(f.remote, 'show', 'main:draft.md')).toBe('Pushed before the fault.')
    // The retry is a send: the publication it finishes installing here was already counted at its push.
    const published = report(profile, f.av, '--since', since).json.result.counts!.sends
    expect((await A.send(f.av)).reason).toBeUndefined()
    expect(report(profile, f.av, '--since', since).json.result.counts!.sends).toBe(published)
    expect(await text(f.a, 'second.md')).toBe('Changed on B again.\n')
    expect(await text(f.a, 'draft.md')).toBe('Pushed before the fault.\n')

    const first = report(profile, f.av, '--since', since)
    expect(first.stderr).not.toContain('child processes'); expect(first.status).toBe(0)
    const r = first.json.result
    expect(r.vault.path).toBe(f.av); expect(r.machine.computer).toBe('Mac A')
    // The log began after the selected start: honest partial coverage from its first record, with nothing lost.
    expect(r.coverage).toMatchObject({ state: 'partial', gaps: [], unreadable: 0 })
    expect(r.coverage.noRecordBefore as number).toBeGreaterThan(Date.parse(since))
    // Sends: 1 (draft), 3 (draft and the pair's copy), 5 (draft) and the faulted push (draft); the retry pushes nothing
    // new. Receives: 2, the pair's copy in 3, and B's second change installed by the retry. One pair, though recorded
    // at the push and at the installation, and still one after it was dismissed.
    expect(r.counts).toEqual({ sends: 4, documentsSent: 5, receives: 3, documentsReceived: 3, conflicts: 1, failures: 2, alreadySent: 0, noChange: 0, unfinished: 0, started: 7 })
    expect(r.failures.map(x => [x.op, x.reason, x.sent])).toEqual([['send', 'network-unavailable', false], ['send', 'operation-failed', true]])

    // Repeated status and report reads change neither the counts nor any profile or vault byte.
    const held = { profile: await bytes(profile), vault: await snapshot(f) }
    await A.status(f.av); await A.status(f.av)
    const again = report(profile, f.av, '--since', since)
    expect(again.json.result.counts).toEqual(r.counts)
    expect(await bytes(profile)).toEqual(held.profile); expect(await snapshot(f)).toEqual(held.vault)

    // A record cut short at the end of the file is reported, not silently dropped.
    const day = (await readdir(join(profile, SYNC_EVENT_FOLDER)))[0]!
    await appendFile(join(profile, SYNC_EVENT_FOLDER, day), '{"v":1,"type":"end","id":"cut')
    const cut = report(profile, f.av, '--since', since).json.result
    expect(cut.coverage).toMatchObject({ state: 'partial', unreadable: 1 }); expect(cut.counts).toEqual(r.counts)

    // The plain-text report says the same, with the vault and machine.
    const plain = spawnSync(process.execPath, ['tests/main/sync-report-child.ts', '--root', f.av, 'sync-report', '--since', since], { cwd: repository, env: { ...process.env, WRITEFLEX_DATA_DIR: profile }, encoding: 'utf8' })
    expect(plain.status).toBe(0)
    expect(plain.stdout).toContain('Sync report for ' + f.av)
    expect(plain.stdout).toContain('Sent: 4 sends (5 documents)')
    expect(plain.stdout).toContain('Failed: 2 operations')
  } finally { await f.close() }
}, 240_000)

testWithSafeSyncGitAndGitleaks('a log rotated across the week boundary reports its first record honestly', async () => {
  const f = await fixture()
  try {
    const profile = join(f.base, 'profile'), folder = join(profile, SYNC_EVENT_FOLDER), day = 86_400_000
    const vaultId = createHash('sha256').update(f.av).digest('hex')
    let now = Date.now() - 9 * day
    const log = createSyncEventLog(folder, { now: () => now, retainDays: 5 })
    const event = (id: string, extra: object = {}) => ({ v: 1 as const, id, at: new Date(now).toISOString(), vault: f.av, vaultId, computer: 'Mac A', op: 'send' as const, trigger: 'automatic' as const, ...extra })
    log.write({ ...event('old'), type: 'begin' }); log.write({ ...event('old'), type: 'end', outcome: 'failed', reason: 'network-unavailable' })
    now = Date.now() - 2 * day
    log.write({ ...event('new'), type: 'begin' })
    log.write({ ...event('new'), type: 'end', outcome: 'ok', sent: { count: 1, paths: ['draft.md'] } })
    // The nine-day-old file went at rotation (after the write, off its path): the week's report starts at the first record it still has.
    await new Promise(resolve => setImmediate(resolve))
    expect(await readdir(folder)).toHaveLength(1)
    const week = report(profile, f.av).json.result
    expect(week.coverage).toMatchObject({ state: 'partial', noRecordBefore: now })
    expect(week.counts).toMatchObject({ sends: 1, failures: 0 })
    // Without rotation the old failure is still outside the week and is not counted, and coverage is complete.
    await rm(folder, { recursive: true })
    const kept = createSyncEventLog(folder, { now: () => now })
    now = Date.now() - 9 * day; kept.write({ ...event('old'), type: 'begin' }); kept.write({ ...event('old'), type: 'end', outcome: 'failed', reason: 'network-unavailable' })
    now = Date.now() - 2 * day; kept.write({ ...event('new'), type: 'begin' }); kept.write({ ...event('new'), type: 'end', outcome: 'ok', sent: { count: 1, paths: ['draft.md'] } })
    const full = report(profile, f.av).json.result
    expect(full.coverage).toMatchObject({ state: 'complete' })
    expect(full.counts).toMatchObject({ sends: 1, failures: 0, started: 1 })
  } finally { await f.close() }
}, 120_000)

// The report's counting rules, on records alone.
const T = Date.parse('2026-12-02T16:05:00Z')
const base = { v: 1 as const, vault: '/v', vaultId: 'vault', computer: 'This Mac', trigger: 'automatic' as const }
let n = 0
const end = (minutes: number, extra: Partial<SyncEndRecord> = {}): SyncEndRecord => ({ ...base, type: 'end', id: 'op' + n++, at: new Date(T + minutes * 60_000).toISOString(), op: 'send', outcome: 'ok', ...extra })
const begin = (id: string, minutes: number): SyncBeginRecord => ({ ...base, type: 'begin', id, at: new Date(T + minutes * 60_000).toISOString(), op: 'send' })

test('the report counts remote advances, installations, pair identities and failures, and nothing else', () => {
  const records = [
    begin('a', 0), end(1, { id: 'a', sent: { count: 1, paths: ['draft.md'] } }),
    // A push that advanced the remote and then failed to install here: one send and one failure.
    begin('b', 2), end(3, { id: 'b', outcome: 'failed', reason: 'operation-failed', sent: { count: 1, paths: ['draft.md'] }, pairs: [{ id: 'pair-1', path: 'draft.md' }] }),
    // Its retry installs the same pair: still one conflict.
    begin('c', 4), end(5, { id: 'c', op: 'fetch', pairs: [{ id: 'pair-1', path: 'draft.md' }], received: { count: 2, paths: ['x.md', 'y.md'], from: 'Mac B' } }),
    begin('d', 6), end(7, { id: 'd', op: 'fetch' }),
    begin('e', 8),
    { ...begin('other', 9), vaultId: 'another vault' }, end(10, { id: 'other', vaultId: 'another vault', sent: { count: 4, paths: [] } }),
  ]
  const s = summariseSyncEvents({ exists: true, records, unreadable: 0, firstAt: T - 86_400_000 }, 'vault', T - 60_000, T + 3_600_000)
  expect(s.coverage).toMatchObject({ state: 'complete', gaps: [], unreadable: 0 })
  expect(s.counts).toEqual({ sends: 2, documentsSent: 2, receives: 1, documentsReceived: 2, conflicts: 1, failures: 1, alreadySent: 0, noChange: 1, unfinished: 1, started: 5 })
  expect(s.failures).toEqual([{ at: T + 3 * 60_000, op: 'send', trigger: 'automatic', reason: 'operation-failed', sent: true }])
})

test('an absent log is unavailable coverage with no counts; a late start, a gap and a damaged line are partial', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'writeflex-sync-events-'))
  try {
    expect(summariseSyncEvents(readSyncEvents(join(folder, 'missing'), 0), 'vault', 0, T)).toEqual({ coverage: { state: 'unavailable', why: 'no-log' }, failures: [] })
    let now = T
    const log = createSyncEventLog(folder, { now: () => now, dayBytes: 900 })
    log.write(begin('a', 0)); log.write(end(1, { id: 'a' }))
    // The day's file is full: these are lost and reported at the next write that fits.
    log.write(end(2, { id: 'big', sent: { count: 20, paths: Array.from({ length: 20 }, (_, i) => 'a-long-document-name-' + i + '.md') } }))
    now = T + 86_400_000
    log.write(begin('b', 24 * 60))
    await writeFile(join(folder, '2026-12-03.jsonl'), (await readFile(join(folder, '2026-12-03.jsonl'), 'utf8')) + '{"v":1,"type":"end","id":"b"')
    const read = readSyncEvents(folder, T - 7 * 86_400_000, T + 2 * 86_400_000)
    const s = summariseSyncEvents(read, 'vault', T - 7 * 86_400_000, T + 2 * 86_400_000)
    expect(s.coverage).toMatchObject({ state: 'partial', noRecordBefore: T, unreadable: 1, gaps: [{ lost: 1, cause: 'day-limit' }] })
    expect(s.counts).toMatchObject({ started: 2, noChange: 1, unfinished: 1, sends: 0 })
    // A line is cut short only by a process that stopped: the next process's first append starts on a fresh line.
    createSyncEventLog(folder, { now: () => now, dayBytes: 900 }).write(end(24 * 60 + 1, { id: 'b' }))
    expect(summariseSyncEvents(readSyncEvents(folder, T, T + 2 * 86_400_000), 'vault', T, T + 2 * 86_400_000).counts?.unfinished).toBe(0)
    // Retention: a write two weeks on removes the day files older than fourteen days.
    now = T + 15 * 86_400_000
    log.write(begin('c', 15 * 24 * 60))
    await new Promise(resolve => setImmediate(resolve))
    expect((await readdir(folder)).sort()).toEqual(['2026-12-03.jsonl', '2026-12-17.jsonl'])
  } finally { await rm(folder, { recursive: true, force: true }) }
})

test('coverage is per vault, and a malformed nested field makes a line unreadable without throwing', async () => {
  // Another vault's records say nothing about this one.
  const others = [begin('x', 0), { ...end(1, { id: 'x' }), vaultId: 'another vault' }].map(r => ({ ...r, vaultId: 'another vault' }))
  expect(summariseSyncEvents({ exists: true, records: others, unreadable: 0, firstAt: T }, 'vault', T - 60_000, T + 3_600_000).coverage).toEqual({ state: 'unavailable', why: 'no-records' })
  const line = (extra: object) => JSON.stringify({ ...end(2), ...extra })
  for (const bad of [{ alreadySent: null }, { sent: { count: 1, paths: ['a.md'], foreign: null } }, { received: { count: 1, paths: [7], from: 'Mac B' } }, { waiting: { count: 1, paths: null } }, { reason: 'rm -rf\n' }, { machine: 'id\u0007' }]) {
    expect(() => parseSyncEvent(line(bad))).not.toThrow()
    expect(parseSyncEvent(line(bad))).toBeUndefined()
  }
  const folder = await mkdtemp(join(tmpdir(), 'writeflex-sync-events-'))
  try {
    await writeFile(join(folder, '2026-12-02.jsonl'), [JSON.stringify(begin('ok', 0)), line({ id: 'ok' }), line({ sent: { count: 1, paths: ['a.md'], foreign: null } }), 'null', '[]'].join('\n') + '\n')
    const read = readSyncEvents(folder, T - 60_000, T + 3_600_000)
    expect(read.unreadable).toBe(3)
    expect(summariseSyncEvents(read, 'vault', T - 60_000, T + 3_600_000).counts).toMatchObject({ started: 1, noChange: 1 })
  } finally { await rm(folder, { recursive: true, force: true }) }
})
