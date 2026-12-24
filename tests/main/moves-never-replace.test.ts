/**
 * A rename or move never replaces a file that appears while it runs (brief-writing-safety-round 2026-12-24, part F).
 * Each test puts another program's file into the gap itself, through the system call that opens it.
 * Run also with TMPDIR on a case-sensitive volume: every expectation holds on both kinds of disk.
 */
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fsp from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { declarationIsSetAside, folioDeclaration } from '../../src/main/folio-declaration'
import { renameFolder } from '../../src/main/rename-doors'
import * as versionMoves from '../../src/main/version-moves'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'
import { formatFolderRenameRepairMessage } from '../../src/shared/rename-repair-message'
import { renameDoorWorld } from '../helpers/rename-door-world'

const NOTE = '# Old\n\nThe running order.\n'
const THEIRS = 'written by another program\n'
let root: string
let ws: Workspace
let store: VersionStore
let undo: Array<() => void>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-moves-never-replace-')))
  mkdirSync(join(root, 'Old'))
  writeFileSync(join(root, 'Old/_Old_INDEX.md'), NOTE)
  writeFileSync(join(root, 'Old/one.md'), '# One\n')
  ws = new Workspace(root)
  store = new VersionStore(ws)
  undo = []
})
afterEach(() => {
  for (const restore of undo) restore()
  rmSync(root, { recursive: true, force: true })
})

const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const refusal = (run: Promise<unknown>): Promise<string | null> => run.then(() => null, (error: Error) => error.message)
/** Run `then` after each rename the app makes. */
function afterEachRename(then: (to: string) => void): void {
  const real = fsp.rename
  const spy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => { await real(from, to); then(String(to)) })
  undo.push(() => spy.mockRestore())
}

test('a file that takes the Index Note\'s new name while the Folio is read: the folder is not renamed, both files stay', async () => {
  const real = fsp.readdir
  let planted = false
  const spy = spyOn(fsp, 'readdir').mockImplementation((async (path: string, ...rest: unknown[]) => {
    if (!planted && String(path) === join(root, 'Old')) { planted = true; writeFileSync(join(root, 'Old/_New_INDEX.md'), THEIRS) }
    return (real as (...args: unknown[]) => unknown)(path, ...rest)
  }) as unknown as typeof real)
  undo.push(() => spy.mockRestore())
  const message = await refusal(ws.renameFolder('Old', 'New', { renameIndexNote: true }))
  expect(planted).toBe(true)
  expect(read('Old/_New_INDEX.md')).toBe(THEIRS)
  expect(read('Old/_Old_INDEX.md')).toBe(NOTE)
  expect(existsSync(join(root, 'New'))).toBe(false)
  expect(message).toContain('The folder was not renamed')
})

/** Another program's file takes the Index Note's new name once the folder has moved; with `oldNameToo`, a folder takes the old name. */
function takeNoteName(oldNameToo = false): void {
  afterEachRename((to) => {
    if (to !== join(root, 'New')) return
    writeFileSync(join(root, 'New/_New_INDEX.md'), THEIRS)
    if (oldNameToo) mkdirSync(join(root, 'Old'))
  })
}
const KEPT = 'its Index Note kept its old name, _Old_INDEX.md, because a file named _New_INDEX.md appeared in the folder. Move that file, then rename the note yourself'

for (const oldNameToo of [false, true]) {
  test(`a file that takes the Index Note's new name once the folder has moved${oldNameToo ? ', the old name taken too' : ''}: the folder is renamed, and its note goes with it under its old name, with its history`, async () => {
    const versions = [await store.append({ path: 'Old/_Old_INDEX.md', name: 'V1', author: { name: 'Writer' }, ts: 1 }), await store.append({ path: 'Old/one.md', name: 'V1', author: { name: 'Writer' }, ts: 2 })]
    takeNoteName(oldNameToo)
    expect(await ws.renameFolder('Old', 'New', { renameIndexNote: true })).toEqual({ path: 'New', indexNoteKept: KEPT })
    expect(readdirSync(join(root, 'New')).sort()).toEqual(['_New_INDEX.md', '_Old_INDEX.md', 'one.md'])
    expect(read('New/_New_INDEX.md')).toBe(THEIRS)
    expect(read('New/_Old_INDEX.md')).toBe(NOTE)
    if (oldNameToo) expect(readdirSync(join(root, 'Old'))).toEqual([])
    else expect(existsSync(join(root, 'Old'))).toBe(false)
    const history = async (path: string) => (await store.list({ path })).map((version) => version.id)
    expect(await history('New/_Old_INDEX.md')).toEqual([versions[0].id])
    expect(await history('New/one.md')).toEqual([versions[1].id])
    expect(await history('New/_New_INDEX.md')).toEqual([])
    // As the message says: that file moved, the note takes its name, and its history follows.
    for (const restore of undo.splice(0)) restore()
    await ws.renameFile('New/_New_INDEX.md', 'theirs.md')
    await ws.renameFile('New/_Old_INDEX.md', '_New_INDEX.md')
    expect(await history('New/_New_INDEX.md')).toEqual([versions[0].id])
  })
}

test('everything that follows a folder rename follows it when the Index Note kept its old name', async () => {
  const world = await renameDoorWorld()
  await world.write('Old/_Old_INDEX.md', NOTE)
  await world.write('Old/one.md', '# One\n')
  await world.write('reader.md', 'See [[./Old/one]] and [[_Old_INDEX]].\n')
  const real = fsp.rename
  const spy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    await real(from, to)
    if (String(to) === join(world.root, 'New')) { writeFileSync(join(world.root, 'New/_New_INDEX.md'), THEIRS); mkdirSync(join(world.root, 'Old')) }
  })
  undo.push(() => spy.mockRestore())
  const renamed = await renameFolder(world.deps, 'Old', 'New')
  expect(renamed).toMatchObject({ path: 'New', repair: { indexNoteKept: KEPT } })
  expect(renamed.indexNote).toBeUndefined()
  expect(world.follows).toEqual([['ledger', 'Old', 'New'], ['scratchpad', 'Old', 'New'], ['sharing', 'Old', 'New']])
  expect(await world.read('reader.md')).toBe('See [[./New/one]] and [[_Old_INDEX]].\n')
  expect(formatFolderRenameRepairMessage('Renamed folder to New', renamed.repair)).toBe(`Renamed folder to New, but ${KEPT}`)
})

test('a running order that was set aside is still set aside in an Index Note that kept its old name', async () => {
  const declaring = '# Part\n\n## Running order\n\n- [[one]]\n'
  mkdirSync(join(root, 'Book/Old'), { recursive: true })
  writeFileSync(join(root, 'Book/_Book_INDEX.md'), '# Book\n\n## Running order\n\n- [[one]]\n')
  writeFileSync(join(root, 'Book/Old/_Old_INDEX.md'), '# Cover\n')
  await ws.saveEditorText('Book/Old/_Old_INDEX.md', declaring, { kind: 'disk', text: '# Cover\n' })
  afterEachRename((to) => { if (to === join(root, 'Book/New')) writeFileSync(join(root, 'Book/New/_New_INDEX.md'), THEIRS) })
  expect((await ws.renameFolder('Book/Old', 'New', { renameIndexNote: true })).indexNoteKept).toBeString()
  const fresh = new Workspace(root)
  expect(declarationIsSetAside(fresh, 'Book/New', 'Book/New/_Old_INDEX.md')).toBe(true)
  expect(folioDeclaration(fresh, 'Book/New').isFolio).toBe(false)
  expect(folioDeclaration(fresh, 'Book').isFolio).toBe(true)
})

test('a running order that was set aside is still set aside when its Index Note is renamed with the folder', async () => {
  const declaring = '# Part\n\n## Running order\n\n- [[one]]\n'
  mkdirSync(join(root, 'Book/Old'), { recursive: true })
  writeFileSync(join(root, 'Book/_Book_INDEX.md'), '# Book\n\n## Running order\n\n- [[one]]\n')
  writeFileSync(join(root, 'Book/Old/_Old_INDEX.md'), '# Cover\n')
  await ws.saveEditorText('Book/Old/_Old_INDEX.md', declaring, { kind: 'disk', text: '# Cover\n' })
  await ws.renameFolder('Book/Old', 'New', { renameIndexNote: true })
  expect(read('Book/New/_New_INDEX.md')).toBe(declaring)
  const fresh = new Workspace(root)
  expect([folioDeclaration(fresh, 'Book').isFolio, folioDeclaration(fresh, 'Book/New').isFolio]).toEqual([true, false])
})

test('a folder that takes the new name while the Folio is read is not replaced', async () => {
  const real = fsp.readdir
  let planted = false
  const spy = spyOn(fsp, 'readdir').mockImplementation((async (path: string, ...rest: unknown[]) => {
    // An empty folder: a rename would silently take its place.
    if (!planted && String(path) === join(root, 'Old')) { planted = true; mkdirSync(join(root, 'New')) }
    return (real as (...args: unknown[]) => unknown)(path, ...rest)
  }) as unknown as typeof real)
  undo.push(() => spy.mockRestore())
  const message = await refusal(ws.renameFolder('Old', 'New', { renameIndexNote: true }))
  expect(planted).toBe(true)
  expect(message).toBe('A folder named “New” already exists here.')
  expect(readdirSync(join(root, 'New'))).toEqual([])
  expect(readdirSync(join(root, 'Old')).sort()).toEqual(['_Old_INDEX.md', 'one.md'])
})

test('a file that takes the new name while a document is read for its rename is not replaced', async () => {
  const real = fsp.readFile
  let planted = false
  const spy = spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: unknown[]) => {
    const read = await (real as (...args: unknown[]) => unknown)(path, ...rest)
    if (!planted && String(path) === join(root, 'Old/one.md')) { planted = true; writeFileSync(join(root, 'Notes/_Notes_INDEX.md'), THEIRS) }
    return read
  }) as unknown as typeof real)
  undo.push(() => spy.mockRestore())
  mkdirSync(join(root, 'Notes'))
  const message = await refusal(ws.renameFile('Old/one.md', 'Notes/_Notes_INDEX.md'))
  expect(planted).toBe(true)
  expect(message).toBe('File already exists: Notes/_Notes_INDEX.md')
  expect(read('Notes/_Notes_INDEX.md')).toBe(THEIRS)
  expect(read('Old/one.md')).toBe('# One\n')
})

test('a file that takes the new name just as a document is renamed is not replaced', async () => {
  // After the last look at the name, in the step that prepares the history.
  const real = versionMoves.withVersionMove
  const spy = spyOn(versionMoves, 'withVersionMove').mockImplementation(((...args: Parameters<typeof real>) => {
    writeFileSync(join(root, 'Old/two.md'), THEIRS)
    return real(...args)
  }) as typeof real)
  undo.push(() => spy.mockRestore())
  expect(await refusal(ws.renameFile('Old/one.md', 'two.md'))).toBe('File already exists: Old/two.md')
  expect(read('Old/two.md')).toBe(THEIRS)
  expect(read('Old/one.md')).toBe('# One\n')
})

test(`an ordinary folder rename still carries its Index Note`, async () => {
  await ws.renameFolder('Old', 'New', { renameIndexNote: true })
  expect(readdirSync(join(root, 'New')).sort()).toEqual(['_New_INDEX.md', 'one.md'])
  expect(read('New/_New_INDEX.md')).toBe(NOTE)
  expect(existsSync(join(root, 'Old'))).toBe(false)
})

test('a rename that changes only capitals never frees the name for another file, and keeps the text and its history', async () => {
  writeFileSync(join(root, 'draft.md'), 'mine\n')
  const version = await store.append({ path: 'draft.md', name: 'V1', author: { name: 'Writer' }, ts: 1 })
  let theirs = 0
  afterEachRename(() => {
    try { writeFileSync(join(root, 'Draft.md'), THEIRS, { flag: 'wx' }); theirs += 1 } catch { /* the name is taken */ }
  })
  await refusal(ws.renameFile('draft.md', 'Draft.md'))
  const texts = readdirSync(root).filter((name) => name.endsWith('.md')).map(read)
  expect(texts.filter((text) => text === THEIRS)).toHaveLength(theirs)
  expect(texts).toContain('mine\n')
  expect(readdirSync(root)).toContain('Draft.md')
  expect((await store.list({ path: 'Draft.md' })).map((entry) => entry.id)).toEqual([version.id])
})
