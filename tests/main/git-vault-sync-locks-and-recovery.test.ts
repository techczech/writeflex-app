// Git vault sync: Locks, rollback and recovery.
// Guards ADR-0055 "Ordering, collisions and live writes", parcel 1c and parcels 4 and 5: Git index locks are waited on and never stolen; a failure or a real process crash mid-round restores files, index and branch exactly, never overwriting a newer save.
// Real `git`, a bare remote and two clones through the shared fixture; no Electron.
import { expect, test } from 'bun:test'
import { readFile, writeFile, readdir, rm, lstat, symlink, appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createGitVaultSync } from '../../src/main/git-vault-sync'
import { SettingsStore } from '../../src/main/settings'
import { ChangeStore } from '../../src/main/changes'
import { Workspace } from '../../src/main/workspace'
import { VersionStore } from '../../src/main/versions'
import { SnapshotStore } from '@bridle/core'
import { image } from '../../src/main/git-vault-sync-files'
import { recoverLedger } from '../../src/main/git-vault-sync-internals'
import { fixtureForFile, tree, snapshot, text, seed, running, addChange, hash as hashOf } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'
import { prepareTransaction, recoverTransaction, clearTransaction, transactionLimits } from '../../src/main/git-vault-sync-transaction'
import { syncGit } from '../../src/main/git-vault-sync-git'
import { GitSyncFailure } from '../../src/main/git-vault-sync-types'

const fixture = fixtureForFile()

const timeout = 60_000
const limit = 120_000

async function crashEngine(f: Awaited<ReturnType<typeof fixture>>, phase: string, code: number): Promise<number | null> {
  const source = `import { createGitVaultSync } from ${JSON.stringify(join(process.cwd(), 'src/main/git-vault-sync.ts'))};
    import { SettingsStore } from ${JSON.stringify(join(process.cwd(), 'src/main/settings.ts'))};
    const engine = createGitVaultSync({ settings: new SettingsStore(${JSON.stringify(join(f.base, 'a-settings.json'))}),
      computerName: 'Mac A', gitEnv: ${JSON.stringify(f.gitEnv)}, renameProbe: async () => ({ honoured: true, version: 'not under test' }), checkpoint: async phase => { if (phase === ${JSON.stringify(phase)}) process.exit(${code}); } });
    const result = await engine.fetchAndIntegrate(${JSON.stringify(f.av)}); if (result.reason) console.error(result.reason.code); process.exit(result.reason ? 2 : 0);`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 2000 - errors.length) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Crash probe timed out')) }, 30000)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', exit => { clearTimeout(timer); if (exit === 1 || exit === 2) reject(new Error(`Crash probe failed before its checkpoint: ${errors}`)); else resolve(exit) })
  })
}

async function crashFetch(f: Awaited<ReturnType<typeof fixture>>, phase: string, code: number, nth = 1): Promise<number | null> {
  const source = `import { createGitVaultSync } from ${JSON.stringify(join(process.cwd(), 'src/main/git-vault-sync.ts'))};
    import { SettingsStore } from ${JSON.stringify(join(process.cwd(), 'src/main/settings.ts'))};
    let seen = 0
    const engine = createGitVaultSync({ settings: new SettingsStore(${JSON.stringify(join(f.base, 'a-settings.json'))}),
      computerName: 'Mac A', gitEnv: ${JSON.stringify(f.gitEnv)}, renameProbe: async () => ({ honoured: true, version: 'not under test' }), checkpoint: async phase => { if (phase === ${JSON.stringify(phase)} && ++seen === ${nth}) process.exit(${code}); } });
    const result = await engine.send(${JSON.stringify(f.av)}); if (result.reason) console.error(result.reason.code); process.exit(result.reason ? 2 : 0);`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 2000 - errors.length) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('probe timed out')) }, 30000)
    child.on('close', exit => { clearTimeout(timer); if (exit === 1 || exit === 2) reject(new Error(`probe failed: ${errors}`)); else resolve(exit) })
  })
}

async function child(f:Awaited<ReturnType<typeof fixture>>,hook:string,op='send') {
 const source=`import {createGitVaultSync} from ${JSON.stringify(join(process.cwd(),'src/main/git-vault-sync.ts'))};import {SettingsStore} from ${JSON.stringify(join(process.cwd(),'src/main/settings.ts'))};let seen=0;const e=createGitVaultSync({settings:new SettingsStore(${JSON.stringify(join(f.base,'a-settings.json'))}),computerName:'Mac A',gitEnv:${JSON.stringify(f.gitEnv)},renameProbe: async () => ({ honoured: true, version: 'not under test' }),${hook}});const r=await e.${op}(${JSON.stringify(f.av)});if(r.reason)console.error(r.reason);process.exit(r.reason?2:0)`
 return new Promise<number|null>((resolve,reject)=>{const c=spawn(process.execPath,['-e',source],{stdio:['ignore','ignore','pipe']});let errors='';c.stderr.on('data',d=>errors+=d.toString().slice(0,2000));const timer=setTimeout(()=>reject(new Error('child timed out')),60000);c.on('close',code=>{clearTimeout(timer);if(code===1||code===2)reject(new Error(errors));else resolve(code)})})
}

testWithSafeSyncGitAndGitleaks('index.lock is waited on, never deleted; release allows send and timeout leaves it intact', async () => {
  const f = await fixture()
  try {
    const lock = join(f.a, '.git/index.lock'); await writeFile(lock, 'Owned by the test, not WriteFlex.'); await f.put(f.a, 'draft.md', 'A waiting draft.\n')
    let now = 0, sleeps = 0
    const engine = f.engineA({ lockWaitMs: 100, lockPollMs: 10, now: () => now, sleep: async ms => {
      expect(await readFile(lock, 'utf8')).toBe('Owned by the test, not WriteFlex.'); now += ms; sleeps++
      if (sleeps === 2) await rm(lock)
    } })
    expect((await engine.send(f.av)).state).toBe('up-to-date'); expect(sleeps).toBe(2)
    await writeFile(lock, 'Still owned by the test.'); const before = await snapshot(f)
    const result = await f.engineA({ lockWaitMs: 20, lockPollMs: 10, now: () => now, sleep: async ms => { now += ms } }).send(f.av)
    expect(result.reason?.code).toBe('index-busy'); expect(await readFile(lock, 'utf8')).toBe('Still owned by the test.'); expect(await snapshot(f)).toEqual(before)
    await rm(lock)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('failure after a merge starts applying restores files, directories, the index and HEAD exactly', async () => {
  const f = await fixture(true)
  try {
    await f.put(f.a, 'vault/draft.md', 'Local version.\n'); await f.put(f.b, 'vault/draft.md', 'Remote version.\n'); await f.put(f.b, 'vault/new-folder/new.md', 'New remote file.\n'); await f.B.send(f.bv)
    const before = await snapshot(f); let failed = false, writes = 0
    const result = await f.engineA({ checkpoint: async phase => { if (phase === 'after-write' && ++writes === 2) { failed = true; throw new Error('Synthetic mid-merge fault') } } }).fetchAndIntegrate(f.av)
    expect(failed).toBe(true); expect(writes).toBe(2); expect(result.state).toBe('stopped'); expect(await snapshot(f)).toEqual(before)
    expect(f.git(f.a, 'ls-files', '--unmerged')).toBe(''); expect((await f.A.status(f.av)).pairs).toEqual([])
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a post-push local merge failure restores the local tree, reports the actual send, and retains the pair through recovery', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'draft.md', 'A keeps this version.\n'); await f.put(f.b, 'draft.md', 'B keeps this version.\n'); await f.B.send(f.bv)
    const before = await snapshot(f)
    const result = await f.engineA({ checkpoint: async phase => { if (phase === 'after-write') throw new Error('Synthetic post-push filesystem fault') } }).send(f.av)
    expect(result.state).toBe('stopped'); expect(result.lastSentAt).toBeDefined(); expect(result.pairs).toHaveLength(1); expect(await snapshot(f)).toEqual(before)
    const recovered = await f.A.fetchAndIntegrate(f.av)
    expect(recovered.state).toBe('needs-you')
    expect(await text(f.a, recovered.pairs[0].local)).toBe('A keeps this version.\n')
    expect(await text(f.a, recovered.pairs[0].other)).toBe('B keeps this version.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('R5 rollback leaves both newer saves and reports the preserved document', async () => {
  const f = await fixture()
  try {
    await f.put(f.b, 'draft.md', 'B draft.\n'); await f.put(f.b, 'second.md', 'B second.\n'); await f.B.send(f.bv)
    let n = 0
    const A2 = f.engineA({ checkpoint: async (phase) => { if (phase === 'after-write' && n++ === 0) {
      const first = (await text(f.a, 'draft.md')) === 'B draft.\n' ? 'draft.md' : 'second.md'
      const other = first === 'draft.md' ? 'second.md' : 'draft.md'

      await f.put(f.a, first, 'USER TYPED AFTER RELOAD.\n')
      await f.put(f.a, other, 'User also saved the other.\n')
    } } })
    const r = await A2.fetchAndIntegrate(f.av)
    // Parcel 4 retries a detected late save once as keep-both in this same operation.
    expect(r.state).toBe('needs-you'); expect(r.reason).toBeUndefined()
    expect(new Set(r.pairs.map(p=>p.local))).toEqual(new Set(['draft.md','second.md']))
    expect(r.warnings.some(w => w.code === 'local-write-preserved' && ['draft.md', 'second.md'].includes(w.path))).toBe(true)
    expect(new Set([await text(f.a, 'draft.md'), await text(f.a, 'second.md')])).toEqual(new Set(['USER TYPED AFTER RELOAD.\n', 'User also saved the other.\n']))
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('network preparation holds no real index lock, and an ordinary vault-only user commit is sent', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'draft.md', 'Own vault-only commit.\n'); f.git(f.a, 'commit', '-am', 'WriteFlex: spoofed message')
    let checked = false
    const r = await f.engineA({ checkpoint: async phase => { if (phase === 'before-push') {
      checked = true; expect(await lstat(join(f.a, '.git/index.lock')).then(() => true, () => false)).toBe(false)
    } } }).send(f.av)
    expect(checked).toBe(true); expect(r.reason).toBeUndefined()
    await f.B.fetchAndIntegrate(f.bv); expect(await text(f.b, 'draft.md')).toBe('Own vault-only commit.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('index is installed before the branch; a real process crash between them is repaired on reopening', async () => {
  const f = await fixture()
  try {
    const oldHead = f.git(f.a, 'rev-parse', 'HEAD')
    await f.put(f.b, 'draft.md', 'New after crash.\n'); expect((await f.B.send(f.bv)).reason).toBeUndefined()
    expect(await crashEngine(f, 'after-index-install', 86)).toBe(86)
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(oldHead)
    expect(f.git(f.a, 'show', ':draft.md')).toBe('New after crash.')
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason).toBeUndefined(); expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(f.git(f.remote, 'rev-parse', 'main'))
    expect(f.git(f.a, 'diff', '--cached', '--name-only')).toBe(''); expect(await text(f.a, 'draft.md')).toBe('New after crash.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a dead WriteFlex lock owner is reclaimed after a real process crash; unknown locks remain foreign', async () => {
  const f = await fixture()
  try {
    await f.put(f.b, 'draft.md', 'Incoming before lock crash.\n'); expect((await f.B.send(f.bv)).reason).toBeUndefined()
    expect(await crashEngine(f, 'after-write', 87)).toBe(87)
    expect(await lstat(join(f.a, '.git/index.lock')).then(() => true, () => false)).toBe(true)
    const r = await f.engineA({ lockWaitMs: 100 }).fetchAndIntegrate(f.av)
    expect(r.reason).toBeUndefined(); expect(await text(f.a, 'draft.md')).toBe('Incoming before lock crash.\n')
    expect(await lstat(join(f.a, '.git/index.lock')).then(() => true, () => false)).toBe(false)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a caught failure after index installation compensates the index, files and branch', async () => {
  const f = await fixture()
  try {
    await f.put(f.b, 'draft.md', 'Incoming before install fault.\n'); await f.B.send(f.bv)
    const before = await snapshot(f); let installed = false
    const result = await f.engineA({ checkpoint: async phase => { if (phase === 'after-index-install') { installed = true; throw new Error('Synthetic install failure') } } }).fetchAndIntegrate(f.av)
    expect(installed).toBe(true); expect(result.state).toBe('stopped'); expect(await snapshot(f)).toEqual(before)
    expect((await f.A.fetchAndIntegrate(f.av)).reason).toBeUndefined()
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('one installation never reclaims another installation’s orphaned Git index lock', async () => {
  const f = await fixture()
  try {
    await f.put(f.b, 'draft.md', 'Incoming before ownership test.\n'); expect((await f.B.send(f.bv)).reason).toBeUndefined()
    expect(await crashEngine(f, 'after-write', 87)).toBe(87)
    const foreign = f.engineB({ lockWaitMs: 100 })
    await foreign.setEnabled(f.av, true)
    expect(await lstat(join(f.a, '.git/index.lock')).then(() => true, () => false)).toBe(true)
    const before = await snapshot(f), stopped = await foreign.fetchAndIntegrate(f.av)
    expect(stopped.reason?.code).toBe('index-busy'); expect(await snapshot(f)).toEqual(before)
    expect((await f.A.fetchAndIntegrate(f.av)).reason).toBeUndefined()
    expect(await text(f.a, 'draft.md')).toBe('Incoming before ownership test.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('rollback never overwrites an app append made after the engine applied a ledger', async () => {
  const f = await fixture()
  try {
    await seed(f)
    await addChange(new ChangeStore(new Workspace(f.a)), 'A before application')
    await addChange(new ChangeStore(new Workspace(f.b)), 'B incoming'); running(await f.B.send(f.bv))
    const before = await snapshot(f); let appended = false
    const result = await f.engineA({ checkpoint: async phase => {
      if (phase === 'after-write' && !appended) {
        appended = true
        await addChange(new ChangeStore(new Workspace(f.a)), 'A append during application')
        throw new Error('Synthetic failure after a newer app append')
      }
    } }).fetchAndIntegrate(f.av)
    expect(appended).toBe(true); expect(result.state).toBe('stopped')
    const after = await snapshot(f); expect(after.index).toBe(before.index); expect(after.head).toBe(before.head)
    expect(new Set((await new ChangeStore(new Workspace(f.a)).list()).map(c => c.summary))).toEqual(new Set(['Common change', 'A before application', 'B incoming', 'A append during application']))
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    expect(await tree(f.a)).toEqual(await tree(f.b))
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('S4 a process exit between apply writes recovers target bytes as sync-owned',async()=>{
 const f=await fixture();try{
  await f.put(f.b,'draft.md','B draft.\n');await f.put(f.b,'second.md','B second.\n');await f.B.send(f.bv)
  await f.put(f.a,'draft.md','A local.\n');await f.put(f.a,'third.md','A third.\n')
  expect(await crashFetch(f,'after-write',91,1)).toBe(91)
  await f.B.fetchAndIntegrate(f.bv);await f.put(f.b,'second.md','B second newer.\n');await f.B.send(f.bv)
  const result=await f.engineA({lockWaitMs:200}).send(f.av)
  expect(result.reason).toBeUndefined();expect(result.pairs.some(p=>p.local==='second.md')).toBe(false)
  expect(await text(f.a,'second.md')).toBe('B second newer.\n');expect(await text(f.a,'draft.md')).toBe('A local.\n')
 }finally{await f.close()}
},180000)

testWithSafeSyncGitAndGitleaks('S4a a save after interruption keeps the incoming version as a real pair on both Macs',async()=>{
 const f=await fixture();try{
  await f.put(f.b,'draft.md','B draft.\n');await f.put(f.b,'second.md','B second incoming.\n');await f.B.send(f.bv);await f.put(f.a,'third.md','A third.\n')
  expect(await child(f,`checkpoint:async p=>{if(p==='after-write'&&++seen===1)process.exit(91)}`)).toBe(91)
  await f.put(f.a,'second.md','A newest saved after restart.\n')
  const r=await f.A.send(f.av);expect(r.reason).toBeUndefined();const pair=r.pairs.find(p=>p.local==='second.md');expect(pair).toBeDefined()
  expect(await text(f.a,'second.md')).toBe('A newest saved after restart.\n');expect(await text(f.a,pair!.other)).toBe('B second incoming.\n');expect(pair!.from).toBe('Mac B')
  expect((await f.B.fetchAndIntegrate(f.bv)).reason).toBeUndefined();expect(await text(f.b,pair!.other)).toBe('B second incoming.\n');expect(await text(f.b,'second.md')).toBe('A newest saved after restart.\n')
 }finally{await f.close()}
},180000)

testWithSafeSyncGitAndGitleaks('S4b two interruptions remove only UUID sync temporaries on restart',async()=>{
 const f=await fixture();try{
  await f.put(f.b,'draft.md','B draft.\n');await f.put(f.b,'second.md','B second.\n');await f.put(f.b,'zfour.md','B four.\n');await f.B.send(f.bv);await f.put(f.a,'third.md','A third.\n')
  expect(await child(f,`checkpoint:async p=>{if(p==='after-write'&&++seen===1)process.exit(91)}`)).toBe(91)
  expect(await child(f,`ownWrite:()=>{if(++seen===2)process.exit(92)}`,'status')).toBe(92)
  expect((await readdir(f.a)).some(n=>/^\.writeflex-sync-[a-f0-9-]{36}\.tmp$/.test(n))).toBe(true)
  await f.put(f.a,'.writeflex-sync-not-owned.tmp','Do not delete this.\n')
  const r=await f.A.send(f.av);expect(r.reason).toBeUndefined();expect(r.pairs).toHaveLength(0)
  expect((await readdir(f.a)).some(n=>/^\.writeflex-sync-[a-f0-9-]{36}\.tmp$/.test(n))).toBe(false);expect(await text(f.a,'.writeflex-sync-not-owned.tmp')).toBe('Do not delete this.\n')
 }finally{await f.close()}
},180000)

test.skipIf(process.platform !== 'darwin')('receive rolls back an install failure after the bundled scanner disappears', async () => {
  const { developerToolsSeams } = await import('../../src/main/developer-tools')
  const f = await fixture()
  const original = developerToolsSeams.gitleaks
  try {
    await f.put(f.b, 'draft.md', 'Incoming before scanner failure.\n')
    running(await f.B.send(f.bv))
    const before = await snapshot(f)
    let installed = false
    const result = await f.engineA({ checkpoint: async phase => {
      if (phase !== 'after-index-install') return
      installed = true
      developerToolsSeams.gitleaks = join(f.base, 'missing-scanner')
      throw new Error('Synthetic install failure')
    } }).fetchAndIntegrate(f.av)
    expect(installed).toBe(true)
    expect(result.reason?.code).toBe('operation-failed')
    expect(await snapshot(f)).toEqual(before)
    expect(await lstat(join(f.a, '.git/index.writeflex-transaction.json')).then(() => true, () => false)).toBe(false)
  } finally { developerToolsSeams.gitleaks = original; await f.close() }
}, timeout)

// Ticket 14 follow-up: a ledger append made after a crash must not lose the interrupted incoming rows.
const summaries = async (root: string) => new Set((await new ChangeStore(new Workspace(root)).list()).map(c => c.summary))
const crashBeforeLedger = `ownWrite:(p)=>{if(p.endsWith('changes.jsonl'))process.exit(93)}`
const exists = (path: string) => lstat(path).then(() => true, () => false)

testWithSafeSyncGitAndGitleaks('S4c a ledger append after a crash before the ledger write merges both Macs’ rows on recovery and send', async () => {
  const f = await fixture()
  try {
    await seed(f)
    await addChange(new ChangeStore(new Workspace(f.b)), 'B incoming'); running(await f.B.send(f.bv))
    expect(await child(f, crashBeforeLedger, 'fetchAndIntegrate')).toBe(93)
    expect(await exists(join(f.a, '.git/index.writeflex-transaction.json'))).toBe(true)
    expect(await summaries(f.a)).toEqual(new Set(['Common change']))
    await addChange(new ChangeStore(new Workspace(f.a)), 'A after crash')
    const all = new Set(['Common change', 'B incoming', 'A after crash'])
    // Recovery itself (status runs it) leaves both Macs' rows on disk; nothing waits on a later send to repair them.
    expect((await f.A.status(f.av)).reason).toBeUndefined()
    expect(await summaries(f.a)).toEqual(all)
    expect(await exists(join(f.a, '.git/index.writeflex-transaction.json'))).toBe(false)
    running(await f.A.send(f.av))
    expect(await exists(join(f.a, '.git/index.writeflex-transaction-blobs'))).toBe(false)
    running(await f.B.fetchAndIntegrate(f.bv))
    expect(await summaries(f.a)).toEqual(all); expect(await summaries(f.b)).toEqual(all)
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(f.git(f.remote, 'rev-parse', 'main'))
  } finally { await f.close() }
}, 180000)

const record = (f: Awaited<ReturnType<typeof fixture>>) => join(f.a, '.git/index.writeflex-transaction.json')
const crashBefore = (ledger: string) => `ownWrite:(p)=>{if(p.endsWith(${JSON.stringify(ledger)}))process.exit(93)}`
const crashAt = (phase: string) => `checkpoint:async p=>{if(p===${JSON.stringify(phase)})process.exit(94)}`
const changesOn = (root: string) => new ChangeStore(new Workspace(root))
const decisions = async (root: string) => (await changesOn(root).list()).map(c => `${c.summary}: ${c.status}`).sort()
const versionRow = (id: string) => ({ id, path: 'draft.md', name: id, author: { name: 'B' }, ts: 400, snapshotId: 's_' + id, versionId: 'bv_' + id })
/** A journal's rows, with those a fork keeps in its `.from-…` tails. */
const rowsOn = async (root: string) => {
  const names = (await readdir(join(root, '.bridle'))).filter(n => n === 'journal.jsonl' || /^journal\.from-.*\.jsonl$/.test(n))
  return new Set((await Promise.all(names.map(n => text(root, '.bridle/' + n)))).join('').split('\n').filter(Boolean))
}
/** Recovery alone (status runs it), then the next send, then the other Mac: the same decisions at every step. */
async function expectDecisions(f: Awaited<ReturnType<typeof fixture>>, expected: string[]) {
  expect((await f.A.status(f.av)).reason).toBeUndefined()
  expect(await exists(record(f))).toBe(false); expect(await decisions(f.a)).toEqual(expected)
  running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
  expect(await decisions(f.a)).toEqual(expected); expect(await decisions(f.b)).toEqual(expected)
}

for (const phase of ['after-write', 'after-index-install']) testWithSafeSyncGitAndGitleaks(`S4e a later decision stands when the crash came after the incoming ledger was written (${phase})`, async () => {
  const f = await fixture()
  try {
    const common = await seed(f)
    await changesOn(f.b).setStatus(common.id, 'rejected'); running(await f.B.send(f.bv))
    expect(await child(f, crashAt(phase), 'fetchAndIntegrate')).toBe(94)
    expect(await decisions(f.a)).toEqual(['Common change: rejected'])
    // Reopening writes the row back exactly as it was before the sync: only the mark shows the rejection had arrived.
    await changesOn(f.a).setStatus(common.id, 'pending')
    await expectDecisions(f, ['Common change: pending'])

    await changesOn(f.b).setStatus(common.id, 'rejected'); await addChange(changesOn(f.b), 'B incoming'); running(await f.B.send(f.bv))
    expect(await child(f, crashAt(phase), 'fetchAndIntegrate')).toBe(94)
    await changesOn(f.a).setStatus(common.id, 'held')
    await expectDecisions(f, ['B incoming: pending', 'Common change: held'])
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4f when both Macs decided the same change before the incoming ledger was written, both decisions are kept, as a receive keeps them, and the other Mac’s rows arrive', async () => {
  const f = await fixture()
  try {
    const common = await seed(f), second = await addChange(changesOn(f.a), 'Second change')
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    // A's own unsent row makes the ledger the plan replaces differ from HEAD's.
    await addChange(changesOn(f.a), 'A unsent')
    await changesOn(f.b).setStatus(common.id, 'rejected'); await changesOn(f.b).setStatus(second.id, 'rejected')
    await addChange(changesOn(f.b), 'B incoming'); running(await f.B.send(f.bv))
    expect(await child(f, crashBefore('changes.jsonl'), 'fetchAndIntegrate')).toBe(93)
    await changesOn(f.a).setStatus(common.id, 'held')
    // Without the crash a receive keeps both decisions (the other Mac's under a derived id); recovery does the same.
    await expectDecisions(f, ['A unsent: pending', 'B incoming: pending', 'Common change: held', 'Common change: rejected', 'Second change: rejected'])
    expect((await changesOn(f.a).list()).find(c => c.id === common.id)?.status).toBe('held')
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4l a document renamed after a crash before the incoming ledger was written keeps the other Mac’s decision on its comment', async () => {
  const f = await fixture()
  try {
    await seed(f)
    const comment = await changesOn(f.a).add({ path: 'draft.md', provenance: 'writer', editClass: 'content', summary: 'A comment', oldText: 'Words', newText: 'Words', isCorrection: false })
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    await changesOn(f.b).setStatus(comment.id, 'rejected'); running(await f.B.send(f.bv))
    expect(await child(f, crashBefore('changes.jsonl'), 'fetchAndIntegrate')).toBe(93)
    // The rename moves the still-open comment, so its row changes on this Mac too.
    expect(await changesOn(f.a).followRename('draft.md', 'renamed.md')).toBe(1)
    await expectDecisions(f, ['A comment: pending', 'A comment: rejected', 'Common change: pending'])
    for (const root of [f.a, f.b]) {
      const rows = (await changesOn(root).list()).filter(c => c.summary === 'A comment')
      expect(rows.find(c => c.id === comment.id)).toMatchObject({ path: 'renamed.md', status: 'pending' })
      expect(rows.find(c => c.id !== comment.id)).toMatchObject({ path: 'draft.md', status: 'rejected' })
    }
  } finally { await f.close() }
}, 180000)

test('recovery keeps a row edited on top of the incoming one once, and meets two different edits as a receive does', () => {
  const path = '.writeflex/changes.jsonl', row = (o: object) => JSON.stringify({ id: 'c_1', path: 'draft.md', provenance: 'agent', editClass: 'content', category: null, summary: 'S', oldText: 'a', newText: 'b', isCorrection: false, status: 'pending', ts: 1, ...o }) + '\n'
  const base = Buffer.from(row({})), incoming = Buffer.from(row({ status: 'rejected' }))
  // The incoming row landed and the writer renamed on top of it (the instant before its mark): one row, nothing lost.
  const onTop = Buffer.from(row({ status: 'rejected', path: 'renamed.md' }))
  expect(recoverLedger(path, base, onTop, incoming)).toEqual({ bytes: onTop, damaged: false })
  // The other Mac left the row alone: the writer's edit stands alone.
  expect(recoverLedger(path, base, onTop, base)).toEqual({ bytes: onTop, damaged: false })
  // Both Macs changed it: both rows are kept.
  const renamed = Buffer.from(row({ path: 'renamed.md' })), merged = recoverLedger(path, base, renamed, incoming)
  expect(merged !== 'fork' && merged.bytes.toString().trimEnd().split('\n').map(l => JSON.parse(l)).map(r => `${r.id === 'c_1'}:${r.path}:${r.status}`)).toEqual(['true:renamed.md:pending', 'false:draft.md:rejected'])
})

testWithSafeSyncGitAndGitleaks('S4g a ledger deferred in the interrupted round still takes the incoming rows after the index was installed', async () => {
  const f = await fixture()
  try {
    const common = await seed(f)
    await addChange(changesOn(f.b), 'B incoming'); running(await f.B.send(f.bv))
    const late = JSON.stringify({ ...common, id: common.id + 'late', summary: 'A late append' }) + '\n'
    const hook = `checkpoint:async p=>{if(p==='before-apply')require('node:fs').appendFileSync(${JSON.stringify(join(f.a, '.writeflex/changes.jsonl'))},${JSON.stringify(late)});if(p==='after-index-install')process.exit(95)}`
    expect(await child(f, hook, 'fetchAndIntegrate')).toBe(95)
    expect(await decisions(f.a)).toEqual(['A late append: pending', 'Common change: pending'])
    await expectDecisions(f, ['A late append: pending', 'B incoming: pending', 'Common change: pending'])
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4h a second crash during recovery keeps a decision made after it', async () => {
  const f = await fixture()
  try {
    const common = await seed(f)
    await changesOn(f.b).setStatus(common.id, 'rejected'); await addChange(changesOn(f.b), 'B incoming')
    await new VersionStore(new Workspace(f.b)).append(versionRow('v_remote')); running(await f.B.send(f.bv))
    expect(await child(f, crashBefore('changes.jsonl'), 'fetchAndIntegrate')).toBe(93)
    await addChange(changesOn(f.a), 'A after crash')
    // Recovery writes the merged change ledger and dies before the versions ledger.
    expect(await child(f, crashBefore('versions.jsonl'), 'status')).toBe(93)
    expect(await decisions(f.a)).toEqual(['A after crash: pending', 'B incoming: pending', 'Common change: rejected'])
    await changesOn(f.a).setStatus(common.id, 'pending')
    await expectDecisions(f, ['A after crash: pending', 'B incoming: pending', 'Common change: pending'])
    for (const root of [f.a, f.b]) expect((await new VersionStore(new Workspace(root)).list()).map(v => v.id)).toEqual(['v_remote', 'v_common'])
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4i a ledger saved while recovery runs undoes that recovery and the next one completes it', async () => {
  const f = await fixture()
  try {
    await seed(f)
    const sb = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
    await sb.beginRestorePoint('B point', 'b'); await sb.snapshotFile(join(f.b, 'second.md'), { sessionId: 'b' })
    await addChange(changesOn(f.b), 'B incoming'); running(await f.B.send(f.bv))
    expect(await child(f, crashBefore('journal.jsonl'), 'fetchAndIntegrate')).toBe(93)
    await addChange(changesOn(f.a), 'A after crash')
    const before = await snapshot(f), journal = await text(f.a, '.bridle/journal.jsonl')
    let saved = false
    const r = await f.engineA({ withFileLock: async (path, work) => {
      if (path.endsWith('changes.jsonl') && !saved) { saved = true; expect(await text(f.a, '.bridle/journal.jsonl')).not.toBe(journal); await addChange(changesOn(f.a), 'A during recovery') }
      return work()
    } }).status(f.av)
    expect(saved).toBe(true); expect(r.reason?.code).toBe('local-changes'); expect(await exists(record(f))).toBe(true)
    const after = await snapshot(f); expect(after.index).toBe(before.index); expect(after.head).toBe(before.head)
    expect(await text(f.a, '.bridle/journal.jsonl')).toBe(journal)
    expect((await f.A.fetchAndIntegrate(f.av)).reason).toBeUndefined()
    await expectDecisions(f, ['A after crash: pending', 'A during recovery: pending', 'B incoming: pending', 'Common change: pending'])
    expect(await text(f.a, '.bridle/journal.jsonl')).toContain('B point'); expect(await text(f.b, '.bridle/journal.jsonl')).toContain('B point')
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4d a torn line after a crash does not stop recovery: valid rows merge and the damaged original is kept', async () => {
  const f = await fixture()
  try {
    await seed(f)
    await addChange(changesOn(f.b), 'B incoming'); await new VersionStore(new Workspace(f.b)).append(versionRow('v_remote')); running(await f.B.send(f.bv))
    expect(await child(f, crashBefore('changes.jsonl'), 'fetchAndIntegrate')).toBe(93)
    const ledgers = ['.writeflex/changes.jsonl', '.writeflex/versions.jsonl'], damaged = new Map<string, string>()
    for (const path of ledgers) { await appendFile(join(f.a, path), '{"unfinished":'); damaged.set(path, await text(f.a, path)) }
    const r = await f.A.status(f.av)
    expect(r.reason).toBeUndefined(); expect(await exists(record(f))).toBe(false)
    for (const path of ledgers) {
      const copy = r.warnings.find(w => w.code === 'internal-ledger-recovery' && w.path === path)?.copy
      expect(copy).toBeDefined(); expect(await text(f.a, copy!)).toBe(damaged.get(path)!)
      expect((await lstat(join(f.a, copy!))).mode & 0o777).toBe(0o600)
      for (const line of (await text(f.a, path)).trimEnd().split('\n')) expect(() => JSON.parse(line)).not.toThrow()
    }
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    for (const root of [f.a, f.b]) {
      expect(await decisions(root)).toEqual(['B incoming: pending', 'Common change: pending'])
      expect((await new VersionStore(new Workspace(root)).list()).map(v => v.id)).toEqual(['v_remote', 'v_common'])
    }
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('S4j a snapshot after the incoming journal landed is not a fork', async () => {
  const f = await fixture()
  try {
    await seed(f)
    const sb = await SnapshotStore.open({ dir: join(f.b, '.bridle'), root: f.b })
    await sb.beginRestorePoint('B open point', 'b'); running(await f.B.send(f.bv))
    expect(await child(f, crashAt('after-index-install'), 'fetchAndIntegrate')).toBe(94)
    const landed = await text(f.a, '.bridle/journal.jsonl'); expect(landed).toContain('B open point')
    const sa = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
    await f.put(f.a, 'draft.md', 'A after restart.\n'); await sa.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'a' })
    const live = await text(f.a, '.bridle/journal.jsonl'); expect(live.startsWith(landed)).toBe(true)
    expect((await f.A.status(f.av)).reason).toBeUndefined(); expect(await text(f.a, '.bridle/journal.jsonl')).toBe(live)
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    // B's point is still open, so the send itself keeps A's snapshot beside B's journal, as any two-Mac fork.
    for (const root of [f.a, f.b]) expect(await rowsOn(root)).toEqual(new Set(live.trimEnd().split('\n')))
    // The same holds from the bytes alone, for a crash in the instant between the write and its mark.
    const before = landed.slice(0, landed.trimEnd().lastIndexOf('\n') + 1)
    expect(recoverLedger('.bridle/journal.jsonl', Buffer.from(before), Buffer.from(live), Buffer.from(landed))).toEqual({ bytes: Buffer.from(live), damaged: false })
  } finally { await f.close() }
}, 180000)

for (const kind of ['restore points', 'chained rows'] as const) testWithSafeSyncGitAndGitleaks(`S4k a real fork after a crash keeps both sides on both Macs (${kind})`, async () => {
  const f = await fixture()
  try {
    const path = '.bridle/journal.jsonl'
    const chained = (id: string) => JSON.stringify({ kind: 'future-chained-record', id, prevHash: hashOf(id) }) + '\n'
    const append = async (root: string, who: string) => {
      if (kind === 'chained rows') return appendFile(join(root, path), chained(who))
      const store = await SnapshotStore.open({ dir: join(root, '.bridle'), root }), file = join(root, 'second.md')
      await store.snapshotFile(file, { sessionId: 'same' }); await store.beginRestorePoint(who + ' own', who); await store.snapshotFile(file, { sessionId: who })
    }
    if (kind === 'chained rows') await f.put(f.a, path, chained('common'))
    else await (await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })).beginRestorePoint('Shared', 'same')
    expect((await f.A.send(f.av)).reason).toBeUndefined(); expect((await f.B.fetchAndIntegrate(f.bv)).reason).toBeUndefined()
    await append(f.b, 'b'); const theirs = await text(f.b, path); expect((await f.B.send(f.bv)).reason).toBeUndefined()
    expect(await child(f, crashBefore('journal.jsonl'), 'fetchAndIntegrate')).toBe(93)
    await append(f.a, 'a'); const ours = await text(f.a, path)
    const all = new Set((ours + theirs).split('\n').filter(Boolean))
    const r = await f.A.status(f.av)
    expect(r.reason).toBeUndefined(); expect(await exists(record(f))).toBe(false)
    expect(await text(f.a, path)).toBe(ours); expect(await rowsOn(f.a)).toEqual(all)
    const copy = r.warnings.find(w => w.code === 'history-kept' && w.path === path)?.copy
    expect(copy).toBeDefined(); expect(await text(f.a, copy!)).toBe(theirs); expect((await lstat(join(f.a, copy!))).mode & 0o777).toBe(0o600)
    expect((await f.A.send(f.av)).reason).toBeUndefined(); expect((await f.B.fetchAndIntegrate(f.bv)).reason).toBeUndefined()
    expect(await text(f.a, path)).toBe(ours); expect(await rowsOn(f.a)).toEqual(all); expect(await rowsOn(f.b)).toEqual(all)
    // Pinned, not designed: for chained rows the send leaves B's live journal holding A's rows, with B's own row only in
    // its `.from-…` tail (nothing is lost). Without a crash each Mac keeps its own live journal. No code writes chained rows.
    if (kind === 'chained rows') {
      const own = theirs.trimEnd().split('\n').at(-1)!
      expect(await text(f.b, path)).toBe(ours); expect((await rowsOn(f.b)).has(own)).toBe(true)
    }
  } finally { await f.close() }
}, 180000)

testWithSafeSyncGitAndGitleaks('recovering a ledger kept outside Git puts its bytes, its base and its recovery copies in private files only; an orphaned payload folder is purged', async () => {
  const f = await fixture()
  try {
    const c = { root: f.a, index: join(f.a, '.git/index'), branch: 'main', git: syncGit(f.a, f.gitEnv), machineId: 'test-machine' }
    const timing = { now: Date.now, sleep: (ms: number) => new Promise<void>(r => setTimeout(r, ms)), wait: 2000, poll: 10 }
    const head = f.git(f.a, 'rev-parse', 'HEAD'), index = await readFile(c.index), marker = 'FLAGGED-LEDGER-TEXT-7f3a', blobs = join(f.a, '.git/index.writeflex-transaction-blobs')
    const plain = (id: string) => JSON.stringify({ id, text: marker }) + '\n', chained = (id: string) => JSON.stringify({ id, text: marker, prevHash: hashOf(id) }) + '\n'
    for (const [path, row, tail] of [['.writeflex/versions.jsonl', plain, plain('later') + '{"unfinished":"' + marker], ['.bridle/journal.jsonl', chained, chained('later')]] as const) {
      await f.put(f.a, path, row('old'))
      await prepareTransaction(c, head, head, index, index, [{ path, before: await image(join(f.a, path)), after: { bytes: Buffer.from(row('old') + row('incoming')), mode: 0o644 } }], { prefix: '', from: 'Mac B', at: 0 }, new Set([path]))
      for (const name of await readdir(blobs)) expect((await lstat(join(blobs, name))).mode & 0o777).toBe(0o600)
      expect(await readFile(record(f), 'utf8')).not.toContain(marker)
      await appendFile(join(f.a, path), tail); await recoverTransaction(c, timing)
      const folder = path.split('/')[0], copies = (await readdir(join(f.a, folder))).filter(n => n !== path.split('/')[1])
      expect(copies.length).toBeGreaterThan(0); for (const name of copies) expect((await lstat(join(f.a, folder, name))).mode & 0o777).toBe(0o600)
      expect((await Promise.all((await readdir(join(f.a, folder))).map(n => text(f.a, folder + '/' + n)))).join('')).toContain('incoming')
      expect(await exists(blobs)).toBe(false)
    }
    expect(f.git(f.a, 'cat-file', '--batch-all-objects', '--batch')).not.toContain(marker)

    await mkdir(blobs, { mode: 0o700 }); await writeFile(join(blobs, 'orphan'), marker)
    await writeFile(c.index + '.lock', 'another Git'); await recoverTransaction(c, timing); expect(await exists(blobs)).toBe(true)
    await rm(c.index + '.lock'); await recoverTransaction(c, timing); expect(await exists(blobs)).toBe(false)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a crashed receive recovers more than 64 MiB of merged ledgers from a small transaction record', async () => {
  const f = await fixture()
  try {
    // Each local ledger exceeds the 10 MiB scan limit, so the receive must merge it outside Git.
    // Keep each merge under the separate 32 MiB file read limit.
    const paths = ['.writeflex/versions.jsonl', '.writeflex/folio-versions.jsonl', '.bridle/journal.jsonl']
    const local = Array.from({ length: 352 }, (_, id) => JSON.stringify({ id, text: 'a'.repeat(64 * 1024) }) + '\n').join('')
    const incoming = (path: string) => JSON.stringify({ id: 'B', path }) + '\n'
    for (const path of paths) {
      await f.put(f.a, path, local)
      await f.put(f.b, path, incoming(path))
    }
    await addChange(changesOn(f.b), 'B incoming')
    running(await f.B.send(f.bv))
    expect(await child(f, 'ownWrite:()=>process.exit(93)', 'fetchAndIntegrate')).toBe(93)

    expect((await lstat(record(f))).size).toBeLessThan(16 * 1024)
    const { files } = JSON.parse(await readFile(record(f), 'utf8'))
    const planned = (path: string) => files.find((entry: { path: string }) => entry.path === path)
    const blobs = join(f.a, '.git/index.writeflex-transaction-blobs')
    let total = 0
    for (const path of paths) {
      const file = planned(path)
      expect(file.blobFile).toBe(hashOf(local + incoming(path)))
      total += (await lstat(join(blobs, file.blobFile))).size
    }
    expect(total).toBeGreaterThan(transactionLimits.json)
    expect(planned('.writeflex/changes.jsonl').oid)
      .toBe(f.git(f.b, 'rev-parse', 'HEAD:.writeflex/changes.jsonl'))

    expect((await f.A.status(f.av)).reason).toBeUndefined()
    for (const path of paths) expect(hashOf(await text(f.a, path))).toBe(hashOf(local + incoming(path)))
    expect(await summaries(f.a)).toEqual(new Set(['B incoming']))
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(f.git(f.b, 'rev-parse', 'HEAD'))
    expect(await exists(record(f))).toBe(false)
    expect(await exists(blobs)).toBe(false)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('outsideGit payloads live in a private folder outside Git’s objects, recover past the record cap and fail closed when altered', async () => {
  const f = await fixture()
  const cap = transactionLimits.json
  try {
    const c = { root: f.a, index: join(f.a, '.git/index'), branch: 'main', git: syncGit(f.a, f.gitEnv), machineId: 'test-machine' }
    const timing = { now: Date.now, sleep: (ms: number) => new Promise<void>(r => setTimeout(r, ms)), wait: 2000, poll: 10 }
    const head = f.git(f.a, 'rev-parse', 'HEAD'), index = await readFile(c.index)
    const path = '.writeflex/changes.jsonl', marker = 'FLAGGED-LEDGER-TEXT-7f3a'
    const payload = Buffer.from(Array.from({ length: 2000 }, (_, i) => JSON.stringify({ id: `row-${i}`, text: marker }) + '\n').join(''))
    const record = join(f.a, '.git/index.writeflex-transaction.json'), blobs = join(f.a, '.git/index.writeflex-transaction-blobs')
    const sha = (b: Buffer) => new Bun.CryptoHasher('sha256').update(b).digest('hex')
    const prepare = () => prepareTransaction(c, head, head, index, index, [{ path, before: null, after: { bytes: payload, mode: 0o644 } }], { prefix: '', from: 'Mac B', at: 0 }, new Set([path]))
    const refused = async () => {
      const error = await recoverTransaction(c, timing).then(() => null, e => e)
      expect(error).toBeInstanceOf(GitSyncFailure); expect((error as GitSyncFailure).reason.code).toBe('repository-changed')
      expect(await exists(join(f.a, path))).toBe(false); expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(head); expect(await exists(record)).toBe(true)
    }
    // The inline base64 form would not fit under this cap; the externalised record does.
    transactionLimits.json = 16 * 1024
    expect(payload.length * 4 / 3).toBeGreaterThan(transactionLimits.json)
    await mkdir(blobs, { recursive: true }); await writeFile(join(blobs, 'stale'), 'left by a crash')
    await prepare()
    expect(await exists(join(blobs, 'stale'))).toBe(false)
    const text = await readFile(record, 'utf8')
    expect(text.length).toBeLessThan(transactionLimits.json); expect(text).not.toContain(marker); expect(text).not.toContain(payload.subarray(0, 300).toString('base64'))
    expect((await lstat(blobs)).mode & 0o777).toBe(0o700)
    expect((await lstat(join(blobs, sha(payload)))).mode & 0o777).toBe(0o600)
    expect(f.git(f.a, 'cat-file', '--batch-all-objects', '--batch')).not.toContain(marker)

    // Altered bytes of the same size, a link in place of the payload, and a missing payload all stop recovery.
    const blob = join(blobs, sha(payload))
    await writeFile(blob, Buffer.alloc(payload.length, 0x41)); await refused()
    await prepare(); await rm(blob); await writeFile(join(f.base, 'outside'), payload); await symlink(join(f.base, 'outside'), blob); await refused()
    await prepare(); await rm(blob); await refused()
    await prepare(); await appendFile(blob, 'x'); await refused()

    await prepare(); await recoverTransaction(c, timing)
    expect((await readFile(join(f.a, path))).equals(payload)).toBe(true)
    expect(await exists(record)).toBe(false); expect(await exists(blobs)).toBe(false)
    expect(f.git(f.a, 'cat-file', '--batch-all-objects', '--batch')).not.toContain(marker)
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(head); expect((await readFile(c.index)).equals(index)).toBe(true)

    await prepare(); await clearTransaction(c)
    expect(await exists(record)).toBe(false); expect(await exists(blobs)).toBe(false)
  } finally { transactionLimits.json = cap; await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a transaction record written in the inline base64 form still recovers', async () => {
  const f = await fixture()
  try {
    const c = { root: f.a, index: join(f.a, '.git/index'), branch: 'main', git: syncGit(f.a, f.gitEnv), machineId: 'test-machine' }
    const head = f.git(f.a, 'rev-parse', 'HEAD'), index = await readFile(c.index), bytes = Buffer.from('Inline legacy payload.\n')
    const sha = (b: Buffer) => new Bun.CryptoHasher('sha256').update(b).digest('hex')
    await writeFile(join(f.a, '.git/index.writeflex-transaction.json'), JSON.stringify({ app: 'WriteFlex', machineId: c.machineId, branch: 'main', before: head, after: head,
      oldIndex: index.toString('base64'), nextIndex: index.toString('base64'), nextHash: sha(index), prefix: '', from: 'Mac B', at: 0,
      files: [{ path: 'legacy.md', beforeHash: null, afterHash: sha(bytes), data: bytes.toString('base64'), mode: 0o644 }] }), { mode: 0o600 })
    await recoverTransaction(c, { now: Date.now, sleep: async () => undefined, wait: 1000, poll: 10 })
    expect(await text(f.a, 'legacy.md')).toBe('Inline legacy payload.\n')
    expect(await exists(join(f.a, '.git/index.writeflex-transaction.json'))).toBe(false)
  } finally { await f.close() }
}, timeout)
