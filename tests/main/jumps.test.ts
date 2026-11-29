import { test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Workspace, type FileReadResult, type MarkdownFile } from '../../src/main/workspace'
import { scanFolder } from '../../src/main/jumps'

let root: string
let ws: Workspace
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wf-jumps-'))
  ws = new Workspace(root)
  await writeFile(join(root, 'alpha.md'), '//@ alpha bookmark\n// alpha note\n')
  await mkdir(join(root, 'notes'))
  await writeFile(join(root, 'notes', 'beta.md'), '- [x] beta done\n')
  await writeFile(join(root, 'notes', 'gamma.md'), '// gamma note\n')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('scanFolder: an unreadable file is skipped and the rest still scan in path order', async () => {
  // A file can vanish or turn unreadable between the listing and the read (deleted, permission-denied,
  // symlink-guard rejection). One rejecting read must not abort the whole scan. Stub the Workspace so
  // exactly one file's readFile throws; the other two must still come back, in path order.
  const mkFile = (path: string): MarkdownFile => ({ path, name: path, directory: '', modifiedAt: 0, size: 0 })
  const stub = {
    listFiles: async () => [mkFile('a.md'), mkFile('b.md'), mkFile('c.md')],
    readFile: async (path: string): Promise<FileReadResult> => {
      if (path === 'b.md') throw new Error('EACCES: permission denied')
      return { file: mkFile(path), content: `//@ ${path} mark\n` }
    },
  } as unknown as Workspace

  const entries = await scanFolder(stub)
  expect(entries).toEqual([
    { kind: 'bookmark', file: 'a.md', line: 1, text: 'a.md mark' },
    { kind: 'bookmark', file: 'c.md', line: 1, text: 'c.md mark' },
  ])
})

test('the folder outline lists saved annotations and headings in file and line order', async () => {
  const manuscript = [
    '# Alpha',
    '//@ alpha bookmark',
    '//   alpha note  ',
    '   // indented note',
    '// ' + 'x'.repeat(200),
    '- [ ] unfinished',
    '* [x] complete',
    '',
    '```//@ fence info',
    '//@ hidden bookmark',
    '// hidden comment',
    '- [ ] hidden task',
    '# Hidden heading',
    '```',
    '~~~',
    '// hidden tilde comment',
    '~~~',
    '## Beta',
    '#nospace',
    '####### too deep',
    '######   Six  ',
  ].join('\n')
  await writeFile(join(root, 'alpha.md'), manuscript)
  const alpha = { file: 'alpha.md' }
  const folderRows = [
    { ...alpha, kind: 'heading', line: 1, text: 'Alpha', level: 1 },
    { ...alpha, kind: 'bookmark', line: 2, text: 'alpha bookmark' },
    { ...alpha, kind: 'comment', line: 3, text: 'alpha note' },
    { ...alpha, kind: 'comment', line: 4, text: 'indented note' },
    { ...alpha, kind: 'comment', line: 5, text: 'x'.repeat(120) },
    { ...alpha, kind: 'task', line: 6, text: 'unfinished', done: false },
    { ...alpha, kind: 'task', line: 7, text: 'complete', done: true },
    { ...alpha, kind: 'heading', line: 18, text: 'Beta', level: 2 },
    { ...alpha, kind: 'heading', line: 21, text: 'Six', level: 6 },
  ]
  const notesRows = [
    { kind: 'task', file: 'notes/beta.md', line: 1, text: 'beta done', done: true },
    { kind: 'comment', file: 'notes/gamma.md', line: 1, text: 'gamma note' },
  ]
  for (const { name, options, rows } of [
    { name: 'folder outline', options: { headings: true }, rows: [...folderRows, ...notesRows] },
    { name: 'annotations only', options: {}, rows: [...folderRows.filter((row) => row.kind !== 'heading'), ...notesRows] },
    { name: 'focused folder', options: { headings: true, subpath: 'notes' }, rows: notesRows },
  ]) {
    expect(await scanFolder(ws, options), name).toEqual(rows)
  }
})
