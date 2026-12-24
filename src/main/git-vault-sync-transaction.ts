import { join, extname } from 'node:path'
import { image, applyFiles, type FileChange } from './git-vault-sync-files'
import { safePath } from './git-vault-sync-git'
import { internalKind, recoverLedger, warn } from './git-vault-sync-internals'
import { incomingComputer } from './git-vault-sync-label'
import { archiveSource } from './git-vault-sync-private-history'
import type { GitSyncPair, GitSyncWarning, GitVaultSyncOptions } from './git-vault-sync-types'
/** Short index ownership and durable index-before-branch recovery; never reclaim an unknown lock. */
import { randomUUID, createHash } from 'node:crypto'
import { open, readFile, lstat, link, unlink, rename, rm, mkdir, chmod } from 'node:fs/promises'
import { constants, lstatSync, renameSync, type BigIntStats } from 'node:fs'
import { refuse } from './git-vault-sync-types'
import type { SyncGit } from './git-vault-sync-git'
type Repository = { root: string; index: string; branch: string; git: SyncGit; machineId: string }
/** `restored`: written just before a rollback puts the original index file's times on the lock. On APFS a time earlier
 *  than the file's creation also moves its birth time back, so from then on the lock is known by its bytes and that time. */
type Owner = { app: 'WriteFlex'; machineId: string; pid: number; nonce: string; ino: number; dev: number; birthtimeMs: number; restored?: { size: number; hash: string; mtimeMs: number } }
/** `data`, `oldIndex` and `nextIndex` are the inline base64 form written before December 2026; still read, never written. */
type Transaction = { prefix?:string; from?:string; at?:number; app: 'WriteFlex'; machineId: string; branch: string; before: string; after: string; oldIndex?: string; oldIndexFile?: string; oldIndexSize?: number; nextHash: string; nextIndex?: string; nextIndexFile?: string; nextIndexSize?: number
  files?: {path:string;beforeHash:string|null;afterHash:string|null;oid?:string;data?:string;blobFile?:string;size?:number;mode?:number;beforeSize?:number}[] }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const ownerPath = (c: Repository) => `${c.index}.writeflex-owner.json`
const transactionPath = (c: Repository) => `${c.index}.writeflex-transaction.json`
/** Private payloads of the transaction record (the indexes, `outsideGit` bytes and each ledger's earlier bytes): raw files
 *  named by their SHA-256, mode 0o600 in a 0o700 folder inside `.git/`, never in Git's object store and never inlined into the JSON record. */
const blobDir = (c: Repository) => `${c.index}.writeflex-transaction-blobs`
/** Size caps; a seam so tests can prove the record stays small however large its payloads are. */
export const transactionLimits = { json: 64 * 1024 * 1024, blob: 1024 * 1024 * 1024 }
const markPath = (c: Repository, path: string) => join(blobDir(c), `landed-${hash(Buffer.from(path))}`)
const present = (path: string) => lstat(path).then(() => true, () => false)
/** Seconds a microsecond before `ns`. Node sets file times through a double (a few hundred nanoseconds either side), and an
 *  index file a little older only checks more entries by content, never fewer. */
const justBefore = (ns: bigint) => Math.max(1, Number(ns / 1_000_000_000n) + Number(ns % 1_000_000_000n) / 1e9 - 1e-6) // second 0 turns Git's racy check off
/** Marks each ledger whose planned bytes reached the disk. Its rows cannot show that afterwards: a writer who reverses
 *  an incoming decision leaves the row exactly as it was before the sync. */
export const ledgerMarks = (c: Repository) => async (path: string, on: boolean): Promise<void> => {
  if (internalKind(path) !== 'ledger') return
  if (!on) return rm(markPath(c, path), { force: true })
  await mkdir(blobDir(c), { recursive: true, mode: 0o700 }) // an inline record has no payload folder yet
  const file = await open(markPath(c, path), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try { await file.sync() } finally { await file.close() }
}
async function json(path: string): Promise<unknown> {
  try { const st = await lstat(path); if (!st.isFile() || st.isSymbolicLink() || st.size > transactionLimits.json) return null; return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}
async function writeBlob(dir: string, bytes: Buffer, written: Set<string>): Promise<{ file: string; size: number }> {
  const file = hash(bytes)
  if (!written.has(file)) {
    const handle = await open(join(dir, file), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    written.add(file)
  }
  return { file, size: bytes.length }
}
/** Fail closed on a missing, linked, resized or altered payload. */
async function readBlob(c: Repository, file: unknown, size: unknown): Promise<Buffer> {
  const bad = (): never => refuse('repository-changed', 'An interrupted sync payload is missing or was changed. Its current work was kept; check it with Git.')
  if (typeof file !== 'string' || !/^[a-f0-9]{64}$/.test(file) || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > transactionLimits.blob) bad()
  const dir = await lstat(blobDir(c)).catch(() => null)
  if (!dir || !dir.isDirectory() || dir.isSymbolicLink()) bad()
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try { handle = await open(join(blobDir(c), file as string), constants.O_RDONLY | constants.O_NOFOLLOW) } catch { bad() }
  try {
    const st = await handle!.stat()
    if (!st.isFile() || st.size !== size) bad()
    const bytes = await handle!.readFile()
    if (bytes.length !== size || hash(bytes) !== file) bad()
    return bytes
  } finally { await handle!.close() }
}
async function durable(path: string, data: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    const file = await open(temp, 'wx', 0o600)
    try { await file.writeFile(JSON.stringify(data)); await file.sync() } finally { await file.close() }
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => undefined) }
}
/** The recorded lock: same device and inode, and either its birth time or (after a rollback set its times) its exact bytes
 *  and restored time. A foreign lock on a reused inode is new, so it has neither. */
async function owned(path: string, owner: Owner): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    // Reject links and special files even where O_NOFOLLOW is unavailable.
    const entry = await lstat(path)
    if (!entry.isFile() || entry.ino !== owner.ino || entry.dev !== owner.dev) return false
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const lock = await handle.stat()
    if (!lock.isFile() || lock.ino !== owner.ino || lock.dev !== owner.dev) return false
    if (lock.birthtimeMs === owner.birthtimeMs) return true
    const r = owner.restored
    if (!r || !Number.isSafeInteger(r.size) || typeof r.hash !== 'string' || typeof r.mtimeMs !== 'number' || lock.size !== r.size || Math.abs(lock.mtimeMs - r.mtimeMs) > 1) return false
    return hash(await handle.readFile()) === r.hash
  } catch { return false } finally { await handle?.close() }
}
function busy(): never {
  refuse('index-busy', 'Another Git operation is using this repository. Try again after it finishes.')
}
/** The first check avoids disturbing a known foreign lock. Only the second authorises deletion:
 *  the public name may have changed right up to the rename. Apply the same rule to the owner
 *  record, since another WriteFlex process can acquire the lock as soon as we move it. */
async function removeOwned(path: string, matches: (candidate: string) => Promise<boolean>) {
  if (!await matches(path)) return false
  const saved = `${path}.${randomUUID()}.tmp`
  try { await rename(path, saved) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') busy(); throw error }
  if (!await matches(saved)) {
    // A copy could strand Git's open handle on the wrong file. Restore the inode itself.
    try { await link(saved, path) }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'EEXIST') {
        // Without hard links Node has no exclusive rename. Check and restore in the
        // same tick, leaving the displaced file alone if the name is already taken.
        try { if (!lstatSync(path, { throwIfNoEntry: false })) renameSync(saved, path) }
        catch { /* preserve the private name if restoration fails */ }
      }
      busy()
    }
    await unlink(saved)
    busy()
  }
  await unlink(saved)
  return true
}
async function release(c: Repository, owner: Owner) {
  const lock = `${c.index}.lock`
  // A transient read failure must not orphan a lock by dropping its recovery record.
  if (!await removeOwned(lock, path => owned(path, owner)) && await present(lock)) return
  await removeOwned(ownerPath(c), async path => (await json(path) as Owner | null)?.nonce === owner.nonce)
}
async function reclaim(c: Repository) {
  const owner = await json(ownerPath(c)) as Owner | null
  if (!owner || owner.app !== 'WriteFlex' || owner.machineId !== c.machineId || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !/^[a-f0-9-]{36}$/.test(owner.nonce)) return
  try { process.kill(owner.pid, 0); return } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return }
  await release(c, owner)
}
export async function acquireIndex(c: Repository, timing: { now: () => number; sleep: (ms: number) => Promise<void>; wait: number; poll: number }) {
  await reclaim(c)
  const path = `${c.index}.lock`, deadline = timing.now() + timing.wait
  while (true) {
    let handle: Awaited<ReturnType<typeof open>>
    try { handle = await open(path, 'wx', 0o600) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (timing.now() >= deadline) busy()
      await timing.sleep(Math.min(timing.poll, deadline - timing.now())); continue
    }
    let identity = await handle.stat()
    // Empty FAT locks can share a rounded inode number and birth time. Allocate
    // a cluster before recording ownership. A positional write leaves offset 0.
    if (!Number.isSafeInteger(identity.ino)) {
      try {
        await handle.write(Buffer.of(0), 0, 1, 0)
        identity = await handle.stat()
      } catch (error) {
        // No owner record exists yet, so nothing could reclaim this lock later (a full FAT
        // volume fails here with ENOSPC). Remove it now if it is still the file we created.
        await handle.close()
        const created: Owner = { app: 'WriteFlex', machineId: c.machineId, pid: process.pid, nonce: randomUUID(), ino: identity.ino, dev: identity.dev, birthtimeMs: identity.birthtimeMs }
        await removeOwned(path, candidate => owned(candidate, created)).catch(() => false)
        throw error
      }
    }
    const nonce = randomUUID()
    const owner: Owner = { app: 'WriteFlex', machineId: c.machineId, pid: process.pid, nonce, ino: identity.ino, dev: identity.dev, birthtimeMs: identity.birthtimeMs }
    let closed = false, handleOpen = true
    const closeHandle = async () => { if (handleOpen) { handleOpen = false; await handle.close() } }
    try { await durable(ownerPath(c), owner) }
    catch (error) {
      await handle.close()
      await removeOwned(path, candidate => owned(candidate, owner))
      throw error
    }
    return {
      /** `earlier`: the times of the index file these bytes were read from, put back on them (a rollback). Git checks an
       *  entry by content only while its mtime is not older than the index file's (racy rule); restored bytes in a newer
       *  file would stop checking an entry that was racy and hide a same-size in-place edit from every later diff. */
      async install(bytes: Buffer, earlier?: BigIntStats) {
        const live = await lstat(path)
        if (live.ino !== identity.ino || live.dev !== identity.dev) refuse('repository-changed', 'The index lock changed while sync was applying.')
        // The index already holds these bytes: leave it, and its time, which Git's racy check reads (close drops the lock).
        if (bytes.equals(await readFile(c.index))) { await closeHandle(); return }
        await handle.writeFile(bytes); await handle.truncate(bytes.length)
        if (earlier) {
          // Recorded first: a crash from here to the rename leaves a lock recovery still knows as its own (reclaim).
          const mtime = justBefore(earlier.mtimeNs)
          owner.restored = { size: bytes.length, hash: hash(bytes), mtimeMs: mtime * 1000 }
          await durable(ownerPath(c), owner)
          await handle.utimes(justBefore(earlier.atimeNs), mtime)
        }
        await handle.sync()
        // FAT/exFAT can change the inode on the first write. Only trust our open handle.
        const written = await handle.stat()
        if (written.ino !== owner.ino) {
          owner.ino = written.ino
          owner.birthtimeMs = written.birthtimeMs
          await durable(ownerPath(c), owner)
        }
        await closeHandle()
        // Keep Git excluded until close. Install only from a private name, even
        // without hard links: renaming index.lock directly could install a replacement.
        const prepared = `${path}.${randomUUID()}.tmp`
        let copy
        try { await link(path, prepared) }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'EEXIST' || !await owned(path, owner)) busy()
          copy = await open(prepared, 'wx', 0o600)
        }
        try {
          if (copy) {
            try {
              await copy.writeFile(bytes)
              if (earlier) await copy.utimes(justBefore(earlier.atimeNs), justBefore(earlier.mtimeNs))
              await copy.sync()
            } finally { await copy.close() }
          } else if (!await owned(prepared, owner)) busy()
          if (!await owned(path, owner)) busy()
          await rename(prepared, c.index)
        } catch (error) {
          await unlink(prepared).catch(() => undefined)
          throw error
        }
      },
      async close() {
        if (closed) return
        closed = true
        await closeHandle().catch(() => undefined)
        await release(c, owner)
      },
    }
  }
}
/** `outsideGit`: planned files whose new bytes never enter Git's object store (ticket 14: a stopped receive's merged
 *  ledgers may carry this Mac's flagged text). The record's private payload folder, beside the index, keeps them for recovery. */
export async function prepareTransaction(c: Repository, before: string, after: string, oldIndex: Buffer, next: Buffer, plan: FileChange[] = [], metadata: {prefix:string;from:string;at:number} = {prefix:'',from:'another computer',at:Date.now()}, outsideGit: ReadonlySet<string> = new Set()) {
  // Called with the index lock held and no record on disk: any payload folder left by a crash is stale.
  const dir = blobDir(c), written = new Set<string>()
  await rm(dir, { recursive: true, force: true }); await mkdir(dir, { mode: 0o700 }); await chmod(dir, 0o700)
  const files = []
  for (const f of plan) {
    let payload = {}
    if (f.after && outsideGit.has(f.path)) { const blob = await writeBlob(dir, f.after.bytes, written); payload = { blobFile: blob.file, size: blob.size, mode: f.after.mode } }
    else if (f.after) payload = { oid: (await c.git.ok(['hash-object', '-w', '--stdin'], {}, f.after.bytes)).toString().trim(), mode: f.after.mode }
    // The base recovery merges from, should the writer save the ledger again after a crash.
    const base = f.before && internalKind(f.path) === 'ledger' ? { beforeSize: (await writeBlob(dir, f.before.bytes, written)).size } : {}
    files.push({ path: f.path, beforeHash: f.before ? hash(f.before.bytes) : null, afterHash: f.after ? hash(f.after.bytes) : null, ...payload, ...base })
  }
  const old = await writeBlob(dir, oldIndex, written), prepared = await writeBlob(dir, next, written)
  await durable(transactionPath(c), { ...metadata, files, nextIndexFile: prepared.file, nextIndexSize: prepared.size, app: 'WriteFlex', machineId: c.machineId, branch: c.branch, before, after, oldIndexFile: old.file, oldIndexSize: old.size, nextHash: hash(next) } satisfies Transaction)
}
/** The record goes first, so a crash between the two leaves only an unreferenced payload folder (purged by the next recovery or prepare). */
export async function clearTransaction(c: Repository) {
  await unlink(transactionPath(c)).catch(error => { if (error.code !== 'ENOENT') throw error })
  await rm(blobDir(c), { recursive: true, force: true })
}
/** The ledger an interrupted plan replaced, or null when it had none or (in an inline record) it can no longer be read. */
async function ledgerBase(c: Repository, transaction: Transaction, f: NonNullable<Transaction['files']>[number]): Promise<Buffer | null> {
  if (f.beforeHash === null) return null
  if (f.beforeSize !== undefined) return readBlob(c, f.beforeHash, f.beforeSize)
  const base = await c.git.run(['cat-file', 'blob', `${transaction.before}:${f.path}`])
  return base.code === 0 && hash(base.out) === f.beforeHash ? base.out : null
}
export async function recoverTransaction(c: Repository, timing: Parameters<typeof acquireIndex>[1], options: Pick<GitVaultSyncOptions,'ownWrite'|'withFileLock'> = {}, keepPairs: (pairs:GitSyncPair[])=>Promise<void> = async()=>{}, warnings: GitSyncWarning[] = []) {
  await reclaim(c)
  const transaction = await json(transactionPath(c)) as Transaction | null
  if (!transaction) {
    if (await lstat(transactionPath(c)).then(() => true, () => false)) refuse('repository-changed', 'The interrupted sync record could not be read. Its current work was kept; check it with Git.')
    // A crash inside prepare or clear leaves payloads with no record. They go under the index lock, so a prepare that has
    // not written its record yet keeps its own; a busy index leaves them for the next call.
    if (await present(blobDir(c))) {
      const held = await acquireIndex(c, { ...timing, wait: 0 }).catch(() => null)
      if (held) try { if (!await present(transactionPath(c))) await rm(blobDir(c), { recursive: true, force: true }) } finally { await held.close() }
    }
    return
  }
  if (transaction.machineId !== c.machineId) { const held=await acquireIndex(c,timing);try{refuse('repository-changed','An unfinished sync from another installation needs checking.')}finally{await held.close()} }
  if (transaction.app !== 'WriteFlex' || transaction.machineId !== c.machineId || transaction.branch !== c.branch || !/^[a-f0-9]{40,64}$/.test(transaction.before) || !/^[a-f0-9]{40,64}$/.test(transaction.after) || (typeof transaction.oldIndex !== 'string' && typeof transaction.oldIndexFile !== 'string')) refuse('repository-changed', 'An unfinished sync transaction needs checking before continuing.')
  const held = await acquireIndex(c, timing)
  try {
    const head = await c.git.text(['rev-parse', 'HEAD']), index = await readFile(c.index)
    const oldIndex = typeof transaction.oldIndex === 'string' ? Buffer.from(transaction.oldIndex, 'base64') : await readBlob(c, transaction.oldIndexFile, transaction.oldIndexSize)
    const next = hash(index) === transaction.nextHash, old = index.equals(oldIndex)
    if (transaction.files && (transaction.nextIndex || transaction.nextIndexFile) && (head===transaction.before || head===transaction.after) && (old||next)) {
      // Every payload is checked before any file is written.
      const prepared=typeof transaction.nextIndex==='string' ? Buffer.from(transaction.nextIndex,'base64') : await readBlob(c,transaction.nextIndexFile,transaction.nextIndexSize)
      if(hash(prepared)!==transaction.nextHash)refuse('repository-changed','An interrupted sync index does not match its plan.')
      const plan: FileChange[]=[], pairs:GitSyncPair[]=[], landed=ledgerMarks(c)
      for(const f of transaction.files) {
        if(!safePath(f.path))refuse('repository-changed','An interrupted sync path is invalid.')
        const current=await image(join(c.root,f.path)), digest=current?hash(current.bytes):null
        const ledger=internalKind(f.path)==='ledger' && f.path.startsWith(transaction.prefix??'')
        if(digest===f.afterHash) { await landed(f.path,true); continue }
        // The incoming ledger had reached the disk, so what stands there now is the writer's later work. An inline record
        // has no marks: there an installed index says the file writes had finished.
        if(ledger && (await present(markPath(c,f.path)) || (transaction.oldIndex!==undefined && next && !old))) continue
        const after=f.oid ? {bytes:await c.git.ok(['cat-file','blob',f.oid]),mode:f.mode??0o644} : f.blobFile!==undefined ? {bytes:await readBlob(c,f.blobFile,f.size),mode:f.mode??0o644}
          : typeof f.data==='string' ? {bytes:Buffer.from(f.data,'base64'),mode:f.mode??0o644} : null
        if((after?hash(after.bytes):null)!==f.afterHash)refuse('repository-changed','An interrupted sync object does not match its plan.')
        if(ledger && after && digest!==f.beforeHash) {
          // Saved after the crash, before the incoming rows arrived: both are merged on disk. Disk only: the index keeps its
          // prepared entry, so nothing new enters Git's object store here, and the next send commits (and scans) the result.
          const name=f.path.slice((transaction.prefix??'').length), merged=recoverLedger(f.path,await ledgerBase(c,transaction,f),current?.bytes??null,after.bytes)
          if(merged==='fork') {
            // The live ledger stays and the incoming one is kept beside it, as a fork keeps the other Mac's rows.
            const kept:FileChange[]=[]
            await archiveSource(c,f.path,after.bytes,transaction.from??'another computer',kept)
            plan.push(...kept.map(k=>({...k,after:{...k.after!,mode:0o600}})))
            warn(warnings,{code:'history-kept',path:name,...(kept[0]?{copy:kept[0].path.slice((transaction.prefix??'').length)}:{}),message:`Version history from ${transaction.from??'another computer'} is kept but not shown in the list on this Mac.`})
            continue
          }
          if(merged.damaged && current) {
            let copy='',existing:Awaited<ReturnType<typeof image>>=null,n=1
            do {copy=`${f.path}.git-incoming-${digest}${n===1?'':`-${n}`}`;n++;existing=await image(join(c.root,copy))} while(existing && !existing.bytes.equals(current.bytes))
            // Planned first: the damaged original is safe before its ledger is replaced.
            if(!existing)plan.push({path:copy,before:null,after:{bytes:current.bytes,mode:0o600}})
            warn(warnings,{code:'internal-ledger-recovery',path:name,copy:copy.slice((transaction.prefix??'').length),message:'Malformed ledger bytes were preserved separately. The shared ledger contains only complete valid JSON lines.'})
          }
          if(!current||!merged.bytes.equals(current.bytes))plan.push({path:f.path,before:current,after:{bytes:merged.bytes,mode:current?.mode??after.mode}})
          continue
        }
        if(digest!==f.beforeHash) {
          // A save after the crash wins, and the interrupted incoming bytes remain a document.
          if(after && !internalKind(f.path) && f.path.startsWith(transaction.prefix??'')) {
            const from=transaction.from??await incomingComputer(c.git,transaction.before,transaction.after)??'another computer'
            const at=transaction.at??Date.now(),ext=extname(f.path),stem=f.path.slice(0,ext?-ext.length:undefined)
            let copy='',existing:Awaited<ReturnType<typeof image>>=null,n=1
            do {copy=`${stem} (from ${from} ${new Date(at).toISOString().slice(0,10)}${n===1?'':` ${n}`})${ext||'.md'}`;n++;existing=await image(join(c.root,copy))} while(existing && !existing.bytes.equals(after.bytes))
            if(!existing)plan.push({path:copy,before:null,after})
            pairs.push({id:hash(Buffer.from(transaction.after+'|'+f.path+'|'+copy)),local:f.path.slice((transaction.prefix??'').length),other:copy.slice((transaction.prefix??'').length),from,at})
          }
          continue
        }
        plan.push({path:f.path,before:current,after})
      }
      const applied=await applyFiles(c.root,plan,undefined,'',undefined,options.ownWrite,options.withFileLock,landed)
      // A ledger appended to while recovery applied it would lose the incoming rows once the index moves: undo, keep the record, retry.
      if(applied.deferred.some(path=>internalKind(path)==='ledger')) { await applied.rollback(); refuse('local-changes','Version history was saved while sync was recovering. Its latest rows were kept; try again.') }
      await keepPairs(pairs)
      await held.install(prepared)
      if(head===transaction.before && transaction.after!==transaction.before)await c.git.ok(['update-ref',`refs/heads/${c.branch}`,transaction.after,transaction.before])
      await clearTransaction(c);return
    }
    if (next && head === transaction.before) await c.git.ok(['update-ref', `refs/heads/${c.branch}`, transaction.after, transaction.before])
    else if (!(next && head === transaction.after) && !(old && head === transaction.before)) refuse('repository-changed', 'The repository changed after an interrupted sync. Its current work was kept; check it with Git.')
    await clearTransaction(c)
  } finally { await held.close() }
}
