import { describe, expect, test } from 'bun:test'
import type { ShelfAttachment, ShelfItem } from '@readflex/zotero-bridge'
import {
  NO_FILE_NOTICE,
  readingRoomDocumentFor,
} from '../../src/main/reading-room-shelf'

function creator(lastName: string, creatorType = 'author'): ShelfItem['creators'][number] {
  return { creatorType, firstName: 'A.', lastName }
}

function item(overrides: Partial<ShelfItem> = {}): ShelfItem {
  return {
    attachments: [],
    citationKey: 'Lakoff1987Women',
    creators: [creator('Lakoff')],
    itemKey: 'LAKOFF01',
    libraryId: 1,
    tags: [],
    title: 'Women, Fire, and Dangerous Things',
    year: '1987',
    ...overrides,
  }
}

function attachment(overrides: Partial<ShelfAttachment> = {}): ShelfAttachment {
  return {
    contentType: 'application/pdf',
    filename: 'lakoff.pdf',
    key: 'LAKOFFPDF',
    kind: 'pdf',
    linkMode: 0,
    resolution: { kind: 'pdf', path: '/library/storage/LAKOFFPDF/lakoff.pdf', state: 'stored' },
    storedPath: 'storage:lakoff.pdf',
    title: 'Full book PDF',
    url: null,
    ...overrides,
  }
}

describe('opening a Shelf selection goes through the remembered-document record', () => {
  test('the named attachment supplies the path, kind and locator strings', () => {
    const source = item({
      attachments: [
        attachment(),
        attachment({ key: 'SNAPHTML1', kind: 'snapshot', resolution: { kind: 'snapshot', path: '/library/storage/SNAPHTML1/index.html', state: 'stored' } }),
      ],
    })
    expect(readingRoomDocumentFor(source, 'SNAPHTML1')).toEqual({
      attachmentKey: 'SNAPHTML1',
      authorYear: 'Lakoff 1987',
      itemKey: 'LAKOFF01',
      kind: 'snapshot',
      libraryId: 1,
      path: '/library/storage/SNAPHTML1/index.html',
      shortTitle: 'Women, Fire, and Dangerous Things',
    })
  })

  test('no named attachment takes the first readable one, skipping the unreadable', () => {
    const source = item({
      attachments: [
        attachment({ key: 'MISSINGPDF', resolution: { expectedKind: 'pdf', expectedPath: null, state: 'missing' } }),
        attachment(),
      ],
    })
    expect(readingRoomDocumentFor(source, null).attachmentKey).toBe('LAKOFFPDF')
  })

  test('an unreadable selection refuses with the row’s own words, never a silent open', () => {
    const source = item({
      attachments: [attachment({ key: 'MISSINGPDF', resolution: { expectedKind: 'pdf', expectedPath: null, state: 'missing' } })],
    })
    expect(() => readingRoomDocumentFor(source, 'MISSINGPDF')).toThrow(
      "This PDF isn't on this machine yet. Zotero hasn't downloaded it.",
    )
    expect(() => readingRoomDocumentFor(item({ attachments: [] }), null)).toThrow(NO_FILE_NOTICE)
  })
})
