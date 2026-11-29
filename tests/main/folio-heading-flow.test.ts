import { expect, test } from 'bun:test'
import { continuesChip, folioHeadingFlow, type FlowPartInput } from '../../src/shared/folio-heading-flow'
import type { PartHeadingMode } from '../../src/shared/folio-part-title'
import { pluralisedSummary } from '../../src/renderer/src/plan/plan-view-model'

type H = { level: number; text: string; line: number }
const part = (path: string, title: string, levels: Array<[number, string]>, extra: { mode?: PartHeadingMode; frontMatter?: boolean } = {}): FlowPartInput<H> => ({
  path, title, mode: extra.mode ?? 'own', frontMatter: extra.frontMatter,
  headings: levels.map(([level, text], at) => ({ level, text, line: at * 4 + 1 })),
})

test('rows put a mark before each file, then its row, then its headings; the first contents part always opens a chapter', () => {
  const flow = folioHeadingFlow([part('a.md', 'A', [[3, 'A'], [4, 'x']]), part('b.md', 'B', [[2, 'B']]), part('c.md', 'C', [[2, 'C']])])
  expect(flow.chapterLevel).toBe(2)
  expect(flow.parts[0].role).toBe('chapter')
  expect(flow.rows.map((row) => `${row.kind}:${row.partIndex}${row.kind === 'heading' ? ':' + row.depth : ''}`)).toEqual([
    'mark:0', 'part:0', 'heading:0:1', 'mark:1', 'part:1', 'mark:2', 'part:2',
  ])
})

test('the continues chip: "continues 2 · Kapitola 2" on a part that nests, none on chapters or front matter', () => {
  const flow = folioHeadingFlow([
    part('pred.md', 'Předmluva', [], { frontMatter: true }),
    part('k1.md', 'Kapitola 1', [[2, 'Kapitola 1']]),
    part('k2.md', 'Kapitola 2', [[2, 'Kapitola 2']]),
    part('berlin-a-kay.md', 'Berlin a Kay', [[3, 'Berlin a Kay']]),
    part('k3.md', 'Kapitola 3', [[2, 'Kapitola 3']]),
  ])
  expect(flow.parts.map((_, index) => continuesChip(flow, index))).toEqual([null, null, null, 'continues 2 \u00b7 Kapitola 2', null])
})

test('the counts line: parts and chapters in the contents (translation and Pangram shapes), front matter counted apart', () => {
  const translation = folioHeadingFlow([
    part('k1.md', 'Kapitola 1', [[2, 'Kapitola 1']]), part('k2.md', 'Kapitola 2', [[2, 'Kapitola 2']]), part('b.md', 'Berlin a Kay', [[3, 'Berlin a Kay']]),
    part('k3.md', 'Kapitola 3', [[2, 'Kapitola 3']]), part('d.md', 'Doslov', [[2, 'Doslov']]),
  ])
  const sum = (parts: number, frontMatter?: number, unwritten = 0) => ({ parts, written: parts - unwritten, unwritten, words: 0, ...(frontMatter ? { frontMatter } : {}) })
  expect(pluralisedSummary(sum(5), translation.chapters)).toBe('5 parts')
  expect(pluralisedSummary(sum(13, undefined, 2))).toBe('13 parts, 2 not written yet')
  const pangram = folioHeadingFlow([
    part('t.md', 'Pangram evaluation', [], { frontMatter: true }), part('s.md', 'Summary', [[1, 'Summary']]), part('d.md', 'Details', [[1, 'Details']]),
    part('r.md', 'Full reference list', [[2, 'Full reference list']]),
  ])
  expect(pluralisedSummary(sum(3, 1), pangram.chapters)).toBe('1 front matter \u00b7 3 parts')
})
