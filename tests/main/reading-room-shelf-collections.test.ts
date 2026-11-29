import { describe, expect, test } from 'bun:test'
import type { ShelfItem } from '@readflex/zotero-bridge'
import { shelfPage } from '../../src/main/reading-room-shelf'
import {
  descendantIds,
  knownCollectionId,
  type ShelfCollectionData,
} from '../../src/shared/shelf-collections'

function item(key: string, libraryId = 1): ShelfItem {
  return { attachments: [], citationKey: key, creators: [], itemKey: key, libraryId, tags: [], title: key, year: '2020' }
}

// Project A > (01 Intro, Methods), Project B > Methods; a group library (2) has its own COLLA01-keyed one.
const data: ShelfCollectionData = {
  collections: [
    { key: 'PRJA', libraryId: 1, name: 'Project A', parentKey: null },
    { key: 'A01', libraryId: 1, name: '01 Intro', parentKey: 'PRJA' },
    { key: 'AM', libraryId: 1, name: 'Methods', parentKey: 'PRJA' },
    { key: 'PRJB', libraryId: 1, name: 'Project B', parentKey: null },
    { key: 'BM', libraryId: 1, name: 'Methods', parentKey: 'PRJB' },
    { key: 'A01', libraryId: 2, name: 'Group intro', parentKey: null },
  ],
  itemCollections: {
    '1:I1': ['A01'],
    '1:I2': ['AM', 'A01'],
    '1:I3': ['BM'],
    '1:I4': ['PRJB'],
    '2:I1': ['A01'],
  },
}
describe('collection membership', () => {
  test('a cycle in the data does not loop', () => {
    const cyclic: ShelfCollectionData['collections'] = [
      { key: 'X', libraryId: 1, name: 'X', parentKey: 'Y' },
      { key: 'Y', libraryId: 1, name: 'Y', parentKey: 'X' },
    ]
    expect([...descendantIds(cyclic, '1:X')].sort()).toEqual(['1:X', '1:Y'])
  })
})

describe('the collection argument is untrusted', () => {
  test('only a known qualified id is accepted', () => {
    expect(knownCollectionId('1:PRJA', data)).toBe('1:PRJA')
    for (const bad of ['PRJA', '9:PRJA', '', null, undefined, 7, { id: '1:PRJA' }, ['1:PRJA']]) {
      expect(knownCollectionId(bad, data)).toBeNull()
    }
  })
})

describe('the page', () => {
  const many = Array.from({ length: 200 }, (_, index) => item(`M${index}`))
  const big: ShelfCollectionData = {
    collections: [{ key: 'BIG', libraryId: 1, name: 'Big', parentKey: null }],
    itemCollections: Object.fromEntries(many.slice(120).map((entry) => [`1:${entry.itemKey}`, ['BIG']])),
  }

  test('an unknown id is ignored and the unfiltered page is returned', () => {
    const page = shelfPage(many, big, 'nonsense')
    expect(page.matched).toBe(200)
    expect(page.items.length).toBe(80)
    expect(page.items[0]?.itemKey).toBe('M0')
  })
})
