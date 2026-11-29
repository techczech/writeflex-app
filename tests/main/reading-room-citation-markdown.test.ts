import { expect, test } from 'bun:test'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import type { ReaderEmbed } from '@readflex/reader-embed'
import type { ReaderSelectionSnapshot } from '../../src/shared/reading-room-channel'
import { markdownDialect } from '../../src/shared/markdown/dialect'
import { itemSelectLink, pageLink } from '../../src/main/zotero-links'
import { shelfRow } from '../../src/main/reading-room-shelf'
import { citationChip, citationForReaderText, quotedCitation } from '../../src/renderer/src/editor/citation'
import { markdownLinkAt } from '../../src/renderer/src/editor/markdown-link-open'
import { readerTransferCallback } from '../../src/renderer/src/reader-transfer'

function draftTarget(markdownText: string): string | null {
  const state = EditorState.create({
    doc: markdownText,
    extensions: markdown({ extensions: markdownDialect() }),
  })
  return markdownLinkAt(state, markdownText.indexOf('⟨') + 1)
}

test('Shelf references and quote chips remain valid Markdown links', () => {
  const segments = new Map([[1, 'library'], [2, 'groups/2857617']])
  const item = {
    attachments: [], citationKey: '', creators: [{ creatorType: 'editor', firstName: '', lastName: 'Smith [ed.]' }],
    itemKey: 'ABCD1234', libraryId: 2, tags: [], title: 'Methods', year: '2001',
  }
  const group = shelfRow(item, itemSelectLink(segments, item.libraryId, item.itemKey))
  const reference = citationChip({ authorYear: group.authorYear, link: group.citationLink })
  const unmatchedBracket = citationChip({ authorYear: 'Smith [ed. 2001', link: group.citationLink })
  expect(draftTarget(unmatchedBracket)).toBe('zotero://select/groups/2857617/items/ABCD1234')
  expect(draftTarget(reference)).toBe('zotero://select/groups/2857617/items/ABCD1234')
  expect(reference).toBe('[⟨Smith \\[ed.\\] 2001⟩](zotero://select/groups/2857617/items/ABCD1234)')

  const annotation = { authorYear: 'Lea and Street 1998', link: 'zotero://open-pdf/library/items/ABCD1234?annotation=ANN1' }
  const bracketed = itemSelectLink(segments, 1, 'A(B')
  for (const [label, target, page, expected] of [
    [annotation.authorYear, annotation.link, '157', '⟨Lea and Street 1998, p. 157⟩'],
    [annotation.authorYear, annotation.link, null, '⟨Lea and Street 1998⟩'],
    [' ', bracketed, '  ', '⟨Reference⟩'],
  ] as const) {
    const chip = quotedCitation('  ', { authorYear: label, link: target, pageLabel: page })
    expect(chip).toContain(expected)
    expect(draftTarget(chip)).toBe(target)
  }

  const inline = quotedCitation('a broken\n  line   of words', { ...annotation, pageLabel: '157' }, 'inline')
  expect(inline).toBe('“a broken line of words” [⟨Lea and Street 1998, p. 157⟩](zotero://open-pdf/library/items/ABCD1234?annotation=ANN1)')
  expect(draftTarget(inline)).toBe(annotation.link)
})

test('the words transferred from the reader become a single attributed block in the draft', () => {
  const document = {
    attachmentKey: 'ABCD1234', itemKey: 'PARENT01', libraryId: 1,
    authorYear: 'Lea and Street 1998', shortTitle: 'Writing across disciplines',
  }
  const text = 'the “implicit models” that have been used'
  const target = 'zotero://open-pdf/library/items/ABCD1234?page=157'
  const snapshots: Array<ReaderSelectionSnapshot | null> = []
  // An existing mark can be dragged while there is no selection in the vendor view.
  const embed = { getSelectionAnnotation: () => null } as Pick<ReaderEmbed, 'getSelectionAnnotation'> as ReaderEmbed
  const transfer = (raw: string) => {
    readerTransferCallback({
      embed, document, dataTransfer: { setData() {} }, citationBaseLink: pageLink(new Map(), 1, document.attachmentKey, null),
      items: [{ type: 'highlight', text: raw, position: { pageIndex: 156 }, pageLabel: '157' }],
      selection: (value) => snapshots.push(value),
      error: (message) => { throw new Error(message) },
    })
    return snapshots.at(-1) ?? null
  }
  const snapshot = transfer(text)
  expect(snapshot?.pageLink).toBe(target)
  const quote = { authorYear: document.authorYear, text: snapshot!.text, pageLabel: snapshot!.pageLabel }
  const expected = `> “${text}”\n>\n> [⟨Lea and Street 1998, p. 157⟩](${target})`
  for (const pasted of [text, `“${text}”`, '“the “implicit models”\n  that have  been used”']) {
    const result = citationForReaderText(pasted, quote, snapshot!.pageLink)
    expect(result).toBe(expected)
    expect(draftTarget(result!)).toBe(target)
  }
  for (const pasted of ['ordinary pasted prose', '“the “implicit models””', `“${text}`, `${text}”`]) {
    expect(citationForReaderText(pasted, quote, target)).toBeNull()
  }
  expect(citationForReaderText(text, transfer(' '), target)).toBeNull()
  expect(citationForReaderText(text, quote, '')).toBeNull()

  const punctuation = transfer('“”')
  expect(punctuation?.text).toBe('“”')
  expect(citationForReaderText('“”', { ...quote, text: punctuation!.text }, target)).toStartWith('> ““””\n')
})
