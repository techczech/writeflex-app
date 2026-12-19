// Git vault sync: Secrets and scanning.
// Guards ADR-0055 "Consequences and verification" and parcel 1c: every outgoing byte, including history and packed recovery tails, is scanned; a finding or a missing scanner stops sending without changing the index, while receiving still brings in other work.
// Since ticket 14 a finding in a document holds that document back instead (ADR-0055); what still stops the whole send is
// tested here too. The held set's own proof is git-vault-sync-flagged-two-clones.test.ts.
// Real `git`, a bare remote and two clones through the shared fixture; no Electron.
import { test, expect } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureForFile, tree, snapshot, text, seed, hash } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'
import { createGitSyncScanner } from '../../src/main/git-vault-sync'

const fixture = fixtureForFile()

const timeout = 60_000
const limit = 120_000

testWithSafeSyncGitAndGitleaks('a planted synthetic secret holds back its document, names it and preserves the exact original index', async () => {
  const f = await fixture(true)
  try {
    await f.put(f.a, 'sibling/notes.md', 'Keep this staged.\n'); f.git(f.a, 'add', 'sibling/notes.md')
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.av, 'secret.md', `Synthetic fixture only: ${fake}\n`)
    const before = await snapshot(f), result = await f.A.send(f.av)
    expect(result.state).toBe('held'); expect(result.reason).toBeUndefined(); expect(result.held).toEqual([{ path: 'secret.md', cause: 'secret', state: 'changed', kind: 'github-token' }])
    expect(JSON.stringify(result)).not.toContain(fake); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a long vault and scan scratch path under a dependency directory still checks bytes before sending', async () => {
  const previous = process.env.TMPDIR
  const scratch = await mkdtemp(join(tmpdir(), 'wf-long-scan-'))
  try {
    const deep = join(scratch, 'node_modules', 'nested-'.repeat(20))
    await mkdir(deep, { recursive: true })
    process.env.TMPDIR = deep
    const f = await fixture()
    try {
      expect(Buffer.byteLength(f.av)).toBeGreaterThan(150)
      const remoteTip = () => f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')
      const initialTip = remoteTip()
      const fake = 'ghp_' + randomBytes(18).toString('hex')
      await f.put(f.av, 'draft.md', `Synthetic fixture only: ${fake}\n`)
      const before = await snapshot(f)
      const blocked = await f.A.send(f.av)
      // Check the remote first, so a false clean cannot be mistaken for a safe scanner refusal.
      expect(remoteTip()).toBe(initialTip)
      expect(blocked.reason).toBeUndefined()
      expect(blocked.held).toEqual([{ path: 'draft.md', cause: 'secret', state: 'changed', kind: 'github-token' }])
      expect(await snapshot(f)).toEqual(before)

      await f.put(f.av, 'draft.md', 'A clean revision.\n')
      const missing = await f.engineA({ scanner: async () => ({ unavailable: 'synthetic scanner failure' }) }).send(f.av)
      expect(missing.reason?.code).toBe('scanner-unavailable')
      expect(remoteTip()).toBe(initialTip)

      expect((await f.A.send(f.av)).reason).toBeUndefined()
      expect(remoteTip()).not.toBe(initialTip)
      expect(f.git(f.base, '--git-dir', f.remote, 'show', 'main:draft.md')).toBe('A clean revision.')
    } finally { await f.close() }
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    await rm(scratch, { recursive: true, force: true })
  }
}, timeout)

// One path per applicable global path pattern in Gitleaks v8.30.1. Git rejects .git
// as a path component. A plain vendor folder is a control for the narrower vendor rules.
for (const path of [
  '.gitleaks.toml',
  'diagram.svg',
  'font.woff2',
  'attachment.pdf',
  'go.sum',
  'vendor/modules.txt',
  'vendor/github.com/notes.md',
  'gradlew',
  'gradle.lockfile',
  'mvnw.cmd',
  '.mvn/wrapper/MavenWrapperDownloader.java',
  'node_modules/draft.md',
  'package-lock.json',
  'bower_components/notes.md',
  'jquery.min.js',
  'javascript.json',
  'poetry.lock',
  'venv/lib/notes.md',
  'lib/python3.12/notes.md',
  'example-1.0.dist-info/notes.md',
  'vendor/bundle/notes.md',
  'example.gem',
  'verification-metadata.xml',
  'Database.refactorlog',
  'vendor/notes.md',
]) {
  testWithSafeSyncGitAndGitleaks(`a synthetic secret at ${path} cannot reach the remote`, async () => {
    const f = await fixture()
    try {
      const remoteTip = () => f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')
      const initialTip = remoteTip()
      const fake = 'ghp_' + randomBytes(18).toString('hex')
      await f.put(f.av, path, `Synthetic fixture only: ${fake}\n`)
      const before = await snapshot(f)
      const blocked = await f.A.send(f.av)
      expect(remoteTip()).toBe(initialTip)
      expect(blocked.reason).toBeUndefined()
      expect(blocked.held).toEqual([{ path, cause: 'secret', state: 'changed', kind: 'github-token' }])
      expect(await snapshot(f)).toEqual(before)
    } finally { await f.close() }
  }, timeout)
}

for (const configState of ['missing', 'invalid']) {
  testWithSafeSyncGitAndGitleaks(`a ${configState} Gitleaks config stops Git sync before sending`, async () => {
    const f = await fixture()
    try {
      const configName = 'scanner-config.toml'
      if (configState === 'invalid') await f.put(f.base, configName, '[invalid\n')
      const remoteTip = () => f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')
      const initialTip = remoteTip()
      await f.put(f.av, 'draft.md', 'A clean revision.\n')
      const before = await snapshot(f)
      const scanner = createGitSyncScanner(join(f.base, configName))
      const blocked = await f.engineA({ scanner }).send(f.av)
      expect(remoteTip()).toBe(initialTip)
      expect(blocked.reason?.code).toBe('scanner-unavailable')
      expect(await snapshot(f)).toEqual(before)
    } finally { await f.close() }
  }, timeout)
}

test('missing scanner fails closed and restores the index', async () => {
  const f = await fixture()
  try {
    const { createGitleaksScanner } = await import('@app-patterns/vault-sync')
    await f.put(f.a, 'draft.md', 'A safe draft.\n'); const before = await snapshot(f)
    const result = await f.engineA({ scanner: createGitleaksScanner({ gitleaksPath: join(f.base, 'missing-scanner'), searchDirs: [] }) }).send(f.av)
    expect(result.reason?.code).toBe('scanner-unavailable'); expect(result.reason?.document).toBe('draft.md'); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a secret in an intermediate outgoing commit from another tool is not pushed even if the final tree removed it', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.a, 'temporary.md', `Synthetic fixture: ${fake}\n`); f.git(f.a, 'add', 'temporary.md'); f.git(f.a, 'commit', '-m', 'Another tool adds a synthetic secret')
    await rm(join(f.a, 'temporary.md')); f.git(f.a, 'add', '-u'); f.git(f.a, 'commit', '-m', 'Another tool removes it')
    const before = await snapshot(f), remoteBefore = f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')
    const result = await f.A.send(f.av)
    expect(result.reason?.code).toBe('secret-found'); expect(result.reason?.document).toBe('temporary.md'); expect(await snapshot(f)).toEqual(before)
    expect(f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')).toBe(remoteBefore)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('R7 a secret already on the remote does not block receiving a clean local change', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.b, 'other.md', `Pushed by plain git: ${fake}\n`); f.git(f.b, 'add', '-A'); f.git(f.b, 'commit', '-m', 'x'); f.git(f.b, 'push')
    await f.put(f.a, 'draft.md', 'Local edit.\n')
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason).toBeUndefined(); expect(await text(f.a, 'other.md')).toContain(fake); expect(await text(f.a, 'draft.md')).toBe('Local edit.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('receiving still brings in other documents while a dirty local document is held back for a secret', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.a, 'draft.md', `Local only ${fake}\n`)
    await f.put(f.b, 'second.md', 'Incoming while local is flagged.\n'); await f.B.send(f.bv)
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(await text(f.a, 'second.md')).toBe('Incoming while local is flagged.\n')
    expect(await text(f.a, 'draft.md')).toContain(fake)
    expect(f.git(f.a, 'show', 'HEAD:draft.md')).toBe('The initial draft.')
    expect(r.reason).toBeUndefined(); expect(r.held?.map(h => [h.path, h.cause])).toEqual([['draft.md', 'secret']])
  } finally { await f.close() }
}, timeout)

// Ticket 14: the other copy changed the flagged document, so it is not held (step 5): the receive stops as before.
testWithSafeSyncGitAndGitleaks('flagged dirty document receives an incoming version beside it without committing local bytes', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex'), local = `Flagged local ${fake}\n`
    await f.put(f.a, 'draft.md', local)
    await f.put(f.b, 'draft.md', 'Incoming version during flag.\n'); await f.B.send(f.bv)
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason?.code).toBe('secret-found'); expect(r.pairs).toHaveLength(1)
    expect(await text(f.a, 'draft.md')).toBe(local)
    expect(await text(f.a, r.pairs[0].other)).toBe('Incoming version during flag.\n')
    expect(f.git(f.a, 'show', 'HEAD:draft.md')).toBe('Incoming version during flag.')
    expect(f.git(f.remote, 'show', 'main:draft.md')).not.toContain(fake)
    expect(f.git(f.a, 'diff', '--cached', '--name-only')).toBe('')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a secret already committed in divergent local history stops receiving rather than rewriting user history or making an unscanned merge', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.a, 'draft.md', `Committed local-only secret ${fake}\n`); f.git(f.a, 'commit', '-am', 'User local history')
    await f.put(f.b, 'second.md', 'Divergent incoming.\n'); await f.B.send(f.bv)
    const before = await snapshot(f), r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason?.code).toBe('secret-found'); expect(r.reason?.document).toBe('draft.md'); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('receiving around a flagged draft also preserves a different caller-unsaved document', async () => {
  const f = await fixture()
  try {
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.a, 'draft.md', `Flagged dirty ${fake}\n`)
    await f.put(f.b, 'second.md', 'Incoming into an unsaved editor.\n'); expect((await f.B.send(f.bv)).reason).toBeUndefined()
    const r = await f.A.fetchAndIntegrate(f.av, { unsavedPaths: ['second.md'] })
    expect(await text(f.a, 'second.md')).toBe('The second document.\n')
    expect(r.reason).toBeUndefined(); expect(r.held?.map(h => h.path)).toEqual(['draft.md']); expect(r.pairs).toHaveLength(1)
    expect(r.pairs[0].local).toBe('second.md'); expect(await text(f.a, r.pairs[0].other)).toBe('Incoming into an unsaved editor.\n')
    expect(await text(f.a, 'draft.md')).toContain(fake)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a synthetic secret in a raw snapshot object blocks sending and leaves the index and tree unchanged', async () => {
  const f = await fixture()
  try {
    await seed(f)
    const fake = 'ghp_' + randomBytes(18).toString('hex'), bytes = `Snapshot contains a synthetic token ${fake}\n`, path = `.bridle/objects/${hash(bytes)}`
    await f.put(f.a, path, bytes); const before = await snapshot(f), result = await f.A.send(f.av)
    expect(result.reason?.code).toBe('secret-found'); expect(result.reason?.document).toBe(path); expect(await snapshot(f)).toEqual(before); expect(JSON.stringify(result)).not.toContain(fake)
  } finally { await f.close() }
}, limit)

test('S7 packed recovery bytes still fail closed under the secret scan',async()=>{
 const f=await fixture();try{
  const {snapshot}=await import('./git-vault-sync-fixture')
  const fake='synthetic-secret-for-pack-test',path='.bridle/journal.from-'+'a'.repeat(64)+'.jsonl'
  await f.put(f.a,'.bridle/journal.jsonl.sync-pack.json',JSON.stringify({version:1,files:[{path,data:Buffer.from(JSON.stringify({note:fake})+'\n').toString('base64')}]}))
  const before=await snapshot(f)
  const result=await f.engineA({scanner:async blobs=>({findings:blobs.filter(b=>b.bytes.includes(fake)).map(b=>({path:b.path,rule:'test',line:1}))})}).send(f.av)
  expect(result.reason?.code).toBe('secret-found');expect(await snapshot(f)).toEqual(before)
 }finally{await f.close()}
},120000)

test.skipIf(process.platform !== 'darwin')('a failed scanner names bundled gitleaks in the stopped send', async () => {
  const { stopSentence } = await import('../../src/shared/git-sync-view')
  const f = await fixture()
  try {
    await f.put(f.a, 'draft.md', 'Unsent after the scanner timed out.\n')
    const before = await snapshot(f), remote = f.git(f.remote, 'rev-parse', 'main')
    const engine = f.engineA({ scanner: async () => ({ unavailable: 'gitleaks did not finish in time' }) })
    const stopped = await engine.send(f.av)
    expect(stopped.reason?.code).toBe('scanner-unavailable')
    expect(stopSentence(stopped.reason!)).toBe("WriteFlex's own copy of gitleaks could not finish the password and key safety check. Reinstall or update WriteFlex.")
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(remote)
    expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

/** A scanner that flags any blob holding the marker, as GitHub tokens: the whole-send stops below do not depend on gitleaks' rules. */
const markerScanner = (marker: string) => async (blobs: { path: string; bytes: Buffer }[]) => ({ findings: blobs.filter(b => b.bytes.includes(marker)).map(b => ({ path: b.path, rule: 'github-pat' })) })

testWithSafeSyncGitAndGitleaks('ticket 14 stays a stop: a key only in another Collection\'s saved version, which no held document holds', async () => {
  const f = await fixture()
  try {
    const marker = 'synthetic-marker-' + randomBytes(6).toString('hex'), bytes = `Saved version holding ${marker}\n`
    await f.put(f.a, 'secret.md', `Flagged ${marker}\n`)
    await f.put(f.a, `infra/.bridle/objects/${hash(bytes)}`, bytes)
    const before = await snapshot(f), remote = f.git(f.remote, 'rev-parse', 'main')
    const result = await f.engineA({ scanner: markerScanner(marker) }).send(f.av)
    expect(result.reason).toMatchObject({ code: 'secret-found', document: 'secret.md' })
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(remote); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('ticket 14 stays a stop: 21 flagged documents', async () => {
  const f = await fixture()
  try {
    const marker = 'synthetic-marker-' + randomBytes(6).toString('hex')
    for (let i = 0; i < 21; i++) await f.put(f.a, `flagged-${String(i).padStart(2, '0')}.md`, `Flagged ${i} ${marker}\n`)
    await f.put(f.a, 'draft.md', 'Ordinary prose that waits with them.\n')
    const before = await snapshot(f), remote = f.git(f.remote, 'rev-parse', 'main')
    const result = await f.engineA({ scanner: markerScanner(marker) }).send(f.av)
    expect(result.reason).toMatchObject({ code: 'secret-found', document: 'flagged-00.md' })
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(remote); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('ticket 14 stays a stop: a finding in a history pack entry of a store no flagged document holds', async () => {
  const f = await fixture()
  try {
    const marker = 'synthetic-marker-' + randomBytes(6).toString('hex'), entry = 'infra/.bridle/journal.from-' + 'a'.repeat(64) + '.jsonl'
    await f.put(f.a, 'secret.md', `Flagged ${marker}\n`)
    await f.put(f.a, 'infra/.bridle/journal.jsonl.sync-pack.json', JSON.stringify({ version: 1, files: [{ path: entry, data: Buffer.from(JSON.stringify({ note: marker }) + '\n').toString('base64') }] }))
    const before = await snapshot(f), remote = f.git(f.remote, 'rev-parse', 'main')
    const result = await f.engineA({ scanner: markerScanner(marker) }).send(f.av)
    expect(result.reason).toMatchObject({ code: 'secret-found', document: 'secret.md' })
    expect(f.git(f.remote, 'rev-parse', 'main')).toBe(remote); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)
