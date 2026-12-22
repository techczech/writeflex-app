import { expect, test } from 'bun:test'
import { EditorState, Text, type ChangeSpec } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import {
  canMaterialiseAtCaret,
  setWikilinkResolutions,
  wikilinkAt,
  wikilinkField,
  wikilinkRanges,
  type WikilinkRange,
  type WikilinkResolution,
} from '../../src/renderer/src/editor/wikilinks'

/**
 * The wikilink field keeps its marks through an edit and rescans only the edited lines. What it draws must
 * equal a whole-text scan (main's method) after every edit, and typing must not copy the document.
 */

/** A mark as main drew it from one whole-text `wikilinkRanges` match. */
function mainMark(link: WikilinkRange): string {
  const title = link.invalid
    ? 'Idea Link needs a title'
    : link.dead
      ? `${link.display} — Idea, not written yet`
      : link.ambiguous
        ? `${link.display} — opens ${link.path}; ${link.ambiguous.length} matches`
        : `${link.display} — open Piece`
  return JSON.stringify([link.from, link.to,
    `cm-wikilink ${link.dead ? 'dead' : 'live'}${link.invalid ? ' invalid' : ''}${link.ambiguous ? ' ambiguous' : ''}`,
    { 'data-wikilink-target': link.target, 'data-wikilink-display': link.display, ...(link.path ? { 'data-wikilink-path': link.path } : {}), title }])
}

function drawn(set: DecorationSet): string[] {
  const out: string[] = []
  set.between(0, Number.MAX_SAFE_INTEGER, (from, to, value) => {
    out.push(JSON.stringify([from, to, value.spec.class, value.spec.attributes]))
  })
  return out
}

const expected = (state: EditorState): string[] =>
  wikilinkRanges(state.doc.toString(), state.field(wikilinkField).resolutions).map(mainMark)

/** Seeded so a failure can be replayed. */
function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PIECES = ['Target', 'target', 'Missing', './Path', './path', 'Other|label', 'Note#head', ' ', '', 'a|']
const RESOLUTIONS: WikilinkResolution[][] = [
  [],
  [{ target: 'Target', display: 'Target', to: 'target.md' }, { target: './Path', display: './Path', to: 'p.md' }],
  [{ target: 'target', display: 'target', to: 't.md', ambiguous: ['t.md', 'T.md'] }, { target: 'Note', display: 'Note', to: null }],
]
const FRAGMENTS = ['[[', ']]', '[', ']', '\n', '\n\n', 'x', ' words ', '|', '#', ...PIECES.map((piece) => `[[${piece}]]`)]

function randomDoc(next: () => number): string {
  let doc = ''
  for (let i = 0; i < 40; i++) doc += FRAGMENTS[Math.floor(next() * FRAGMENTS.length)]!
  return doc
}

function randomChange(next: () => number, length: number): ChangeSpec {
  const a = Math.floor(next() * (length + 1))
  const kind = next()
  if (kind < 0.5) return { from: a, insert: FRAGMENTS[Math.floor(next() * FRAGMENTS.length)]! }
  const b = Math.min(length, a + Math.floor(next() * 8))
  if (kind < 0.8) return { from: a, to: b }
  return { from: a, to: b, insert: FRAGMENTS[Math.floor(next() * FRAGMENTS.length)]! }
}

test('after many random edits the marks equal a whole-text scan', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const next = random(seed)
    let state = EditorState.create({ doc: randomDoc(next), extensions: [wikilinkField] })
    expect(drawn(state.field(wikilinkField).decorations)).toEqual(expected(state))
    for (let step = 0; step < 80; step++) {
      const length = state.doc.length
      // Sometimes several changes in one transaction (sorted, non-overlapping, as CodeMirror requires).
      const count = next() < 0.2 ? 3 : 1
      const points = Array.from({ length: count }, () => Math.floor(next() * (length + 1))).sort((x, y) => x - y)
      const changes: ChangeSpec[] = count === 1
        ? [randomChange(next, length)]
        : points.map((from, index) => ({ from, to: Math.min(points[index + 1] ?? length, from + Math.floor(next() * 3)), insert: FRAGMENTS[Math.floor(next() * FRAGMENTS.length)]! }))
      const effects = next() < 0.1 ? [setWikilinkResolutions.of(RESOLUTIONS[Math.floor(next() * RESOLUTIONS.length)]!)] : []
      state = state.update({ changes, effects }).state
      expect(drawn(state.field(wikilinkField).decorations)).toEqual(expected(state))
    }
  }
})

test('creating, splitting, joining and deleting a link redraws exactly that link', () => {
  let state = EditorState.create({ doc: 'one [[Target]] two\nthree [[Missing]]', extensions: [wikilinkField] })
  const step = (changes: ChangeSpec): void => {
    state = state.update({ changes }).state
    expect(drawn(state.field(wikilinkField).decorations)).toEqual(expected(state))
  }
  step({ from: 18, insert: ' [[New' })            // open, not yet a link
  step({ from: state.doc.line(1).to, insert: ']]' }) // closed: a new link
  step({ from: 8, insert: '\n' })                  // split [[Target]] over two lines: no longer a link
  step({ from: 8, to: 9 })                         // join it again
  step({ from: 4, to: 14 })                        // delete it
  expect(wikilinkRanges(state.doc.toString(), []).map((link) => link.target)).toEqual(['New', 'Missing'])
})

test('the link at a position is the one a whole-text scan finds there', () => {
  const doc = 'a [[One]]\n[[Two|two]] b [[]]\n\n[[Three'
  const resolutions = [{ target: 'One', display: 'One', to: 'one.md' }]
  for (let position = 0; position <= doc.length; position++) {
    const whole = wikilinkRanges(doc, resolutions).find((link) => position >= link.from && position <= link.to) ?? null
    expect(wikilinkAt(Text.of(doc.split('\n')), position, resolutions)).toEqual(whole)
  }
})

/** Counts reads of (nearly) the whole document as one string, the start of every whole-document parse. */
function countDocumentCopies(): { count: number; restore: () => void } {
  const copies = { count: 0, restore: () => {} }
  const leaf = Object.getPrototypeOf(Text.of(['a'])) as Text
  const branch = Object.getPrototypeOf(Text.of(Array.from({ length: 2000 }, () => 'a'))) as Text
  const originals = [leaf, branch].map((prototype) => [prototype, prototype.sliceString] as const)
  for (const [prototype, sliceString] of originals) {
    prototype.sliceString = function (this: Text, from: number, to = this.length, lineSep?: string) {
      if (this.length > 10_000 && to - from > this.length / 2) copies.count += 1
      return sliceString.call(this, from, to, lineSep)
    }
  }
  copies.restore = () => { for (const [prototype, sliceString] of originals) prototype.sliceString = sliceString }
  return copies
}

test('a resolution change indexes targets once across all link lines without copying the document', () => {
  const doc = 'See [[Target]] and [[Missing]].\n'.repeat(500)
  const state = EditorState.create({ doc, extensions: [wikilinkField] })
  let reads = 0
  const resolutions = [{ get target() { reads++; return 'Target' }, display: 'Target', to: 'target.md' }]
  const copies = countDocumentCopies()
  try {
    const next = state.update({ effects: setWikilinkResolutions.of(resolutions) }).state
    const marks = drawn(next.field(wikilinkField).decorations)
    expect(reads).toBe(1)
    expect(copies.count).toBe(0)
    expect(marks).toEqual(expected(next))
  } finally {
    copies.restore()
  }
})

test('typing a letter and asking for the link at the caret never copy the document', () => {
  const doc = Array.from({ length: 2000 }, (_, i) => `Line ${i} links [[Piece ${i % 50}]] and [[Idea ${i}|an idea]] in passing.`).join('\n')
  let state = EditorState.create({ doc, extensions: [wikilinkField] })
  state = state.update({ effects: setWikilinkResolutions.of([{ target: 'Piece 1', display: 'Piece 1', to: 'p1.md' }]) }).state
  const at = state.doc.line(500).from + state.doc.line(500).text.indexOf('[[Idea') + 3
  const copies = countDocumentCopies()
  try {
    state = state.update({ changes: { from: at, insert: 'x' }, selection: { anchor: at + 1 } }).state
    expect(copies.count).toBe(0)
    expect(canMaterialiseAtCaret(state)).toBe(true)
    expect(copies.count).toBe(0)
  } finally {
    copies.restore()
  }
  expect(drawn(state.field(wikilinkField).decorations)).toEqual(expected(state))
})
