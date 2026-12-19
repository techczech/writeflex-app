import { expect, test } from 'bun:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { baseExtensions } from '../../src/renderer/src/editor/setup'
import { livePreview } from '../../src/renderer/src/editor/live-preview'
import {
  concealedMarkupRanges,
  editorViewMode,
  editorViewModeOf,
  nextEditorViewMode,
  normaliseEditorViewMode,
  setEditorViewMode,
} from '../../src/renderer/src/editor/view-mode'

const DOC = '# Heading\n\nA **bold** word, [label](https://example.test), `code`, and ~~gone~~.\n\n> quote\n\n- list item\n'

function state(doc = DOC): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      ...baseExtensions({ onDocChanged: () => {} }),
      livePreview({ assetBaseUrl: () => '' }),
    ],
  })
}

function textAtRanges(current: EditorState): string[] {
  return concealedMarkupRanges(current).map(({ from, to }) => current.doc.sliceString(from, to))
}

// The mode round trip leaving the text byte-identical is asserted on disk in the gate spec
// tests/e2e/view-modes.spec.ts:31; that every mark is exposed in Markup and Raw is asserted only here.
test('Markup and Raw expose all source marks', () => {
  const initial = state()
  const markup = initial.update({ effects: setEditorViewMode.of('markup') }).state
  expect(editorViewModeOf(markup)).toBe('markup')
  expect(concealedMarkupRanges(markup)).toEqual([])

  const raw = markup.update({ effects: setEditorViewMode.of('raw') }).state
  expect(editorViewModeOf(raw)).toBe('raw')
  expect(concealedMarkupRanges(raw)).toEqual([])
})

test('persisted mode values default safely and the status control cycles in grammar order', () => {
  expect(normaliseEditorViewMode(undefined)).toBe('clean')
  expect(normaliseEditorViewMode('unknown')).toBe('clean')
  expect(normaliseEditorViewMode('raw')).toBe('raw')
  expect(nextEditorViewMode('clean')).toBe('markup')
  expect(nextEditorViewMode('markup')).toBe('raw')
  expect(nextEditorViewMode('raw')).toBe('clean')
})

// ---- <kbd> key caps (onboarding ticket 05) ----

test('an unpaired or attributed <kbd> tag stays visible source', () => {
  expect(textAtRanges(state('Press <kbd>⌘K now.\n\nx'))).toEqual([])
  expect(textAtRanges(state('Press <kbd class="x">⌘K</kbd> now.\n\nx'))).toEqual([])
})
