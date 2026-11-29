import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Workspace } from '../../src/main/workspace'
import { exportBundle, exportDocument } from '../../src/main/export'
import { folioPlace } from '../../src/main/folio-place'
import { folioPieces } from '../../src/main/folio'
import { exportCollectionDirFor, type ExportDirApi } from '../../src/renderer/src/app/export-collection-dir'

let root: string, out: string, ws: Workspace
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'wf-ftitle-')); out = await mkdtemp(join(tmpdir(), 'wf-ftitle-out-')); ws = new Workspace(root) })
afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(out, { recursive: true, force: true }) })
async function put(path: string, content: string) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), content) }
const contents = (html: string): string[] => [...html.matchAll(/<a class="nav-link ((?:level-\d|piece-link))" href="#[^"]*">([^<]*)<\/a>/g)].map((m) => `${m[1]} ${m[2]}`)

// Defect 1: the sheet bundled the nearest ancestor Collection, not the Folio, for a part under a subfolder.
function api(): ExportDirApi {
  return {
    folioDirOf: async (path) => (await folioPlace(ws, path))?.dir ?? null,
    hasManifest: async (dir) => (await folioPieces(ws, dir)) !== null,
    // What the renderer's collectionDirFor answers for a part in `report/evidence`: its own folder.
    collectionDirFor: async (path) => path.slice(0, path.lastIndexOf('/')),
  }
}
async function realFolio(): Promise<void> {
  await put('report/_report-structure.json', JSON.stringify({ schema_version: 1, content_root: 'contents', title_matter: 'contents/00-frontmatter.md', files: [{ path: '01-summary.md' }, { path: '02-report.md' }, { path: 'evidence/passage.md' }] }))
  await put('report/_report_INDEX.md', '# Report index\n')
  await put('report/contents/00-frontmatter.md', '---\ntitle: The Report\n---\nFront words.\n')
  await put('report/contents/01-summary.md', '# Summary\n\nSummary text.\n')
  await put('report/contents/02-report.md', '# Full report\n\nReport text.\n')
  await put('report/contents/evidence/passage.md', '# Passage\n\nPassage text.\n')
}
test('Folio export uses the entire running order from its Index Note or any open part', async () => {
  await realFolio()
  const paths = ['report/_report_INDEX.md', 'report/contents/01-summary.md', 'report/contents/02-report.md', 'report/contents/evidence/passage.md']
  for (const active of paths) {
    const dir = await exportCollectionDirFor(active, api())
    expect(dir).toBe('report')
    const result = await exportBundle(ws, { dir, format: 'html', target: join(out, 'r.html') })
    const html = await readFile(result.target, 'utf8')
    expect(result.pieces).toBe(3)
    const order = ['Summary text.', 'Report text.', 'Passage text.'].map((t) => html.indexOf(t))
    expect(order.every((i) => i > -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  }
})
test('a piece in no Folio keeps the nearest Collection', async () => {
  await put('loose/a.md', '# A\n')
  expect(await exportCollectionDirFor('loose/a.md', api())).toBe('loose')
})

test('a piece exported as HTML has one title, while authored sections stay in its contents', async () => {
  const markdown = '# Offer for researchers\n\nIntro.\n\n## Access\n\nText.\n\n### Training\n\nMore.\n'
  const options = [
    { titleBlock: true, frontPage: false },
    { titleBlock: false, frontPage: true },
    { titleBlock: false, frontPage: false },
  ]
  await put('offer.md', markdown)
  for (const html of options) {
    const result = await exportDocument(ws, { path: 'offer.md', format: 'html', target: join(out, 'offer.html'), html })
    const output = await readFile(result.target, 'utf8')
    const onCover = output.match(/<h1 class="front-page-title">Offer for researchers<\/h1>/g) ?? []
    const inBody = output.match(/<h1 id="[^"]+"[^>]*>Offer for researchers<\/h1>/g) ?? []
    expect(onCover).toHaveLength(html.frontPage ? 1 : 0)
    expect(inBody).toHaveLength(html.titleBlock || html.frontPage ? 0 : 1)
    if (html.titleBlock) expect(output).toContain('<h1>Offer for researchers</h1>')
    expect(contents(output)).toEqual(['level-1 Access', 'level-2 Training'])
    const anchor = /<h2 id="([^"]+)"[^>]*>Access<\/h2>/.exec(output)?.[1]
    expect(anchor).toBeDefined()
    expect(output).toContain('href="#' + anchor + '">Access</a>')
    expect(output).toContain('Training</h3>')
  }

  await put('offer.md', '---\ntitle: Offer\n---\n# Something else\n\n## Access\n')
  const result = await exportDocument(ws, { path: 'offer.md', format: 'html', target: join(out, 'offer.html'), html: { titleBlock: true } })
  const output = await readFile(result.target, 'utf8')
  expect(output).toMatch(/<h1[^>]*>Something else<\/h1>/)
  expect(contents(output)).toEqual(['level-1 Something else', 'level-2 Access'])
})
test('the Folio title is not a contents entry, with the cover on or off', async () => {
  await realFolio()
  for (const frontPage of [true, false]) {
    const result = await exportBundle(ws, { dir: 'report', format: 'html', target: join(out, `f${frontPage}.html`), html: { frontPage } })
    const html = await readFile(result.target, 'utf8')
    expect(contents(html).some((row) => row.includes('The Report'))).toBe(false)
    expect(contents(html).map((r) => r.replace(/^\S+ /, ''))).toEqual(['Summary', 'Full report', 'Passage'])
  }
})
test('the old rule (nearest ancestor folder) named the part\'s own subfolder, which is not the Folio', async () => {
  await realFolio()
  const old = await api().collectionDirFor('report/contents/evidence/passage.md')
  expect(old).toBe('report/contents/evidence')
  expect(await folioPieces(ws, old)).toBeNull() // no manifest there: the sheet found no Folio to bundle
})
