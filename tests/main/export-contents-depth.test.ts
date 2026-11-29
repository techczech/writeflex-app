import { expect, test } from 'bun:test'
import { exportDocumentRequest } from '../../src/main/export-ipc'
import type { HtmlDocumentData } from '../../src/shared/markdown/html-document'
import { htmlOutline, toHtml } from '../../src/shared/markdown/to-html'
import { readDocument } from '../../src/shared/markdown/model'
import {
  DEFAULT_EXPORT_SHEET_OPTIONS,
  exportPresetChoice,
  htmlExportOptions,
  loadExportPresetLastUsed,
  saveExportPresetLastUsed,
} from '../../src/renderer/src/components/export-sheet-options'
import { createExportPresetState, shippedExportPresetSettings, snapshotExportPresetLastUsed } from '../../src/shared/export-presets'

const FIVE_LEVELS = [
  '# One', '', '## Two', '', '#### Jumped to four', '', '##### Five', '', '### Three', '', '###### Six', '',
].join('\n')

function render(tocDepth?: number): { html: string; nav: string[] } {
  const outline = htmlOutline(readDocument(FIVE_LEVELS), '')
  const data: HtmlDocumentData = {
    frontmatter: {},
    outline,
    metadata: { title: 'Deep', description: null, purpose: null, status: null, modified: 0, words: 0 },
  }
  const html = toHtml(FIVE_LEVELS, { standalone: true, documentData: data, ...(tocDepth === undefined ? {} : { tocDepth }) }).html
  return { html, nav: [...html.matchAll(/<a class="nav-link (level-\d)" href="#[^"]*">([^<]*)<\/a>/g)].map((m) => `${m[1]} ${m[2]}`) }
}

test('a depth that is not 1-6 is not a choice', () => {
  const { nav } = render(9)
  expect(nav).toHaveLength(4)
})

test('the IPC payload validates tocDepth', () => {
  const base = { path: 'p.md', format: 'html', target: '/tmp/p.html' }
  expect(exportDocumentRequest({ ...base, html: { tocDepth: 5 } }).html).toEqual({ tocDepth: 5 })
  expect(() => exportDocumentRequest({ ...base, html: { tocDepth: 7 } })).toThrow()
  expect(() => exportDocumentRequest({ ...base, html: { tocDepth: 2.5 } })).toThrow()
})

test('the sheet saves the chosen depth with its last-used choice and reloads it', () => {
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
  const options = { ...DEFAULT_EXPORT_SHEET_OPTIONS, tocDepth: 6 }
  const state = { ...createExportPresetState(shippedExportPresetSettings(), null), choice: exportPresetChoice('html', options) }
  saveExportPresetLastUsed('/ws', snapshotExportPresetLastUsed(state), storage)
  const loaded = loadExportPresetLastUsed('/ws', storage)
  expect(loaded?.choice.tocDepth).toBe(6)
  expect(htmlExportOptions({ ...DEFAULT_EXPORT_SHEET_OPTIONS, tocDepth: 6 }).tocDepth).toBe(6)
  expect('tocDepth' in htmlExportOptions(DEFAULT_EXPORT_SHEET_OPTIONS)).toBe(false)
})
