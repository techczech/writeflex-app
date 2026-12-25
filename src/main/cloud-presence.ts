/**
 * Which documents of a Collection are only in the cloud, as the last answer about each one's metadata said.
 * `Workspace` notes every document it lists, so a listing costs no second pass and never reads a file.
 * A question that failed is no answer: nobody calls this then, and what was known stands.
 */

/**
 * A file whose content is not on this computer has a size and no blocks.
 * (docs/design/2026-12-23-onedrive-awareness/findings-onedrive-detection.md). Outside a cloud folder,
 * compressed system files look the same, so ask only about files inside one.
 */
export const isOnlineOnly = (info: { size: number; blocks: number }): boolean => info.size > 0 && info.blocks === 0

export class CloudPresence {
  /** Path to size. */
  readonly #away = new Map<string, number>()
  /** Told when a document is found to have left or to have arrived, whoever looked. */
  onNews: ((path: string, away: boolean) => void) | undefined

  note(path: string, info: { size: number; blocks: number }): void {
    if (isOnlineOnly(info)) this.#leave(path, info.size)
    else if (this.#away.delete(path)) this.onNews?.(path, false)
  }
  /** Known without its size: in an online-only folder, whose documents cannot be looked at without fetching the folder's list. */
  noteAway(path: string): void { if (!this.#away.has(path)) this.#leave(path, 0) }
  /** Not news: it is no longer listed, or it has just been read. */
  forget(path: string): boolean { return this.#away.delete(path) }
  isAway(path: string): boolean { return this.#away.has(path) }
  paths(): string[] { return [...this.#away.keys()] }
  get count(): number { return this.#away.size }
  bytes(): number { return [...this.#away.values()].reduce((sum, size) => sum + size, 0) }

  #leave(path: string, size: number): void {
    const news = !this.#away.has(path)
    this.#away.set(path, size)
    if (news) this.onNews?.(path, true)
  }
}
