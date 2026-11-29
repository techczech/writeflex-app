import type { WriteFlexApi } from '../../../preload'
import { countedCollectionIndexNotePath } from '../../../shared/collection-index-note'
import type { DocumentOwner } from './document-owner'

/** Hold the Index Note through main's write and reconcile its receipt against the flushed generation. */
export async function setCountedCollectionFlushed(
  owner: Pick<DocumentOwner, 'withFlushed' | 'replaceFromMain'>,
  setCounted: WriteFlexApi['diary']['setCounted'],
  root: string,
  dir: string,
  counted: boolean,
  isCurrentWorkspace: () => boolean,
) {
  const path = countedCollectionIndexNotePath(root, dir)
  const flushed = await owner.withFlushed([path], async (snapshots) => {
    const snapshot = snapshots.get(path)!
    if (!isCurrentWorkspace()) return null
    const saved = await setCounted(dir, counted, root)
    const outcome = saved && snapshot.text !== null && isCurrentWorkspace()
      ? owner.replaceFromMain(path, saved, { since: snapshot.gen, mode: 'replace' })
      : null
    return { path, outcome }
  })
  if (flushed.status !== 'acted') throw new Error('Could not save the Index Note before changing the Counted Collection mark.')
  return flushed.result
}
