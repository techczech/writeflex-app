import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clipboardPayload } from '../../src/main/clipboard'
import { Workspace } from '../../src/main/workspace'

let root: string
let workspace: Workspace
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wf-copy-formatting-'))
  workspace = new Workspace(root)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function copy(markdown: string, format: 'plain' | 'rich' | 'markdown' = 'rich') {
  const path = 'draft.md'
  await writeFile(join(root, path), markdown)
  const { content } = await workspace.readFile(path)
  return (await clipboardPayload(content, format, { workspace, path })).payload
}

test('rich copy carries headings and inline formatting in a fragment', async () => {
  const { html, rtf } = await copy([
    '# One', '', '## Two', '', '###### Six', '',
    '**bold** *italic* ~~struck~~ ==marked== `code()`', '',
    'a \\*not emphasis\\* b', '', 'one  ', 'two', '',
    'Čeština — příliš žluťoučký kůň úpěl ďábelské ódy.', '',
  ].join('\n'))
  for (const heading of ['>One</h1>', '>Two</h2>', '>Six</h6>']) expect(html).toContain(heading)
  expect(html).not.toContain('id=')
  for (const fragment of ['<strong>bold</strong>', '<em>italic</em>', '<s>struck</s>', 'marked</mark>', '>code()</code>',
    'a *not emphasis* b', 'one<br />two', 'Čeština — příliš žluťoučký kůň úpěl ďábelské ódy.']) {
    expect(html).toContain(fragment)
  }
  for (const run of ['{\\b bold}', '{\\i italic}', '{\\strike struck}', '\\highlight4 marked', '{\\f1 code()}']) {
    expect(rtf).toContain(run)
  }
})

test('rich copy keeps the link destination, label and title in each rich flavour', async () => {
  const { html, rtf } = await copy(
    'A [link](https://example.com "Title"), a [reference][id] and https://bare.example.com\n\n[id]: https://ref.example.com\n',
  )
  expect(html).toContain('<a href="https://example.com" title="Title">link</a>')
  expect(html).toContain('<a href="https://ref.example.com">reference</a>')
  expect(html).toContain('<a href="https://bare.example.com">https://bare.example.com</a>')
  expect(html).not.toContain('[id]:')
  expect(rtf).toContain('{\\field{\\*\\fldinst{HYPERLINK "https://example.com"}}{\\fldrslt{\\cf2\\ul link}}}')
})

test('rich copy keeps each list marker and nesting level in HTML, plain text and RTF', async () => {
  const rows = [
    {
      source: '- one\n- two\n  - nested\n',
      text: '• one\n• two\n  • nested\n',
      html: [/<ul[^>]*>/, /<li[^>]*>one<\/li>/, /<ul[^>]*>\s*<li[^>]*>nested<\/li>/],
      rtf: ['\\fi-360\\li720', '\\li1440', '\\u8226?\\tab ', 'one\\par'],
    },
    {
      source: '1. first\n2. second\n',
      text: '1. first\n2. second\n',
      html: [/<ol style=/],
      rtf: ['1.\\tab ', '2.\\tab '],
    },
    {
      source: '5. five\n6. six\n',
      text: '5. five\n6. six\n',
      html: [/<ol start="5" style=/],
      rtf: ['5.\\tab ', '6.\\tab '],
    },
    {
      source: '- [ ] todo\n- [x] done\n- plain\n\n1. [x] first\n',
      text: '• ☐ todo\n• ☑ done\n• plain\n\n1. ☑ first\n',
      html: [
        /<li[^>]*style="[^"]*list-style-type:none;[^"]*">☐ todo<\/li>/,
        /<li[^>]*style="[^"]*list-style-type:none;[^"]*">☑ done<\/li>/,
        /<li[^>]*style="margin:0 0 0.25em 0;">plain<\/li>/,
        /<ol[^>]*><li[^>]*style="margin:0 0 0.25em 0;">☑ first<\/li>/,
      ],
      rtf: ['\\u9744?', '\\u9745?'],
    },
  ]
  for (const row of rows) {
    const { html, rtf, text } = await copy(row.source)
    expect(text).toBe(row.text)
    for (const fragment of row.html) expect(html).toMatch(fragment)
    for (const fragment of row.rtf) expect(rtf).toContain(fragment)
    expect(html).not.toContain('<input')
  }
})

test('rich copy keeps footnote markers and their one destination', async () => {
  const once = await copy('Prose[^1] here.\n\n[^1]: The note.\n')
  expect(once.html).toContain('<sup id="fnref-1-1"><a href="#fn-1"')
  expect(once.html).toContain('href="#fnref-1-1"')
  expect(once.html).toContain('The note.')
  expect(once.html!.indexOf('fnref-1-1')).toBeLessThan(once.html!.indexOf('<li id="fn-1"'))
  expect(once.rtf).toContain('{\\super 1}')
  expect(once.rtf!.indexOf('{\\super 1}')).toBeLessThan(once.rtf!.indexOf('The note.'))
  expect(once.text).toBe('Prose[1] here.\n\n[1] The note.\n')

  const twice = await copy('First[^a] and again[^a].\n\n[^a]: Once only.\n')
  for (const suffix of [1, 2]) {
    expect(twice.html).toContain(`id="fnref-1-${suffix}`)
    expect(twice.html).toContain(`href="#fnref-1-${suffix}"`)
  }
  expect([...twice.html!.matchAll(/<li id="fn-1"/g)]).toHaveLength(1)
  expect([...twice.rtf!.matchAll(/\{\\super 1\}/g)]).toHaveLength(3)
  expect([...twice.rtf!.matchAll(/Once only\./g)]).toHaveLength(1)

  const inline = await copy('Said in passing^[a quiet aside].\n')
  expect(inline.html).toContain('a quiet aside')
  expect(inline.html).toContain('<li id="fn-1"')

  const undefinedNote = await copy('Dangling[^missing] reference.\n')
  expect(undefinedNote.html).toContain('[^missing]')
  expect(undefinedNote.html).not.toContain('<sup')
  expect(undefinedNote.html).not.toContain('<li id="fn-')
})

test('plain copy keeps prose while removing Markdown presentation', async () => {
  const rows = [
    ['**bold** *italic* ~~struck~~ ==marked== `code()`\n', 'bold italic struck marked code()\n'],
    ['# One\n\n## Two\n\nBody.\n', 'One\n\nTwo\n\nBody.\n'],
    ['A [link](https://example.com) here.\n', 'A link here.\n'],
    ['Bare https://example.com here.\n', 'Bare https://example.com here.\n'],
    ['> quoted\n> lines\n', 'quoted lines\n'],
    ['Čeština — příliš žluťoučký kůň.\n', 'Čeština — příliš žluťoučký kůň.\n'],
  ]
  for (const [source, expected] of rows) expect((await copy(source, 'plain')).text).toBe(expected)
})

test('copying content blocks keeps the code, table cells and image caption readable', async () => {
  const code = await copy('```js\nconst a = 1\nconst b = 2\n```\n')
  expect(code.text).toBe('const a = 1\nconst b = 2\n')
  expect(code.rtf).toContain('\\f1')
  expect(code.rtf).toContain('const a = 1')
  expect(code.rtf).toContain('const b = 2')

  const table = await copy('| Column | Another |\n| --- | --- |\n| **bold** | plain |\n')
  expect(table.text).toBe('Column\tAnother\nbold\tplain\n')
  for (const control of ['\\trowd', '\\clbrdrt\\brdrs', '\\cellx', '\\intbl', '\\row', '{\\b bold}']) {
    expect(table.rtf).toContain(control)
  }

  const image = await copy('![A river](pictures/river.png)\n', 'plain')
  expect(image.text).toBe('A river\n')
})

test('rich copy carries quotation indentation and key caps into the receiving document', async () => {
  const { html, rtf } = await copy('Press <kbd>⌘K</kbd> now.\n\n> quoted\n>\n> Fold. Press <kbd>⌃⌘0</kbd>.\n')
  expect(html).toContain('<blockquote style="')
  expect(html).toContain('border-left')
  expect(html).toMatch(/<blockquote[^>]*><p style=.*<kbd style="[^"]*">⌃⌘0<\/kbd>/s)
  expect(html).toMatch(/<kbd style="[^"]*">⌘K<\/kbd>/)
  expect(rtf).toContain('\\li720')
  expect(rtf).toContain('quoted\\par')
})

test('rich copy names the heading styles Word uses and leaves prose as body text', async () => {
  const { rtf } = await copy('# One\n\nBody prose.\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\n## A **bold** word\n')
  expect(rtf).toContain('{\\stylesheet')
  expect(rtf).toContain('Normal;')
  expect(rtf!.indexOf('{\\stylesheet')).toBeLessThan(rtf!.indexOf('Body prose.'))
  for (let level = 1; level <= 6; level++) {
    expect(rtf).toContain(`heading ${level};`)
    expect(rtf).toContain(`\\s${level}\\`)
    expect(rtf).toContain(`\\outlinelevel${level - 1}`)
  }
  const body = rtf!.split('\\par').find((line) => line.includes('Body prose.'))
  expect(body).toBeDefined()
  expect(body).not.toMatch(/\\s[1-6]\b/)
  expect(body).not.toContain('\\outlinelevel')
  expect(rtf).toContain('{\\b\\fs36 One}\\par')
  expect(rtf).toContain('{\\b\\fs32 Two}\\par')
  expect(rtf).toContain('{\\b bold}')
})

test('Markdown copy normalises final line endings and keeps literal wikilinks in code', async () => {
  const rows = [
    ['See [[The River]] and [[x|that piece]].\n', 'See The River and that piece.\n'],
    ['```md\n[[kept]]\n```\n', '```md\n[[kept]]\n```\n'],
    ['Type `[[kept]]` to link, then [[gone]].\n', 'Type `[[kept]]` to link, then gone.\n'],
    ['Prose.', 'Prose.\n'],
    ['Prose.\n\n\n', 'Prose.\n'],
  ]
  for (const [source, expected] of rows) expect((await copy(source, 'markdown')).text).toBe(expected)
})
