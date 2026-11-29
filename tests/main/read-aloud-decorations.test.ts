import { expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { effectiveFocusMode } from '../../src/renderer/src/editor/focus-modes'
import {
  readAloudCompartment,
  readAloudDecorations,
  readAloudExtension,
  readAloudRanges,
  setReadAloud,
} from '../../src/renderer/src/editor/read-aloud'
import { projectSpeakable, sourceOffsetAt } from '../../src/renderer/src/editor/speakable'

test('segment-marking modes are suppressed while the voice speaks', () => {
  expect(effectiveFocusMode('sentence', true)).toBe('')
  expect(effectiveFocusMode('segment', true)).toBe('')
  expect(effectiveFocusMode('breakup', true)).toBe('')
})

test('anchored reading combines untouched', () => {
  expect(effectiveFocusMode('anchored', true)).toBe('anchored')
})

test('fade combines and survives, re-anchored by the caller', () => {
  expect(effectiveFocusMode('fade', true)).toBe('fade')
})

test('nothing is suppressed when the voice is not speaking', () => {
  for (const mode of ['', 'fade', 'sentence', 'segment', 'breakup', 'anchored'] as const) {
    expect(effectiveFocusMode(mode, false)).toBe(mode)
  }
})

function stateHarness(doc: string): {
  view: EditorView
  state: () => EditorState
  update: (spec: TransactionSpec) => void
} {
  let state = EditorState.create({
    doc,
    extensions: [readAloudCompartment.of(readAloudExtension)],
  })
  const view = {
    get state() {
      return state
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
  } as unknown as EditorView
  return {
    view,
    state: () => state,
    update: (spec) => {
      state = state.update(spec).state
    },
  }
}

function decorationClasses(state: EditorState): string[] {
  const classes: string[] = []
  readAloudDecorations(state).between(0, state.doc.length, (_from, _to, value) => {
    const spec = value.spec as { class?: string; attributes?: { class?: string } }
    classes.push(spec.class ?? spec.attributes?.class ?? '')
  })
  return classes
}

test('the highlighted sentence equals its true source range after stripped inline Markdown', () => {
  const source = [
    'Opening context.',
    '',
    'This *first sentence* cites [[target|a wikilink]] and [a normal link](https://example.com). The true second sentence is here.',
  ].join('\n')
  const paragraphFrom = source.indexOf('This')
  const sentenceFrom = source.indexOf('The true second')
  const speakable = projectSpeakable(
    source.slice(paragraphFrom),
    { announce: 'silent' },
    paragraphFrom,
  )
  const spokenSentenceFrom = speakable.text.indexOf('The true second')
  const mapped = sourceOffsetAt(speakable, spokenSentenceFrom)
  const harness = stateHarness(source)
  setReadAloud(harness.view, mapped)

  let spokenCursor = 0
  for (const piece of speakable.pieces) {
    expect(piece.spokenFrom).toBe(spokenCursor)
    if (piece.sourceFrom !== piece.sourceTo) {
      expect(piece.spokenTo - piece.spokenFrom).toBe(piece.sourceTo - piece.sourceFrom)
    } else {
      for (let index = piece.spokenFrom; index < piece.spokenTo; index++) {
        expect(sourceOffsetAt(speakable, index)).toBeNull()
      }
    }
    spokenCursor = piece.spokenTo
  }
  expect(spokenCursor).toBe(speakable.text.length)
  expect(mapped).toBe(sentenceFrom)
  expect(readAloudRanges(harness.state()).sentence).toEqual({
    from: sentenceFrom,
    to: source.length,
  })
})

test('a word outside the current sentence is not drawn', () => {
  const source = 'First sentence. Second sentence.'
  const harness = stateHarness(source)
  setReadAloud(harness.view, source.indexOf('Second'), { from: 0, to: 5 })
  expect(decorationClasses(harness.state())).not.toContain('ra-word')
})
