/** Ticket 14 (review of pull request 577): the live tree is staged and scanned in a private object folder, so a flagged
 *  document's bytes never become objects in the repository's store, which every user of the Mac can read. The repository's
 *  store is the folder's alternate; only the objects of a tree that passed the secret check move into it. */
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { SyncGit } from './git-vault-sync-git'
import { refuse } from './git-vault-sync-types'

const SCRATCH_PREFIX = 'writeflex-git-sync-'
/** This process's attempts in progress: never swept, however long one takes. */
const live = new Set<string>()

/** The attempt's scratch folder (0700, a unique name), kept from the sweep until `done`. It names its process, so no other
 *  process sweeps it while this one runs, whatever either clock says. */
export async function scratchFolder(parent: string) {
  await sweepStaleScratch(parent)
  const folder = await mkdtemp(join(parent, SCRATCH_PREFIX))
  live.add(folder)
  await writeFile(join(folder, 'owner'), String(process.pid))
  return { folder, done: () => rm(folder, { recursive: true, force: true }).finally(() => live.delete(folder)) }
}

/** A sync that never reached its `finally` (a crash, a forced quit) leaves its scratch, which may hold a flagged document's
 *  staged bytes. Removes this user's scratch folders in which nothing has changed for an hour and whose process has ended.
 *  Never fails a sync. */
/** A process id that is still running (another user's included); a reused id only leaves a leftover for a later sync. */
function running(owner: string) {
  const pid = Number(owner)
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}
async function sweepStaleScratch(parent: string) {
  const uid = process.getuid?.()
  if (uid === undefined) return
  const names = await readdir(parent).catch(() => [] as string[])
  for (const name of names) {
    const folder = join(parent, name)
    if (!name.startsWith(SCRATCH_PREFIX) || live.has(folder)) continue
    try {
      const st = await lstat(folder)
      if (!st.isDirectory() || st.uid !== uid || running(await readFile(join(folder, 'owner'), 'utf8').catch(() => ''))) continue
      let newest = st.mtimeMs
      for (const entry of await readdir(folder)) newest = Math.max(newest, (await lstat(join(folder, entry))).mtimeMs)
      if (Date.now() - newest > 3_600_000) await rm(folder, { recursive: true, force: true })
    } catch { /* gone, or not this user's to read */ }
  }
}

/** `scratch` is the attempt's own `mkdtemp` folder (0700), removed when the attempt ends, on failure too. Each call (a
 *  retry after a rejected push included) gets a fresh folder. */
export async function privateObjects(git: SyncGit, scratch: string) {
  const folder = await mkdtemp(join(scratch, 'objects-'))
  await chmod(folder, 0o700)
  const shared = await git.text(['rev-parse', '--path-format=absolute', '--git-path', 'objects'])
  // Quoted, so a folder name with a colon is one alternate; the repository's own alternates are followed from it.
  const env = { GIT_OBJECT_DIRECTORY: folder, GIT_ALTERNATE_OBJECT_DIRECTORIES: '"' + shared.replace(/[\\"]/g, c => '\\' + c) + '"',
    // Git streams a file above `core.bigFileThreshold` into a pack, which `keep` would not move (review of pull request
    // 581). Sync stages nothing above 100 MB (LARGE_SYNC_BYTES), so every staged file is written loose here.
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bigFileThreshold', GIT_CONFIG_VALUE_0: '2g' }
  const staged: SyncGit = {
    ...git,
    run: (args, extra = {}, input, limitMs) => git.run(args, { ...env, ...extra }, input, limitMs),
    ok: (args, extra = {}, input) => git.ok(args, { ...env, ...extra }, input),
    text: (args, extra = {}) => git.text(args, { ...env, ...extra }),
  }
  return {
    git: staged,
    /** Moves the objects of `tree` that only the private folder holds into the repository's store. Call it only for a
     *  tree that has passed the secret check. */
    async keep(tree: string, head: string) {
      // A pack Git wrote here anyway is never moved whole, since it may hold a flagged blob: it is unpacked here into loose
      // objects first, and only those of `tree` move on.
      const packs = join(folder, 'pack')
      for (const name of await readdir(packs).catch(() => [] as string[])) if (name.endsWith('.pack')) {
        const input = await readFile(join(packs, name)), stem = name.slice(0, -'.pack'.length)
        for (const other of await readdir(packs)) if (other.startsWith(stem + '.')) await unlink(join(packs, other))
        if ((await staged.run(['unpack-objects', '-q'], {}, input, 120_000)).code !== 0) refuse('operation-failed', 'Git could not finish unpack-objects. Your writing is safe on this Mac.')
      }
      const own = new Set<string>()
      for (const dir of await readdir(folder)) if (/^[0-9a-f]{2}$/.test(dir)) for (const name of await readdir(join(folder, dir))) own.add(dir + name)
      if (!own.size) return
      const listed = (await staged.text(['rev-list', '--objects', '--no-object-names', tree, '--not', head])).split('\n')
      for (const oid of listed) if (own.has(oid)) {
        const dir = join(shared, oid.slice(0, 2)), target = join(dir, oid.slice(2)), temp = join(dir, `tmp_obj_writeflex_${randomUUID()}`)
        await mkdir(dir, { recursive: true })
        await copyFile(join(folder, oid.slice(0, 2), oid.slice(2)), temp, constants.COPYFILE_EXCL)
        await chmod(temp, 0o444)
        // As Git finalises an object: a link that never replaces one already there, else a rename.
        try { await link(temp, target) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { await rename(temp, target); continue } }
        await unlink(temp)
      }
    },
  }
}
