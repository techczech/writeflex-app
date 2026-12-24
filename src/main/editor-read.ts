import { lstatSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { EditorReadResult } from '../shared/editor-read'
import { documentReader } from './document-read'
import type { FileReadResult, Workspace } from './workspace'

/** A document for the editor. Only its own bytes are waited for (document-read.ts); the rest is metadata,
 *  read at once here because the shared file threads may all be waiting for downloads. */
export async function readEditorFile(workspace: Pick<Workspace, 'root' | 'relative' | 'absolute'>, path: string): Promise<
  ({ kind: 'read' } & FileReadResult) | Exclude<EditorReadResult, { kind: 'read' | 'stale' }>
> {
  let absolute: string
  try { absolute = workspace.absolute(path) } catch { return { kind: 'unavailable' } }
  try {
    const { content, modifiedAt, size } = await documentReader.read(absolute)
    // A read can last as long as a download: a name that leads out of the Collection by now gives no text.
    try { workspace.absolute(path) } catch { return { kind: 'unavailable' } }
    const rel = workspace.relative(absolute)
    return {
      kind: 'read',
      file: { path: rel, name: basename(absolute), directory: dirname(rel) === '.' ? '' : dirname(rel), modifiedAt, size },
      content,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { kind: 'unavailable' }
  }
  // An absent file and an entry whose provider refuses to open it can both report ENOENT.
  // lstat sees an existing placeholder, including a dangling link.
  try {
    // The name is checked again: a folder on the way may have become a link during the read.
    lstatSync(workspace.absolute(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try { if (statSync(workspace.root).isDirectory()) return { kind: 'missing' } } catch { /* the Collection itself is gone */ }
    }
  }
  return { kind: 'unavailable' }
}
