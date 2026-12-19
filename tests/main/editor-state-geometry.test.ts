import { expect, test } from 'bun:test'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState, Text } from '@codemirror/state'
import { blocksBetween } from '../../src/renderer/src/editor/focus-modes'
import { flagSpansOfState } from '../../src/renderer/src/editor/flag-actions'
import { markdownDialect } from '../../src/shared/markdown/dialect'
import { findFlags } from '../../src/shared/markdown/flags'
import { blockRangesOf } from '../../src/shared/markdown/line-blocks'

// The editor answers "which blocks" and "which flags" from the lines and the syntax tree it already
// has. Both answers must equal the whole-text rule, through edits of every awkward kind.

/** A small seeded generator: the same documents every run. */
function random(seed: number): (below: number) => number {
  return (below) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
}

const PIECES = [
  '\n', '\n\n', '\n', ' ', '  \n', 'plain words. More words', '- item', '  - nested', '    continued', '1. one', '# Heading', '> quote',
  '```', '~~~\ncode\n\ncode\n~~~', '| a | b |\n|---|---|\n| ==cell==<!--flag:rewrite--> | b |', '---\ntitle: ==x==<!--flag:expand-->\n---\n',
  '==words==<!--flag:rewrite-->', '==two ==inner==<!--flag:expand--> out==<!-- Flag : check-fact -->', '==w==<!--flag:nonsense-->',
  '==w== <!--flag:rewrite-->', '<!--', '-->', '==', '<!-- a comment -->', '==split==<!--\nflag:needs-citation-->', '`==c==<!--flag:rewrite-->`',
  '<div>\n==h==<!--flag:rewrite-->\n</div>', '**==b==<!--flag:expand-->**', '\t',
]

test('the blocks around any range are the blocks of the whole document', () => {
  const next = random(7)
  for (let round = 0; round < 300; round += 1) {
    const source = Array.from({ length: 1 + next(14) }, () => PIECES[next(PIECES.length)]!).join('')
    const doc = Text.of(source.split('\n'))
    const all = blockRangesOf(source)
    for (let probe = 0; probe < 12; probe += 1) {
      const from = next(source.length + 1)
      const to = probe % 2 ? from : from + next(source.length - from + 1)
      expect(blocksBetween(doc, from, to)).toEqual(all.filter((block) => block.to >= from && block.from <= to))
    }
  }
})

test('flags read off the live syntax tree are the flags findFlags finds, after every edit', () => {
  const next = random(11)
  let found = 0
  for (let round = 0; round < 60; round += 1) {
    let state = EditorState.create({
      doc: Array.from({ length: 12 }, () => PIECES[next(PIECES.length)]!).join(''),
      extensions: [markdown({ extensions: markdownDialect() })],
    })
    for (let edit = 0; edit < 25; edit += 1) {
      const expected = findFlags(state.doc.toString()).map(({ kind, from, to, wordsFrom, wordsTo, inTable }) => ({ kind, from, to, wordsFrom, wordsTo, inTable }))
      expect(flagSpansOfState(state)).toEqual(expected)
      found += expected.length
      const from = next(state.doc.length + 1)
      const to = next(3) ? from : Math.min(state.doc.length, from + next(8))
      state = state.update({ changes: { from, to, insert: next(4) ? PIECES[next(PIECES.length)]! : '' } }).state
    }
  }
  expect(found).toBeGreaterThan(500)
})
