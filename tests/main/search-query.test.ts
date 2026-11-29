import { expect, test } from 'bun:test'
import { parseQuery, pieceTitle } from '../../src/main/search-query'
import { documentTitle } from '../../src/main/frontmatter'

test('matchName: the name or the title holds every term; separators in names read as spaces', () => {
  const m = parseQuery('reader expectation')
  expect(m.matchName('reader-expectation.md', '')).toBe(true)
  expect(m.matchName('notes.md', 'On reader expectation')).toBe(true)
  expect(m.matchName('reader.md', 'Expectation')).toBe(false) // split across name and title
  expect(parseQuery('"reader expectation"').matchName('reader_expectation.md', '')).toBe(true)
  expect(parseQuery('tag:draft').matchName('draft.md', 'draft')).toBe(false) // no terms, no rule 1
})

test('pieceTitle gives the same answer as documentTitle without parsing the whole piece', () => {
  const docs = [
    '# Plain heading\n\nbody',
    '---\ntitle: Legacy key\ntags: [a]\n---\n\n## Second-level *emphasis* [[target|label]]\n\nbody',
    'Setext title\n===\n\nbody\n\n# Later ATX',
    'intro paragraph\n\n---\n\nafter a rule\n\n# Real heading',
    '```\n# not a heading, in a fence\n```\n\n# Fenced before, heading after',
    'no heading at all\njust prose',
    '',
    '#hashtag is not a heading\n\n### Third',
    `${'---\n\n'.repeat(12)}# Past many rules`,
  ]
  for (const doc of docs) expect(pieceTitle(doc, 'folder/the-file.md')).toBe(documentTitle(doc, 'folder/the-file.md'))
})
