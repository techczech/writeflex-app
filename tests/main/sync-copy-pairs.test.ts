/**
 * Which files a reconciliation pass pairs as a sync copy and its original (sync-reconcile.ts `syncCopyPairs`): the
 * same pairs as comparing every file with every other, from far fewer comparisons. Counts, never timings.
 */
import { afterEach, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import * as conflictCopy from '../../src/shared/conflict-copy'
import { ReplicaVersions } from '../../src/main/replica-versions'
import * as reconcile from '../../src/main/sync-reconcile'
import { Workspace } from '../../src/main/workspace'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

test('a pass compares names in proportion to the files, not to their square', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-sync-pairs-'))
  roots.push(root)
  for (let folder = 0; folder < 10; folder++) {
    await mkdir(join(root, `folder ${folder}`))
    await Promise.all(Array.from({ length: 40 }, (_, file) => writeFile(join(root, `folder ${folder}`, `2026-12-${file} a plain note.md`), `# ${file}\n`)))
  }
  const spy = spyOn(conflictCopy, 'isConflictCopyOf')
  try {
    conflictCopy.isConflictCopyOf('a-Mac.md', 'a.md')
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockClear()
    const report = await reconcile.reconcileSyncCopies({ workspace: new Workspace(root), store: new ReplicaVersions(root, { device: 'Studio Mac' }) })
    expect(report).toEqual({ setAside: [], divergent: [], deferred: [] })
    expect(spy.mock.calls.length).toBeLessThanOrEqual(400) // 159,600 when every file was compared with every other
  } finally { spy.mockRestore() }
})

/** The pairing as it was: every file with every other. */
function everyPair(files: readonly string[], devices: readonly string[], inScope: (path: string) => boolean) {
  const pairs: Array<{ copy: string; original: string }> = []
  for (const copy of files) {
    if (!inScope(copy)) continue
    const original = files
      .filter((other) => other !== copy)
      .filter((other) => { const suffix = reconcile.copySuffix(copy, other); return suffix !== null && reconcile.suffixNamesDevice(suffix, devices) })
      .sort((a, b) => b.length - a.length)[0]
    if (original) pairs.push({ copy, original })
  }
  return pairs
}

test('random file sets: the same pairs, in the same order, as comparing every file with every other', () => {
  let seed = 20261223
  const random = (n: number) => { // mulberry32
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]
  const devices = ['Studio Mac', "Writer's MacBook Pro", 'MacBook Air (2)', ['mini', 'local'].join('.'), 'Ústí', 'İstanbul', 'ΟΔΟΣ']
  const folders = ['', 'notes', 'Notes', 'notes/deep', 'caf\u00e9', 'cafe\u0301']
  const stems = ['report', 'Report', 'REPORT', 'a', 'a-b', 'a b', 'r\u00e9sum\u00e9', 're\u0301sume\u0301', 'İz', 'i\u0307z', 'ΟΔΟΣ', 'οδος', 'οδοσ', 'straße', 'STRASSE', '-', ' ', '']
  const suffixes = ['', '-Studio Mac', '-studio-mac', ' Studio Mac', '-Studio Mac-1', '-Studio Mac (2)', '-MacBook Air (2)', "-Writer's MacBook Pro", '-Writers-MacBook-Pro', '-mini', '-Mini-2',
    '-Methods', '-2', '-U\u0301sti\u0301', '-Ústí', '-İstanbul', '-istanbul', '-ΟΔΟΣ', '-οδος', '--Studio Mac', '- Studio Mac', '-Studio Mac-Studio Mac', '-mini-Studio Mac']
  const extensions = ['.md', '.md', '.md', '.MD', '.markdown', '.mdx', '.txt', '']
  let found = 0
  for (let round = 0; round < 400; round++) {
    // A few names, and copies of them (and of copies), some spelled in another case or Unicode form.
    const files = Array.from({ length: 8 }, () => posix.join(pick(folders), `${pick(stems)}${pick(extensions)}`))
    const respell = [(name: string) => name, (name: string) => name, (name: string) => name.toUpperCase(), (name: string) => name.toLowerCase(), (name: string) => name.normalize('NFD'), (name: string) => name.normalize('NFC')]
    while (files.length < 40) {
      const { dir, name, ext } = posix.parse(pick(files))
      files.push(posix.join(dir, `${pick(respell)(name)}${pick(suffixes)}${random(8) ? ext : pick(extensions)}`))
    }
    const listed = [...new Set(files)].sort(() => random(3) - 1)
    const known = devices.filter(() => random(3) > 0)
    const scope = round % 2 ? new Set([pick(folders), pick(folders)]) : null
    const inScope = (path: string) => !scope || scope.has(posix.dirname(path) === '.' ? '' : posix.dirname(path))
    const pairs = reconcile.syncCopyPairs(listed, known, inScope)
    expect(pairs).toEqual(everyPair(listed, known, inScope))
    found += pairs.length
  }
  expect(found).toBeGreaterThan(2_000)
})
