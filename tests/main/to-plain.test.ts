import { test, expect } from 'bun:test'
import { toPlain } from '../../src/shared/markdown/to-plain'
import { toNormalisedMarkdown } from '../../src/shared/markdown/to-markdown'

// ---- Plain text: prose with the markup taken off ----------------------------------------------

test('wikilinks disappear, leaving their label', () => {
  expect(toPlain('See [[The River]] and [[x|that piece]].\n')).toBe('See The River and that piece.\n')
})

test('frontmatter and comments never reach plain text', () => {
  expect(toPlain('---\nstatus: draft\n---\n\n// a post-it\nProse.\n')).toBe('Prose.\n')
})

test('an empty document is an empty string', () => {
  expect(toPlain('')).toBe('')
})

// ---- Normalised Markdown: the document's own bytes, minus what never leaves --------------------

test('frontmatter and comments are removed and nothing else changes', () => {
  const source = '---\ntitle: Stage truth\n---\n\n# Heading\n\n// a post-it\nProse with **bold** and a [link](https://x.com).\n'
  expect(toNormalisedMarkdown(source)).toBe('# Heading\n\nProse with **bold** and a [link](https://x.com).\n')
})

test('the rest of the document is byte-faithful, including tables, footnotes and fences', () => {
  const source = [
    '# Title',
    '',
    '| a | b |',
    '| --- | ---: |',
    '| 1 | 2 |',
    '',
    '- [ ] todo',
    '',
    '```js',
    "const x = '==not a mark=='",
    '```',
    '',
    'Prose[^1] — with an em-dash and Čeština.',
    '',
    '[^1]: The note.',
    '',
  ].join('\n')
  expect(toNormalisedMarkdown(source)).toBe(source)
})

test('a document that is only frontmatter normalises to nothing', () => {
  expect(toNormalisedMarkdown('---\ntitle: x\n---\n')).toBe('')
})
