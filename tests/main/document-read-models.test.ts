import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectionPieces } from '../../src/main/collection'
import type { Frontmatter } from '../../src/main/frontmatter'
import { workspaceMetadataValues } from '../../src/main/metadata-vocabulary'
import { Workspace } from '../../src/main/workspace'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wf-document-reads-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function workspaceWith(sources: Record<string, string>): Promise<Workspace> {
  await Promise.all(Object.entries(sources).map(([name, source]) => writeFile(join(root, name), source)))
  return new Workspace(root)
}

function piece(header: string, body = '# Garden notes\n'): string {
  return '---\n' + header + '---\n\n' + body
}

test('the piece listing reads authored fields and tolerates legacy metadata without inventing a block', async () => {
  const cases: Array<{ name: string; source: string; frontmatter: Frontmatter | null }> = [
    {
      name: 'imported.md',
      source: piece([
        'title: "Exploring Gardens: Beyond the City Wall"',
        'date: 2025-04-12',
        'status: delivered',
        'author: Jane Gardener',
        'purpose: talk',
        'description: A compact gist',
        'series: Garden Dialogues',
        'series-order: 2',
        'tags: [garden, "quiet water"]',
        'related: [river.md, bridge.md]',
        'venue: Imaginary Garden Conference',
        'audience: practitioners',
        'category: talk',
        'format: keynote',
        'modified: 2025-05-09',
        'adapted_from: garden-archive.md',
        '',
      ].join('\n')),
      frontmatter: {
        title: 'Exploring Gardens: Beyond the City Wall',
        date: '2025-04-12',
        status: 'delivered',
        author: 'Jane Gardener',
        purpose: 'talk',
        description: 'A compact gist',
        series: 'Garden Dialogues',
        seriesOrder: 2,
        tags: ['garden', 'quiet water'],
        related: ['river.md', 'bridge.md'],
        extra: {
          venue: 'Imaginary Garden Conference',
          audience: 'practitioners',
          category: 'talk',
          format: 'keynote',
          modified: '2025-05-09',
          adapted_from: 'garden-archive.md',
        },
      },
    },
    {
      name: 'block-lists.md',
      source: piece("title: 'Garden: Field notes'\ntags:\n  - draft\n  - \"river\"\nrelated:\n  - river.md\n  - bridge.md\n"),
      frontmatter: { title: 'Garden: Field notes', tags: ['draft', 'river'], related: ['river.md', 'bridge.md'], extra: {} },
    },
    {
      name: 'windows.md',
      source: '\uFEFF' + piece('title: Notes from Windows\ntags:\n- draft\n- river\n'),
      frontmatter: { title: 'Notes from Windows', tags: ['draft', 'river'], extra: {} },
    },
    {
      name: 'older.md',
      source: piece('title: Still readable\nstray header line\nstatus: draft\ntags: draft\nrelated:\n'),
      frontmatter: { title: 'Still readable', status: 'draft', tags: ['draft'], extra: { _raw: ['stray header line'] } },
    },
    {
      name: 'custom.md',
      source: piece('název: Poznámka\n'),
      frontmatter: { extra: { název: 'Poznámka' } },
    },
    { name: 'empty-list.md', source: piece('tags:\n'), frontmatter: { extra: {} } },
    { name: 'empty-metadata.md', source: piece(''), frontmatter: { extra: {} } },
    { name: 'bare.md', source: 'Plain prose: no header.\n\n# Heading\n', frontmatter: null },
    { name: 'empty.md', source: '', frontmatter: null },
    { name: 'thematic-break.md', source: 'Intro.\n\n---\n\nMore prose.\n', frontmatter: null },
    { name: 'open-rule.md', source: '---\n\nProse with no closing rule.\n', frontmatter: null },
  ]
  const workspace = await workspaceWith(Object.fromEntries(cases.map(({ name, source }) => [name, source])))
  const pieces = await collectionPieces(workspace, '')
  expect(pieces).toHaveLength(cases.length)
  for (const { name, frontmatter } of cases) {
    expect(pieces.find(result => result.path === name)?.frontmatter, name).toStrictEqual(frontmatter)
  }
  expect(pieces.find(result => result.path === 'imported.md')).toMatchObject({
    metadata: { title: 'Garden notes', purpose: 'talk', status: 'delivered', related: ['river.md', 'bridge.md'] },
    derived: { gist: 'A compact gist', words: 3 },
  })
})

test('search ranks the first heading as the title ahead of a body hit or legacy title', async () => {
  const workspace = await workspaceWith({
    'field-notes.md': piece('title: Legacy\n', '# Juniper\n\nBody.\n'),
    'support.md': '## Orchard background\n\nBody.\n\n# Later heading\n',
    'body.md': '# Other notes\n\nJuniper juniper juniper. Orchard orchard orchard.\n',
  })

  for (const [query, ranked] of [
    ['juniper', ['field-notes.md', 'body.md']],
    ['orchard', ['support.md', 'body.md']],
  ] as const) {
    expect((await workspace.search(query)).matches.map(match => match.path), query).toEqual(ranked)
  }
})

test('workspace field suggestions come from readable metadata in real documents', async () => {
  const workspace = await workspaceWith({
    'rich.md': piece('author: Jane\nstandfirst: |\n  A real introduction.\ncustom:\n  nested: retained\ntags: [workshop]\n'),
    'stray.md': piece('not yaml at all\nauthor: Misleading\n'),
    'opaque.md': piece('[a]: |\n  text\nauthor: Also misleading\n'),
  })

  const values = await workspaceMetadataValues(workspace)
  expect(values.author).toEqual([{ value: 'Jane', count: 1 }])
  expect(values.tags).toEqual([{ value: 'workshop', count: 1 }])
})
