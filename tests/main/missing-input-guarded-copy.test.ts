import { expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Workspace } from '../../src/main/workspace'

test.each([
  ['shrinks', (path: string) => fs.truncate(path, 7)],
  ['grows', (path: string) => fs.appendFile(path, '\nAnother paragraph.\n')],
] as const)('guarded Duplicate File refuses a source that %s while being read', async (_case, changeSource) => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'wf-short-copy-')))
  try {
    const path = join(root, 'draft.md')
    await fs.writeFile(path, '# Draft\n\nThe complete second paragraph.\n')
    const originalOpen = fs.open
    let changed = false
    // Change the real file after the reader has opened and measured it, just before the first data read.
    const fault = spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await originalOpen(...args)
      if (args[0] !== path) return handle
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'read') {
            return async (buffer: Buffer, offset: number, length: number, position: number) => {
              if (!changed) {
                changed = true
                await changeSource(path)
              }
              return target.read(buffer, offset, length, position)
            }
          }
          const value = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    })
    try {
      const result = await Promise.allSettled([new Workspace(root).duplicateFile('draft.md', { documentOnly: true })])
      expect(changed).toBe(true)
      expect(await fs.readdir(root)).toEqual(['draft.md'])
      expect(result[0]).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/draft\.md.*changed/i) } })
    } finally { fault.mockRestore() }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('guarded Duplicate File keeps a deliberately empty document empty', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wf-empty-copy-'))
  try {
    await fs.writeFile(join(root, 'draft.md'), '')
    const copy = await new Workspace(root).duplicateFile('draft.md', { documentOnly: true })
    expect(copy.file.path).toBe('draft (copy).md')
    expect(await fs.readFile(join(root, copy.file.path), 'utf8')).toBe('')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
