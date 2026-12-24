/**
 * Bring a file's bytes to this Mac before a check that must read it synchronously.
 *
 * In OneDrive a file can be online-only: `lstat` is instant and the first read waits until OneDrive has
 * delivered it. Some checks are synchronous on purpose (they run in the tick of a rename, or inside a pinned
 * block), so a caller that may wait reads the file here first, asynchronously; the synchronous read that
 * follows then finds it on this disk. Nothing is kept but the identity of the file that was read, so the
 * check itself still judges the bytes standing at the name in its own tick.
 */
import { constants, lstatSync, type BigIntStats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'

const REMEMBERED = 5_000
const CHUNK = 256 * 1024
const here = new Map<string, string>()
const coming = new Map<string, Promise<void>>()

/** Reads of history and of files checked before a move that may be under way at once, in the whole app. */
const READS_IN_ALL = 12
type Lane = { places: number; active: number; waiting: Array<() => void> }
const lanes = new Map<string, Lane>()
let reading = 0

/**
 * Run `work`, one read, in `lane` with at most `places` others. A read OneDrive never answers keeps one of
 * Node's file threads (sixteen, bootstrap.ts). So each Collection has lanes of its own, and one that stalls
 * holds up no other; and all of them together leave threads free, so a document can always be opened.
 */
export function inLane<T>(lane: string, places: number, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const queue: Lane = lanes.get(lane) ?? { places, active: 0, waiting: [] }
    lanes.set(lane, queue)
    queue.waiting.push(() => { void work().then(resolve, reject).finally(() => { queue.active -= 1; reading -= 1; startReads() }) })
    startReads()
  })
}

function startReads(): void {
  for (const [name, lane] of lanes) {
    while (reading < READS_IN_ALL && lane.active < lane.places && lane.waiting.length) {
      lane.active += 1
      reading += 1
      lane.waiting.shift()!()
    }
    if (!lane.active && !lane.waiting.length) lanes.delete(name)
  }
}

/** Errors of opening that this disk itself answers with, at once: opening synchronously gives the same answer. */
const ANSWERED_HERE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'EISDIR'])
/** Files whose last read ended in any other failure, with the `standing` they were asked for in. */
const undelivered = new Map<string, string>()

/** Which file stands at `path`; undefined when it is gone, empty or not a file, so that there is nothing to fetch. */
function standing(path: string): string | undefined {
  try { const info = lstatSync(path, { bigint: true }); return info.isFile() && info.size !== 0n ? `${info.dev}:${info.ino}` : undefined } catch { return undefined }
}

/** The file was asked for and did not come, so reading it synchronously would hold the app while OneDrive is
 *  asked again. Whoever needs it says that it is not here yet; the next `bringBytesHere` asks again. Only that
 *  file counts: not one that took its place, nor one since emptied or removed. */
export function wasNotDelivered(path: string): boolean {
  const asked = undelivered.get(path)
  return asked !== undefined && asked === standing(path)
}

/** Open the file at `path` and `read` all of it, and remember whether it was delivered: once it is open, any failure
 *  means it was not. A file replaced meanwhile is read again, as the one now there. Never rejects. */
export async function deliver(path: string, read: (handle: FileHandle) => Promise<void>): Promise<void> {
  const asked = standing(path)
  let handle: FileHandle | undefined
  let came = true
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    await read(handle)
  } catch (error) {
    came = !handle && ANSWERED_HERE.has((error as NodeJS.ErrnoException).code ?? '')
  } finally { await handle?.close().catch(() => {}) }
  if (standing(path) !== asked) return deliver(path, read)
  if (came || !asked) undelivered.delete(path)
  else undelivered.set(path, asked)
}

export const fileStamp = (info: BigIntStats): string => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`

/** Whether the file now at `path` can be read without waiting: it was read whole in this form, or there is
 *  nothing to read. A file with a size and no blocks on this disk has been set back to online-only since. */
export function bytesAreHere(path: string): boolean {
  let info: BigIntStats | undefined
  try { info = lstatSync(path, { bigint: true, throwIfNoEntry: false }) } catch { return true }
  if (!info?.isFile() || info.size === 0n) return true
  return info.blocks !== 0n && here.get(path) === fileStamp(info)
}

/** Read each of `paths` that is not here, one at a time in `lane`. Undefined when there is nothing to wait for.
 *  Never rejects: what did not come is told by `wasNotDelivered`, or by the check that needs it. */
export function bringBytesHere(lane: string, paths: readonly string[]): Promise<void> | undefined {
  const missing = paths.filter((path) => !bytesAreHere(path))
  return missing.length ? Promise.all(missing.map((path) => bring(lane, path))).then(() => undefined) : undefined
}

function bring(lane: string, path: string): Promise<void> {
  let work = coming.get(path)
  if (!work) {
    work = inLane(lane, 1, () => deliver(path, (handle) => readThrough(path, handle))).finally(() => coming.delete(path))
    coming.set(path, work)
  }
  return work
}

async function readThrough(path: string, handle: FileHandle): Promise<void> {
  if (!(await handle.stat()).isFile()) return
  const chunk = Buffer.allocUnsafe(CHUNK)
  for (let at = 0; ;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, at)
    if (bytesRead === 0) break
    at += bytesRead
  }
  if (here.size >= REMEMBERED) here.clear()
  // Stamped after the read: being delivered changes the file's status-change time.
  here.set(path, fileStamp(await handle.stat({ bigint: true })))
}
