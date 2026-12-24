import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chainStands, pinChain, type PinnedChain } from '../../src/main/pinned-folder-chain'

let top: string
let root: string
let chain: PinnedChain
beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'wf-chain-')))
  root = join(top, 'collection')
  mkdirSync(join(root, 'store/versions/records'), { recursive: true })
  chain = pinChain(root, 'store/versions/records', false)!
})
afterEach(() => rmSync(top, { recursive: true, force: true }))

test('a chain stands while its folders are the ones pinned', () => {
  expect(chainStands(chain)).toBe(true)
  writeFileSync(join(root, 'store/versions/records/a.json'), '{}')
  expect(chainStands(chain)).toBe(true)
})

// The Collection itself, a folder on the way and the innermost folder.
test.each(['', 'store', 'store/versions', 'store/versions/records'])('a chain does not stand once %p is replaced', (rel) => {
  const folder = join(root, rel)
  const aside = join(top, 'aside')
  renameSync(folder, aside)
  expect(chainStands(chain)).toBe(false)
  // A link leading to the very folder that was pinned is still a link.
  symlinkSync(aside, folder)
  expect(chainStands(chain)).toBe(false)
  rmSync(folder)
  // Another folder of the same shape at the same name.
  mkdirSync(join(root, 'store/versions/records'), { recursive: true })
  expect(chainStands(chain)).toBe(false)
})
