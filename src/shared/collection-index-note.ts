/** The canonical Index Note for a non-root folder listed by the workspace (a relative POSIX path). */
export function collectionIndexNotePath(folder: string): string {
  const name = folder.slice(folder.lastIndexOf('/') + 1)
  return `${folder}/_${name}_INDEX.md`
}

/** The canonical Index Note of any Collection, including the Workspace root. */
export function countedCollectionIndexNotePath(root: string, dir: string): string {
  if (dir !== '') return collectionIndexNotePath(dir)
  const name = root.split('/').filter(Boolean).at(-1) ?? ''
  return `_${name}_INDEX.md`
}
