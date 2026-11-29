import { test, expect } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { FolioOutlinePart } from '../../src/renderer/src/components/FolioOutline'
import { PartRoleControl } from '../../src/renderer/src/components/PlanView'
import { folioKeyAction } from '../../src/shared/folio-outline'

test('sidebar section headings contain nested members and collapse them, without renumbering indexes', () => {
  const render = (expanded: boolean) => renderToStaticMarkup(<FolioOutlinePart outline={{ dir: '', name: 'Book', also: [], pieces: [ { path: 's.md', title: 'Section', headings: [], sectionPage: true }, { path: 'a.md', title: 'Alpha', headings: [] } ] }} openPath={null} bufferPath={null} bufferHeadings={[]} activeFrom={null} needle="" levelLimit={null} expanded={new Map([['piece:0:s.md', expanded]])} onToggle={() => {}} onOpenFile={() => {}} onJumpToFile={() => {}} onJumpOpen={() => {}} listRef={{ current: null }} onMovePiece={() => {}} onAdd={() => {}} busy={false} justAdded={[]} announcement="" touched={null} onFocusedRow={() => {}} onOpenPlan={() => {}} />)
  expect(render(true)).toContain('Contents · 1 section · 2 parts')
  expect(render(true)).toContain('Section page')
  expect(render(true)).toContain('aria-level="2"')
  expect(render(false)).not.toContain('data-fo-path="a.md"')
  expect(render(true)).toContain('data-fo-box="1"')
})

test('role control offers the file mark with its explanatory sentence', () => {
  const html = renderToStaticMarkup(<PartRoleControl title="Opening" role="section-page" onChoose={() => {}} />)
  expect(html).toContain('value="section-page" selected="">Section page')
  expect(html).toContain('Starts a section: every part after it belongs here until the next section page.')
})

test('sidebar arrows enter a section and return from a nested part', () => {
  const rows = [{ key: 's', file: true, expanded: true }, { key: 'a', file: true, parent: 's' }]
  expect(folioKeyAction(rows, 's', 'ArrowRight', false)).toEqual({ focus: 'a' })
  expect(folioKeyAction(rows, 'a', 'ArrowLeft', false)).toEqual({ focus: 's' })
})
