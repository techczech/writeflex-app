import { expect, test } from 'bun:test'
import { collectionOffcuts, ideaNameFrom, listedSourceEntry, scrapCutOn, type MaterialFact } from '../../src/main/piece-material'

const fact = (path: string, input: Partial<MaterialFact> = {}): MaterialFact => ({
  path,
  title: input.title ?? path.split('/').pop()!.replace(/\.md$/, ''),
  linkTitle: input.linkTitle ?? input.title ?? path.split('/').pop()!.replace(/\.md$/, ''),
  aliases: [],
  frontmatterSources: [],
  wikilinks: [],
  ...input,
})

test('an offcut is dated by its store id, else by its scraps file, and suggests a name from its first words', () => {
  const stamp = Date.UTC(2026, 7, 3, 12)
  const id = `s_${stamp.toString(36)}0abc`
  expect(scrapCutOn(id, Date.UTC(2026, 8, 1))).toBe('2026-08-03')
  expect(scrapCutOn('s_one', Date.UTC(2026, 8, 1))).toBe('2026-09-01')
  expect(scrapCutOn('s_one')).toBeNull()
  expect(ideaNameFrom("hall's high and low context cultures: every culture has both.")).toBe("Hall's high and low context cultures")
  expect(ideaNameFrom('- A list is a promise.')).toBe('A list is a promise')

  const offcuts = collectionOffcuts([
    fact('c/a.md', { title: 'Alpha' }),
    fact('c/scraps/a-SCRAPS.md', { scraps: [{ id, text: 'one', done: true }], mtime: Date.UTC(2026, 8, 1) }),
    fact('c/scraps/gone-SCRAPS.md', { scraps: [{ id: 's_x', text: 'two' }] }),
  ])
  expect(offcuts.get('c/scraps/a-SCRAPS.md')).toEqual([{
    id, text: 'one', firstWords: 'one', suggestedName: 'One', done: true,
    scrapsPath: 'c/scraps/a-SCRAPS.md', origin: 'c/a.md', originTitle: 'Alpha', cutOn: '2026-08-03',
  }])
  // A scraps file whose origin is not in the Collection names it by file.
  expect(offcuts.get('c/scraps/gone-SCRAPS.md')?.[0]).toMatchObject({ originTitle: 'gone', cutOn: null })
})

test('a source counts as listed in any form the list names it, and a text link does not list it', () => {
  const facts = [
    fact('c/essays/tools.md'),
    fact('c/research/bartlett.md', { title: 'Bartlett, Remembering' }),
  ]
  for (const entry of ['../research/bartlett.md', 'research/bartlett.md', '[[Bartlett, Remembering]]', 'Bartlett, Remembering', 'c/research/bartlett.md']) {
    expect(listedSourceEntry('c', facts, 'c/essays/tools.md', ['other.md', entry], 'c/research/bartlett.md')).toBe(entry)
  }
  expect(listedSourceEntry('c', facts, 'c/essays/tools.md', ['other.md'], 'c/research/bartlett.md')).toBeNull()
})
