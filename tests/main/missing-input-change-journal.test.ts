import { expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { changeJournalPath, ChangeStore, type NewChange } from '../../src/main/changes'
import { Workspace } from '../../src/main/workspace'

const edit: NewChange = {
  path: 'draft.md',
  provenance: 'writer',
  editClass: 'content',
  summary: 'Revise the opening',
  oldText: 'Old opening.',
  newText: 'New opening.',
  isCorrection: false,
}

test('a new review change cannot replace a journal whose last record was only partly read', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wf-review-partial-'))
  try {
    const store = new ChangeStore(new Workspace(root))
    const journal = join(root, changeJournalPath())
    await store.add(edit)
    const intact = await fs.readFile(journal, 'utf8')
    const partial = intact + '{"id":"c_second","newText":"Draft only in this record'
    await fs.writeFile(journal, partial)
    const result = await Promise.allSettled([store.add({ ...edit, newText: 'A third opening.' })])
    expect(await fs.readFile(journal, 'utf8')).toBe(partial)
    expect(result[0]).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/review journal/i) } })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a review change cannot rewrite its journal when a discovered sync copy could not be read', async () => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'wf-review-copy-')))
  try {
    const store = new ChangeStore(new Workspace(root))
    await store.add(edit)
    const journal = join(root, changeJournalPath())
    const copy = join(root, '.writeflex', 'changes-Other-Mac.jsonl')
    const before = await fs.readFile(journal, 'utf8')
    await fs.writeFile(copy, before)
    const originalRead = fs.readFile
    const fault = spyOn(fs, 'readFile').mockImplementation((path, options) =>
      path === copy ? Promise.reject(Object.assign(new Error('Synthetic read failure'), { code: 'EIO' }))
        : originalRead(path, options))
    try {
      const result = await Promise.allSettled([store.add({ ...edit, newText: 'One more edit.' })])
      expect(await originalRead(journal, 'utf8')).toBe(before)
      expect(result[0]).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/review journal/i) } })
    } finally { fault.mockRestore() }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a damaged line in a sync copy does not block review changes, and the copy stays as it was', async () => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'wf-review-copy-line-')))
  try {
    const store = new ChangeStore(new Workspace(root))
    const first = await store.add(edit)
    const copy = join(root, '.writeflex', 'changes-Other-Mac.jsonl')
    const damaged = (await fs.readFile(join(root, changeJournalPath()), 'utf8')) + '{"id":"c_torn","newText":"Half a rec'
    await fs.writeFile(copy, damaged)
    await store.add({ ...edit, newText: 'A second opening.' })
    expect((await store.list()).map(c => c.id)).toContain(first.id)
    expect(await store.list()).toHaveLength(2)
    expect(await fs.readFile(copy, 'utf8')).toBe(damaged)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
