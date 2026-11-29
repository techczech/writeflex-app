import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareMakeFolio } from '../../src/main/folio-conversion'
import { Workspace } from '../../src/main/workspace'
import { FOLIO_CONFIRM_FALLBACK, folioConfirmSummary, folioConfirmSummaryFromDraft } from '../../src/shared/folio-confirm-summary'

test('zero pieces', () => {
  expect(folioConfirmSummary([])).toBe('This folder has no pieces yet. The Folio starts empty.')
})
test('nested path shows the bare name', () => {
  expect(folioConfirmSummary(['parts/02 Methods.md']).split('\n')[1]).toBe('1. 02 Methods')
})
test('a non-.md name is unchanged', () => {
  expect(folioConfirmSummary(['notes.txt']).split('\n')[1]).toBe('1. notes.txt')
})
test('bad draft falls back without a list', () => {
  expect(folioConfirmSummaryFromDraft('not json')).toBe(FOLIO_CONFIRM_FALLBACK)
  expect(folioConfirmSummaryFromDraft('{"files":3}')).toBe(FOLIO_CONFIRM_FALLBACK)
  expect(folioConfirmSummaryFromDraft('{"files":[{"path":1}]}')).toBe(FOLIO_CONFIRM_FALLBACK)
})

test('Make a Folio previews the drafted file order with a bounded list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-folio-confirm-'))
  try {
    const dir = join(root, 'book', 'contents')
    await mkdir(dir, { recursive: true })
    const ws = new Workspace(root)
    const first = '01 ' + 'a'.repeat(100)
    await writeFile(join(dir, first + '.md'), '# Opening\n')

    const preview = async () => {
      const { draft, warning } = await prepareMakeFolio(ws, 'book')
      return folioConfirmSummaryFromDraft(draft, warning).split('\n')
    }
    const [intro, line] = await preview()
    expect(intro).toBe('1 piece will go into the Folio:')
    expect(line).toHaveLength(60)
    expect(line).toMatch(/^1\. 01 a+…$/)

    let nextPart = 2
    for (const [count, more] of [[8, []], [9, ['and 1 more.']], [12, ['and 4 more.']]] as const) {
      for (; nextPart <= count; nextPart++) {
        const name = String(nextPart).padStart(2, '0') + ' Part'
        await writeFile(join(dir, name + '.md'), '# ' + name + '\n')
      }
      expect(await preview()).toEqual([
        count + ' pieces will go into the Folio, in this order:',
        line,
        ...Array.from({ length: 7 }, (_, i) => (i + 2) + '. 0' + (i + 2) + ' Part'),
        ...more,
      ])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
