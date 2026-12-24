/** A synthetic Collection as OneDrive leaves it on a Mac that has just been set up: a few documents, a Folio, a
 *  version journal, and one replica record and object for each version another computer kept. */
import { createHash } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
export const DOCUMENTS = 40
export const documentPath = (n: number): string => `area-${n % 4}/doc-${n % DOCUMENTS}.md`
export const documentText = (n: number): string => `# Document ${n % DOCUMENTS}\n\nText.\n`
export const recordId = (i: number): string => `rv_${(1_700_000_000_000 + i * 1000).toString(36)}_${sha(`record ${i}`).slice(0, 12)}`
/** The versions of `documentPath(n)`, newest first. */
export const versionsOf = (n: number, records: number): string[] =>
  Array.from({ length: records }, (_, i) => i).filter((i) => i % DOCUMENTS === n % DOCUMENTS).reverse().map(recordId)

/** The record and object of version `recordId(i)` of the document at `path`, as another computer's sync delivers them. */
export function recordVersion(root: string, path: string, i: number, text = `Version ${i}.\n`): string {
  const store = join(root, '.writeflex', 'replica-versions')
  for (const folder of ['records', 'objects']) mkdirSync(join(store, folder), { recursive: true })
  const id = recordId(i)
  writeFileSync(join(store, 'objects', sha(text)), text)
  writeFileSync(join(store, 'records', `${id}.json`), `${JSON.stringify({
    kind: 'writeflex-replica-version', format: 1, id, path, sha256: sha(text), bytes: Buffer.byteLength(text),
    ts: 1_700_000_000_000 + i * 1000, device: 'Other-Mac', cause: 'save', parents: [],
  })}\n`)
  return id
}

export function onlineOnlyCollection(top: string, records: number): string {
  const root = join(top, 'Library', 'CloudStorage', 'OneDrive-Test', 'collection')
  for (const folder of ['records', 'objects']) mkdirSync(join(root, '.writeflex/replica-versions', folder), { recursive: true })
  for (let n = 0; n < DOCUMENTS; n += 1) {
    mkdirSync(join(root, `area-${n % 4}`), { recursive: true })
    writeFileSync(join(root, documentPath(n)), documentText(n))
  }
  for (let area = 0; area < 4; area += 1) writeFileSync(join(root, `area-${area}/_area-${area}_INDEX.md`), `# Area ${area}\n`)
  mkdirSync(join(root, 'book'))
  writeFileSync(join(root, 'book/one.md'), '# One\n')
  writeFileSync(join(root, 'book/_book_INDEX.md'), '# Book\n\n## Running order\n\n1. [One](one.md)\n')
  // Old data in which one Index Note declares a Folio inside another's: the inner one is the Folio.
  mkdirSync(join(root, 'novel/part'), { recursive: true })
  writeFileSync(join(root, 'novel/part/scene.md'), '# Scene\n')
  writeFileSync(join(root, 'novel/_novel_INDEX.md'), '# Novel\n\n## Running order\n\n1. [Scene](part/scene.md)\n')
  writeFileSync(join(root, 'novel/part/_part_INDEX.md'), '# Part\n\n## Running order\n\n1. [Scene](scene.md)\n')
  for (let i = 0; i < records; i += 1) recordVersion(root, documentPath(i), i, `# Document ${i % DOCUMENTS}\n\nVersion ${i}.\n`)
  writeFileSync(join(root, '.writeflex/versions.jsonl'), Array.from({ length: 50 }, (_, i) =>
    `${JSON.stringify({ id: `v_named_${i}`, path: 'book/one.md', name: `Named ${i}`, author: { name: 'Writer' }, ts: 1_600_000_000_000 + i })}\n`).join(''))
  return realpathSync(root)
}
