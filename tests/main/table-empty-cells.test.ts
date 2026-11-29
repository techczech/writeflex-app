import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportDocument } from '../../src/main/export'
import { Workspace } from '../../src/main/workspace'
// jszip is the zip library `docx` itself packs with; reading the package back is the honest check.
import JSZip from 'jszip'
import { clipboardPayload } from '../../src/main/clipboard'
import { externalLinksOnly } from '../../src/shared/markdown/external-links'
import { eachInline, readDocument, type Block, type Inline } from '../../src/shared/markdown/model'
import { toHtml } from '../../src/shared/markdown/to-html'
import { toPlain } from '../../src/shared/markdown/to-plain'

// The table reader seam (src/shared/markdown/model.ts): every row has one cell per column, an empty
// cell included, the table is as wide as its widest row so no cell is left out, and each output
// format keeps every cell in its place. Before this, `| 1 | | 3 |` was
// read as two cells and "3" came out under the second column everywhere.

type Table = Extract<Block, { kind: 'table' }>
function table(markdown: string): Table {
  const found = readDocument(markdown).blocks.find((block): block is Table => block.kind === 'table')
  if (!found) throw new Error(`not read as a table:\n${markdown}`)
  return found
}
/** A cell as the text a reader sees; code is marked so a code cell cannot pass as plain text. */
const cellText = (cell: Inline[]): string => cell.map((part): string =>
  part.kind === 'text' ? part.text : part.kind === 'code' ? `\`${part.text}\`` : 'children' in part ? cellText(part.children) : `<${part.kind}>`).join('')
const grid = (markdown: string): string[][] => { const read = table(markdown); return [read.header, ...read.rows].map((row) => row.map(cellText)) }
const HEAD = '| A | B | C |\n|---|---|---|\n'
/** The body rows of a three-column table holding these row lines. */
const body = (...lines: string[]): string[][] => grid(HEAD + lines.join('\n')).slice(1)

test('an escaped pipe is cell text, in prose and in inline code, and never a delimiter', () => {
  expect(body('| a \\| b | | 3 |')).toEqual([['a | b', '', '3']])
  expect(table(`${HEAD}| \`a\\|b\` | | 3 |`).rows[0].map((cell) => cell.map((part) => part.kind))).toEqual([['code'], [], ['text']])
  // GFM (and this parser) split a cell at an UNESCAPED pipe even inside backticks; the reader follows
  // the parser, so the row is one cell longer than the header: all four cells are kept.
  expect(grid(`${HEAD}| \`a|b\` | 2 | 3 |`)).toEqual([['A', 'B', 'C', ''], ['`a', 'b`', '2', '3']])
})

test('a row longer than the header keeps every cell, and the header and the other rows are padded to match', () => {
  expect(grid(`${HEAD}| 1 | 2 | 3 | 4 | 5 |`)).toEqual([['A', 'B', 'C', '', ''], ['1', '2', '3', '4', '5']])
  expect(grid(`${HEAD}| | 2 | 3 | 4 |`)).toEqual([['A', 'B', 'C', ''], ['', '2', '3', '4']])
  expect(grid(`${HEAD}| 1 | 2 | 3 |\n| 4 |\n| 5 | 6 | 7 | 8 |\n| | | 9 |`)).toEqual([['A', 'B', 'C', ''], ['1', '2', '3', ''], ['4', '', '', ''], ['5', '6', '7', '8'], ['', '', '9', '']])
  // the added header cells are empty cells, and the added columns have no alignment of their own
  const read = table('| A | B |\n|:-:|--:|\n| 1 | 2 | 3 | 4 |\n')
  expect(read.header).toEqual([[{ kind: 'text', text: 'A' }], [{ kind: 'text', text: 'B' }], [], []])
  expect(read.alignments).toEqual(['centre', 'right', null, null])
  // a table whose rows all fit the header is untouched: the alignments are the delimiter row's own
  expect(table('| A | B |\n|:-:|--:|\n| 1 | 2 |\n| 3 |\n').alignments).toEqual(['centre', 'right'])
})

test('an empty header cell keeps its column, and alignment stays with the column it was written for', () => {
  const read = table('| A | | C |\n|:--|:-:|--:|\n| 1 | | 3 |\n| | 2 | |\n')
  expect(read.header.map(cellText)).toEqual(['A', '', 'C'])
  expect(read.alignments).toEqual(['left', 'centre', 'right'])
  expect(read.rows.map((row) => row.map(cellText))).toEqual([['1', '', '3'], ['', '2', '']])
  expect(grid('| | B |\n|---|---|\n| 1 | 2 |')).toEqual([['', 'B'], ['1', '2']])
  expect(grid('| A | |\n|---|---|\n| 1 | 2 |')).toEqual([['A', ''], ['1', '2']])
  expect(grid('| | |\n|---|---|\n| 1 | 2 |')).toEqual([['', ''], ['1', '2']])
  // third column right-aligned in the HTML, with the empty cell standing in the second
  const { html } = toHtml('| A | | C |\n|:--|:-:|--:|\n| 1 | | 3 |\n')
  expect(html).toMatch(/<td style="[^"]*text-align:center;?[^"]*"><\/td><td style="[^"]*text-align:right;?[^"]*">3<\/td>/)
})

test('a table inside a quote or a list item keeps its empty cells', () => {
  const quoted = readDocument('> | A | B |\n> |---|---|\n> | 1 | |\n> | | 2 |\n').blocks[0]
  expect(quoted.kind === 'quote' && quoted.children[0].kind === 'table' ? quoted.children[0].rows.map((row) => row.map(cellText)) : null).toEqual([['1', ''], ['', '2']])
  const listed = readDocument('- | A | B |\n  |---|---|\n  | | 2 |\n').blocks[0]
  const inItem = listed.kind === 'list' ? listed.items[0].children[0] : null
  expect(inItem && inItem.kind === 'table' ? inItem.rows.map((row) => row.map(cellText)) : null).toEqual([['', '2']])
})

test('a table with no empty cell is read exactly as before: the same model, cell for cell', () => {
  expect(readDocument('| Left | Mid | Right |\n|:--|:-:|--:|\n| **b** | `c` | [l](https://example.com) |\n| x \\| y | 2 | 3 |\n').blocks).toEqual([{
    kind: 'table',
    alignments: ['left', 'centre', 'right'],
    header: [[{ kind: 'text', text: 'Left' }], [{ kind: 'text', text: 'Mid' }], [{ kind: 'text', text: 'Right' }]],
    rows: [
      [[{ kind: 'strong', children: [{ kind: 'text', text: 'b' }] }], [{ kind: 'code', text: 'c' }], [{ kind: 'link', href: 'https://example.com', children: [{ kind: 'text', text: 'l' }] }]],
      [[{ kind: 'text', text: 'x | y' }], [{ kind: 'text', text: '2' }], [{ kind: 'text', text: '3' }]],
    ],
  }])
  expect(toPlain('| Column | Another |\n| --- | --- |\n| **bold** | plain |\n')).toBe('Column\tAnother\nbold\tplain\n')
})

const GAPS = '| A | B | C |\n|---|---|---|\n| 1 | | 3 |\n| | 5 | |\n'

const LONG = '| A | B |\n|---|--:|\n| 1 | 2 | beyond |\n| 4 | 5 |\n'

test('clipboard: the rich copy keeps the empty cell in its HTML, RTF and plain flavours; the Markdown copy is the writer\'s own bytes', async () => {
  const rich = (await clipboardPayload(GAPS, 'rich')).payload
  expect(rich.html).toBe(toHtml(GAPS, { images: 'omit' }).html)
  expect(rich.html).toMatch(/<td[^>]*>1<\/td><td[^>]*><\/td><td[^>]*>3<\/td>/)
  expect(rich.text).toBe('A\tB\tC\n1\t\t3\n\t5\t\n')
  expect(rich.rtf).toMatch(/\\fs\d+ 1\\cell\\pard\\intbl\\fs\d+ \\cell\\pard\\intbl\\fs\d+ 3\\cell/)
  expect((await clipboardPayload(GAPS, 'markdown')).payload.text).toBe(GAPS)
})

test('the walkers over a model pass through empty cells: external links only, and every inline', () => {
  const document = readDocument('| A | B |\n|---|---|\n| [in](<Note.md>) | |\n| | [out](https://example.com) |\n')
  const flattened = externalLinksOnly(document).blocks[0]
  expect(flattened.kind === 'table' ? flattened.rows.map((row) => row.map((cell) => cell.length)) : null).toEqual([[1, 0], [0, 1]])
  const kinds: string[] = []
  eachInline(document.blocks, (part) => kinds.push(part.kind))
  expect(kinds.filter((kind) => kind === 'link')).toHaveLength(2)
})

test('copy and export keep each field in the column the writer typed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-table-exports-'))
  try {
    const workspace = new Workspace(root)
    const fixtures = [
      { markdown: GAPS, cells: [['A', 'B', 'C'], ['1', '', '3'], ['', '5', '']] },
      { markdown: LONG, cells: [['A', 'B', ''], ['1', '2', 'beyond'], ['4', '5', '']] },
    ]
    for (const { markdown, cells } of fixtures) {
      await writeFile(join(root, 'table.md'), markdown)
      const copy = (await clipboardPayload(markdown, 'rich')).payload
      expect(readHtmlTable(copy.html!)).toEqual(cells)
      expect(copy.text).toBe(cells.map(row => row.join('\t')).join('\n') + '\n')
      const rtfRows = copy.rtf!.split('\\row').slice(0, -1)
      expect(rtfRows.map(row => row.match(/\\cellx\d+/g)?.length)).toEqual([3, 3, 3])
      expect(rtfRows.map(row => [...row.matchAll(/\\pard\\intbl\\fs\d+ (.*?)\\cell(?!x)/g)]
        .map(cell => cell[1].replace(/^\{\\b (.*)\}$/, '$1')))).toEqual(cells)

      const htmlPath = join(root, 'written.html')
      await exportDocument(workspace, { path: 'table.md', format: 'html', target: htmlPath })
      const html = await readFile(htmlPath, 'utf8')
      expect(readHtmlTable(html)).toEqual(cells)
      expect(html).toMatch(/class="wf-table-region table-scroll">\s*<table/)
      expect([...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/gs)].map(cell => cell[1])).toEqual(cells[0])
      if (markdown === LONG) expect(html).toMatch(/<td style="[^"]*text-align:right;?[^"]*">2<\/td><td style="(?![^"]*text-align)[^"]*">beyond<\/td>/)

      const docxPath = join(root, 'written.docx')
      await exportDocument(workspace, { path: 'table.md', format: 'docx', target: docxPath })
      const zip = await JSZip.loadAsync(await readFile(docxPath))
      const xml = await zip.file('word/document.xml')!.async('string')
      expect([...xml.matchAll(/<w:tr\b[^>]*>.*?<\/w:tr>/gs)].map(row =>
        [...row[0].matchAll(/<w:tc>(.*?)<\/w:tc>/gs)].map(([, cell]) => {
          expect(cell).toMatch(/<w:p[ >]/)
          return [...cell.matchAll(/<w:t(?: [^>]*)?>(.*?)<\/w:t>/g)].map(run => run[1]).join('')
        }),
      )).toEqual(cells)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function readHtmlTable(html: string): string[][] {
  return [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) =>
    [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(cell => cell[1]))
}

test('HTML puts blank, missing and optional-pipe fields in the correct columns', () => {
  const rows: Array<[string, string[]]> = [
    ['| 1 | | 3 |', ['1', '', '3']],
    ['| | 2 | 3 |', ['', '2', '3']],
    ['| 1 | 2 | |', ['1', '2', '']],
    ['| 1 | | |', ['1', '', '']],
    ['| | | 3 |', ['', '', '3']],
    ['| | | |', ['', '', '']],
    ['| 1 || 3 |', ['1', '', '3']],
    ['|     | 2 | 3 |', ['', '2', '3']],
    ['| 1 |\t\t| 3 |', ['1', '', '3']],
    ['| 1 | 2 |      |', ['1', '2', '']],
    ['1 | | 3', ['1', '', '3']],
    ['1 | | 3 |', ['1', '', '3']],
    ['| 1 | | 3', ['1', '', '3']],
    ['1 | 2 |', ['1', '2', '']],
    ['1 | |', ['1', '', '']],
    [' | 2 | 3', ['2', '3', '']],
    ['| 1 |', ['1', '', '']],
    ['| 1 | 2 |', ['1', '2', '']],
    ['|', ['', '', '']],
  ]
  for (const [row, expected] of rows) {
    expect(readHtmlTable(toHtml(HEAD + row).html), row).toEqual([['A', 'B', 'C'], expected])
  }
  const pipeFree = 'A | B\n--- | ---\n1 | \n | 2\n| | 2\n'
  expect(readHtmlTable(toHtml(pipeFree).html)).toEqual([['A', 'B'], ['1', ''], ['2', ''], ['', '2']])
})
