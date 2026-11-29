import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state'
import { EditorView, type DecorationSet } from '@codemirror/view'
import { buildEditorChordKeymap, defaultChords, sheetChordClaims } from '../../src/renderer/src/commands/chords'
import { cheatSheetColumns, commandRegistry } from '../../src/renderer/src/commands/registry'
import { increaseHeading, decreaseHeading } from '../../src/renderer/src/editor/heading-shifter'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  HEADING_SPACE_ABOVE_EM, HEADING_SPACE_BELOW_EM,
  headingSpacing, headingSpacingDecorations, headingSpacingOf, headingSpacingOfState,
} from '../../src/renderer/src/editor/heading-spacing'
import { markdownDialect } from '../../src/shared/markdown/dialect'
import { HEADING_SIZE_EM } from '../../src/renderer/src/editor/theme'
import { pendingWriterChanges, setWriterMode, writerReviewing } from '../../src/renderer/src/editor/writer-review'

test('the displaced rendered-block and link-trail navigation sit on the freed ⌃⌘ arrows and are not editor keymap entries', () => {
  const chords = (id: string) => defaultChords(commandRegistry.find((command) => command.id === id)!)
  expect(chords('navigation.nextBlock')).toEqual(['⌃⌘↓'])
  expect(chords('navigation.previousBlock')).toEqual(['⌃⌘↑'])
  expect(chords('navigation.linkTrailBack')).toEqual(['⌃⌘←'])
  expect(chords('navigation.linkTrailForward')).toEqual(['⌃⌘→'])
  const keys = buildEditorChordKeymap({}).map((binding) => binding.key)
  for (const key of ['Ctrl-Mod-ArrowUp', 'Ctrl-Mod-ArrowDown', 'Ctrl-Mod-ArrowLeft', 'Ctrl-Mod-ArrowRight']) expect(keys).not.toContain(key)
})

test('no raw ⌥⌘-arrow handler remains in the app or the live-preview keymap', () => {
  const app = readFileSync(new URL('../../src/renderer/src/app/App.tsx', import.meta.url), 'utf8')
  const preview = readFileSync(new URL('../../src/renderer/src/editor/live-preview.ts', import.meta.url), 'utf8')
  expect(preview).not.toContain("'Alt-Mod-ArrowDown'")
  expect(preview).not.toContain("'Alt-Mod-ArrowUp'")
  expect(app).not.toContain("e.code === 'ArrowLeft' || e.code === 'ArrowRight'")
})

test('the cheat sheet shows the new chords and every chord has one claimant', () => {
  const rows = cheatSheetColumns.flat().flatMap((group) => group.rows)
  const keysOf = (label: string) => rows.find((row) => row.label === label)?.keys
  expect(keysOf('Move this block up')).toBe('⌥⌘↑')
  expect(keysOf('Lower the level with everything under it')).toBe('⇧⌥⌘→')
  for (const [chord, labels] of sheetChordClaims({})) expect(labels.size, `${chord}: ${[...labels].join(', ')}`).toBe(1)
})

// Salvaged verbatim from feature/m1-its-your-editor (tests/heading-shifter.test.ts); only the
// import path moved for the rebuild's tests/main/ layout (import depth ../../src).
function run(command: StateCommand, doc: string, anchor: number, head?: number): { doc: string; handled: boolean } {
  let state = EditorState.create({ doc, selection: EditorSelection.single(anchor, head ?? anchor) })
  const handled = command({ state, dispatch: (tr) => { state = tr.state } })
  return { doc: state.doc.toString(), handled }
}

test('increase turns prose into H1 and deepens headings up to H6', () => {
  expect(run(increaseHeading, 'title line\n', 2).doc).toBe('# title line\n')
  expect(run(increaseHeading, '## section\n', 2).doc).toBe('### section\n')
  const capped = run(increaseHeading, '###### deep\n', 2)
  expect(capped.doc).toBe('###### deep\n')
})

test('decrease lifts headings and removes H1 marker', () => {
  expect(run(decreaseHeading, '### x\n', 2).doc).toBe('## x\n')
  expect(run(decreaseHeading, '# x\n', 2).doc).toBe('x\n')
  expect(run(decreaseHeading, 'plain\n', 2).handled).toBe(false)
})

test('applies across a selection, skipping blank lines', () => {
  expect(run(increaseHeading, '# a\n\nb\n', 0, 7).doc).toBe('## a\n\n# b\n')
})

// Ticket H / ADR-0041 ("Calm"): 1.15em of air above a heading, 0.30em below, display only — the
// four states that decide it are the four groups below. The drawing is
// docs/design/2026-08-28-quality-of-life-0-21/heading-spacing.html.

/** Compact fixture: no blank lines anywhere, so the block rule (ADR-0039) does all the work. */
const TIGHT = [
  '# Sources of hallucination',
  'Sometimes we say wrong things because we did not know the answer.',
  '## Lack of context',
  'Sometimes we say wrong things because we did not have a complete picture.',
].join('\n')

const above = (text: string): string[] => headingSpacingOf(text).map((spacing) => spacing.above)

// --- the ordinary case -------------------------------------------------------------------------

test('a hash inside a fenced code block is code, not a heading', () => {
  const fenced = ['Prose before.', '```bash', '# not a heading', '```', 'Prose after.'].join('\n')
  expect(headingSpacingOf(fenced)).toEqual([])
})

test('both sides of a heading scale with the heading, so every level keeps the same proportions', () => {
  // The relationship, not the pixels: whatever the theme's heading scale becomes, the space above
  // and the hair below stay the SAME multiple of the heading's own size at every level. Measuring
  // the live app caught these two drifting apart — a flat hair below left an H1 with less clear
  // space under it than an H3, because its tighter line-height gives back less half-leading.
  const ladder = 'An opening line.\n# One\nProse.\n## Two\nProse.\n### Three\nProse.'
  const styles = flatten(headingSpacingDecorations(stateOf(ladder)))
  const em = (line: { style: string }, property: string): number =>
    Number(new RegExp(`${property}:([0-9.]+)em`).exec(line.style)![1])

  const perLevel = headingSpacingOf(ladder).map((spacing) => {
    const line = styles.find((candidate) => candidate.from === spacing.from)!
    const scale = HEADING_SIZE_EM[spacing.level]!
    return { level: spacing.level, above: em(line, 'padding-top') / scale, below: em(line, 'padding-bottom') / scale }
  })
  expect(perLevel.map((level) => level.level)).toEqual([1, 2, 3]) // the ladder really is three levels

  for (const level of perLevel) {
    expect(level.above).toBeCloseTo(HEADING_SPACE_ABOVE_EM, 2)
    expect(level.below).toBeCloseTo(HEADING_SPACE_BELOW_EM, 2)
  }
  // Stated as a relationship between levels as well: one constant ratio, three heading sizes.
  const ratios = perLevel.map((level) => level.above / level.below)
  expect(Math.max(...ratios) - Math.min(...ratios)).toBeLessThan(0.01)
  // And the sizes really do differ, so a constant ratio is a finding rather than an accident.
  expect(new Set(perLevel.map((level) => HEADING_SIZE_EM[level.level])).size).toBe(3)
})

// --- state 1: the writer did type a blank line ---------------------------------------------------

test('state 1 — the document text is never touched: this is display only (ADR-0039)', () => {
  const state = stateOf(TIGHT)
  const decorated = state.update({ changes: { from: state.doc.length, insert: '\n## Later\nMore prose.' } }).state
  expect(decorated.doc.toString()).toBe(`${TIGHT}\n## Later\nMore prose.`)
  expect(above(decorated.doc.toString())).toEqual(['none', 'full', 'full'])
})

// --- state 4: Writing and Reviewing are identical --------------------------------------------------

const installedSets = (state: EditorState): DecorationSet[] =>
  state.facet(EditorView.decorations).filter((value): value is DecorationSet => typeof value !== 'function')

/** Every heading-spacing line decoration a real extension stack ends up providing, in either mode. */
const spacingIn = (state: EditorState): Array<{ from: number; cls: string; style: string }> =>
  installedSets(state).flatMap((set) => flatten(set)).filter((line) => line.cls.includes('wf-heading'))

/** The writer-review wash, as one set, so a test can see a mark lying over a heading. */
const marksIn = (state: EditorState): DecorationSet =>
  installedSets(state).find((set) => flatten(set).some((mark) => mark.cls.includes('writer-change')))
    ?? installedSets(state)[0]!

test('state 4 — heading spacing is identical in Writing and in Reviewing', () => {
  const drafting = modeState('drafting')
  const reviewing = modeState('reviewing')
  expect(spacingIn(drafting)).not.toEqual([]) // the extension is actually installed in both
  expect(spacingIn(reviewing)).toEqual(spacingIn(drafting))
  // And switching mode live moves nothing.
  const switched = drafting.update({ effects: setWriterMode.of('reviewing') }).state
  expect(spacingIn(switched)).toEqual(spacingIn(drafting))
})

test("state 4 — a change mark running over a heading leaves the heading's own space untouched", () => {
  // The complaint that started this round: in Reviewing a wash ran across the heading and joined it
  // to the paragraph after it. A mark may still cover a heading the writer really did edit across —
  // trimming the mark itself is the minimal-span half of this round, a separate ticket — but the
  // heading's space is a property of the heading and survives any wash lying over it.
  const before = TIGHT.indexOf('did not know')
  const after = TIGHT.indexOf('did not have')
  const reviewing = modeState('reviewing').update({ changes: { from: before, to: after, insert: 'never knew ' } }).state
  const washed = flatten(marksIn(reviewing)).filter((mark) => mark.cls.includes('writer-change'))
  expect(washed).not.toEqual([]) // the wash really is there, and really does run over the heading
  const heading = headingSpacingOf(reviewing.doc.toString()).find((spacing) => spacing.level === 2)!
  expect(spacingIn(reviewing).find((line) => line.from === heading.from))
    .toEqual({ from: heading.from, cls: 'wf-heading-space wf-heading-tail', style: 'padding-top:1.492em;padding-bottom:0.389em' })
  // And identical in Writing: same document, same space, mark or no mark.
  expect(spacingIn(reviewing)).toEqual(spacingIn(stateOf(reviewing.doc.toString())))
})

test('state 4 — two edits in two blocks stay two changes, so no single wash joins them across the heading', () => {
  let state = modeState('reviewing')
  const beforeTypo = state.doc.toString().indexOf('did not know')
  state = state.update({ changes: { from: beforeTypo, to: beforeTypo + 12, insert: 'never knew' } }).state
  const afterTypo = state.doc.toString().indexOf('complete picture')
  state = state.update({ changes: { from: afterTypo, to: afterTypo + 8, insert: 'full' } }).state

  const changes = pendingWriterChanges(state)
  expect(changes).toHaveLength(2)
  const heading = headingSpacingOf(state.doc.toString()).find((spacing) => spacing.level === 2)!
  for (const change of changes) {
    expect(change.anchor.from < heading.to && change.anchor.to > heading.from).toBe(false)
  }
})

// --- helpers ---------------------------------------------------------------------------------------

function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [headingSpacing] })
}

function modeState(mode: 'drafting' | 'reviewing'): EditorState {
  return EditorState.create({
    doc: TIGHT,
    extensions: [markdown({ extensions: [GFM] }), writerReviewing({ initialMode: mode }), headingSpacing],
  })
}

function flatten(deco: DecorationSet): Array<{ from: number; cls: string; style: string }> {
  const lines: Array<{ from: number; cls: string; style: string }> = []
  deco.between(0, Number.MAX_SAFE_INTEGER, (from, _to, value) => {
    const spec = value.spec as { class?: string; attributes?: { style?: string } }
    lines.push({ from, cls: spec.class ?? '', style: spec.attributes?.style ?? '' })
  })
  return lines
}

// --- frontmatter is stage-truth, not writing (ADR-0019) --------------------------------------------

test("a document's frontmatter is never spaced as a heading, and the title after it stays at the top", () => {
  const withMetadata = `---\ntitle: A piece\nstage: draft\n---\n${TIGHT}`
  // Without the guard the closing `---` fence parses as a Setext H2 over the whole metadata block.
  expect(headingSpacingOf(withMetadata).map((spacing) => withMetadata.slice(spacing.from, spacing.to)))
    .toEqual(['# Sources of hallucination', '## Lack of context'])
  expect(above(withMetadata)).toEqual(['none', 'full'])
})

// --- 0.24.1: headings read off the editor's syntax tree answer exactly what the text parse did ----

function treeState(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ extensions: markdownDialect() }), headingSpacing] })
}

test('tree-based spacing stays equal to the text parse across edits and on random documents', () => {
  const pieces = ['# H', '## Sub', 'prose', '', '- item', '  cont', '```', '---', 'Title', '====', '> quote', '   ', '1. one']
  let seed = 7
  const next = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  for (let round = 0; round < 60; round++) {
    const text = Array.from({ length: 4 + next(12) }, () => pieces[next(pieces.length)]).join('\n')
    let state = treeState(text)
    for (let edit = 0; edit < 3; edit++) {
      const at = next(state.doc.length + 1)
      state = state.update({ changes: { from: at, insert: pieces[next(pieces.length)]! + (next(2) ? '\n' : '') } }).state
      expect(headingSpacingOfState(state)).toEqual(headingSpacingOf(state.doc.toString()))
    }
  }
})

test('the heading-spacing field follows a typed edit', () => {
  let state = treeState('text\n\nmore')
  state = state.update({ changes: { from: 0, insert: '## ' } }).state
  const provided = state.facet(EditorView.decorations).flatMap((source) => typeof source === 'function' ? [] : [source])
  expect(provided.flatMap((set) => flatten(set)).map((line) => line.cls)).toEqual(['wf-heading-tail'])
})
