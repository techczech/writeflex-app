import { test, expect } from 'bun:test'
import { toHtml } from '../../src/shared/markdown/to-html'

// The PRD's "what travels and what does not" table (reports/2026-07-25-prd-export-clipboard/PRD.md),
// row by row, plus the edges the plan names: a labelled wikilink, a missing image, a footnote
// referenced twice, a table with inline formatting, and a code fence containing HTML.

// ---- Travels ----------------------------------------------------------------------------------

test('code fences travel as preformatted blocks and never execute their contents', () => {
  const { html } = toHtml('```html\n<script>alert(1)</script>\n```\n')
  expect(html).toContain('<pre style=')
  expect(html).toContain('class="language-html"')
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  expect(html).not.toContain('<script>')
})

test('raw HTML the writer typed is shown, not run', () => {
  const inlineHtml = toHtml('Text with <b>a tag</b> in it.\n').html
  expect(inlineHtml).toContain('&lt;b&gt;')
  expect(inlineHtml).not.toContain('<b>')
  const blockHtml = toHtml('<div onclick="steal()">block</div>\n').html
  expect(blockHtml).toContain('&lt;div')
  expect(blockHtml).not.toContain('<div')
})

test('a javascript: destination is refused, and its text survives', () => {
  const { html } = toHtml('[click me](javascript:alert(1))\n')
  expect(html).not.toContain('javascript:')
  expect(html).toContain('click me')
})

test('a footnote reference with no definition stays as the writer typed it', () => {
  const result = toHtml('Dangling[^missing] reference.\n')
  expect(result.footnotes).toBe(0)
  expect(result.html).toContain('[^missing]')
  expect(result.html).not.toContain('<sup')
})

test('images travel with their source by default', () => {
  const result = toHtml('![A river](pictures/river.png "Caption")\n')
  expect(result.html).toContain('<img src="pictures/river.png" alt="A river" title="Caption"')
  expect(result.missingImages).toEqual([])
})

// ---- Does not travel --------------------------------------------------------------------------

test('wikilinks disappear: the label text remains as ordinary words', () => {
  const { html } = toHtml('See [[The River]] and [[the-river|the piece about it]].\n')
  expect(html).toContain('See The River and the piece about it.')
  expect(html).not.toContain('[[')
  expect(html).not.toContain('<a')
})

test('a wikilink inside a code span is code, not a link', () => {
  const { html } = toHtml('Type `[[target]]` to link.\n')
  expect(html).toContain('<code')
  expect(html).toContain('[[target]]') // inside code the brackets are the writer's own characters
  expect(html).not.toContain('<a')
})

test('a resolver may promote a wikilink to an internal anchor, and declining leaves text', () => {
  const { html } = toHtml('Inside [[here]], outside [[elsewhere]].\n', {
    wikilinks: { resolve: (target) => (target === 'here' ? 'piece-1' : null) },
  })
  expect(html).toContain('<a href="#piece-1">here</a>')
  expect(html).toContain('outside elsewhere')
  expect(html).not.toContain('#elsewhere')
})

test('comments are removed, and a // line inside a fence is code and stays', () => {
  const { html } = toHtml('Kept prose.\n// a post-it note\nMore prose.\n\n```js\n// real code\n```\n')
  expect(html).not.toContain('a post-it note')
  expect(html).toContain('Kept prose.')
  expect(html).toContain('// real code')
})

test('frontmatter never leaves the app', () => {
  const { html } = toHtml('---\ntitle: Stage truth\nstatus: draft\n---\n\n# Real title\n\nBody.\n')
  expect(html).not.toContain('Stage truth')
  expect(html).not.toContain('status')
  expect(html).toContain('>Real title</h1>')
})

// ---- Options ----------------------------------------------------------------------------------

test('images can be omitted entirely, keeping their alt text', () => {
  const result = toHtml('![A river](pictures/river.png)\n', { images: 'omit' })
  expect(result.html).not.toContain('<img')
  expect(result.html).toContain('A river')
  expect(result.missingImages).toEqual([])
})

test('standalone wraps a complete document with its styles inlined', () => {
  const { html } = toHtml('# The Title\n\nBody.\n', { standalone: true })
  expect(html.startsWith('<!doctype html>')).toBe(true)
  expect(html).toContain('<meta charset="utf-8" />')
  expect(html).toContain('<title>The Title</title>')
  expect(html).toContain('<style>')
  expect(html).toContain('</html>')
  // Standalone headings carry ids so a contents list has somewhere to point.
  expect(html).toContain('id="the-title"')
})

test('idPrefix namespaces every generated id so sections can be concatenated', () => {
  const { html } = toHtml('# Section\n\nNote[^1].\n\n[^1]: Text.\n', { idPrefix: 'p3-' })
  expect(html).toContain('id="p3-section"')
  expect(html).toContain('id="p3-fn-1"')
  expect(html).toContain('id="p3-fnref-1-1"')
  expect(html).toContain('href="#p3-fn-1"')
})

test('duplicate headings get distinct ids', () => {
  const { html } = toHtml('# Same\n\n# Same\n', { standalone: true })
  expect(html).toContain('id="same"')
  expect(html).toContain('id="same-2"')
})

test('headingOffset demotes a piece so a bundle can title its sections', () => {
  const { html } = toHtml('# One\n\n###### Six\n', { headingOffset: 1 })
  expect(html).toContain('>One</h2>')
  expect(html).toContain('>Six</h6>') // clamped, never h7
})

test('stable heading ids are opt-in for a fragment and disambiguated by content order', () => {
  const markdown = '# Scope\n\nFirst.\n\n# Scope\n\nSecond.\n'
  const first = toHtml(markdown, { stableHeadingIds: true }).html
  const second = toHtml(markdown, { stableHeadingIds: true }).html

  expect(first).toBe(second)
  expect(first).toContain('<h1 id="scope"')
  expect(first).toContain('<h1 id="scope-2"')
  expect(toHtml(markdown).html).not.toContain('id="scope"')
})

test('stable block ids use the enclosing section anchor and block order', () => {
  const markdown = 'Opening.\n\n# Scope\n\nFirst.\n\n- One\n- Two\n\n## Detail\n\nLast.\n'
  const first = toHtml(markdown, { stableHeadingIds: true, stableBlockIds: true }).html
  const second = toHtml(markdown, { stableHeadingIds: true, stableBlockIds: true }).html

  expect(first).toBe(second)
  expect(first).toContain('id="document-block-1"')
  expect(first).toContain('id="scope-block-1"')
  expect(first).toContain('id="scope-block-2"')
  expect(first).toContain('id="scope-block-3"')
  expect(first).toContain('id="detail-block-1"')
  expect(toHtml(markdown, { stableHeadingIds: true }).html).not.toContain('-block-')
})

test('a heading named Document cannot collide with the pre-heading block namespace', () => {
  const html = toHtml('Opening.\n\n# Document\n\nBody.\n', {
    stableHeadingIds: true,
    stableBlockIds: true,
  }).html
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1])

  expect(new Set(ids).size).toBe(ids.length)
})

test('every collected reader-note target exists after footnote paragraphs are flattened', () => {
  const result = toHtml('# Scope\n\nA note[^1].\n\n[^1]: Footnote text.\n', {
    standalone: true,
    readerNotes: { documentId: 'writeflex-footnote-proof' },
  })

  for (const target of result.interactionTargets) {
    expect(result.html).toContain(`id="${target}"`)
  }
})

// ---- Escaping and characters -------------------------------------------------------------------

test('every character is escaped, and entities decode to the character they name', () => {
  const { html } = toHtml('5 < 6 & 7 > 4, "quoted", &amp; &mdash; &#233;\n')
  expect(html).toContain('5 &lt; 6 &amp; 7 &gt; 4')
  expect(html).toContain('&amp; — é')
})

test('an empty document emits nothing', () => {
  const result = toHtml('')
  expect(result.html).toBe('')
  expect(result.footnotes).toBe(0)
})

test('a document that is only frontmatter emits nothing', () => {
  expect(toHtml('---\ntitle: x\n---\n').html).toBe('')
})

// ---- <kbd> key caps (onboarding ticket 05) ----

test('only the bare kbd pair gets through; other raw HTML and unpaired tags are still shown, not run', () => {
  const { html } = toHtml('<kbd onclick="x()">A</kbd> and <b>C</b>\n')
  expect(html).not.toContain('<kbd onclick')
  expect(html).toContain('&lt;kbd onclick="x()"&gt;A')
  expect(html).not.toContain('<b>')
  expect(html).toContain('&lt;b&gt;')
  const unpaired = toHtml('Press <kbd>B alone\n').html
  expect(unpaired).not.toContain('<kbd')
})

test('workspace image URLs require an explicit per-window preview origin; normal exports still refuse them', () => {
  const source = '![Local](assets/a.png)'
  expect(toHtml(source, { images: { resolve: () => 'wf-asset://window-token/assets/a.png' } }).html).not.toContain('<img')
  expect(toHtml(source, { images: { workspaceAssetBase: 'wf-asset://window-token', resolve: () => 'wf-asset://window-token/assets/a.png' } }).html).toContain('<img src="wf-asset://window-token/assets/a.png"')
  expect(toHtml(source, { images: { workspaceAssetBase: 'wf-asset://window-token', resolve: () => 'wf-asset://other-token/assets/a.png' } }).html).not.toContain('<img')
  expect(toHtml(source, { images: { workspaceAssetBase: 'wf-asset://window-token', resolve: () => 'javascript:alert(1)' } }).html).not.toContain('<img')
})
