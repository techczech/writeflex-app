// The reader page the sharing service serves: the locked read-only layout for a piece and for a
// Folio (docs/design/2026-10-14-sharing-reader-page/, frames read-only, folio, link-off), the
// "Updated" line, the "Made with WriteFlex" end line, and plain text kept plain.
import { describe, expect, test } from 'bun:test'
import { MADE_WITH_URL, linkOffResponse, readerPageResponse, renderReaderPage } from '../../sharing-service/reader-page.ts'
import { parsePublishBody, type PublishBody } from '../../sharing-service/share-protocol.ts'

const SAVED_AT = Date.UTC(2026, 9, 14, 8, 12)

function body(overrides: Record<string, unknown> = {}): PublishBody {
  return parsePublishBody({
    revision: 1,
    savedAt: SAVED_AT,
    timeZone: 'Europe/London',
    sharedBy: 'Dominik',
    kind: 'piece',
    title: 'What a reading list is for',
    chips: [{ label: 'Date', value: '12 October 2026' }, { label: 'Status', value: 'draft' }, { label: 'Author', value: 'Dominik' }],
    parts: [{ html: '<p class="wf-paragraph">Most reading lists are written as if the reader will finish them.</p><h2 class="wf-heading" id="start">Start with a question</h2><p class="wf-paragraph">Last, a list should be revised.</p>' }],
    ...overrides,
  })
}

function folio(overrides: Record<string, unknown> = {}): PublishBody {
  return body({
    kind: 'folio',
    title: 'Teaching notes, autumn term',
    chips: [{ label: 'Author', value: 'Dominik' }, { label: 'Parts', value: '3' }],
    parts: [
      { title: 'What a reading list is for', html: '<p class="wf-paragraph">Part one text.</p><h3 class="wf-heading" id="p1-start">Start with a question</h3>', headings: [{ id: 'p1-start', text: 'Start with a question' }] },
      { title: 'Setting the first week', html: '<p class="wf-paragraph">Part two text.</p>' },
      { title: 'Marking without a rubric', html: '<p class="wf-paragraph">Part three, the last words.</p>' },
    ],
    ...overrides,
  })
}

const between = (html: string, start: string, end: string): string => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)) + end.length)

describe('a shared piece', () => {
  const html = renderReaderPage(body())

  test('is the read-only layout: masthead with chips, the text, no notes column or notes switch', () => {
    expect(html).toContain('<div class="rp readonly" data-revision="1">')
    expect(html).toContain('<header class="hero wf-masthead"><h1>What a reading list is for</h1><div class="meta-row"><span class="chip"><strong>Date</strong> · 12 October 2026</span>')
    expect(html).toContain('Most reading lists are written as if the reader will finish them.')
    expect(html.slice(html.indexOf('<body>'))).not.toMatch(/notes-col|viewswitch|Under the passage|class="sidebar"/)
    expect(html).toContain('<title>What a reading list is for</title>')
  })

  test('ends with a small, muted "Made with WriteFlex" line after the text, linking to writeflex.app with no logo', () => {
    expect(MADE_WITH_URL).toBe('https://writeflex.app')
    const article = between(html, '<article class="content">', '</article>')
    expect(article.endsWith('<footer class="made-with"><a href="https://writeflex.app" rel="noopener noreferrer" referrerpolicy="no-referrer">Made with WriteFlex</a></footer></article>')).toBe(true)
    expect(article.indexOf('Last, a list should be revised.')).toBeLessThan(article.indexOf('Made with WriteFlex'))
    expect(html.match(/WriteFlex/g)).toHaveLength(1)
    const footer = between(html, '<footer class="made-with">', '</footer>')
    expect(footer).not.toMatch(/<img|<svg/)
    expect(html).toMatch(/\.made-with\{[^}]*font-size:12\.5px[^}]*color:var\(--muted\)/)
  })

  test('title, chips, name and headings are shown as text, never as markup', () => {
    const hostile = '<script>alert(1)</script>"\'&'
    const page = renderReaderPage(folio({
      title: hostile,
      sharedBy: hostile,
      chips: [{ label: hostile, value: hostile }],
      parts: [{ title: hostile, html: '<p>ok</p>', headings: [{ id: 'h1', text: hostile }] }],
    }))
    expect(page).not.toContain('<script>')
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;')
  })
})

describe('what a publish may carry', () => {
  test('a piece is exactly one part with its text; heading anchors are unique and never a part anchor', () => {
    expect(() => body({ parts: [] })).toThrow('at least one part')
    expect(() => body({ parts: [{ html: 'a' }, { html: 'b' }] })).toThrow('exactly one part')
    expect(() => body({ parts: [{ missing: true }] })).toThrow('without its text')
    expect(() => folio({ parts: [{ title: 'A', html: '', headings: [{ id: 'x', text: 'X' }] }, { title: 'B', html: '', headings: [{ id: 'x', text: 'X' }] }] })).toThrow('used twice')
    expect(() => folio({ parts: [{ title: 'A', html: '', headings: [{ id: 'part-2', text: 'X' }] }] })).toThrow('used twice')
    expect(() => folio({ parts: [{ title: 'A', html: '', headings: [{ id: '"><x', text: 'X' }] }] })).toThrow('not a usable anchor')
  })

  test('labels are one line of plain text within their limits', () => {
    expect(() => body({ title: 'a\nb' })).toThrow('one line')
    expect(() => body({ sharedBy: 'Dominik‮' })).toThrow('one line')
    expect(() => body({ title: 'x'.repeat(301) })).toThrow('longer than 300')
    expect(() => body({ chips: Array.from({ length: 9 }, () => ({ label: 'a', value: 'b' })) })).toThrow('at most 8')
    expect(() => body({ lang: 'en"><script>' })).toThrow('language tag')
    expect(() => body({ images: ['../../etc/passwd'] })).toThrow('not an image name')
  })
})

describe('the "turned off" page', () => {
  test('is the locked link-off frame and names no one', async () => {
    const html = await linkOffResponse().text()
    expect(html).toContain('<h1>This link has been turned off</h1><p>If you still need the text, ask the person who sent you the link.</p>')
    expect(html).not.toMatch(/Shared by|Updated|Made with/)
  })
})


test('every served inline script is pinned by its actual CSP hash, including navigation with comments off', async () => {
  const response = await readerPageResponse(renderReaderPage(folio()))
  const html = await response.text()
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  expect(scripts.length).toBeGreaterThan(0)
  expect(scripts.map(s => s[1]).join('')).toContain('requestAnimationFrame')
  for (const script of scripts) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script[1]))
    expect(response.headers.get('content-security-policy')).toContain(`'sha256-${Buffer.from(hash).toString('base64')}'`)
  }
})
