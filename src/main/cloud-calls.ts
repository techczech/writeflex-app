/**
 * The limit on what WriteFlex asks the disk about a cloud folder by itself (cloud-files.ts).
 *
 * A question about a file's metadata is usually answered at once, but nothing promises it: while OneDrive or
 * the disk is held up it can wait for ever, it holds one of the app's file threads meanwhile, and it cannot be
 * taken back. So a question that finds no place is not asked, and nothing waits in a queue: the next look asks
 * again. Each open folder has places of its own, so that one unanswered question about the whole folder holds
 * up neither the rows on screen nor the document being opened.
 */
import { pureRead } from './under-way'

export type CloudLane = keyof typeof PLACES
const PLACES = { document: 2, rows: 1, folder: 1 }
/** In the whole app, whatever became of the folders that asked. The last ones are for documents. */
export const MOST_CLOUD_CALLS = 6
const KEPT_FOR_DOCUMENTS = 2

let inAll = 0
/** @internal Tests. */
export const cloudCallsUnanswered = (): number => inAll

export class CloudCalls {
  readonly #asked = { document: 0, rows: 0, folder: 0 }
  #closed = false

  /** The answer; or null when the question found no place, failed, or was answered after the folder was closed. */
  async ask<T>(lane: CloudLane, question: () => Promise<T>): Promise<T | null> {
    const most = lane === 'document' ? MOST_CLOUD_CALLS : MOST_CLOUD_CALLS - KEPT_FOR_DOCUMENTS
    if (this.#closed || inAll >= most || this.#asked[lane] >= PLACES[lane]) return null
    inAll += 1
    this.#asked[lane] += 1
    try {
      const answer = await pureRead(question) // null once the folder is closed, and then nothing is saved from it
      return this.#closed ? null : answer
    } catch { return null } finally {
      inAll -= 1
      this.#asked[lane] -= 1
    }
  }

  close(): void { this.#closed = true }
}
