/**
 * Per-file cursor + scroll memory, keyed by workspace root AND path so two Workspaces that happen
 * to share a relative path (e.g. two folders each with a `notes.md`) never collide in the one
 * shared `localStorage`.
 */
export type CursorPos = { head: number; scrollTop: number }

function storageKey(root: string, path: string): string {
  return `writeflex:cursor:${root}:${path}`
}

export function saveCursor(
  root: string,
  path: string,
  pos: CursorPos,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const store = storage ?? localStorage
    store.setItem(storageKey(root, path), JSON.stringify(pos))
  } catch {
    // Cursor persistence is best effort if storage is blocked or full.
  }
}

export function loadCursor(
  root: string,
  path: string,
  storage?: Pick<Storage, 'getItem'>,
): CursorPos | null {
  try {
    const raw = (storage ?? localStorage).getItem(storageKey(root, path))
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' && parsed !== null &&
      typeof (parsed as CursorPos).head === 'number' &&
      typeof (parsed as CursorPos).scrollTop === 'number'
    ) {
      return { head: (parsed as CursorPos).head, scrollTop: (parsed as CursorPos).scrollTop }
    }
    return null
  } catch {
    return null
  }
}
