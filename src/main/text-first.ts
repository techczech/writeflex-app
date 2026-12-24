/**
 * The document the person opened comes before everything else a window does with its Collection.
 *
 * Two holds, both bounded, so nothing waits for a document that is still being downloaded:
 * - `opened`: work a newly opened Collection starts by itself (history recovery, reconciling sync copies,
 *   sweeps, readers' notes, the assistant) waits until the window shows its document, or has none to show.
 * - `after`: history answers that read the Collection on the main thread wait for a document read under
 *   way, then run one at a time, so a click is answered between two of them and never after them all.
 *
 * Electron-free.
 */
export type TextFirstLimits = {
  /** From the page asking which Collection it has to its document being shown. */
  shownMs?: number
  /** From the Collection being bound: a page that never asks. */
  boundMs?: number
  /** A document read still going after this is a download: history is answered meanwhile. */
  readMs?: number
  /** After a document's text has been sent, for the window to draw it. */
  drawMs?: number
}

export class TextFirst {
  readonly opened: Promise<void>
  #open!: () => void
  #isOpen = false
  readonly #limits: Required<TextFirstLimits>
  readonly #timers = new Set<ReturnType<typeof setTimeout>>()
  readonly #reads = new Set<Promise<void>>()
  #tail: Promise<void> = Promise.resolve()
  /** History answers waiting, or run since the main thread last took other messages. */
  #turns = 0

  constructor(limits: TextFirstLimits = {}) {
    this.#limits = { shownMs: 2_000, boundMs: 10_000, readMs: 300, drawMs: 60, ...limits }
    this.opened = new Promise((resolve) => {
      this.#open = () => {
        this.#isOpen = true
        for (const timer of this.#timers) clearTimeout(timer)
        this.#timers.clear()
        resolve()
      }
    })
    this.#openIn(this.#limits.boundMs)
  }

  /** The page has asked for its Collection: its document follows shortly, if it has one. */
  asked(): void {
    if (!this.#isOpen) this.#openIn(this.#limits.shownMs)
  }

  /** The page shows its document's text, or has no document open; also when the window is gone. */
  shown(): void {
    this.#open()
  }

  /** Run a document read for the page; what `after` holds waits for it. */
  reading<T>(read: Promise<T>): Promise<T> {
    const drawn = read.then(() => {}, () => {}).then(() => pause(this.#limits.drawMs))
    const held: Promise<void> = Promise.race([drawn, pause(this.#limits.readMs)]).then(() => { this.#reads.delete(held) })
    this.#reads.add(held)
    return read
  }

  /** Run `work` once no document is waiting for the main thread. One at a time, in order asked; at once
   *  when nothing is waiting and none has just run. */
  after<T>(work: () => T | Promise<T>): Promise<T> {
    if (this.#isOpen && this.#reads.size === 0 && this.#turns === 0) {
      this.#takeTurn(pause(0))
      return new Promise((resolve) => { resolve(work()) })
    }
    const turn = this.#tail.then(async () => {
      await this.opened
      // Let the messages that arrived meanwhile in: one of them may be a click.
      do { await pause(0); await Promise.all(this.#reads) } while (this.#reads.size > 0)
    })
    const result = turn.then(work)
    // The next one waits for this one's start only: work may itself wait for a download.
    this.#tail = turn
    this.#takeTurn(turn.then(() => pause(0)))
    return result
  }

  #takeTurn(over: Promise<void>): void {
    this.#turns += 1
    void over.then(() => { this.#turns -= 1 })
  }

  #openIn(ms: number): void {
    const timer = setTimeout(() => this.shown(), ms)
    ;(timer as { unref?: () => void }).unref?.()
    this.#timers.add(timer)
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}
