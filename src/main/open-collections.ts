/**
 * The Collections this app has open, on THIS computer. Nothing more.
 *
 * WriteFlex has no Collection lock. Each Mac opens, edits and saves its own replica of a synced
 * Collection whether or not another Mac (or another copy of the app) has it open, and whether or not
 * sync has caught up. Nothing in the Collection, and nothing synced, ever stops, pauses or delays this
 * app's writes, and nothing asks the user to close the Collection elsewhere. Concurrent edits are
 * caught where they land: the save fingerprint and outside-change checks, durable versions, and
 * reconciliation of what sync brings in. The contract, and why the earlier owner lock was removed, is
 * docs/plans/2026-11-03-sync-replicas-and-duplicate-reconciliation.md.
 *
 * Opening a Collection here does three local things:
 * - `recover`: settles version-history moves an earlier session left half done (version-moves.ts), and
 *   retries Folio declarations that could not be written before (folio-declaration.ts). A window asks for
 *   these itself, in the Collection's write turn, once its document's text is shown (windows.ts). When the
 *   moves' journal has yet to be read from disk, settling them follows and nothing waits for it;
 * - makes the Collection's REPLY KEY in this app's own application-data folder, with a record of this
 *   process beside it (reply-key.ts). The command line on this computer uses that to pass a write to
 *   this app as a request, and to verify the reply. Closing the Collection removes both. All of it is done
 *   within the call: once a document can be edited here the command line finds the app, and an opening and
 *   a closing never overlap.
 *
 * Electron-free, so it can be tested without a window.
 */
import { retryFolioDeclarations } from './folio-declaration'
import { processStartedAt } from './local-process'
import { settleVersionMoves, versionMovesHere } from './version-moves'
import { createReplyKey, recordAppPresence, removeReplyKey } from './reply-key'

export type OpenCollectionsDiagnostic = (event: string, details: Record<string, unknown>) => unknown

export type OpenCollectionsOptions = {
  /** Where this app keeps its reply keys (reply-key.ts): a folder in its own application-data folder. */
  keyFolder?: string
  diagnostic?: OpenCollectionsDiagnostic
}

export class OpenCollections {
  /** Root -> windows relying on it. A reopen can overlap the previous window's delayed close. */
  readonly #open = new Map<string, number>()
  /** The opening each root's key was made for: an answer that comes after its close is for no one. */
  readonly #opening = new Map<string, symbol>()
  /** Opened since anything last had them open, and not yet settled: when that was. */
  readonly #unsettled = new Map<string, number>()
  readonly #settling = new Set<Promise<void>>()
  readonly #keyFolder: string | undefined
  readonly #diagnostic: OpenCollectionsDiagnostic

  constructor(options: OpenCollectionsOptions = {}) {
    this.#keyFolder = options.keyFolder
    this.#diagnostic = options.diagnostic ?? (() => {})
  }

  /** Note that a window here has `root` (canonical) open. Never waits for, or refuses because of, anyone else. */
  async open(root: string): Promise<void> {
    await this.register(root)
    await this.recover(root)
  }

  /** `root` is open here from this call, its reply key and this process's record beside it included. What is
   *  answered later is only that the record has the process's start time too, which has to be asked for. */
  register(root: string): Promise<void> {
    const others = this.#open.get(root) ?? 0
    this.#open.set(root, others + 1)
    if (others > 0) return Promise.resolve()
    this.#unsettled.set(root, Date.now())
    if (!this.#keyFolder) return Promise.resolve()
    const keyFolder = this.#keyFolder
    try { createReplyKey(keyFolder, root) } catch (error) { this.#failed('reply-key', root, error) }
    this.#present(keyFolder, root, null)
    const opening = Symbol(root)
    this.#opening.set(root, opening)
    return processStartedAt(process.pid).then((startedAt) => {
      if (startedAt !== null && this.#opening.get(root) === opening) this.#present(keyFolder, root, startedAt)
    })
  }

  #present(keyFolder: string, root: string, startedAt: number | null): void {
    try { recordAppPresence(keyFolder, root, startedAt) } catch (error) { this.#failed('app-presence', root, error) }
  }

  /** Finish what an earlier session left half done. Before any move of this session, or inside the
   *  Collection's write turn: a move under way must not be taken for one that never happened. */
  async recover(root: string): Promise<void> {
    const opened = this.#unsettled.get(root)
    if (opened !== undefined && this.#unsettled.delete(root)) this.#settleMoves(root, { begunBefore: opened })
    await retryFolioDeclarations(root)
  }

  /** One window fewer on `root`; the reply key goes with the last. Safe for a root that was never opened. */
  async close(root: string, options: { all?: boolean } = {}): Promise<void> {
    const count = this.#open.get(root)
    if (count === undefined) return
    if (count > 1 && !options.all) {
      this.#open.set(root, count - 1)
      return
    }
    this.#open.delete(root)
    this.#opening.delete(root)
    this.#unsettled.delete(root)
    if (this.#keyFolder) removeReplyKey(this.#keyFolder, root)
  }

  async closeAll(): Promise<void> {
    for (const root of [...this.#open.keys()]) await this.close(root, { all: true })
  }

  /** True while a window here has `root` open. Says nothing about any other process or computer. */
  isOpen(root: string): boolean {
    return this.#open.has(root)
  }

  /** Every settling that `recover` left to follow has run. For tests and shutdown. */
  async settled(): Promise<void> {
    while (this.#settling.size) await Promise.all([...this.#settling])
  }

  /** Now, or once their journal has been read. A move begun after the opening is this session's own. */
  #settleMoves(root: string, claimed: { begunBefore: number }): void {
    const settle = (): void => {
      try { settleVersionMoves(root, claimed) } catch (error) {
        this.#failed('version-history-settle', root, error)
        console.error('WriteFlex could not settle version-history moves; the next save or history read will retry.', { root, error })
      }
    }
    const reading = versionMovesHere(root)
    if (!reading) return settle()
    const work = reading.then(() => { if (this.#open.has(root)) settle() }).finally(() => this.#settling.delete(work))
    this.#settling.add(work)
  }

  #failed(step: string, root: string, error: unknown): void {
    this.#diagnostic(`open-collections.${step}-failed`, { root, message: error instanceof Error ? error.message : String(error) })
  }
}
