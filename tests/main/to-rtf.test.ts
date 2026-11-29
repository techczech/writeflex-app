import { test, expect } from 'bun:test'
import { toRtf } from '../../src/shared/markdown/to-rtf'

// RTF is the flavour Word, Teams and Outlook treat as authoritative, which is why HTML alone loses
// the paste. The structural checks inspect the control words and balanced braces. The round-trip
// also asks AppKit to parse the document and preserve the writer’s characters, including `\uN?`.

/** Every brace in the output is matched, and none of them came from unescaped writer text. */
function balanced(rtf: string): boolean {
  let depth = 0
  for (let index = 0; index < rtf.length; index += 1) {
    if (rtf[index] === '\\') { index += 1; continue } // an escaped character is never structure
    if (rtf[index] === '{') depth += 1
    if (rtf[index] === '}') { depth -= 1; if (depth < 0) return false }
  }
  return depth === 0
}

// ---- The case that breaks hand-rolled RTF ------------------------------------------------------

test('an astral character escapes as its surrogate pair', () => {
  const rtf = toRtf('A 😀 face.\n')
  expect(rtf).toContain('\\u-10179?\\u-8704?') // U+1F600 as signed UTF-16 units
  expect(/[^\x00-\x7f]/.test(rtf)).toBe(false)
})

test('RTF structural characters in the writer text are escaped, not structure', () => {
  const rtf = toRtf('A \\backslash, a {brace} and a }close{.\n')
  expect(rtf).toContain('\\\\backslash')
  expect(rtf).toContain('\\{brace\\}')
  expect(balanced(rtf)).toBe(true)
})

// ---- The laws ----------------------------------------------------------------------------------

test('wikilinks disappear, leaving their label text', () => {
  const rtf = toRtf('See [[The River]] and [[x|that piece]].\n')
  expect(rtf).toContain('See The River and that piece.')
  expect(rtf).not.toContain('[[')
  expect(rtf).not.toContain('HYPERLINK')
})

test('a resolver may promote a wikilink to an internal link; declining leaves text', () => {
  const rtf = toRtf('Inside [[here]], outside [[elsewhere]].\n', {
    wikilinks: { resolve: (target) => (target === 'here' ? 'piece-1' : null) },
  })
  expect(rtf).toContain('HYPERLINK \\\\l "piece-1"')
  expect(rtf).toContain('outside elsewhere')
  expect(balanced(rtf)).toBe(true)
})

test('frontmatter and comments never reach the RTF', () => {
  const rtf = toRtf('---\nstatus: draft\n---\n\n// a post-it\nProse.\n')
  expect(rtf).not.toContain('draft')
  expect(rtf).not.toContain('post-it')
  expect(rtf).toContain('Prose.')
})

test('an image travels as its alt text — RTF in a clipboard cannot host a file', () => {
  const rtf = toRtf('![A river](pictures/river.png)\n')
  expect(rtf).toContain('A river')
  expect(rtf).not.toContain('river.png')
})

test('an empty document is still a valid RTF document', () => {
  const rtf = toRtf('')
  expect(rtf.startsWith('{\\rtf1\\ansi')).toBe(true)
  expect(balanced(rtf)).toBe(true)
})

// ---- The round-trip: does a real RTF engine accept it? -----------------------------------------
// `textutil` is the AppKit text engine behind TextEdit, Mail and Notes. Converting back to text
// proves the document parses and that the writer's characters survived — the "opens in TextEdit"
// check, asserted structurally rather than by opening anything.

test('a real RTF engine parses the document and keeps the writer characters', async () => {
  const rtf = toRtf([
    '# Nadpis',
    '',
    'Prose with **bold**, ==marked== and a [link](https://example.com).',
    'Čeština — příliš žluťoučký kůň.',
    '',
    '> A quote.',
    '',
    '- one',
    '  - nested',
    '',
    '1. first',
    '',
    '- [ ] todo',
    '- [x] done',
    '',
    '| Column | Another |',
    '| --- | --- |',
    '| cell | plain |',
    '',
    'A note[^1].',
    '',
    '[^1]: The note itself.',
    '',
  ].join('\n'))
  expect(rtf.startsWith('{\\rtf1\\ansi')).toBe(true)
  expect(rtf.endsWith('}')).toBe(true)
  expect(rtf).toContain('\\fonttbl')
  expect(rtf).toContain('\\colortbl')
  expect(rtf).toContain('\\par')
  expect(balanced(rtf)).toBe(true)
  for (const escape of ['\\u268?', '\\u8212?', '\\u382?', '\\u367?', '\\u9744?', '\\u9745?']) {
    expect(rtf).toContain(escape)
  }
  expect(/[^\x00-\x7f]/.test(rtf)).toBe(false)
  const path = `${process.env.TMPDIR ?? '/tmp'}/writeflex-rtf-roundtrip-${process.pid}.rtf`
  await Bun.write(path, rtf)
  const converted = Bun.spawnSync(['textutil', '-convert', 'txt', '-stdout', path])
  if (converted.exitCode !== 0) throw new Error(`textutil refused the document: ${converted.stderr.toString()}`)
  const text = converted.stdout.toString()
  expect(text).toContain('Nadpis')
  expect(text).toContain('Čeština — příliš žluťoučký kůň.')
  expect(text).toContain('bold')
  expect(text).toContain('A quote.')
  expect(text).toContain('•\tone')
  expect(text).toContain('1.\tfirst')
  expect(text).toContain('☐ todo')
  expect(text).toContain('☑ done')
  expect(text).toContain('cell')
  expect(text).toContain('The note itself.')
})
