import { afterAll, expect } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { access, cp, mkdtemp, mkdir, writeFile, readFile, readdir, lstat, rm, realpath, open, chmod, utimes } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { SnapshotStore } from '@bridle/core'
import { ChangeStore } from '../../src/main/changes'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { bundledGitEnv, systemGit } from '../../src/main/developer-tools'
import { bundledGitLfs } from '../helpers/bundled-git'
// This import fails first until the main-process module exists; no Electron or installed app is involved.
const { createGitVaultSync } = await import('../../src/main/git-vault-sync')
const { SettingsStore } = await import('../../src/main/settings')
type Options = Parameters<typeof createGitVaultSync>[0]
/** The Git rename check is not what these tests are about: their engines report a Git that merges without rename
 *  detection, so they test their own behaviour on any Git (the Mac Studio's 2.39.5 included). Pass `renameProbe` to
 *  override; `git-vault-sync-rename-probe.test.ts` tests the real check. */
export const mergesWithoutRenames = async () => ({ honoured: true, version: 'not under test' })

export async function fixture(subfolder = false, enabled = true, template?: string) {
  const gitPath = await systemGit()
  if (!gitPath) throw new Error('The Git sync fixture requires WriteFlex\'s own Git: run bun scripts/fetch-git-tools.ts')
  const base = await realpath(await mkdtemp(join(tmpdir(), 'writeflex-two-macs-')))
  const remote = join(base, 'remote.git'), a = join(base, 'mac-a'), b = join(base, 'mac-b')
  const gitEnv = { HOME: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  // The bundled Git, as sync runs it: its own helpers and templates (developer-tools.ts).
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), ...bundledGitEnv(), ...gitEnv, GIT_TERMINAL_PROMPT: '0' }
  const git = (root: string, ...args: string[]) => execFileSync(gitPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trimEnd()
  const put = async (root: string, path: string, text: string) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text) }
  const prefix = subfolder ? 'vault/' : ''
  const close = () => rm(base, { recursive: true, force: true })
  try {
    if (template) {
      await copyFixture(template, base, [a, b], git)
    } else {
      git(base, 'init', '--bare', '--initial-branch=main', remote)
      git(base, 'clone', remote, a)
      git(a, 'config', 'user.name', 'Mac A'); git(a, 'config', 'user.email', 'a@example.invalid')
      await put(a, prefix + 'draft.md', 'The initial draft.\n'); await put(a, prefix + 'second.md', 'The second document.\n')
      await put(a, '.gitignore', 'ignored.md\n')
      if (subfolder) { await put(a, 'sibling/notes.md', 'Original sibling.\n'); await put(a, 'sibling/other.md', 'Other sibling.\n') }
      git(a, 'add', '.'); git(a, 'commit', '-m', 'Initial documents'); git(a, 'push', '-u', 'origin', 'main')
      git(base, 'clone', remote, b); git(b, 'config', 'user.name', 'Mac B'); git(b, 'config', 'user.email', 'b@example.invalid')
    }
    const settingsA = new SettingsStore(join(base, 'a-settings.json')), settingsB = new SettingsStore(join(base, 'b-settings.json'))
    const engineA = (extra: Partial<Options> = {}) => createGitVaultSync({ settings: settingsA, computerName: 'Mac A', gitEnv, renameProbe: mergesWithoutRenames, ...extra })
    const engineB = (extra: Partial<Options> = {}) => createGitVaultSync({ settings: settingsB, computerName: 'Mac B', gitEnv, renameProbe: mergesWithoutRenames, ...extra })
    const av = subfolder ? join(a, 'vault') : a, bv = subfolder ? join(b, 'vault') : b
    const A = engineA(), B = engineB()
    if (enabled) await Promise.all([A.setEnabled(av, true), B.setEnabled(bv, true)])
    return { base, remote, a, b, av, bv, prefix, git, put, A, B, engineA, engineB, settingsA, settingsB, gitEnv, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function copyFixture(template: string, base: string, roots: string[], git: (root: string, ...args: string[]) => string) {
  // Independent working trees, refs, indexes, and object stores. Git LFS and recovery
  // tests can overwrite files and remove objects without changing the template.
  if (process.platform === 'darwin') {
    execFileSync('/bin/cp', ['-cRp', template + '/.', base])
  } else {
    await cp(template, base, { recursive: true, mode: constants.COPYFILE_FICLONE })
  }
  await Promise.all(roots.map(async root => {
    const config = join(root, '.git/config')
    // Origin and the recording LFS filter both use the fixture's absolute path.
    await writeFile(config, (await readFile(config, 'utf8')).replaceAll(template, base))
  }))
  // The copies have new inodes. Git must validate their bytes and update the stat
  // cache before tests establish that automatic sync never reads large payloads.
  for (const root of roots) git(root, 'update-index', '--refresh')
}

type Fixture = Awaited<ReturnType<typeof fixture>>

/** Keep one pristine repository layout of each shape for the importing test file. */
export function fixtureForFile() {
  const runTemp = tmpdir()
  const templates = new Map<boolean, Promise<Fixture>>()
  afterAll(async () => {
    for (const result of await Promise.allSettled(templates.values())) {
      if (result.status === 'fulfilled') await result.value.close()
    }
  }, 60_000)
  return async (subfolder = false, enabled = true) => {
    // A case that changes TMPDIR owns and removes that directory early.
    if (tmpdir() !== runTemp) return fixture(subfolder, enabled)
    let template = templates.get(subfolder)
    if (!template) {
      template = fixture(subfolder, false)
      templates.set(subfolder, template)
    }
    return fixture(subfolder, enabled, (await template).base)
  }
}
export async function tree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  async function walk(folder: string, prefix = ''): Promise<void> {
    for (const name of (await readdir(folder)).sort()) {
      if (name === '.git') continue
      const path = join(folder, name), rel = prefix + name, st = await lstat(path)
      if (st.isDirectory()) { out[rel + '/'] = 'directory'; await walk(path, rel + '/') }
      else out[rel] = `${st.mode & 0o777}:${(await readFile(path)).toString('base64')}`
    }
  }
  await walk(root); return out
}
export async function snapshot(f: Awaited<ReturnType<typeof fixture>>, root = f.a) {
  return { tree: await tree(root), index: (await readFile(join(root, '.git/index'))).toString('base64'), head: f.git(root, 'rev-parse', 'HEAD') }
}
export async function text(root: string, path: string) { return readFile(join(root, path), 'utf8') }
// Git sync's racy cases (git-vault-sync-racy-edit.test.ts): an in-place edit Git can only see by its bytes.
/** Write `next` into `path` in place (same inode) and leave the clone's index exactly as a same-second checkout would:
 *  the entry carries the edited file's full stat block but the old blob, and the index file is as new as the file. */
export async function racyInPlaceEdit(f: Fixture, next: string | ((file: string) => Promise<void>), root: string, path: string, before: string) {
  const file = join(root, path), index = join(root, '.git/index')
  if (typeof next === 'string') expect(Buffer.byteLength(next)).toBe(Buffer.byteLength(before))
  const old = f.git(root, 'rev-parse', ':' + path)
  const second = Math.floor(Date.now() / 1000) - 60
  if (typeof next === 'string') await writeFile(file, next); else await next(file)
  await utimes(file, second, second)
  // Record the edited file's stat block (ctime included) in the index, then put the old blob back under it.
  f.git(root, 'update-index', '--', path)
  const fresh = f.git(root, 'rev-parse', ':' + path)
  const bytes = await readFile(index), at = bytes.indexOf(Buffer.from(fresh, 'hex'))
  expect(at).toBeGreaterThan(0); expect(bytes.indexOf(Buffer.from(fresh, 'hex'), at + 1)).toBe(-1)
  Buffer.from(old, 'hex').copy(bytes, at)
  createHash('sha1').update(bytes.subarray(0, -20)).digest().copy(bytes, bytes.length - 20)
  await writeFile(index, bytes)
  await utimes(index, second, second)
  expect(f.git(root, 'rev-parse', ':' + path)).toBe(old)
  if (typeof next === 'string') expect(await text(root, path)).toBe(next)
}
/** What Git sees as changed against HEAD by content, through sync's own read-only diff (the real index is not rewritten,
 *  which a plain `git diff` would do, smudging racy entries itself and hiding the state under test). */
export const gitSees = async (f: Fixture, root = f.a) => (await (await import('../../src/main/git-vault-sync-git')).syncGit(root, f.gitEnv).run(['diff', '--name-only', 'HEAD'])).out.toString().trim()



// Shared app history for the internal-folder, private-history, secret and rollback cases.
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function running(r: import('../../src/main/git-vault-sync-types').GitVaultSyncResult) {
  expect(r.reason).toBeUndefined(); expect(r.pairs).toEqual([])
}
export const addChange = (store: ChangeStore, summary: string) => store.add({ path: 'draft.md', provenance: 'agent', editClass: 'content', summary, oldText: 'Before', newText: 'After', isCorrection: false })
export async function seed(f: Awaited<ReturnType<typeof fixture>>) {
  const ws = new Workspace(f.a), changes = new ChangeStore(ws)
  const first = await addChange(changes, 'Common change')
  const snapshots = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
  const point = await snapshots.beginRestorePoint('Common point', 'common-session')
  const shot = await snapshots.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'common-session' })
  await new VersionStore(ws).append({ id: 'v_common', path: 'draft.md', name: 'Common version', author: { name: 'Common' }, ts: 100, snapshotId: shot.id, versionId: point })
  await f.put(f.a, '.writeflex/vault.json', JSON.stringify({ version: 1, name: 'Shared writing vault', pins: [] }) + '\n')
  f.git(f.a, 'add', '.writeflex', '.bridle'); f.git(f.a, 'commit', '-m', 'Existing intentionally tracked app history'); f.git(f.a, 'push')
  running(await f.B.fetchAndIntegrate(f.bv))
  return first
}

const LARGE_FIXTURE_SIZES = [151_000_000, 100_000_001]

/** Real LFS/local transport and a sparse ordinary blob; all baseline work precedes observation. */
export async function largeFiles(f: Fixture, sizes = LARGE_FIXTURE_SIZES, template?: string) {
  if (template) {
    // Enable the engine on the ordinary documents first, as in the fresh fixture.
    // The first sync operation on large files must run under the probe's observers.
    await Promise.all([f.a, f.b, f.remote].map(path => rm(path, { recursive: true })))
    await copyFixture(template, f.base, [f.a, f.b], f.git)
  } else {
    await prepareLargeFiles(f, sizes)
  }
  return observeLargeFiles(f, sizes)
}

export function largeFixtureForFile(sizes = LARGE_FIXTURE_SIZES) {
  let pending: Promise<Fixture> | undefined
  async function prepare() {
    const template = await fixture(false, false)
    try {
      await prepareLargeFiles(template, sizes)
      return template
    } catch (error) {
      await template.close()
      throw error
    }
  }
  // Removing a template with large-file baselines can outlast Bun's 5 s hook limit on a loaded Mac.
  afterAll(async () => {
    const template = await pending?.catch(() => undefined)
    await template?.close()
  }, 60_000)
  const base = async () => (await (pending ??= prepare())).base
  return {
    base,
    files: async (f: Fixture) => largeFiles(f, sizes, await base()),
  }
}

/** Run real LFS clean, smudge, and local transfer once before copying a large baseline. */
export async function prepareLargeFiles(f: Fixture, sizes: number[]) {
  // Never let `git lfs` fall back to a copy on PATH: these tests must run the Git LFS WriteFlex ships.
  await access(bundledGitLfs, constants.X_OK).catch(() => { throw new Error(`WriteFlex's own Git LFS is missing at ${bundledGitLfs}: run bun scripts/fetch-git-tools.ts`) })
  const paths = ['inspection.lfs', 'large.bin']
  const log = join(f.base, 'lfs-calls.txt'), filter = join(f.base, 'lfs-filter')
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  await writeFile(filter, [
    '#!/bin/sh',
    'log="${0%/*}/lfs-calls.txt"',
    `printf '%s\\n' "$1" >> "$log"`,
    // The Git LFS WriteFlex carries, as sync runs it; never the machine's own (the Studio has no Homebrew copy).
    `exec ${quote(bundledGitLfs)} "$@" 2>> "$log"`,
    '',
  ].join('\n'))
  await chmod(filter, 0o755)
  await writeFile(log, '')
  for (const root of [f.a, f.b]) {
    f.git(root, 'lfs', 'install', '--local')
    f.git(root, 'config', '--unset', 'filter.lfs.process')
    f.git(root, 'config', 'filter.lfs.clean', quote(filter) + ' clean -- %f')
    f.git(root, 'config', 'filter.lfs.smudge', quote(filter) + ' smudge -- %f')
    f.git(root, 'config', 'fetch.unpackLimit', '10000')
    f.git(root, 'config', 'lfs.standalonetransferagent', 'recording')
    f.git(root, 'config', 'lfs.customtransfer.recording.path', filter)
    f.git(root, 'config', 'lfs.customtransfer.recording.args', 'standalone-file')
    f.git(root, 'config', 'lfs.customtransfer.recording.concurrent', 'false')
  }
  await f.put(f.a, '.gitattributes', '*.lfs filter=lfs diff=lfs merge=lfs -text\n')
  for (let i = 0; i < paths.length; i++) {
    const file = await open(join(f.a, paths[i]), 'w')
    try { await file.truncate(sizes[i]) } finally { await file.close() }
  }
  try { f.git(f.a, 'add', '.gitattributes', ...paths) } catch (error) { throw new Error('LFS fixture setup: ' + await readFile(log, 'utf8'), { cause: error }) }
  f.git(f.a, 'commit', '-m', 'Synthetic large baselines')
  f.git(f.a, 'push'); f.git(f.b, 'pull', '--ff-only')
  await writeFile(join(f.base, 'lfs-setup.txt'), await readFile(log))
}

async function observeLargeFiles(f: Fixture, sizes: number[]) {
  const paths = ['inspection.lfs', 'large.bin']
  const log = join(f.base, 'lfs-calls.txt')
  const setupCalls = (await readFile(join(f.base, 'lfs-setup.txt'), 'utf8')).trim().split('\n')
  expect(setupCalls).toContain('standalone-file'); expect(setupCalls).toContain('smudge')
  for (const root of [f.a, f.b]) expect((await lstat(join(root, paths[0]))).size).toBe(sizes[0])
  await writeFile(log, '')
  return { paths, sizes, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean), reset: () => writeFile(log, '') }
}
