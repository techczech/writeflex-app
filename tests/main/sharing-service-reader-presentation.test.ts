import { expect, test } from 'bun:test'
import * as service from '../../sharing-service/index'
import { share } from '../helpers/sharing-service-notes-suite'
import type { ServiceModule } from '../helpers/sharing-service-runtime'

const savedAt = Date.UTC(2026, 9, 14, 8, 12)
const title = 'Teaching notes, autumn term'

test('a published piece identifies the sharer and the time of the copy', async () => {
  const { svc, make } = await share(service as unknown as ServiceModule, null)
  const cases = [
    { savedAt, timeZone: 'Europe/London', sharedBy: 'Ada', shown: '14 October 2026, 09:12' },
    { savedAt, timeZone: null, sharedBy: null, shown: '14 October 2026, 08:12 UTC' },
    { savedAt: Date.UTC(2026, 0, 5, 23, 5), timeZone: 'Europe/Prague', sharedBy: null, shown: '6 January 2026, 00:05' },
  ]
  for (const { shown, ...metadata } of cases) {
    const { shareId } = await make({
      revision: 1, kind: 'piece', title, parts: [{ html: '<p>Reading list.</p>' }], ...metadata,
    })
    const response = await svc.call(`/s/${shareId}`)
    expect(response.status).toBe(200)
    const bar = (await response.text()).match(/<header class="rbar">([\s\S]*?)<\/header>/)?.[1]
    expect(bar).toContain(`Updated <time datetime="${new Date(metadata.savedAt).toISOString()}">${shown}</time>`)
    if (metadata.sharedBy) expect(bar).toContain(`Shared by ${metadata.sharedBy}`)
    else expect(bar).not.toContain('Shared by')
    expect(bar).not.toMatch(/WriteFlex/i)
  }
})

test('a published Folio gives readers the running order with stable anchors and one cover title', async () => {
  const { svc, make } = await share(service as unknown as ServiceModule, null)
  const cases = [
    { cover: '<p>Opening words.</p>', contents: ['part-1', 'part-2', 'section', 'subsection', 'part-3'] },
    { cover: `<h1>${title}</h1><p>&nbsp;</p>`, contents: ['part-2', 'section', 'subsection', 'part-3'] },
  ]
  for (const { cover, contents } of cases) {
    const { shareId } = await make({
      revision: 1, savedAt, kind: 'folio', title,
      chips: [{ label: 'Author', value: 'Ada' }, { label: 'Parts', value: '3' }],
      parts: [
        { title: '  TEACHING NOTES, AUTUMN TERM ', html: cover },
        { title: '1. Draft', html: '<h3 id="section">5.1 Scope</h3><h4 id="subsection">Details</h4><h5 id="minor">Minor</h5><p>Draft text.</p>',
          headings: [{ id: 'section', text: '5.1 Scope' }, { id: 'subsection', text: 'Details' }, { id: 'minor', text: 'Minor' }] },
        { title: 'Abstract', missing: true },
      ],
    })
    const response = await svc.call(`/s/${shareId}`)
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain('<div class="rp readonly folio" data-layout="folio" data-revision="1">')
    expect(page).toContain('aria-controls="folio-contents"')
    expect(page).toContain('class="current-section">Cover</span>')
    const sidebar = page.match(/<aside class="sidebar"[^>]*>([\s\S]*?)<\/aside>/)?.[1]
    const nav = sidebar?.match(/<nav>([\s\S]*?)<\/nav>/)?.[1] ?? ''
    expect(sidebar).toContain(`<h2 class="sidebar-title">${title}</h2>`)
    expect([...nav.matchAll(/href="#([^"]+)"/g)].map((match) => match[1])).toEqual(contents)
    expect(nav).toContain(`<details class="nav-part" open><summary><a class="nav-link piece-link" href="#${contents[0]}">`)
    expect(nav).toContain('href="#part-2">1. Draft</a>')
    expect(nav).toContain('href="#section">5.1 Scope</a><div class="nav-subsections"><a class="nav-link level-4" href="#subsection">Details</a>')
    expect(nav).not.toMatch(/<ol|<li\b/)
    expect(page.match(new RegExp(`<h1[^>]*>${title}</h1>`, 'gi'))).toHaveLength(1)
    expect(page).not.toMatch(/<strong>Parts<\/strong>|class="plabel"|>Part \d+</)
    expect([...page.matchAll(/<section class="wf-bundle-section" id="(part-\d+)"/g)].map((match) => match[1]))
      .toEqual(contents.filter((anchor) => anchor.startsWith('part-')))
    expect(page.includes('<section class="wf-bundle-section" id="part-1"><p>Opening words.</p></section>')).toBe(contents[0] === 'part-1')
    expect(page).toContain('id="part-2-title">1. Draft</h1><h3 id="section">5.1 Scope</h3>')
    expect(page).toContain('id="part-3-title">Abstract</h1><p class="part-missing">This part is not available.</p></section><footer class="made-with">')
  }
})
