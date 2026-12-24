/**
 * When the search index may read a document (search-index.ts), over every index in the process.
 *
 * Asynchronous file work in the whole process shares Node's file threads (four, unless the app asks for
 * more), and a read of an online-only file (OneDrive) holds its thread until the download arrives, which
 * may be never. Nothing gives such a thread back: closing the window or forgetting the document only
 * makes its answer unwanted. So a slot here is a thread, held until the read really ends, and:
 *
 * - at most MOST_HELD reads hold a thread at once, whatever they wait for: one of four always stays free
 *   for the document a person opens;
 * - online-only files may hold AWAY_READS of them, so files on this Mac always have at least one;
 * - a read that looked local and has not ended after STALLED_MS counts with the online-only ones from
 *   then on, and the next local file goes ahead.
 *
 * What the bound costs: with both online-only reads stuck AND a file that looked local stuck, the index
 * waits until one of the three ends. Letting a fourth start could take the last thread from the document.
 *
 * What waits here is not a document but an index, once for each kind of file it has to read: it chooses
 * the document when its turn comes. So however many documents and searches are held up behind a stuck
 * download, nothing piles up here to be worked through at once when that download ends.
 */
import { lstatSync } from 'node:fs'

const MOST_HELD = 3
const AWAY_READS = 2
const LOCAL_READS = 2
const STALLED_MS = 500

/** Starts one read, which never rejects; or undefined when there is nothing left to read. */
export type ReadTurn = () => Promise<void> | undefined

let away = 0
let local = 0
const waitingAway = new Set<ReadTurn>()
const waitingLocal = new Set<ReadTurn>()

function startNext(): void {
  while (away + local < MOST_HELD && local < LOCAL_READS && waitingLocal.size) take(waitingLocal, false)
  while (away + local < MOST_HELD && away < AWAY_READS && waitingAway.size) take(waitingAway, true)
}

function take(waiting: Set<ReadTurn>, isAway: boolean): void {
  const [turn] = waiting
  waiting.delete(turn)
  if (isAway) away += 1
  else local += 1
  const release = (): void => {
    if (isAway) away -= 1
    else local -= 1
  }
  const reading = turn()
  if (!reading) { release(); return }
  const stalled = isAway ? undefined : setTimeout(() => {
    release()
    isAway = true
    away += 1
    startNext()
  }, STALLED_MS)
  void reading.then(() => {
    clearTimeout(stalled)
    release()
    startNext()
  })
}

/** Call `turn` once, when a slot is free. `onlineOnly`: for a file whose bytes are known not to be on this
 *  Mac. A turn already waiting keeps its place. */
export function awaitReadSlot(onlineOnly: boolean, turn: ReadTurn): void {
  (onlineOnly ? waitingAway : waitingLocal).add(turn)
  startNext()
}

/** Wait no longer. A read already started keeps its slot until it ends. */
export function leaveReadQueue(turn: ReadTurn): void {
  waitingAway.delete(turn)
  waitingLocal.delete(turn)
}

/** Whether a file has a size but no bytes on this disk. From its metadata, so asking downloads nothing. */
export function isOnlineOnly(absolute: string): boolean {
  try {
    const info = lstatSync(absolute)
    return info.size > 0 && info.blocks === 0
  } catch { return false }
}
