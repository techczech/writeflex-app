import { afterEach, beforeEach, expect, test } from 'bun:test'
// jszip is the zip library `docx` itself packs with; reading the package back is the honest check.
import JSZip from 'jszip'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clipboardPayload } from '../../src/main/clipboard'
import { exportDocument } from '../../src/main/export'
import { Workspace } from '../../src/main/workspace'

let root: string
let workspace: Workspace
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wf-export-numbering-'))
  workspace = new Workspace(root)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function exported(markdown: string, format: 'html' | 'docx') {
  const path = 'list.md'
  await writeFile(join(root, path), markdown)
  const result = await exportDocument(workspace, { path, format, target: join(root, 'list.' + format) })
  return readFile(result.target)
}

/**
 * Lettered and roman lists keep their letters in every export (the locked export frame,
 * docs/design/2026-09-27-checkbox-lists/mockup/hifi-direction-1.html): HTML says `<ol type="a">`,
 * Word numbers the list in its own lowerLetter / lowerRoman format.
 */

const SOURCE = 'a. The pupil who decoded perfectly\nb. The pupil who understood\n   i. because nobody asked\n   ii. because the answer had no words yet\n'

async function wordParts(markdown: string): Promise<{ document: string; numbering: string }> {
  const zip = await JSZip.loadAsync(await exported(markdown, 'docx'))
  return {
    document: await zip.file('word/document.xml')!.async('string'),
    numbering: await zip.file('word/numbering.xml')!.async('string'),
  }
}

/** The numFmt and lvlText Word will number each numbered paragraph with, in document order. */
async function wordNumbering(markdown: string): Promise<string[]> {
  const { document, numbering } = await wordParts(markdown)
  const abstractOf = new Map([...numbering.matchAll(/<w:num w:numId="(\d+)"[^>]*>\s*<w:abstractNumId w:val="(\d+)"\/>/g)].map((m) => [m[1], m[2]]))
  const firstLevel = new Map([...numbering.matchAll(/<w:abstractNum [^>]*w:abstractNumId="(\d+)"[^>]*>(.*?)<\/w:abstractNum>/gs)].map((m) => {
    const levels = [...m[2].matchAll(/<w:lvl w:ilvl="(\d+)"[^>]*>(.*?)<\/w:lvl>/gs)].map((l) => {
      const format = /<w:numFmt w:val="([^"]+)"/.exec(l[2])?.[1]
      const text = /<w:lvlText w:val="([^"]+)"/.exec(l[2])?.[1]
      return `${format} ${text}`
    })
    return [m[1], levels]
  }))
  return [...document.matchAll(/<w:numPr><w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/g)].map((m) => {
    const levels = firstLevel.get(abstractOf.get(m[2]) ?? '') ?? []
    return levels[Number(m[1])] ?? '?'
  })
}

test('letter and Roman lists keep their markers across HTML, Word and rich copy', async () => {
  const exportRows = [
    { source: SOURCE, html: [/<ol type="a" style="[^"]*list-style-type:lower-alpha;[^"]*">/, /<ol type="i" style="[^"]*list-style-type:lower-roman;[^"]*">/],
      word: ['lowerLetter %1.', 'lowerLetter %1.', 'lowerRoman %2.', 'lowerRoman %2.'] },
    { source: 'A)  one\nB)  two\n', html: [/<ol type="A" style="[^"]*list-style-type:upper-alpha;/], word: ['upperLetter %1)', 'upperLetter %1)'] },
    { source: 'I.  One\nII.  Two\n', html: [/<ol type="I" style=/], word: ['upperRoman %1.', 'upperRoman %1.'] },
    { source: '1. one\n2. two\n', html: [/<ol style="[^"]*">/], word: ['decimal %1.', 'decimal %1.'] },
  ]
  for (const row of exportRows) {
    const html = (await exported(row.source, 'html')).toString('utf8')
    for (const format of row.html) expect(html).toMatch(format)
    expect(await wordNumbering(row.source)).toEqual(row.word)
  }

  const continued = 'C)  third\nD)  fourth\n'
  expect((await exported(continued, 'html')).toString('utf8')).toMatch(/<ol type="A" start="3" style="[^"]*list-style-type:upper-alpha;/)
  expect((await wordParts('c. third\nd. fourth\n')).document).toContain('(continuing from c)')

  const path = 'list.md'
  await writeFile(join(root, path), SOURCE)
  const payload = (await clipboardPayload((await workspace.readFile(path)).content, 'rich', { workspace, path })).payload
  expect(payload.text).toContain('a. The pupil who decoded perfectly')
  expect(payload.text).toContain('  ii. because the answer had no words yet')
  expect(payload.rtf).toContain('b.\\tab ')
  expect((await clipboardPayload('A)  one\nB)  two\n', 'plain', { workspace, path })).payload.text).toContain('B) two')
})
