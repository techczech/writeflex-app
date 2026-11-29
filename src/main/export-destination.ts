import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { assertCollectionWritable } from './collection-write-gate'
import {
  carryLeftover, documentSaveSeams, GuardedWriteRefused, placeGuardedFile, readGuardedFileBasis,
  type FolderIdentity, type GuardedFileBasis,
} from './guarded-document-write'
import { NameTaken } from './workspace'

type DestinationBasis = { kind: 'create' } | { kind: 'replace'; file: GuardedFileBasis; mode: number }

/** The path the native sheet confirmed, with a main-process-only basis. */
export type ExportDestination = { path: string; folder: FolderIdentity; basis: DestinationBasis }

export const CHOOSE_EXPORT_AGAIN = 'Choose a new export location.'
const DESTINATION_CHANGED = `The export destination changed or WriteFlex could not read it. Nothing was exported. ${CHOOSE_EXPORT_AGAIN}`

/** A failed write, said as the writer should read it: what happened, and the way forward. Never an
 *  errno, never an exception string (ADR-0029's error state). */
export function exportWriteFailure(error: unknown, target: string): Error {
  const code = (error as { code?: string } | null)?.code
  const folder = target.split('/').slice(0, -1).join('/') || target
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error('WriteFlex could not write to that folder — it is read-only. Choose somewhere else, or check the folder’s permissions.')
  }
  if (code === 'ENOENT') return new Error(`That folder is no longer there (${folder}). Choose somewhere else.`)
  if (code === 'ENOSPC') return new Error('The disk is full, so nothing was written. Free some space, or choose another disk.')
  if (code === 'EISDIR') return new Error('That name belongs to a folder. Choose a file name instead.')
  return new Error(`WriteFlex could not write the file (${(error as Error)?.message ?? 'unknown reason'}). Choose somewhere else, or try again.`)
}

/** Called as soon as the native sheet returns a path. The sheet confirms replacement itself. */
export async function captureExportDestination(path: string): Promise<ExportDestination> {
  let folder: FolderIdentity
  try {
    const real = realpathSync.native(dirname(path))
    const info = lstatSync(real)
    if (!info.isDirectory()) throw new Error('That export folder could not be read.')
    folder = { real, dev: info.dev, ino: info.ino }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw exportWriteFailure(error, path)
    throw new Error(DESTINATION_CHANGED)
  }
  const destination = join(folder.real, basename(path))
  // An absent leaf is the only state that conveys create authority. A link (even dangling), a
  // directory or a special file confers neither create nor replacement authority.
  let standing
  try {
    standing = lstatSync(destination, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, folder, basis: { kind: 'create' } }
    throw new Error(DESTINATION_CHANGED)
  }
  if (!standing.isFile()) throw new Error(`Choose an ordinary file for the export. ${CHOOSE_EXPORT_AGAIN}`)
  try {
    const file = await readGuardedFileBasis(destination, standing, path)
    return { path, folder, basis: { kind: 'replace', file, mode: Number(standing.mode) } }
  } catch {
    throw new Error(DESTINATION_CHANGED)
  }
}

export async function writeExportDestination({ path, folder, basis }: ExportDestination, content: string | Uint8Array): Promise<void> {
  const destination = join(folder.real, basename(path))
  const checkFolderAndGate = () => {
    let current: string
    try { current = realpathSync.native(dirname(path)) } catch { throw new GuardedWriteRefused('swapped', path) }
    if (current !== folder.real) throw new GuardedWriteRefused('swapped', path)
    assertCollectionWritable(destination)
  }
  try {
    checkFolderAndGate()
    const result = await placeGuardedFile(path, destination, folder.real, content, basis.kind,
      basis.kind === 'replace' ? basis.mode : undefined, {
        inFolder: folder,
        seams: documentSaveSeams,
        stagePrefix: '.writeflex-export',
        beforeCommit: checkFolderAndGate,
        ...(basis.kind === 'replace' ? { expect: basis.file } : {}),
      })
    // A committed hard link can leave a second name for the export if its cleanup fails.
    if (result.leftover) console.warn(result.leftover)
  } catch (error) {
    if (error instanceof GuardedWriteRefused) {
      if (error.code === 'exists') {
        const taken = new NameTaken(basename(path))
        // The IPC wrapper includes the error class in its text. Present the NameTaken sentence.
        throw carryLeftover(new Error(`${taken.message} ${CHOOSE_EXPORT_AGAIN}`), error)
      }
      throw carryLeftover(new Error(DESTINATION_CHANGED), error)
    }
    throw carryLeftover(exportWriteFailure(error, path), error)
  }
}
