// Opening a document waits for its own bytes and nothing else: the reading thread (document-read.ts), the
// hold on what an opening starts by itself (text-first.ts) and the half-done moves settled after the text
// (open-collections.ts). The whole path, in the app with stalled file threads, is
// tests/e2e/open-document-first.spec.ts.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { closeSync, constants, existsSync, openSync } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentReader } from '../../src/main/document-read'
import { readEditorFile } from '../../src/main/editor-read'
import { OpenCollections } from '../../src/main/open-collections'
import { appHasCollectionOpen, presencePath, replyKeyPath } from '../../src/main/reply-key'
import { TextFirst } from '../../src/main/text-first'
import { prepareVersionMove } from '../../src/main/version-moves'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'wf-document-first-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** A document whose bytes have not arrived: a pipe nobody has written to yet. */
async function downloading(name: string): Promise<{ path: string; arrive(text: string): Promise<void> }> {
  const path = join(root, name)
  execFileSync('/usr/bin/mkfifo', [path])
  return { path, arrive: async (text) => { const end = await open(path, 'w'); await end.writeFile(text); await end.close() } }
}

test('documents still downloading hold back no other, and one opened twice is read once', async () => {
  const reader = new DocumentReader()
  const slow = await Promise.all(['one.md', 'two.md', 'three.md', 'four.md', 'five.md'].map(downloading))
  await writeFile(join(root, 'local.md'), '# Local\n')
  const answered: string[] = []
  const reads = slow.map((file) => reader.read(file.path).then((got) => { answered.push(file.path); return got }))
  const again = reader.read(slow[0]!.path)
  expect((await reader.read(join(root, 'local.md'))).content).toBe('# Local\n')
  expect(answered).toEqual([])
  // The pipe is one reader's: a second read of it would leave one of the two waiting for ever.
  for (const [n, file] of slow.entries()) await file.arrive(`Text ${n}\n`)
  expect((await Promise.all(reads)).map((got) => got.content)).toEqual([0, 1, 2, 3, 4].map((n) => `Text ${n}\n`))
  expect((await again).content).toBe('Text 0\n')
})

test('a document replaced while it was being read is answered as it is now', async () => {
  const reader = new DocumentReader()
  const slow = await downloading('note.md')
  const read = reader.read(slow.path)
  await pause(50)
  const end = await open(slow.path, 'w')
  await writeFile(join(root, 'newer'), 'Newer text.\n')
  await rename(join(root, 'newer'), slow.path)
  await end.writeFile('Older text.\n')
  await end.close()
  expect((await read).content).toBe('Newer text.\n')
})

/** Holds a read of `path` that has begun: the file it has opened is then replaced, and gives its bytes when told. */
async function begun(path: string): Promise<(text: string) => Promise<void>> {
  const end = await open(path, 'w')
  return async (text) => { await end.writeFile(text); await end.close() }
}

test('a document renamed while it was being read is missing, not opened under its old name', async () => {
  const slow = await downloading('note.md')
  const read = readEditorFile(new Workspace(root), 'note.md')
  const finish = await begun(slow.path)
  await rename(slow.path, join(root, 'moved.md'))
  await finish('Older text.\n')
  expect(await read).toEqual({ kind: 'missing' })
})

test('a document replaced again while it was read again is answered as it is now', async () => {
  const slow = await downloading('note.md')
  const read = readEditorFile(new Workspace(root), 'note.md')
  const first = await begun(slow.path)
  await rename(slow.path, join(root, 'first'))
  const second = await downloading('note.md')
  await first('First text.\n')
  const finish = await begun(second.path)
  await rename(second.path, join(root, 'second'))
  await writeFile(slow.path, 'Latest text.\n')
  await finish('Second text.\n')
  expect(await read).toMatchObject({ kind: 'read', content: 'Latest text.\n' })
})

test('a document replaced at every try is said to be unavailable: no text that was already replaced is shown', async () => {
  await downloading('note.md')
  let answered = false
  const read = readEditorFile(new Workspace(root), 'note.md').finally(() => { answered = true })
  let replaced = 0
  while (!answered) {
    const finish = await begun(join(root, 'note.md'))
    await rename(join(root, 'note.md'), join(root, `old-${replaced}`))
    await downloading('note.md')
    await finish(`Text ${replaced++}\n`)
    await pause(30)
    if (replaced > 10) throw new Error('it never gave up')
  }
  expect(await read).toEqual({ kind: 'unavailable' })
  expect(replaced).toBe(4)
})

test('however many documents are downloading, one on this Mac is read at once; one that arrives while it queues queues no longer', async () => {
  let arrived = ''
  const reader = new DocumentReader((_info, path) => path.includes('away-') && path !== arrived)
  const away = Array.from({ length: 80 }, (_, n) => join(root, `away-${n}.md`))
  execFileSync('/usr/bin/mkfifo', away)
  await writeFile(join(root, 'local.md'), '# Local\n')
  let over = false
  const reads = Promise.all(away.map((path) => reader.read(path)))
  const local = (path: string) => Promise.race([reader.read(path).then((got) => got.content), pause(2_000).then(() => 'still waiting')])
  try {
    expect(await local(join(root, 'local.md'))).toBe('# Local\n')
    // Queued behind the sixteen, on this Mac by now, and asked for again. (A pipe takes a writer once it is being read.)
    arrived = away[40]!
    const again = local(arrived)
    const finish = await Promise.race([begun(arrived), pause(2_000)])
    await finish?.('Arrived.\n')
    expect(await again).toBe('Arrived.\n')
  } finally {
    // Every pipe is ended, again and again, until each queued read has had its turn.
    const ending = (async () => { while (!over) { for (const path of away) closeSync(openSync(path, 'r+')); await pause(5) } })()
    await reads
    over = true
    await ending
  }
})

test('at most thirty-two reads are at work at once', async () => {
  const pipes = Array.from({ length: 40 }, (_, n) => join(root, `${n}.md`))
  execFileSync('/usr/bin/mkfifo', pipes)
  const reader = new DocumentReader()
  let over = false
  const reads = Promise.all(pipes.map((path) => reader.read(path)))
  // A pipe takes a writer that will not wait only while it is being read.
  const read = () => pipes.filter((path) => { try { closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK)); return true } catch { return false } })
  const seen = new Set<string>()
  try {
    // Threads take a moment to start, and closing a writer ends the read: counted at the first look that sees any.
    await pause(1_500)
    for (const path of read()) seen.add(path)
    expect(seen.size).toBe(32)
  } finally {
    const ending = (async () => { while (!over) { for (const path of pipes) closeSync(openSync(path, 'r+')); await pause(5) } })()
    await reads
    over = true
    await ending
  }
})

test('sixteen reads that never end hold back no document that is on this Mac', async () => {
  const slow = await Promise.all(Array.from({ length: 16 }, (_, n) => downloading(`${n}.md`)))
  await writeFile(join(root, 'local.md'), '# Local\n')
  const reader = new DocumentReader()
  const reads = slow.map((file) => reader.read(file.path))
  const got = await Promise.race([reader.read(join(root, 'local.md')).then((read) => read.content), pause(2_000).then(() => 'still waiting')])
  for (const file of slow) await file.arrive('Text\n')
  await Promise.all(reads)
  expect(got).toBe('# Local\n')
})

test('the command line finds the app from the moment a Collection is open, whatever order it closed and opened in', async () => {
  const keys = join(root, 'keys')
  const collections = new OpenCollections({ keyFolder: keys })
  const there = () => [replyKeyPath(keys, root), presencePath(keys, root)].map((path) => existsSync(path))
  // Looked at with nothing awaited: no file thread had a chance to answer.
  const opened = collections.register(root)
  expect(there()).toEqual([true, true])
  expect(await appHasCollectionOpen([keys], root)).toBe(true)
  await opened
  const closed = collections.close(root)
  void collections.register(root)
  expect(there()).toEqual([true, true])
  await closed
  await pause(300) // the first opening's start time, asked for and late, is not written for the second's
  expect(there()).toEqual([true, true])
  expect(await appHasCollectionOpen([keys], root)).toBe(true)
  void collections.close(root)
  expect(there()).toEqual([false, false])
  await pause(300)
  expect(there()).toEqual([false, false])
})

// In a process of its own: the edit is made by the reading thread itself, between the bytes and what is asked of
// the file afterwards, which no timing from outside can hit each time.
const editedDuringRead = String.raw`
  import { mock } from 'bun:test'
  import threads from 'node:worker_threads'
  import { readFileSync, writeFileSync } from 'node:fs'
  const root = process.env.WF_ROOT, file = root + '/note.md'
  class Worker extends threads.Worker {
    constructor(code, options) {
      super('{ const fs = require("node:fs"), read = fs.readFileSync; fs.readFileSync = (from, ...rest) => { const bytes = read(from, ...rest); if (typeof from === "number" && String(bytes) === "old") fs.writeFileSync(' + JSON.stringify(file) + ', "edited outside"); return bytes } };' + code, options)
    }
  }
  void mock.module('node:worker_threads', () => ({ Worker }))
  const { readEditorFile } = await import('./src/main/editor-read.ts')
  const { Workspace } = await import('./src/main/workspace.ts')
  const workspace = new Workspace(root)
  const read = await readEditorFile(workspace, 'note.md')
  // Another edit from outside, then a save of what was typed over the text that was read.
  writeFileSync(file, 'edited again')
  const save = await workspace.saveEditorText('note.md', read.content + ' and typed', { kind: 'disk', text: read.content }).then(() => 'saved', (error) => error.constructor.name)
  console.log(JSON.stringify({ content: read.content, size: read.file.size, save, disk: readFileSync(file, 'utf8') }))
  process.exit(0)
`

test('a document edited in place while it was being read is answered as edited, and no save goes over an outside edit', async () => {
  await writeFile(join(root, 'note.md'), 'old')
  const child = Bun.spawnSync([process.execPath, '-e', editedDuringRead], { cwd: join(import.meta.dir, '../..'), env: { ...process.env, WF_ROOT: await realpath(root) }, timeout: 20_000 })
  expect(child.stderr.toString()).toBe('')
  expect(JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!)).toEqual({ content: 'edited outside', size: 14, save: 'DiskChangedUnderBuffer', disk: 'edited again' })
})

test('the answers for a document that is not there, cannot be read, or is outside are as before', async () => {
  const workspace = new Workspace(root)
  await writeFile(join(root, 'note.md'), '# Note\n')
  await mkdir(join(root, 'folder.md'))
  await symlink(join(root, 'nowhere'), join(root, 'dangling.md'))
  await symlink('/etc/hosts', join(root, 'outside.md'))
  const read = await readEditorFile(workspace, 'note.md')
  expect(read).toEqual({ kind: 'read', ...(await workspace.readFile('note.md')) })
  expect(await readEditorFile(workspace, 'gone.md')).toEqual({ kind: 'missing' })
  for (const path of ['folder.md', 'dangling.md', 'outside.md', '../outside.md']) expect(await readEditorFile(workspace, path)).toEqual({ kind: 'unavailable' })
})

test('a document whose name led outside by the time its bytes arrived gives no text', async () => {
  const slow = await downloading('note.md')
  const read = readEditorFile(new Workspace(root), 'note.md')
  await pause(50)
  const end = await open(slow.path, 'w')
  await rm(slow.path)
  await symlink('/etc/hosts', slow.path)
  await end.writeFile('Older text.\n')
  await end.close()
  expect(await read).toEqual({ kind: 'unavailable' })
})

test('history answers wait for the opening, then for a read under way, and run one at a time', async () => {
  const first = new TextFirst({ drawMs: 5, readMs: 1_000 })
  const order: string[] = []
  const one = first.after(() => { order.push('history 1') })
  await pause(30)
  expect(order).toEqual([])
  let arrive!: () => void
  void first.reading(new Promise<void>((resolve) => { arrive = resolve })).then(() => { order.push('text') })
  first.shown()
  // The first click's work must not run on into the second's: it is started and never finishes.
  const two = first.after(() => { order.push('history 2'); return new Promise(() => {}) })
  void two
  const three = first.after(() => { order.push('history 3') })
  await pause(30)
  expect(order).toEqual([])
  arrive()
  await Promise.all([one, three])
  expect(order).toEqual(['text', 'history 1', 'history 2', 'history 3'])
})

test('with nothing waiting a history answer is given at once, and only one in a turn', async () => {
  const idle = new TextFirst()
  idle.shown()
  const order: string[] = []
  const one = idle.after(() => { order.push('one') })
  const two = idle.after(() => { order.push('two') })
  expect(order).toEqual(['one'])
  await Promise.all([one, two])
  await pause(20)
  const three = idle.after(() => { order.push('three') })
  expect(order).toEqual(['one', 'two', 'three'])
  await three
  await expect(idle.after(() => { throw new Error('unreadable') })).rejects.toThrow('unreadable')
})

test('nothing waits for ever: a page that never asks, a document that never shows, a read that never ends', async () => {
  await new TextFirst({ boundMs: 10 }).opened
  const asked = new TextFirst({ shownMs: 10 })
  asked.asked()
  await asked.opened
  const stuck = new TextFirst({ readMs: 10 })
  stuck.shown()
  void stuck.reading(new Promise(() => {}))
  expect(await stuck.after(() => 'history')).toBe('history')
})

test('a Collection is open at once; a move left half done is settled later, once, and before the first write', async () => {
  await writeFile(join(root, 'a.md'), '# First\n')
  const workspace = new Workspace(root)
  const versions = new VersionStore(workspace)
  await versions.append({ path: 'a.md', name: 'First', author: { name: 'Writer' }, ts: 1 })
  const intent = prepareVersionMove(root, 'a.md', 'b.md') // and the app stopped before the file moved
  const journal = () => readFile(join(root, '.writeflex/versions.jsonl'), 'utf8')
  const cancelled = `"id":"${intent.id}","state":"cancelled"`
  const open = new OpenCollections()
  try {
    void open.register(root)
    expect(open.isOpen(root)).toBe(true)
    let textShown!: () => void
    const shown = new Promise<void>((resolve) => { textShown = resolve })
    // As a window does (windows.ts): the first write turn is the recovery's.
    const recovered = workspace.exclusiveAll(async () => { await shown; await open.recover(root) })
    const renamed = workspace.renameFile('a.md', 'b.md')
    await pause(30)
    expect(await journal()).not.toContain(cancelled)
    textShown()
    await Promise.all([recovered, renamed])
    const text = await journal()
    expect(text.split(cancelled).length).toBe(2)
    expect(text.indexOf(cancelled)).toBeLessThan(text.lastIndexOf('"to":"b.md"'))
    expect((await versions.list({ path: 'b.md' })).map((version) => version.name)).toEqual(['First'])
    // A move of this session, under way, is not this recovery's to cancel.
    const live = prepareVersionMove(root, 'b.md', 'c.md')
    await open.recover(root)
    expect(await journal()).not.toContain(`"id":"${live.id}","state":"cancelled"`)
  } finally { await open.closeAll() }
})

test('recovery that comes late cancels only moves begun before the Collection was opened', async () => {
  for (const name of ['a.md', 'b.md']) await writeFile(join(root, name), `# ${name}\n`)
  const versions = new VersionStore(new Workspace(root))
  for (const path of ['a.md', 'b.md']) await versions.append({ path, name: 'First', author: { name: 'Writer' }, ts: 1 })
  const earlier = prepareVersionMove(root, 'a.md', 'c.md')
  await pause(5)
  const open = new OpenCollections()
  try {
    void open.register(root)
    await pause(5)
    const live = prepareVersionMove(root, 'b.md', 'd.md')
    await open.recover(root)
    await open.settled()
    const journal = await readFile(join(root, '.writeflex/versions.jsonl'), 'utf8')
    expect(journal).toContain(`"id":"${earlier.id}","state":"cancelled"`)
    expect(journal).not.toContain(`"id":"${live.id}","state":"cancelled"`)
  } finally { await open.closeAll() }
})

test('the checklist counts of a whole Collection are taken in slices, and are those of one moment', async () => {
  const text = (n: number) => `# List ${n}\n\n${`- [${n % 2 ? 'x' : ' '}] An item to do, with a few words after it\n`.repeat(3_000)}`
  for (let n = 0; n < 60; n++) await writeFile(join(root, `list-${n}.md`), text(n))
  await writeFile(join(root, 'plain.md'), '# Plain\n')
  const workspace = new Workspace(root)
  const files = await workspace.listFiles()
  await workspace.searchIndex.refresh(files)
  workspace.listFiles = async () => files // so all that is left of the ask is the counting
  let turns = 0
  let counting = true
  // The third turn another gets drops a document still to be counted, as a change on disk does.
  const others = (async () => { while (counting) { await new Promise((next) => setImmediate(next)); turns += 1; if (turns === 3) workspace.searchIndex.invalidate(['list-59.md']) } })()
  const progress = await workspace.checklistProgress()
  const during = turns
  counting = false
  await others
  expect(during).toBeGreaterThan(3)
  expect(progress.length).toBe(60)
  for (let n = 0; n < 60; n++) expect(progress.find((row) => row.path === `list-${n}.md`)).toEqual({ path: `list-${n}.md`, done: n % 2 ? 3_000 : 0, total: 3_000 })
})
