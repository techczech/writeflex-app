import { expect, test } from 'bun:test'
import { prepareCollectionRows, filterCollectionRows, EMPTY_COLLECTION_FILTERS } from '../../src/renderer/src/components/collection-view-state'
import type { CollectionRow } from '../../src/preload'

const now = new Date(2026, 9, 21, 12).getTime()
const row = (path: string, extra: Partial<CollectionRow> = {}): CollectionRow => ({ path, name: path, title: path, purpose: 'Report', status: 'in progress', modified: now, words: 20, bare: false, provenance: { title: 'written', purpose: 'written', status: 'written' }, ...extra })
test('4,000 cached documents return every match without IO or a result cap', () => {
  const prepared = prepareCollectionRows(Array.from({ length: 4000 }, (_, i) => row(`${i}.md`, { searchText: 'A common feedback sentence. '.repeat(100) })))
  const start = performance.now()
  for (const query of ['f', 'fe', 'feed', 'feedback']) expect(filterCollectionRows(prepared, { ...EMPTY_COLLECTION_FILTERS, query }, now)).toHaveLength(4000)
  expect(performance.now() - start).toBeLessThan(1000)
})
