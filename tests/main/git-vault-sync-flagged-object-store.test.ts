// Git vault sync: a flagged document's bytes never enter this Mac's own Git object store (ticket 14,
// docs/plans/disk-writes-2026-11/tickets/14-a-flagged-document-is-held-not-a-stop.md; ADR-0055). The review of pull
// request 577 found every held send and stopped receive left the writer's flagged files as loose objects in `.git/objects`,
// readable by other users of the Mac, because the secret check ran on objects already written there. Each case ends with a
// search of every object in Mac A's store, loose and packed, reachable or not. Synthetic keys are made at run time.
import { expect } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SnapshotStore } from '@bridle/core'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { bundledGitEnv, systemGit } from '../../src/main/developer-tools'
import { createGitSyncScanner } from '../../src/main/git-vault-sync'
import { syncGit } from '../../src/main/git-vault-sync-git'
import { privateObjects } from '../../src/main/git-vault-sync-private-objects'
import { fixture, running, text } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const limit = 120_000
type Fixture = Awaited<ReturnType<typeof fixture>>
const githubToken = () => 'ghp_' + randomBytes(18).toString('hex')

/** Every object in the store at `cwd`, decompressed, read as latin1. */
async function allObjects(f: Fixture, cwd: string): Promise<string> {
  const git = await systemGit()
  if (!git) throw new Error('WriteFlex\'s own Git is missing')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...bundledGitEnv(), ...f.gitEnv, GIT_TERMINAL_PROMPT: '0' }
  return execFileSync(git, ['cat-file', '--batch-all-objects', '--batch'], { cwd, env, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).toString('latin1')
}
/** The key is in neither A's store nor the remote's, raw or JSON-escaped; `control` (sent prose) is, so the search reads real bytes. */
async function expectNoStoreHas(f: Fixture, control: string, key: string) {
  for (const [where, cwd] of [['Mac A', f.a], ['remote', f.remote]] as const) {
    const objects = await allObjects(f, cwd)
    expect({ where, control: objects.includes(control) }).toEqual({ where, control: true })
    expect({ where, raw: objects.includes(key), escaped: objects.includes(JSON.stringify(key).slice(1, -1)) }).toEqual({ where, raw: false, escaped: false })
  }
}
async function saveVersion(root: string, path: string, id: string, session = 'object-store') {
  const snapshots = await SnapshotStore.open({ dir: join(root, '.bridle'), root })
  const shot = await snapshots.snapshotFile(join(root, path), { sessionId: session })
  await new VersionStore(new Workspace(root)).append({ id, path, name: 'Version ' + id, author: { name: 'Test' }, ts: Date.now(), snapshotId: shot.id })
}
/** Mac A's engine in its own process, ended by `process.exit(91)` at the first `after-write`: a crash mid-apply. */
function crashedSend(f: Fixture): Promise<number | null> {
  const source = `import { createGitVaultSync } from ${JSON.stringify(join(process.cwd(), 'src/main/git-vault-sync.ts'))};
    import { SettingsStore } from ${JSON.stringify(join(process.cwd(), 'src/main/settings.ts'))};
    const engine = createGitVaultSync({ settings: new SettingsStore(${JSON.stringify(join(f.base, 'a-settings.json'))}),
      computerName: 'Mac A', gitEnv: ${JSON.stringify(f.gitEnv)}, renameProbe: async () => ({ honoured: true, version: 'not under test' }), checkpoint: async phase => { if (phase === 'after-write') process.exit(91) } });
    const result = await engine.send(${JSON.stringify(f.av)}); if (result.reason) console.error(result.reason.code); process.exit(result.reason ? 2 : 0);`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 2000 - errors.length) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Crash probe timed out')) }, 60_000)
    child.on('close', exit => { clearTimeout(timer); if (exit === 1 || exit === 2) reject(new Error(`Crash probe failed before its checkpoint: ${errors}`)); else resolve(exit) })
  })
}

testWithSafeSyncGitAndGitleaks('a held send leaves the flagged document and its saved version out of this Mac\'s object store', async () => {
  const f = await fixture()
  try {
    const key = githubToken()
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    await saveVersion(f.a, 'secret.md', 'v_secret')
    await f.put(f.a, 'draft.md', 'Prose sent beside a held document.\n')
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['secret.md'])
    await expectNoStoreHas(f, 'Prose sent beside a held document.\n', key)
    // A second attempt with the document still held writes nothing of it either.
    await f.put(f.a, 'second.md', 'A later document.\n')
    expect((await f.A.send(f.av)).reason).toBeUndefined()
    await expectNoStoreHas(f, 'A later document.\n', key)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('a stopped receive leaves the flagged document out of this Mac\'s object store', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'notes.md', 'Notes both Macs have.\n')
    running(await f.A.send(f.av)); running(await f.B.fetchAndIntegrate(f.bv))
    const key = githubToken()
    await f.put(f.a, 'draft.md', `Synthetic fixture only: ${key}\n`)
    await f.put(f.b, 'draft.md', 'Draft changed on Mac B.\n')
    running(await f.B.send(f.bv))
    const r = await f.A.fetchAndIntegrate(f.av)
    expect(r.reason).toMatchObject({ code: 'secret-found', document: 'draft.md' })
    expect(await text(f.a, 'draft.md')).toBe(`Synthetic fixture only: ${key}\n`)
    await expectNoStoreHas(f, 'Draft changed on Mac B.\n', key)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('a held send that crashes mid-apply, then recovers and sends, leaves the flagged document out of this Mac\'s object store', async () => {
  const f = await fixture()
  try {
    await f.put(f.b, 'second.md', 'Second changed on Mac B.\n')
    running(await f.B.send(f.bv))
    const key = githubToken()
    await f.put(f.a, 'secret.md', `Synthetic fixture only: ${key}\n`)
    await f.put(f.a, 'draft.md', 'Prose sent beside a held document before a crash.\n')
    expect(await crashedSend(f)).toBe(91)
    const r = await f.A.send(f.av)
    expect(r.reason).toBeUndefined()
    expect(r.held?.map(h => h.path)).toEqual(['secret.md'])
    expect(await text(f.a, 'second.md')).toBe('Second changed on Mac B.\n')
    await expectNoStoreHas(f, 'Prose sent beside a held document before a crash.\n', key)
  } finally { await f.close() }
}, limit)

// Review of pull request 581: Git streams a file above `core.bigFileThreshold` into a pack, not a loose object. In the
// private folder that pack never reached the repository's store, so every send failed while the setting stood.
testWithSafeSyncGitAndGitleaks('a send works when this Mac\'s Git writes big files to packs', async () => {
  const f = await fixture()
  try {
    f.git(f.a, 'config', 'core.bigFileThreshold', '1k')
    const prose = 'A clean paragraph of synthetic prose. '.repeat(190) + '\n'
    await f.put(f.a, 'draft.md', prose)
    // Look at the staged objects during the real scan. keep() unpacks stray packs, and send's
    // finally removes the folder. The crash test above can leave an older attempt in this run.
    const prior = new Set(await readdir(tmpdir()))
    const scan = createGitSyncScanner()
    let packs: string[] | undefined
    const sender = f.engineA({ scanner: async blobs => {
      if (!packs) {
        const attempt = (await readdir(tmpdir())).find(name => name.startsWith('writeflex-git-sync-') && !prior.has(name))
        if (!attempt) throw new Error('Missing sync scratch folder')
        const scratch = join(tmpdir(), attempt)
        const objects = (await readdir(scratch)).find(name => name.startsWith('objects-'))
        if (!objects) throw new Error('Missing private object folder')
        packs = (await readdir(join(scratch, objects), { recursive: true })).filter(name => name.endsWith('.pack'))
      }
      return scan(blobs)
    } })
    expect((await sender.send(f.av)).reason).toBeUndefined()
    expect(packs).toEqual([])
    running(await f.B.fetchAndIntegrate(f.bv))
    expect(await text(f.b, 'draft.md')).toBe(prose)
  } finally { await f.close() }
}, limit)

testWithSafeSyncGitAndGitleaks('a pack Git writes in the private folder anyway reaches the store as loose objects of the checked tree only', async () => {
  const f = await fixture()
  try {
    const shared = syncGit(f.a, f.gitEnv), head = await shared.text(['rev-parse', 'HEAD'])
    const scratch = await mkdtemp(join(f.base, 'scratch-')), objects = await privateObjects(shared, scratch)
    const file = (name: string, body: string) => { const path = join(f.base, name); return writeFile(path, body).then(() => path) }
    // A command-line setting outranks the private Git's own, as an unknown pack-writing setting would.
    const packed = (path: string) => objects.git.text(['-c', 'core.bigFileThreshold=1k', 'hash-object', '-w', '--no-filters', path])
    const kept = await packed(await file('kept.md', 'Synthetic kept prose. '.repeat(100)))
    const left = await packed(await file('left.md', 'Synthetic prose left out of the tree. '.repeat(100)))
    const [folder] = (await readdir(scratch)).filter(name => name.startsWith('objects-'))
    expect((await readdir(join(scratch, folder, 'pack'))).some(name => name.endsWith('.pack'))).toBe(true)
    const tree = (await objects.git.ok(['mktree'], {}, Buffer.from(`100644 blob ${kept}\tkept.md\n`))).toString().trim()
    await objects.keep(tree, head)
    expect((await shared.run(['cat-file', '-e', kept])).code).toBe(0)
    expect((await shared.run(['cat-file', '-e', left])).code).not.toBe(0)
    expect((await stat(join(f.a, '.git', 'objects', kept.slice(0, 2), kept.slice(2)))).mode & 0o777).toBe(0o444)
  } finally { await f.close() }
}, limit)

// A sync that never reached its `finally` (a crash, a forced quit) leaves its 0700 scratch, which may hold a flagged
// document's staged bytes. The next sync removes this user's that nothing has touched for an hour, once their process has ended.
testWithSafeSyncGitAndGitleaks('a sync removes this user\'s scratch folders left by a crash an hour ago, never a recent one', async () => {
  const f = await fixture()
  const made = async (age: number, owner?: number) => {
    const folder = await mkdtemp(join(tmpdir(), 'writeflex-git-sync-'))
    await mkdir(join(folder, 'objects-test'), { mode: 0o700 })
    await writeFile(join(folder, 'vault-index'), 'synthetic leftover\n')
    if (owner) await writeFile(join(folder, 'owner'), String(owner))
    const when = new Date(Date.now() - age)
    for (const path of [...(owner ? [join(folder, 'owner')] : []), join(folder, 'objects-test'), join(folder, 'vault-index'), folder]) await utimes(path, when, when)
    return folder
  }
  const exists = (path: string) => stat(path).then(() => true, () => false)
  // `running`: an attempt in another process that is still going, its folder untouched for an hour (or its clock ahead).
  const stale = await made(2 * 3_600_000), recent = await made(10 * 60_000), running = await made(2 * 3_600_000, process.ppid)
  try {
    await f.put(f.a, 'draft.md', 'Sent after a crash.\n')
    expect((await f.A.send(f.av)).reason).toBeUndefined()
    expect({ stale: await exists(stale), recent: await exists(recent), running: await exists(running) }).toEqual({ stale: false, recent: true, running: true })
  } finally { await Promise.all([stale, recent, running].map(path => rm(path, { recursive: true, force: true })).concat(f.close())) }
}, limit)
