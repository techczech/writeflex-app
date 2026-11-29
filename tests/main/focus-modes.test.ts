import { expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import {
  breakupCacheStats,
  breakupDecorations,
  focusCompartment,
  focusExtension,
  getFocusConfig,
  normaliseFocusMode,
  normaliseLeadStyle,
  overlapsFindMatch,
} from '../../src/renderer/src/editor/focus-modes'

// Browser and Electron journeys exercise the rendered focus modes. These cases preserve the
// breakup cache, Find overlap boundary and settings normalisation.

const TWO_PARAS = 'One here. Two there.\n\nThird now. Fourth ends.'

// The breakup field's decorations, flattened for inspection: [from, to, class] per mark/widget.
const flattenBreakup = (deco: DecorationSet): Array<{ from: number; to: number; cls: string }> => {
  const out: Array<{ from: number; to: number; cls: string }> = []
  deco.between(0, Number.MAX_SAFE_INTEGER, (from, to, value) => {
    out.push({ from, to, cls: (value.spec as { class?: string }).class ?? '' })
  })
  return out
}
const activeFroms = (deco: DecorationSet): number[] =>
  flattenBreakup(deco).filter((mark) => mark.cls.includes('wf-break-active')).map((mark) => mark.from)

test('breakup re-segments only on doc change; caret moves reuse the cached spec', () => {
  const state = EditorState.create({
    doc: TWO_PARAS,
    extensions: [focusCompartment.of(focusExtension('breakup', 'contrast'))],
  })
  const afterCreate = breakupCacheStats.segmentations
  expect(activeFroms(breakupDecorations(state)!)).toEqual([0]) // caret at 0 → sentence 1 active

  // Selection-only transaction: NO re-segmentation; the active mark moves to sentence 3 (from 22).
  const moved = state.update({ selection: { anchor: 25 } }).state
  expect(breakupCacheStats.segmentations).toBe(afterCreate)
  expect(activeFroms(breakupDecorations(moved)!)).toEqual([22])
  // The full decoration census is intact after the in-place swap: 4 number marks + 2 break widgets.
  expect(flattenBreakup(breakupDecorations(moved)!).filter((mark) => mark.cls.includes('wf-break-n'))).toHaveLength(4)
  expect(flattenBreakup(breakupDecorations(moved)!).filter((mark) => mark.from === mark.to)).toHaveLength(2)

  // A caret move WITHIN the active sentence changes nothing and reuses the whole value.
  const same = moved.update({ selection: { anchor: 24 } }).state
  expect(breakupCacheStats.segmentations).toBe(afterCreate)
  expect(breakupDecorations(same)).toBe(breakupDecorations(moved))

  // A doc change re-segments once and renumbers from the new text.
  const edited = same.update({ changes: { from: 0, insert: 'X' } }).state
  expect(breakupCacheStats.segmentations).toBe(afterCreate + 1)
  expect(activeFroms(breakupDecorations(edited)!)).toEqual([23]) // everything shifted by the insert
})

test('overlapsFindMatch: search hits exempt a range from dimming, touching is not overlap', () => {
  const matches = [{ from: 10, to: 15 }, { from: 40, to: 44 }]
  expect(overlapsFindMatch(matches, 0, 9)).toBe(false) // clear before
  expect(overlapsFindMatch(matches, 0, 10)).toBe(false) // touching the start is not overlap
  expect(overlapsFindMatch(matches, 15, 20)).toBe(false) // touching the end is not overlap
  expect(overlapsFindMatch(matches, 12, 13)).toBe(true) // inside a match
  expect(overlapsFindMatch(matches, 8, 11)).toBe(true) // straddles a match start
  expect(overlapsFindMatch(matches, 14, 50)).toBe(true) // spans across both
  expect(overlapsFindMatch(matches, 20, 39)).toBe(false) // the gap between matches
  expect(overlapsFindMatch([], 0, 100)).toBe(false) // Find closed: nothing exempt
})

test('focus config is readable from state and empty mode is a no-op extension', () => {
  const off = EditorState.create({ doc: 'x', extensions: [focusCompartment.of(focusExtension('', 'contrast'))] })
  expect(getFocusConfig(off)).toEqual({ mode: '', leadStyle: 'contrast' })
  const on = EditorState.create({ doc: 'x', extensions: [focusCompartment.of(focusExtension('anchored', 'bold'))] })
  expect(getFocusConfig(on)).toEqual({ mode: 'anchored', leadStyle: 'bold' })
})

test('normalisers fall back to Off / Contrast on anything unexpected', () => {
  expect(normaliseFocusMode('fade')).toBe('fade')
  expect(normaliseFocusMode('anchored')).toBe('anchored')
  expect(normaliseFocusMode('nonsense')).toBe('')
  expect(normaliseFocusMode(null)).toBe('')
  expect(normaliseLeadStyle('colour')).toBe('colour')
  expect(normaliseLeadStyle('color')).toBe('contrast')
  expect(normaliseLeadStyle(undefined)).toBe('contrast')
})
