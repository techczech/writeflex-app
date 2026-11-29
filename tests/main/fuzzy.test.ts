import { test, expect } from 'bun:test'
import { fuzzyScore, fuzzyFilter, prepareFuzzyScore } from '../../src/renderer/src/fuzzy'

test('empty query returns input order, limited', () => {
  expect(fuzzyFilter('', ['a.md', 'b.md'], 1)).toEqual(['a.md'])
})

test('prepared ranking folds mixed case and accents while preserving original segment positions', () => {
  const scoreCandidate = prepareFuzzyScore('B á')
  expect(scoreCandidate('Á-B')).toBe(8)
  expect(scoreCandidate('A_B')).toBe(8)
  expect(scoreCandidate('Áb')).toBe(5)
  expect(scoreCandidate('A/Ç')).toBeNull()
  expect(fuzzyScore('ab', 'a\u0301-b')).toBe(4)
})
