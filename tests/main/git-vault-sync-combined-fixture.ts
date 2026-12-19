/**
 * The combined two-clone vault for the hand-over proof (plan disk-writes-2026-11, ticket 07): one bare remote and two
 * clones holding about 9,800 tracked synthetic documents, intentionally tracked `.bridle`/`.writeflex` app history read
 * by the real stores, an unchanged hydrated Git LFS file and an unchanged ordinary file over 100 MB. Built once per test
 * file as a template; each case gets an independent clone-copy through `fixture(false, true, template)`. Synthetic
 * content only; no personal writing is read or copied.
 */
import { afterAll } from 'bun:test'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SnapshotStore } from '@bridle/core'
import { ChangeStore } from '../../src/main/changes'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { addChange, fixture, prepareLargeFiles } from './git-vault-sync-fixture'

/** The owner's writing vault tracks about 9,800 files (plan README, "Evidence and proof limits"). */
export const BULK_SHELVES = 98, BULK_PER_SHELF = 100
export const LARGE_PATHS = ['inspection.lfs', 'large.bin'] as const

type Fixture = Awaited<ReturnType<typeof fixture>>

async function prepare(): Promise<Fixture> {
  const f = await fixture(false, false)
  try {
    // About 9,800 small documents, committed before the large files and packed, so the big ordinary blob stays loose
    // (the measured observers deny its body) and no automatic `gc` starts in the background.
    for (let shelf = 0; shelf < BULK_SHELVES; shelf++) {
      const folder = join(f.a, 'library', `shelf-${String(shelf).padStart(2, '0')}`)
      await mkdir(folder, { recursive: true })
      await Promise.all(Array.from({ length: BULK_PER_SHELF }, (_, i) =>
        writeFile(join(folder, `note-${String(i).padStart(3, '0')}.md`), `# Synthetic note ${shelf}.${i}\n\nPlaceholder text for a large vault.\n`)))
    }
    f.git(f.a, 'add', 'library'); f.git(f.a, '-c', 'gc.auto=0', 'commit', '-qm', 'Synthetic library')
    f.git(f.a, 'repack', '-adq'); f.git(f.a, 'push', '-q')
    // Shared app history, as `seed` makes it, received here by a plain pull: the template's engines are off.
    const ws = new Workspace(f.a)
    await addChange(new ChangeStore(ws), 'Common change')
    const snapshots = await SnapshotStore.open({ dir: join(f.a, '.bridle'), root: f.a })
    const point = await snapshots.beginRestorePoint('Common point', 'common-session')
    const shot = await snapshots.snapshotFile(join(f.a, 'draft.md'), { sessionId: 'common-session' })
    await new VersionStore(ws).append({ id: 'v_common', path: 'draft.md', name: 'Common version', author: { name: 'Common' }, ts: 100, snapshotId: shot.id, versionId: point })
    await f.put(f.a, '.writeflex/vault.json', JSON.stringify({ version: 1, name: 'Shared writing vault', pins: [] }) + '\n')
    f.git(f.a, 'add', '.writeflex', '.bridle'); f.git(f.a, '-c', 'gc.auto=0', 'commit', '-qm', 'Existing intentionally tracked app history'); f.git(f.a, 'push', '-q')
    f.git(f.b, 'pull', '-q', '--ff-only')
    await prepareLargeFiles(f, [151_000_000, 100_000_001])
    for (const root of [f.a, f.b]) f.git(root, 'config', 'gc.auto', '0')
    return f
  } catch (error) {
    await f.close()
    throw error
  }
}

/** One template per importing test file, removed after the file's tests. */
export function combinedVaultForFile() {
  let pending: Promise<Fixture> | undefined
  // Removing a template with large-file baselines can outlast Bun's 5 s hook limit on a loaded Mac.
  afterAll(async () => { await (await pending?.catch(() => undefined))?.close() }, 60_000)
  return async () => {
    const template = await (pending ??= prepare())
    const f = await fixture(false, true, template.base)
    try {
      // Large-file observation starts here: copying the clones made Git re-check them once (`update-index --refresh`).
      const log = join(f.base, 'lfs-calls.txt')
      const setup = (await readFile(join(f.base, 'lfs-setup.txt'), 'utf8')).split('\n')
      if (!setup.includes('standalone-file') || !setup.includes('smudge')) throw new Error('The LFS template did not use real LFS transport')
      for (const root of [f.a, f.b]) if ((await lstat(join(root, LARGE_PATHS[0]))).size !== 151_000_000) throw new Error('The LFS file is not hydrated')
      await writeFile(log, '')
      const payloads = [f.a, f.b].flatMap(root => LARGE_PATHS.map(p => join(root, p)))
      const largeOid = f.git(f.a, 'rev-parse', 'HEAD:large.bin')
      const blobs = [f.a, f.b].map(root => join(root, '.git/objects', largeOid.slice(0, 2), largeOid.slice(2)))
      for (const blob of blobs) if (!(await lstat(blob)).isFile()) throw new Error('The large ordinary blob is not loose')
      const lfsCalls = async () => (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean)
      const payloadStats = () => Promise.all(payloads.map(async p => {
        const s = await lstat(p, { bigint: true })
        return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
      }))
      const largeEntries = () => [f.a, f.b].map(root => f.git(root, 'ls-files', '-s', '--', ...LARGE_PATHS))
      return { ...f, payloads, blobs, lfsCalls, payloadStats, largeEntries }
    } catch (error) {
      await f.close()
      throw error
    }
  }
}
export type CombinedVault = Awaited<ReturnType<ReturnType<typeof combinedVaultForFile>>>
