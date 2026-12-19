// Git vault sync: a document the secret check flags is held back; other writing is still sent (plan disk-writes-2026-11,
// ticket 14, docs/plans/disk-writes-2026-11/tickets/14-a-flagged-document-is-held-not-a-stop.md; ADR-0055).
// Each review route of the first build (pull request 541) is a real-path case on two clones, with the real bundled Git
// and gitleaks, and ends with a search of every object in the remote's store for the flagged bytes. R0 is the existing
// pair in git-vault-sync-two-clones.test.ts. Synthetic keys are made at run time; none is real.
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SnapshotStore } from '@bridle/core'
import { ChangeStore } from '../../src/main/changes'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { internalKind } from '../../src/main/git-vault-sync-internals'
import { readHistoryProjection } from '../../src/backup-helper/history-projection'
import { hasUnsentWriting } from '../../src/shared/git-sync-view'
import { setSyncAppendProtection } from '../../src/main/git-vault-sync-private-history'
import { bundledGitEnv, systemGit } from '../../src/main/developer-tools'
import { fixture, running, text } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const macTest = process.platform === 'darwin' ? testWithSafeSyncGitAndGitleaks : test.skip
const limit = 120_000
type Fixture = Awaited<ReturnType<typeof fixture>>

/** A GitHub token, as the spec gives it. */
const githubToken = () => 'ghp_' + randomBytes(18).toString('hex')
/** The Terraform line's value: 9 different characters from a–z0–9, too short for `generic-api-key` (10 or more). */
function terraformValue(): string {
  const alphabet = [...'abcdefghijklmnopqrstuvwxyz0123456789']
  for (let i = alphabet.length - 1; i > 0; i--) { const j = randomBytes(1)[0] % (i + 1); [alphabet[i], alphabet[j]] = [alphabet[j], alphabet[i]] }
  return alphabet.slice(0, 9).join('')
}

/** Git as the fixture runs it, with the raw output. */
async function gitRaw(f: Fixture, cwd: string, args: string[]): Promise<Buffer> {
  const git = await systemGit()
  if (!git) throw new Error('WriteFlex\'s own Git is missing')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledGitEnv(), ...f.gitEnv, GIT_TERMINAL_PROMPT: '0' }
  return execFileSync(git, args, { cwd, env, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}
const remoteFile = async (f: Fixture, path: string) => (await gitRaw(f, f.remote, ['cat-file', 'blob', 'main:' + path]).catch(() => null))?.toString('latin1') ?? null
/** The remote object search: every object in the bare remote's store, reachable or not, read as latin1. */
async function expectRemoteHasNone(f: Fixture, control: string, secrets: string[]) {
  const objects = (await gitRaw(f, f.remote, ['cat-file', '--batch-all-objects', '--batch'])).toString('latin1')
  expect(objects.includes(control)).toBe(true)
  for (const secret of secrets) {
    expect({ secret: 'raw', found: objects.includes(secret) }).toEqual({ secret: 'raw', found: false })
    expect({ secret: 'JSON-escaped', found: objects.includes(JSON.stringify(secret).slice(1, -1)) }).toEqual({ secret: 'JSON-escaped', found: false })
  }
}

/** Mac A's files before a sync: the notes it wrote, every file under the app folders, every ledger line. */
type Before = { notes: Record<string, string>; internal: string[]; ledgers: Record<string, string[]> }
async function internalFiles(root: string, folder = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    const path = folder ? folder + '/' + entry.name : entry.name
    if (entry.name === '.git') continue
    if (entry.isDirectory()) out.push(...await internalFiles(root, path))
    else if (entry.isFile() && internalKind(path) !== null) out.push(path)
  }
  return out.sort()
}
const ledgerLines = async (root: string, path: string) => (await readFile(join(root, path), 'utf8')).split('\n').filter(Boolean)
async function capture(root: string, notes: string[]): Promise<Before> {
  const internal = await internalFiles(root), ledgers: Record<string, string[]> = {}
  for (const path of internal) if (internalKind(path) === 'ledger') ledgers[path] = await ledgerLines(root, path)
  return { notes: Object.fromEntries(await Promise.all(notes.map(async path => [path, (await readFile(join(root, path))).toString('latin1')] as const))), internal, ledgers }
}
/** A's notes keep their exact bytes, every app file still exists, every ledger line is still there, nothing is staged. */
async function expectIntact(f: Fixture, before: Before) {
  for (const [path, bytes] of Object.entries(before.notes)) expect({ path, bytes: (await readFile(join(f.a, path))).toString('latin1') }).toEqual({ path, bytes })
  const now = new Set(await internalFiles(f.a))
  expect(before.internal.filter(path => !now.has(path))).toEqual([])
  for (const [path, lines] of Object.entries(before.ledgers)) {
    const after = new Set(await ledgerLines(f.a, path))
    expect({ path, missing: lines.filter(line => !after.has(line)) }).toEqual({ path, missing: [] })
  }
  nothingStaged(f)
}
const nothingStaged = (f: Fixture, root = f.a) => expect(f.git(root, 'diff', '--cached', '--name-only')).toBe('')

/** A saved version through the real writers: a Bridle snapshot and a named version pointing at it. */
async function saveVersion(root: string, path: string, id: string, session = 'ticket-14') {
  const snapshots = await SnapshotStore.open({ dir: join(root, '.bridle'), root })
  const shot = await snapshots.snapshotFile(join(root, path), { sessionId: session })
  await new VersionStore(new Workspace(root)).append({ id, path, name: 'Version ' + id, author: { name: 'Test' }, ts: Date.now(), snapshotId: shot.id })
  return shot.id
}
/** Removes a saved version from disk outside WriteFlex (the way out is not built yet): its object, journal and version rows. */
async function removeVersion(root: string, snapshotId: string, versionId: string) {
  const journal = join(root, '.bridle/journal.jsonl'), versions = join(root, '.writeflex/versions.jsonl')
  const rows = (await readFile(journal, 'utf8')).split('\n').filter(Boolean)
  const shot = rows.map(line => JSON.parse(line)).find(row => row.id === snapshotId)
  if (!shot?.hash) throw new Error('No snapshot ' + snapshotId)
  if (!rows.some(line => { const row = JSON.parse(line); return row.id !== snapshotId && row.hash === shot.hash })) await unlink(join(root, '.bridle/objects', shot.hash))
  await writeFile(journal, rows.filter(line => JSON.parse(line).id !== snapshotId).map(line => line + '\n').join(''))
  await writeFile(versions, (await readFile(versions, 'utf8')).split('\n').filter(Boolean).filter(line => JSON.parse(line).id !== versionId).map(line => line + '\n').join(''))
}
/** Every version the real readers list on a clone, each read through its snapshot. */
async function versionsOn(root: string) {
  const versions = await new VersionStore(new Workspace(root)).list()
  const reader = await SnapshotStore.open({ dir: join(root, '.bridle'), root })
  return Promise.all(versions.map(async v => ({ id: v.id, path: v.path, content: v.snapshotId ? await reader.readSnapshotContent(v.snapshotId).catch(() => 'unreadable') : 'no snapshot' })))
}
/** The projection's state, or its reason when it could not be read, so a failure names its cause. */
const projected = (read: Awaited<ReturnType<typeof readHistoryProjection>>) => read.state === 'complete' ? read.state : read.reason
const document = (path: string) => !path.split('/').some(part => part.startsWith('.'))

testWithSafeSyncGitAndGitleaks('R1 a byte-identical copy of a flagged document under another name is held with it, and so is its saved version', async () => {
  const f = await fixture()
  try {
    const value = terraformValue(), line = `password = "${value}"\n`
    await f.put(f.a, 'infra/main.tf', line)
    await saveVersion(f.a, 'infra/main.tf', 'v_main_tf')
    await f.put(f.a, 'infra/main.txt', line)
    await f.put(f.a, 'draft.md', 'Prose sent beside a held configuration file.\n')
    const before = await capture(f.a, ['infra/main.tf', 'infra/main.txt', 'draft.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held).toEqual([
      { path: 'infra/main.tf', cause: 'secret', state: 'changed', kind: 'password' },
      { path: 'infra/main.txt', cause: 'secret', state: 'changed', kind: 'password' },
    ])
    expect(await remoteFile(f, 'draft.md')).toBe('Prose sent beside a held configuration file.\n')
    expect(await remoteFile(f, 'infra/main.txt')).toBeNull()
    await expectRemoteHasNone(f, 'Prose sent beside a held configuration file.\n', [value])
    await expectIntact(f, before)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R2 a change record whose text holds the flagged line waits with its Collection\'s history', async () => {
  const f = await fixture()
  try {
    const value = terraformValue(), line = `password = "${value}"`
    await f.put(f.a, 'infra/main.tf', line + '\n')
    await saveVersion(f.a, 'infra/main.tf', 'v_main_tf')
    await f.put(f.a, 'infra/main.txt', line + '\n')
    await new ChangeStore(new Workspace(f.a)).add({ path: 'infra/main.tf', provenance: 'agent', editClass: 'content', summary: 'Set the password', oldText: 'password = ""', newText: line, isCorrection: false })
    await f.put(f.a, 'draft.md', 'Prose sent beside a held change record.\n')
    const before = await capture(f.a, ['infra/main.tf', 'infra/main.txt', 'draft.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['infra/main.tf', 'infra/main.txt'])
    expect(r.heldHistory).toEqual({ folders: [{ folder: '', name: f.av.split('/').at(-1)! }], removals: 0 })
    expect(await remoteFile(f, 'draft.md')).toBe('Prose sent beside a held change record.\n')
    await expectRemoteHasNone(f, 'Prose sent beside a held change record.\n', [value, line])
    await expectIntact(f, before)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R3 no partial history: a held Collection\'s versions wait whole and arrive whole once the key is gone', async () => {
  const f = await fixture()
  try {
    running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken()
    const drafts = ['Draft, first saved version.\n', 'Draft, second saved version.\n']
    await f.put(f.a, 'draft.md', drafts[0]); await saveVersion(f.a, 'draft.md', 'v_draft_1')
    await f.put(f.a, 'draft.md', drafts[1]); await saveVersion(f.a, 'draft.md', 'v_draft_2')
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    const secretShot = await saveVersion(f.a, 'secret.md', 'v_secret')
    let before = await capture(f.a, ['draft.md', 'secret.md'])
    const first = await f.A.send(f.av)
    expect(first.reason).toBeUndefined()
    expect(first.held?.map(h => h.path)).toEqual(['secret.md'])
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    // On B: the draft travelled, its history did not; everything B lists, B can read; the projection has no failure.
    expect(await text(f.b, 'draft.md')).toBe(drafts[1])
    const listed = await versionsOn(f.b)
    for (const v of listed) expect(v.content).not.toBe('unreadable')
    expect(listed.map(v => v.id)).not.toContain('v_draft_1')
    expect(listed.map(v => v.id)).not.toContain('v_draft_2')
    expect(listed.map(v => v.id)).not.toContain('v_secret')
    expect(projected(await readHistoryProjection(f.b, document))).toBe('complete')
    await expectRemoteHasNone(f, drafts[1], [key])

    // The key leaves the document; its key-bearing version is removed from A's disk; A sends.
    await f.put(f.a, 'secret.md', 'A clean revision.\n')
    await removeVersion(f.a, secretShot, 'v_secret')
    before = await capture(f.a, ['draft.md', 'secret.md'])
    running(await f.A.send(f.av))
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    const after = await versionsOn(f.b)
    expect(after.filter(v => v.path === 'draft.md').map(v => [v.id, v.content]).sort()).toEqual([['v_draft_1', drafts[0]], ['v_draft_2', drafts[1]]])
    expect(await text(f.b, 'secret.md')).toBe('A clean revision.\n')
    await expectRemoteHasNone(f, drafts[0], [key])
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R4 a held rename keeps the old name on the remote until the new name can be sent', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'topic.md', 'The topic as first sent.\n')
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken()
    await rm(join(f.a, 'topic.md'))
    await f.put(f.a, 'topic-renamed.md', `The topic as first sent.\nSynthetic fixture only: ${key}\n`)
    await f.put(f.a, 'draft.md', 'Prose changed beside the rename.\n')
    let before = await capture(f.a, ['topic-renamed.md', 'draft.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['topic-renamed.md'])
    expect(r.pending).toEqual([])
    expect(r.heldHistory?.removals).toBe(1)
    expect(await remoteFile(f, 'topic.md')).toBe('The topic as first sent.\n')
    expect(await remoteFile(f, 'topic-renamed.md')).toBeNull()
    expect(await remoteFile(f, 'draft.md')).toBe('Prose changed beside the rename.\n')
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    expect(await text(f.b, 'topic.md')).toBe('The topic as first sent.\n')
    await expectRemoteHasNone(f, 'Prose changed beside the rename.\n', [key])

    await f.put(f.a, 'topic-renamed.md', 'The topic as first sent.\n')
    before = await capture(f.a, ['topic-renamed.md', 'draft.md'])
    running(await f.A.send(f.av))
    await expectIntact(f, before)
    expect(await remoteFile(f, 'topic-renamed.md')).toBe('The topic as first sent.\n')
    expect(await remoteFile(f, 'topic.md')).toBeNull()
    await expectRemoteHasNone(f, 'Prose changed beside the rename.\n', [key])
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R5 the other Mac touching a held Collection falls back to the stopped receive, which never overwrites A\'s unsent history', async () => {
  const f = await fixture()
  try {
    running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken()
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\nFirst saved version.\n`)
    const shotOne = await saveVersion(f.a, 'secret.md', 'v_secret_1')
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\nSecond saved version.\n`)
    const shotTwo = await saveVersion(f.a, 'secret.md', 'v_secret_2')
    const held = await f.A.send(f.av)
    expect(held.reason).toBeUndefined()
    expect(held.held?.map(h => h.path)).toEqual(['secret.md'])
    // B saves a version of a changed draft.md and sends; B also writes different bytes at one of A's unsent object paths.
    const journalA = (await readFile(join(f.a, '.bridle/journal.jsonl'), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
    const collided = journalA.find(row => row.id === shotOne).hash as string
    await f.put(f.b, 'draft.md', 'Draft changed on Mac B.\n')
    await saveVersion(f.b, 'draft.md', 'v_draft_b', 'mac-b')
    await f.put(f.b, '.bridle/objects/' + collided, 'Different bytes written on Mac B.\n')
    running(await f.B.send(f.bv))
    const remoteTip = f.git(f.remote, 'rev-parse', 'main')
    const objectBytes = await readFile(join(f.a, '.bridle/objects', collided))

    // A's send stops: the other copy touched the held Collection's history (the fallback).
    let before = await capture(f.a, ['secret.md'])
    const stopped = await f.A.send(f.av)
    expect(stopped.reason).toMatchObject({ code: 'secret-found', document: 'secret.md' })
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(remoteTip)
    await expectIntact(f, before)
    // A's receive goes through the stopped receive: B's writing and history arrive, A's own history is untouched.
    before = await capture(f.a, ['secret.md'])
    const received = await f.A.fetchAndIntegrate(f.av)
    expect(received.reason).toMatchObject({ code: 'secret-found' })
    expect(await text(f.a, 'draft.md')).toBe('Draft changed on Mac B.\n')
    expect((await readFile(join(f.a, '.bridle/objects', collided))).equals(objectBytes)).toBe(true)
    expect((await versionsOn(f.a)).find(v => v.id === 'v_draft_b')?.content).toBe('Draft changed on Mac B.\n')
    await expectIntact(f, before)
    await expectRemoteHasNone(f, 'Draft changed on Mac B.\n', [key])

    // The key leaves the document and its two key-bearing versions leave A's disk; A sends.
    await f.put(f.a, 'secret.md', 'A clean revision.\n')
    await removeVersion(f.a, shotOne, 'v_secret_1'); await removeVersion(f.a, shotTwo, 'v_secret_2')
    before = await capture(f.a, ['secret.md'])
    running(await f.A.send(f.av))
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    for (const root of [f.a, f.b]) expect({ root, content: (await versionsOn(root)).find(v => v.id === 'v_draft_b')?.content }).toEqual({ root, content: 'Draft changed on Mac B.\n' })
    expect(await text(f.b, 'secret.md')).toBe('A clean revision.\n')
    await expectRemoteHasNone(f, 'Draft changed on Mac B.\n', [key])
  } finally { await f.close() }
}, limit)

/** One launch of the real controller on Mac A, as in git-vault-sync-two-clones.test.ts (git-vault-sync-two-clone-probe.ts). */
async function launchHeldCleaned(f: Fixture, now: number) {
  const temp = join(f.base, 'tmp')
  await mkdir(temp, { recursive: true })
  const child = Bun.spawn([process.execPath, 'tests/main/git-vault-sync-two-clone-probe.ts'], {
    cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, TMPDIR: temp, WF_PROBE: JSON.stringify({ mode: 'held-cleaned', base: f.base, vault: f.av, remote: f.remote, profile: join(f.base, 'profile-a'), now, payloads: [], blobs: [] }) },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  const code = await Promise.race([child.exited, new Promise<'hung'>(resolve => { timer = setTimeout(() => resolve('hung'), 90_000) })]).finally(() => clearTimeout(timer))
  if (code === 'hung') { child.kill('SIGKILL'); await child.exited; throw new Error('The controller launch hung and was killed.') }
  const [out, err] = await output
  if (code !== 0) throw new Error(`Launch failed (${code}):\n${err}\n${out}`)
  return JSON.parse(out.trim().split('\n').at(-1)!) as { seen: { label: string; state: string; reason?: string; pending: string[]; staged: string }[] }
}

macTest('R6 a held document cleaned in another editor is waiting again at once, and the controller sends it', async () => {
  const f = await fixture()
  try {
    const key = githubToken()
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    await f.put(f.a, 'draft.md', 'Prose sent while secret.md is held.\n')
    const held = await f.A.send(f.av)
    expect(held.held?.map(h => h.path)).toEqual(['secret.md'])
    // Another editor removes the key. No sync operation runs between this write and the status below.
    await writeFile(join(f.a, 'secret.md'), 'A clean revision written by another editor.\n')
    const now = await f.A.status(f.av)
    expect({ state: now.state, pending: now.pending.map(d => d.path), held: now.held?.map(h => h.path) }).toEqual({ state: 'waiting-to-send', pending: ['secret.md'], held: [] })
    expect(hasUnsentWriting(now)).toBe(true)
    // The real controller: the opening finds it waiting and the chosen wait (one minute) sends it.
    await f.settingsA.set('experimental.gitVaultSync', true, 'test', { log: false })
    await f.settingsA.set('git-sync.wait.' + createHash('sha256').update(f.av).digest('hex'), 1, 'test', { log: false })
    const run = await launchHeldCleaned(f, Date.UTC(2027, 0, 15, 9, 0, 0))
    const last = run.seen.at(-1)!
    expect({ state: last.state, reason: last.reason, pending: last.pending, staged: last.staged }).toEqual({ state: 'up-to-date', reason: undefined, pending: [], staged: '' })
    expect(await remoteFile(f, 'secret.md')).toBe('A clean revision written by another editor.\n')
    await expectRemoteHasNone(f, 'Prose sent while secret.md is held.\n', [key])
    nothingStaged(f)
  } finally { await f.close() }
}, limit)

/** R7's common start: both Macs have draft.md and notes.md, sent and received. */
async function sentState(f: Fixture) {
  await f.put(f.a, 'notes.md', 'Notes both Macs have.\n')
  running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
}

testWithSafeSyncGitAndGitleaks('R7 receiving while stopped keeps the other Mac\'s history, stages nothing, and sends every row once the key is gone', async () => {
  const f = await fixture()
  try {
    await sentState(f)
    const key = githubToken(), local = `Synthetic fixture only: ${key}\n`
    await f.put(f.a, 'draft.md', local)
    await saveVersion(f.a, 'notes.md', 'v_notes_a', 'mac-a')
    await f.put(f.b, 'draft.md', 'Draft changed on Mac B.\n')
    await saveVersion(f.b, 'notes.md', 'v_notes_b', 'mac-b')
    running(await f.B.send(f.bv))
    // Paths A had changed before the receive, new (untracked) ones included: A's first saved version creates its ledgers.
    const changedBefore = [...f.git(f.a, 'diff', '--name-only', 'HEAD').split('\n'), ...f.git(f.a, 'ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean).sort()
    const ledgersB = { '.bridle/journal.jsonl': await ledgerLines(f.b, '.bridle/journal.jsonl'), '.writeflex/versions.jsonl': await ledgerLines(f.b, '.writeflex/versions.jsonl') }
    const before = await capture(f.a, ['draft.md'])
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason).toMatchObject({ code: 'secret-found', document: 'draft.md' })
    expect(await text(f.a, 'draft.md')).toBe(local)
    const pair = r.pairs.find(p => p['local'] === 'draft.md')
    expect(pair && await text(f.a, pair.other)).toBe('Draft changed on Mac B.\n')
    for (const [path, lines] of Object.entries(ledgersB)) {
      const here = new Set(await ledgerLines(f.a, path))
      expect({ path, missing: lines.filter(line => !here.has(line)) }).toEqual({ path, missing: [] })
    }
    expect((await versionsOn(f.a)).find(v => v.id === 'v_notes_b')?.content).toBe('Notes both Macs have.\n')
    await expectIntact(f, before)
    expect(f.git(f.a, 'diff', '--name-only', 'HEAD').split('\n').filter(Boolean).sort().filter(path => !changedBefore.includes(path))).toEqual([])
    await expectRemoteHasNone(f, 'Draft changed on Mac B.\n', [key])

    // The key leaves draft.md; A sends; the remote has every row from both Macs.
    await f.put(f.a, 'draft.md', 'Draft cleaned on Mac A.\n')
    const after = await capture(f.a, ['draft.md'])
    // The "(from Mac B)" pair stays listed until the writer settles it, so this send is judged by its reason, not by running().
    expect((await f.A.send(f.av)).reason).toBeUndefined()
    await expectIntact(f, after)
    for (const path of Object.keys(ledgersB)) {
      const remote = new Set(((await remoteFile(f, path)) ?? '').split('\n').filter(Boolean))
      const rows = [...after.ledgers[path], ...ledgersB[path as keyof typeof ledgersB]]
      expect({ path, missing: rows.filter(line => !remote.has(line)) }).toEqual({ path, missing: [] })
    }
    running(await f.B.fetchAndIntegrate(f.bv))
    expect((await versionsOn(f.b)).find(v => v.id === 'v_notes_a')?.content).toBe('Notes both Macs have.\n')
    await expectRemoteHasNone(f, 'Draft cleaned on Mac A.\n', [key])
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R7 a setting both Macs changed stops the whole stopped receive: HEAD, index and files unchanged', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, '.writeflex/vault.json', '{"updatedAt":1}\n')
    await sentState(f)
    const key = githubToken()
    await f.put(f.a, 'draft.md', `Synthetic fixture only: ${key}\n`)
    await saveVersion(f.a, 'notes.md', 'v_notes_a', 'mac-a')
    await f.put(f.a, '.writeflex/vault.json', '{"updatedAt":2,"from":"a"}\n')
    await f.put(f.b, 'draft.md', 'Draft changed on Mac B.\n')
    await saveVersion(f.b, 'notes.md', 'v_notes_b', 'mac-b')
    await f.put(f.b, '.writeflex/vault.json', '{"updatedAt":3,"from":"b"}\n')
    running(await f.B.send(f.bv))
    const head = f.git(f.a, 'rev-parse', 'HEAD'), index = await readFile(join(f.a, '.git/index'))
    const before = await capture(f.a, ['draft.md', '.writeflex/vault.json'])
    const files = Object.fromEntries(await Promise.all(before.internal.map(async path => [path, (await readFile(join(f.a, path))).toString('latin1')] as const)))
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason).toMatchObject({ code: 'secret-found' })
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(head)
    expect((await readFile(join(f.a, '.git/index'))).equals(index)).toBe(true)
    for (const [path, bytes] of Object.entries(files)) expect({ path, bytes: (await readFile(join(f.a, path))).toString('latin1') }).toEqual({ path, bytes })
    expect(await lstat(join(f.a, '.bridle/objects')).then(() => true)).toBe(true)
    await expectIntact(f, before)
    await expectRemoteHasNone(f, 'Draft changed on Mac B.\n', [key])
  } finally { await f.close() }
}, limit)

/** A forked Bridle journal on A, as git-vault-sync-private-history.test.ts seeds it: both Macs append to one shared
 *  restore point, A's send keeps the remote's journal and projects A's rows as a `.from-…` tail. */
async function forkedJournal(f: Fixture) {
  const sa = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
  await f.put(f.a, 'draft.md', 'start\n'); await f.put(f.a, 'second.md', 'start\n')
  await sa.beginRestorePoint('Shared', 'same'); f.git(f.a, 'add', '-A'); f.git(f.a, 'commit', '-m', 'seed'); f.git(f.a, 'push'); f.git(f.b, 'pull', '--no-rebase', '--no-edit')
  const sb = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
  await sb.snapshotFile(join(f.b, 'second.md'), { sessionId: 'same' }); await sb.beginRestorePoint('B own', 'b'); await sb.snapshotFile(join(f.b, 'second.md'), { sessionId: 'b' })
  f.git(f.b, 'add', '-A'); f.git(f.b, 'commit', '-m', 'B checkpoint'); f.git(f.b, 'push')
  await sa.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'same' }); await sa.beginRestorePoint('A own', 'a'); await sa.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'a' })
  await f.put(f.a, 'draft.md', 'A document in the fork round.\n')
  expect((await f.A.send(f.av)).reason).toBeUndefined()
  expect(f.git(f.a, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n')).toContain('.bridle/journal.jsonl.sync-fork.json')
  return sa
}
/** Every object reachable from a clone's HEAD, read as latin1: what this Mac would send next. */
async function reachableObjects(f: Fixture, root: string): Promise<string> {
  const ids = (await gitRaw(f, root, ['rev-list', '--objects', 'HEAD'])).toString().split('\n').filter(Boolean).map(line => line.split(' ')[0])
  const git = await systemGit()
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledGitEnv(), ...f.gitEnv }
  return execFileSync(git!, ['cat-file', '--batch'], { cwd: root, env, input: ids.join('\n') + '\n', maxBuffer: 256 * 1024 * 1024 }).toString('latin1')
}

/** Both secrets checked on every object a clone would send next. */
async function expectReachableHasNone(f: Fixture, root: string, secrets: string[], step: string) {
  const objects = await reachableObjects(f, root)
  for (const secret of secrets) {
    expect({ step, secret: 'raw', found: objects.includes(secret) }).toEqual({ step, secret: 'raw', found: false })
    expect({ step, secret: 'JSON-escaped', found: objects.includes(JSON.stringify(secret).slice(1, -1)) }).toEqual({ step, secret: 'JSON-escaped', found: false })
  }
}

testWithSafeSyncGitAndGitleaks('R8 a forked journal in a held store: a Terraform value in a saved restore-point label stays on A (review of the build, B1)', async () => {
  setSyncAppendProtection(true)
  const f = await fixture()
  try {
    const sa = await forkedJournal(f)
    const value = terraformValue(), line = `password = "${value}"`
    await f.put(f.a, 'main.tf', line + '\n')
    await sa.beginRestorePoint(line, 'held'); await sa.snapshotFile(join(f.a, 'main.tf'), { sessionId: 'held' })
    await f.put(f.a, 'ordinary.md', 'Ordinary prose sent beside a forked held journal.\n')
    const before = await capture(f.a, ['main.tf', 'ordinary.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held).toEqual([{ path: 'main.tf', cause: 'secret', state: 'changed', kind: 'password' }])
    expect(await remoteFile(f, 'ordinary.md')).toBe('Ordinary prose sent beside a forked held journal.\n')
    await expectRemoteHasNone(f, 'Ordinary prose sent beside a forked held journal.\n', [value, line])
    await expectReachableHasNone(f, f.a, [value, line], 'after the held send')
    await expectIntact(f, before)
  } finally { setSyncAppendProtection(false); await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('R9 a forked journal in a held store: a held row\'s marker reaches neither the remote nor, through a stopped receive, A\'s own history (B1, I2)', async () => {
  setSyncAppendProtection(true)
  const f = await fixture()
  try {
    const sa = await forkedJournal(f)
    running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken(), marker = 'Held row marker ' + randomBytes(8).toString('hex')
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    await sa.beginRestorePoint(marker, 'held'); await sa.snapshotFile(join(f.a, 'secret.md'), { sessionId: 'held' })
    await f.put(f.a, 'ordinary.md', 'Ordinary prose sent beside a held row.\n')
    let before = await capture(f.a, ['secret.md', 'ordinary.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['secret.md'])
    await expectRemoteHasNone(f, 'Ordinary prose sent beside a held row.\n', [key, marker])
    await expectReachableHasNone(f, f.a, [key, marker], 'after the held send')
    await expectIntact(f, before)

    // The other Mac changes the held Collection's history: A's receive is the stopped receive (I2).
    running(await f.B.fetchAndIntegrate(f.bv))
    await f.put(f.b, 'second.md', 'Second changed on Mac B.\n')
    await saveVersion(f.b, 'second.md', 'v_second_b', 'mac-b')
    running(await f.B.send(f.bv))
    before = await capture(f.a, ['secret.md', 'ordinary.md'])
    const received = await f.A.fetchAndIntegrate(f.av)
    expect(received.reason).toMatchObject({ code: 'secret-found' })
    expect(await text(f.a, 'second.md')).toBe('Second changed on Mac B.\n')
    await expectReachableHasNone(f, f.a, [key, marker], 'after the stopped receive')
    await expectIntact(f, before)
    // A's next send has B's history under it: the hold applies again, and the stopped receive's merge goes out with it.
    before = await capture(f.a, ['secret.md', 'ordinary.md'])
    const again = await f.A.send(f.av)
    expect(again.reason).toBeUndefined()
    expect(again.held?.map(h => h.path)).toEqual(['secret.md'])
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(f.git(f.a, 'rev-parse', 'HEAD'))
    await expectRemoteHasNone(f, 'Second changed on Mac B.\n', [key, marker])
    await expectIntact(f, before)
  } finally { setSyncAppendProtection(false); await f.close() }
}, limit)

const ledgerPaths = (store: string) => [store + '.bridle/journal.jsonl', store + '.writeflex/versions.jsonl']

testWithSafeSyncGitAndGitleaks('a held document in a nested Collection holds that Collection\'s store and the vault\'s; a sibling Collection\'s history is sent', async () => {
  const f = await fixture()
  try {
    running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken(), notes = join(f.a, 'notes')
    // The saved version is not byte-identical to the document, so only the document's own stores hold the nested one.
    await f.put(f.a, 'notes/secret.md', `Synthetic fixture only: ${key}\nFirst saved version.\n`)
    const shot = await saveVersion(notes, 'secret.md', 'v_secret_nested')
    await f.put(f.a, 'notes/secret.md', `Synthetic fixture only: ${key}\nEdited after the saved version.\n`)
    await f.put(f.a, 'notes/plan.md', 'A clean plan in the nested Collection.\n'); await saveVersion(notes, 'plan.md', 'v_plan_nested')
    await f.put(f.a, 'draft.md', 'Draft beside a nested hold.\n'); await saveVersion(f.a, 'draft.md', 'v_draft_root')
    await f.put(f.a, 'other/topic.md', 'A sibling Collection\'s topic.\n'); await saveVersion(join(f.a, 'other'), 'topic.md', 'v_topic_other')
    let before = await capture(f.a, ['notes/secret.md', 'notes/plan.md', 'draft.md', 'other/topic.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held).toEqual([{ path: 'notes/secret.md', cause: 'secret', state: 'changed', kind: 'github-token' }])
    const folders = [{ folder: '', name: f.av.split('/').at(-1)! }, { folder: 'notes', name: 'notes' }]
    expect(r.heldHistory).toEqual({ folders, removals: 0 })
    // The record read back by status(), which runs no scan, names the same stores.
    expect((await f.A.status(f.av)).heldHistory).toEqual({ folders, removals: 0 })
    expect(await remoteFile(f, 'draft.md')).toBe('Draft beside a nested hold.\n')
    expect(await remoteFile(f, 'other/topic.md')).toBe('A sibling Collection\'s topic.\n')
    expect(await remoteFile(f, 'notes/plan.md')).toBe('A clean plan in the nested Collection.\n')
    for (const path of ledgerPaths('other/')) expect({ path, sent: await remoteFile(f, path) !== null }).toEqual({ path, sent: true })
    for (const path of [...ledgerPaths(''), ...ledgerPaths('notes/')]) expect({ path, sent: await remoteFile(f, path) }).toEqual({ path, sent: null })
    await expectRemoteHasNone(f, 'Draft beside a nested hold.\n', [key])
    await expectIntact(f, before)

    await f.put(f.a, 'notes/secret.md', 'A clean nested revision.\n')
    await removeVersion(notes, shot, 'v_secret_nested')
    before = await capture(f.a, ['notes/secret.md', 'notes/plan.md', 'draft.md', 'other/topic.md'])
    running(await f.A.send(f.av))
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    expect(await text(f.b, 'notes/secret.md')).toBe('A clean nested revision.\n')
    expect((await versionsOn(join(f.b, 'notes'))).find(v => v.id === 'v_plan_nested')?.content).toBe('A clean plan in the nested Collection.\n')
    expect((await versionsOn(f.b)).find(v => v.id === 'v_draft_root')?.content).toBe('Draft beside a nested hold.\n')
    await expectRemoteHasNone(f, 'A clean nested revision.\n', [key])
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('a vault in a repository subfolder: the held stores and the held-history note are named from the vault, and the record reads back', async () => {
  const f = await fixture(true)
  try {
    running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken(), notes = join(f.av, 'notes')
    await f.put(f.a, 'vault/notes/secret.md', `Synthetic fixture only: ${key}\n`)
    const shot = await saveVersion(notes, 'secret.md', 'v_secret_sub')
    await f.put(f.a, 'vault/draft.md', 'Draft in a vault subfolder.\n'); await saveVersion(f.av, 'draft.md', 'v_draft_sub')
    let before = await capture(f.a, ['vault/notes/secret.md', 'vault/draft.md'])
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held).toEqual([{ path: 'notes/secret.md', cause: 'secret', state: 'changed', kind: 'github-token' }])
    const folders = [{ folder: '', name: 'vault' }, { folder: 'notes', name: 'notes' }]
    expect(r.heldHistory).toEqual({ folders, removals: 0 })
    expect((await f.A.status(f.av)).heldHistory).toEqual({ folders, removals: 0 })
    expect(r.internalPending).toEqual([])
    expect(await remoteFile(f, 'vault/draft.md')).toBe('Draft in a vault subfolder.\n')
    for (const path of [...ledgerPaths('vault/'), ...ledgerPaths('vault/notes/')]) expect({ path, sent: await remoteFile(f, path) }).toEqual({ path, sent: null })
    expect(await remoteFile(f, 'sibling/notes.md')).toBe('Original sibling.\n')
    await expectRemoteHasNone(f, 'Draft in a vault subfolder.\n', [key])
    await expectIntact(f, before)

    await f.put(f.a, 'vault/notes/secret.md', 'A clean revision in the subfolder vault.\n')
    await removeVersion(notes, shot, 'v_secret_sub')
    before = await capture(f.a, ['vault/notes/secret.md', 'vault/draft.md'])
    running(await f.A.send(f.av))
    expect((await f.A.status(f.av)).heldHistory).toBeUndefined()
    await expectIntact(f, before)
    running(await f.B.fetchAndIntegrate(f.bv))
    expect(await text(f.b, 'vault/notes/secret.md')).toBe('A clean revision in the subfolder vault.\n')
    expect((await versionsOn(f.bv)).find(v => v.id === 'v_draft_sub')?.content).toBe('Draft in a vault subfolder.\n')
    await expectRemoteHasNone(f, 'A clean revision in the subfolder vault.\n', [key])
  } finally { await f.close() }
}, limit)

// Forked journals in held stores (review of the build, 16 December 2026): nested, subfolder vault, theirs-only and sibling forks.
async function seedFork(f: Fixture, rel: string, pushFirst: 'B' | 'A' = 'B') {
  const dirA = join(f.a, rel), dirB = join(f.b, rel)
  await mkdir(dirA, { recursive: true })
  const sa = await SnapshotStore.open({ dir: join(dirA, '.bridle'), root: dirA })
  await f.put(f.a, rel + 'dx.md', 'start\n'); await f.put(f.a, rel + 'sx.md', 'start\n')
  await sa.beginRestorePoint('Shared', 'same'); f.git(f.a, 'add', '-A'); f.git(f.a, 'commit', '-m', 'seed'); f.git(f.a, 'push'); f.git(f.b, 'pull', '--no-rebase', '--no-edit')
  const sb = await SnapshotStore.open({ dir: join(dirB, '.bridle'), root: dirB })
  if (pushFirst === 'B') {
    await sb.snapshotFile(join(dirB, 'sx.md'), { sessionId: 'same' }); await sb.beginRestorePoint('B own', 'b'); await sb.snapshotFile(join(dirB, 'sx.md'), { sessionId: 'b' })
    f.git(f.b, 'add', '-A'); f.git(f.b, 'commit', '-m', 'B checkpoint'); f.git(f.b, 'push')
    await sa.snapshotFile(join(dirA, 'dx.md'), { sessionId: 'same' }); await sa.beginRestorePoint('A own', 'a'); await sa.snapshotFile(join(dirA, 'dx.md'), { sessionId: 'a' })
    await f.put(f.a, rel + 'dx.md', 'A document in the fork round.\n')
  } else {
    await sa.snapshotFile(join(dirA, 'dx.md'), { sessionId: 'same' }); await sa.beginRestorePoint('A own', 'a'); await sa.snapshotFile(join(dirA, 'dx.md'), { sessionId: 'a' })
    f.git(f.a, 'add', '-A'); f.git(f.a, 'commit', '-m', 'A checkpoint'); f.git(f.a, 'push')
    await sb.snapshotFile(join(dirB, 'sx.md'), { sessionId: 'same' }); await sb.beginRestorePoint('B own', 'b'); await sb.snapshotFile(join(dirB, 'sx.md'), { sessionId: 'b' })
    await f.put(f.b, rel + 'sx.md', 'B document in the fork round.\n')
  }
  return { sa, sb }
}
const forkIn = (f: Fixture, root: string, rel: string) => f.git(root, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').includes(rel + '.bridle/journal.jsonl.sync-fork.json')

for (const [label, sub, rel] of [['nested', false, 'notes/'], ['subfolder vault', true, 'vault/'], ['subfolder nested', true, 'vault/notes/']] as const) {
  macTest(`Fork: held in ${label}`, async () => {
    setSyncAppendProtection(true)
    const f = await fixture(sub)
    try {
      const { sa } = await seedFork(f, rel)
      expect((await f.A.send(f.av)).reason).toBeUndefined()
      expect(forkIn(f, f.a, rel)).toBe(true)
      const key = githubToken(), marker = 'Held row marker ' + randomBytes(8).toString('hex'), dirA = join(f.a, rel)
      await f.put(f.a, rel + 'secret.md', `Synthetic fixture only: ${key}\n`)
      await sa.beginRestorePoint(marker, 'held'); await sa.snapshotFile(join(dirA, 'secret.md'), { sessionId: 'held' })
      const ord = (sub ? 'vault/' : '') + 'ordinary.md'
      await f.put(f.a, ord, 'Ordinary prose ' + label + '.\n')
      const r = await f.A.send(f.av)
      expect(r.reason).toBeUndefined()
      expect(r.held?.map(h => h.path)).toEqual([rel.replace(/^vault\//, '') + 'secret.md'])
      await expectRemoteHasNone(f, 'Ordinary prose ' + label + '.\n', [key, marker])
      await expectReachableHasNone(f, f.a, [key, marker], 'held send')
    } finally { setSyncAppendProtection(false); await f.close() }
  }, limit)
}

macTest('Fork: theirs-only fork in a held store: send stops, stopped receive keeps live rows out', async () => {
  setSyncAppendProtection(true)
  const f = await fixture()
  try {
    const { sa } = await seedFork(f, '', 'A')
    const rb = await f.B.send(f.bv)
    expect(rb.reason).toBeUndefined()
    expect(forkIn(f, f.b, '')).toBe(true)
    expect(forkIn(f, f.a, '')).toBe(false)
    const key = githubToken(), marker = 'Held row marker ' + randomBytes(8).toString('hex')
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    await sa.beginRestorePoint(marker, 'held'); await sa.snapshotFile(join(f.a, 'secret.md'), { sessionId: 'held' })
    await f.put(f.a, 'ordinary.md', 'Ordinary prose theirs-only.\n')
    const r = await f.A.send(f.av)
    console.log('theirs-only send', JSON.stringify(r.reason), JSON.stringify(r.held))
    const objects = (await gitRaw(f, f.remote, ['cat-file', '--batch-all-objects', '--batch'])).toString('latin1')
    expect({ key: objects.includes(key), marker: objects.includes(marker) }).toEqual({ key: false, marker: false })
    const rr = await f.A.fetchAndIntegrate(f.av)
    console.log('theirs-only receive', JSON.stringify(rr.reason), forkIn(f, f.a, ''))
    await expectReachableHasNone(f, f.a, [key, marker], 'stopped receive')
    // a dangling commit could also hold it: check every object in A's store that is reachable from any ref or reflog
    const all = (await gitRaw(f, f.a, ['rev-list', '--objects', '--all', '--reflog'])).toString().split('\n').filter(Boolean).map(l => l.split(' ')[0])
    const git = await systemGit()
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledGitEnv(), ...f.gitEnv }
    const dump = execFileSync(git!, ['cat-file', '--batch'], { cwd: f.a, env, input: all.join('\n') + '\n', maxBuffer: 256 * 1024 * 1024 }).toString('latin1')
    expect({ refs: dump.includes(marker) }).toEqual({ refs: false })
  } finally { setSyncAppendProtection(false); await f.close() }
}, limit)

macTest('Fork: fresh fork in a sibling store during a held send is not refused', async () => {
  setSyncAppendProtection(true)
  const f = await fixture()
  try {
    await seedFork(f, 'other/')
    const key = githubToken()
    await f.put(f.a, 'notes/secret.md', `Synthetic fixture only: ${key}\n`)
    const r = await f.A.send(f.av)
    console.log('fresh fork send', JSON.stringify(r.reason), JSON.stringify(r.held), r.warnings.map(w => w.code))
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['notes/secret.md'])
    expect(forkIn(f, f.a, 'other/')).toBe(true)
    expect(await remoteFile(f, 'other/dx.md')).toBe('A document in the fork round.\n')
    await expectRemoteHasNone(f, 'A document in the fork round.\n', [key])
  } finally { setSyncAppendProtection(false); await f.close() }
}, limit)
