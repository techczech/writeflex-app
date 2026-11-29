import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { folioOutline } from '../../src/main/folio-outline'
import { readFolioRoom } from '../../src/main/folio-room'
import { Workspace } from '../../src/main/workspace'
import { FolioRoomOutline } from '../../src/renderer/src/components/FolioRoomOutline'
import { folioOutlineFlow } from '../../src/shared/folio-heading-flow'
import { sectionOutlineRows } from '../../src/shared/folio-sections'

test('section marks nest the written running order in the sidebar and Folio Room', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-section-presentation-'))
  try {
    const entries = [
      ['Cover', 'folio: section', '# Cover\n'],
      ['Introduction', 'role: section', '# Introduction\n\nfolio: section\n'],
      ['Opening', 'FOLIO: "Section"', '###### Opening\n\nOpening words excluded.\n'],
      ['Alpha', '', '## Alpha\n\nTwo words.\n'],
      ['Beta', '', '#### Beta\n\nThree more words.\n'],
      ['Empty', "Folio: 'SECTION'", '# Empty\n'],
      ['Closing', 'folio: section', '### Closing\n'],
      ['Gamma', '', '# Gamma\n'],
    ] as const
    const line = (title: string, i: number) => `- [[./${title}.md|${title}]]${i === 0 ? ' #front-matter' : ''}`
    await Bun.write(join(root, 'book/_book_INDEX.md'), `# Book\n\n## Running order\n\n${entries.map(([title], i) => line(title, i)).join('\n')}\n`)
    for (const [title, mark, body] of entries) {
      await Bun.write(join(root, 'book', `${title}.md`), `${mark ? `---\n${mark}\n---\n\n` : ''}${body}`)
    }

    const ws = new Workspace(root)
    const outline = (await folioOutline(ws, 'book/Alpha.md'))!
    const flow = folioOutlineFlow(outline)
    expect(flow.sections).toEqual([2, 5, 6])
    expect(flow.parts.map(({ title, role, depth }) => [title, role, depth])).toEqual([
      ['Cover', 'front', 0], ['Introduction', 'chapter', 0], ['Opening', 'section', 0],
      ['Alpha', 'chapter', 1], ['Beta', 'continues', 3], ['Empty', 'section', 0],
      ['Closing', 'section', 0], ['Gamma', 'chapter', 1],
    ])
    expect(flow.parts[7].chapterIndex).toBe(7)

    const room = (await readFolioRoom(ws, 'book'))!
    const rows = sectionOutlineRows(room.parts, new Set([2]))
    expect(rows.map(({ index }) => index)).toEqual([0, 1, 2, 5, 6, 7])
    expect(rows.slice(0, 2).map(row => row.sectionIndex)).toEqual([null, null])
    expect(rows[2]).toMatchObject({ sectionPage: true, parts: 2, words: 9 })
    expect(rows[3]).toMatchObject({ sectionPage: true, parts: 0, words: 0 })
    expect(rows[5].sectionIndex).toBe(6)

    const cards = room.parts.filter(part => !part.frontMatter)
    const html = renderToStaticMarkup(<FolioRoomOutline parts={cards} shown={2} listRef={{ current: null }}
      onSelect={() => {}} onKeyDown={() => {}} drag={{ props: () => ({ draggable: true }) } as never} />)
    expect(html).toContain('class="fr-olr fr-section-band"')
    expect(html).toContain('class="fr-olr fr-section-member"')
    expect(html).toContain('aria-label="Collapse section Opening"')
    expect(html).toContain('2 parts · 9 words')
    expect(html).toContain('data-part-index="7"')

    await Bun.write(join(root, 'plain/_plain_INDEX.md'), '# Plain\n\n## Running order\n- [[./A.md|A]]\n- [[./B.md|B]]\n- [[./C.md|C]]\n')
    for (const [title, level] of [['A', '##'], ['B', '###'], ['C', '##']]) {
      await Bun.write(join(root, 'plain', `${title}.md`), `${level} ${title}\n`)
    }
    const plain = folioOutlineFlow((await folioOutline(ws, 'plain/A.md'))!)
    expect(plain).not.toHaveProperty('sections')
    expect(plain.parts.map(({ role, depth, chapterIndex }) => [role, depth, chapterIndex])).toEqual([
      ['chapter', 0, 0], ['continues', 1, 0], ['chapter', 0, 2],
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
