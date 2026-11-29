import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Workspace } from '../../src/main/workspace'
import { buildTree } from '../../src/renderer/src/sidebar-tree'
import { createSidebarSearch, searchResultRows } from '../../src/renderer/src/sidebar-search'
import { tokenizeFileQuery, hasSearchTerms } from '../../src/renderer/src/file-query'
import { completionAt, applyCompletion } from '../../src/renderer/src/file-prefix-assist'

const file = (path: string) => ({ path, name: path.split('/').at(-1)!, directory: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', modifiedAt: new Date(2026, 6, 22).getTime(), size: 0 })

test('query grammar preserves prefixes, quoted phrases, plain words and incomplete typing', () => {
  expect(tokenizeFileQuery('FO:"AI Agent Workshops" fi:report "two words" xx:value fo:').map(({ prefix, value }) => ({ prefix, value }))).toEqual([
    { prefix: 'fo', value: 'AI Agent Workshops' }, { prefix: 'fi', value: 'report' }, { prefix: null, value: 'two words' }, { prefix: null, value: 'xx:value' }, { prefix: 'fo', value: '' },
  ])
  expect(hasSearchTerms('fo:')).toBe(false)
  expect(tokenizeFileQuery('fo:"still typing')[0].value).toBe('still typing')
})

test('search honours the view projection, titles, hidden paths and cached metadata', () => {
  const projected = [{ kind: 'file' as const, path: 'visible.md', name: 'visible.md', label: 'The river paper', isIndex: false, isScrap: false }]
  const listing = [file('visible.md'), file('hidden.md')]
  const index = createSidebarSearch(projected, listing, { works: [{ path: 'visible.md', title: 'The river paper', status: 'editing' }] })
  expect(index.search('met:editing').map((n) => n.path)).toEqual(['visible.md'])
  expect(index.search('river')[0].label).toBe('The river paper')
  expect(index.search('fi:hidden')).toEqual([])
})

test('cached search over 3,500 files stays within an interactive budget', () => {
  const files = Array.from({ length: 3500 }, (_, i) => file(`papers/group-${i % 50}/note-${i}.md`))
  const index = createSidebarSearch(buildTree(files), files)
  const start = performance.now()
  for (const q of ['n', 'no', 'not', 'note', 'fi:note-3499', 'fo:group-49']) expect(index.search(q).length).toBeGreaterThan(0)
  expect(performance.now() - start).toBeLessThan(1000)
})

test('Files search finds ranked files and dates and completes folders from a real listing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-sidebar-search-'))
  try {
    const paths = ['papers/UnityBC/river.md', 'papers/UnityBC/nested/notes.md', 'archive/river-old.md', 'river.md', 'mýty/koláč.md']
    const july = new Date(2026, 6, 22, 12)
    for (const path of paths) {
      const target = join(root, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, '# Note\n')
      await utimes(target, july, july)
    }
    const { files, folders } = await new Workspace(root).listFilesAndFolders()
    const search = createSidebarSearch(buildTree(files, folders), files)
    const matches = (query: string) => search.search(query).map(row => row.path)
    expect(matches('fo:UnityBC')[0]).toBe('papers/UnityBC')
    expect(matches('fo:UnityBC')).toContain('papers/UnityBC/nested/notes.md')
    expect(matches('fi:river')[0]).toBe('river.md')
    expect(matches('fo:UnityBC fi:river')).toEqual(['papers/UnityBC/river.md'])
    expect(matches('myty kolac')).toEqual(['mýty/koláč.md'])
    expect(matches('fi:UnityBC')).toEqual([])
    expect(matches('da:july fi:river').sort()).toEqual(['archive/river-old.md', 'papers/UnityBC/river.md', 'river.md'])
    expect(matches('da:2025')).toEqual([])

    const hits = search.search('fo:UnityBC')
    const order = hits.map(row => row.path)
    expect(searchResultRows(hits, new Set(['papers/UnityBC'])).map(row => row.path)).toEqual(['papers/UnityBC'])
    expect(searchResultRows(hits, new Set()).map(row => row.path)).toEqual(order)
    expect(matches('fo:UnityBC')).toEqual(order)

    expect(completionAt('f', 1, search.folders)?.items.map(i => i.label)).toEqual(['fo:', 'fi:'])
    const folder = completionAt('fo:Unit', 7, search.folders)!
    expect(folder.items[0]).toMatchObject({ kind: 'folder', insert: 'UnityBC', count: 2 })
    expect(applyCompletion('fo:Unit', folder, folder.items[0]).query).toBe('fo:UnityBC ')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
