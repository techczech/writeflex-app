import { afterEach, beforeEach, expect, test } from 'bun:test'
// jszip is the zip library `docx` itself packs with; reading the package back is the honest check.
import JSZip from 'jszip'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportDocument } from '../../src/main/export'
import { Workspace } from '../../src/main/workspace'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'wf-export-word-tasks-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function documentXml(markdown: string): Promise<string> {
  await writeFile(join(root, 'draft.md'), markdown)
  const output = await exportDocument(new Workspace(root), { path: 'draft.md', format: 'docx', target: join(root, 'draft.docx') })
  const zip = await JSZip.loadAsync(await readFile(output.target))
  return zip.file('word/document.xml')!.async('string')
}

function paragraphs(xml: string): string[] {
  return xml.match(/<w:p>.*?<\/w:p>|<w:p [^>]*>.*?<\/w:p>/gs) ?? []
}

test('exported Word lists keep task boxes, nesting and numbering', async () => {
  const xml = await documentXml('- [ ] Add the restaurant script example\n- [x] Move the schema definition up\n- plain\n')
  const [open, done, plain] = paragraphs(xml)
  expect(open).toContain('☐')
  expect(open).toContain('Add the restaurant script example')
  expect(done).toContain('☑')
  // The box stands where the dot was: no bullet numbering, the bullet's own indent, a tab to the words.
  for (const item of [open, done]) {
    expect(item).not.toContain('<w:numPr>')
    expect(item).toMatch(/<w:ind w:left="720" w:hanging="360"\/>/)
    expect(item).toContain('<w:tab/>')
  }
  expect(plain).toContain('<w:numPr>')
  expect(plain).not.toMatch(/[☐☑]/)

  const nested = await documentXml('- [ ] parent\n  - [x] child\n\n1. [ ] numbered\n')
  const [parent, child, numbered] = paragraphs(nested)
  expect(parent).toMatch(/w:left="720"/)
  expect(child).toMatch(/<w:ind w:left="1440" w:hanging="360"\/>/)
  expect(child).toContain('☑')
  expect(numbered).toContain('<w:numPr>')
  expect(numbered).toContain('☐ ')
})
