/** The renderer's one copy of what main knows about this vault's documents in OneDrive's cloud. */
import { useSyncExternalStore } from 'react'
import type { CloudFilesView } from '../../../shared/cloud-files'

export type CloudFilesState = Omit<CloudFilesView, 'away'> & { away: ReadonlySet<string> }

let state: CloudFilesState | null = null
/** The document the page is waiting for, while its text is on the way. */
let waitingFor: string | null = null
const listeners = new Set<() => void>()
let stop: (() => void) | null = null
const tell = (): void => { for (const listener of listeners) listener() }

const arrivals = new Set<(paths: string[]) => void>()

export function setCloudFiles(view: CloudFilesView | null): void {
  const before = state
  const next = view && { ...view, away: new Set(view.away) }
  state = next
  tell()
  const arrived = before && next && before.root === next.root ? [...before.away].filter((path) => !next.away.has(path)) : []
  if (arrived.length > 0) for (const listener of arrivals) listener(arrived)
}
/** Told which documents have just arrived (or gone): what was left out without their text can be asked for. */
export function onCloudArrivals(listener: (paths: string[]) => void): () => void {
  arrivals.add(listener)
  return () => { arrivals.delete(listener) }
}
export function setCloudWaiting(path: string | null): void {
  if (waitingFor === path) return
  waitingFor = path
  tell()
}

/** Main pushes every change; the first subscriber also asks for what was pushed before it listened. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const bridge = window.writeflex?.cloudFiles
  if (!stop && bridge) {
    let pushed = false
    stop = bridge.onChanged((view) => { pushed = true; setCloudFiles(view) })
    void bridge.get().then((view) => { if (!pushed) setCloudFiles(view) }, () => {})
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) { stop?.(); stop = null }
  }
}

/** The file list has been drawn: its cloud icons follow. */
export function askForCloudFiles(): void {
  void window.writeflex?.cloudFiles?.get().then(setCloudFiles, () => {})
}

/** One fact about the cloud, so that a part of the window draws again only when that fact changes. */
export function useCloudFiles<T extends string | number | boolean | object | null>(pick: (state: CloudFilesState | null) => T): T {
  const read = (): T => pick(state)
  return useSyncExternalStore(subscribe, read, read)
}
export function useCloudWaiting(): string | null {
  const read = (): string | null => waitingFor
  return useSyncExternalStore(subscribe, read, read)
}
