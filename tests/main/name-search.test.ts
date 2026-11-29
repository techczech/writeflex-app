import { expect, test } from 'bun:test'
import type { MarkdownFile } from '../../src/preload'
import { buildCommandPaletteSections } from '../../src/renderer/src/components/CommandPalette'

function file(path: string): MarkdownFile {
  const name = path.split('/').at(-1) ?? path
  const slash = path.lastIndexOf('/')
  return { path, name, directory: slash === -1 ? '' : path.slice(0, slash), modifiedAt: 0, size: 0 }
}

function filesMode(files: MarkdownFile[], folders: string[], query: string) {
  return buildCommandPaletteSections({
    mode: 'files', query, files, folders, commands: [], skills: [], activeFile: null, recentIds: [],
  })
}

test('quick-open excludes top-level cache and indexes but keeps ordinary nested names', () => {
  const sections = filesMode(
    [file('cache/hidden.md'), file('indexes/generated.md'), file('notes/cache-visible.md')],
    ['cache', 'indexes', 'notes'],
    '',
  )

  expect(sections.flatMap((section) => section.items.map((item) => item.key))).toEqual([
    'notes/cache-visible.md',
    'notes',
  ])
})
