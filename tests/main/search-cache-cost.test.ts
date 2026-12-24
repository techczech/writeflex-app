import { heapStats } from 'bun:jsc'
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { chmodSync, cpSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { factsReader } from '../../src/main/file-facts'
import { isOnlineOnly } from '../../src/main/index-read-slots'
import { cacheRecord } from '../../src/main/search-cache-file'
import { SearchIndex, type IndexableFile } from '../../src/main/search-index'
import { Workspace } from '../../src/main/workspace'

// What the search cache may cost: a small edit neither rewrites the file nor serialises it on the main
// thread, and filling the index leaves the process's file threads free. And what must still hold: no
// earlier text after a crash, a readable file whatever moment the app dies, a save on quitting.

let scratch: string
let root: string
let cacheDir: string
let cacheFile: string

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'wf-search-cache-cost-'))
  root = join(scratch, 'vault')
  cacheDir = join(scratch, 'app-data', 'search-index')
  cacheFile = join(cacheDir, createHash('sha1').update(root).digest('hex') + '.json')
  await mkdir(root)
})
afterEach(async () => {
  await SearchIndex.flushPending() // no save of this test's is left for the next
  await rm(scratch, { recursive: true, force: true })
})

/** One modification time for every text, so that a change of the same length leaves the listing as it was. */
const STAMP = 1_750_000_000

const opened = (saveIntervalMs?: number, dir = cacheDir): SearchIndex =>
  new SearchIndex((path) => readFile(join(root, path), 'utf8'), () => [], undefined, undefined, { root, dir, ...(saveIntervalMs === undefined ? {} : { saveIntervalMs }) })

async function put(path: string, content: string, seconds?: number): Promise<IndexableFile> {
  await writeFile(join(root, path), content)
  if (seconds !== undefined) await utimes(join(root, path), seconds, seconds)
  const info = await stat(join(root, path))
  return { path, modifiedAt: info.mtimeMs, size: info.size }
}

function gate(): { opens: Promise<void>; open: () => void } {
  let open!: () => void
  return { opens: new Promise<void>((resolve) => { open = resolve }), open: () => open() }
}

/** `a.md` and `b.md`, read and saved. */
async function savedPair(): Promise<{ index: SearchIndex; files: IndexableFile[] }> {
  const files = [await put('a.md', 'old text\n', STAMP), await put('b.md', 'steady\n', STAMP)]
  const index = opened()
  await index.ensure(files)
  await index.flush()
  return { index, files }
}

/** What the next launch makes of the files on disk now. */
async function relaunched(files: IndexableFile[]): Promise<{ texts: Array<string | undefined>; reads: number }> {
  const dir = await mkdtemp(join(scratch, 'relaunch-'))
  cpSync(cacheDir, dir, { recursive: true })
  const index = opened(undefined, dir)
  await index.ensure(files)
  await index.flush()
  return { texts: files.map((file) => index.get(file.path)?.content), reads: index.reads }
}

/** A copy of what is on disk the moment a cache file other than `ino` stands: as a crash just then would leave it. */
async function afterNextSave(ino: number): Promise<string> {
  await until(() => { const now = statSync(cacheFile, { throwIfNoEntry: false }); return now !== undefined && now.ino !== ino }, 1)
  const left = join(scratch, 'left')
  cpSync(cacheDir, left, { recursive: true })
  return left
}

const filled = async (count: number, body: string): Promise<IndexableFile[]> => {
  const files: IndexableFile[] = []
  for (let i = 0; i < count; i += 1) files.push(await put(`piece-${i}.md`, `# Piece ${i}\n\n${body}`))
  return files
}

const savedPaths = async (file = cacheFile): Promise<string[]> =>
  (JSON.parse((JSON.parse(await readFile(file, 'utf8')) as { payload: string }).payload) as Array<[string]>).map(([path]) => path).sort()

async function until(holds: () => Promise<boolean> | boolean, everyMs = 5): Promise<void> {
  const limit = Date.now() + 4000
  while (!(await holds())) {
    if (Date.now() > limit) throw new Error('It never happened')
    await Bun.sleep(everyMs)
  }
}

test('edits after a save do not rewrite the cache file; quitting does, once', async () => {
  const files = await filled(20, 'Invented text.\n')
  const index = opened()
  await index.ensure(files)
  await index.flush()
  const before = await stat(cacheFile)

  for (let edit = 0; edit < 3; edit += 1) {
    index.invalidate(['piece-3.md'])
    await index.ensure([await put('piece-3.md', `# Edited ${edit}\n`)])
  }
  await Bun.sleep(1000) // past the quiet time after which every edit used to rewrite the file
  expect((await stat(cacheFile)).ino).toBe(before.ino)

  await SearchIndex.flushPending()
  expect((await stat(cacheFile)).ino).not.toBe(before.ino)
  const info = await stat(join(root, 'piece-3.md'))
  files[3] = { path: 'piece-3.md', modifiedAt: info.mtimeMs, size: info.size }
  const reopened = opened()
  await reopened.ensure(files)
  expect(reopened.reads).toBe(0)
  expect(reopened.get('piece-3.md')?.content).toBe('# Edited 2\n')
  expect(await readdir(cacheDir)).toHaveLength(1)
})

test('a change is saved without quitting once the interval has passed', async () => {
  const [file] = await filled(1, 'First.\n')
  const index = opened(0)
  await index.ensure([file])
  await until(async () => (await readFile(cacheFile, 'utf8').catch(() => '')).includes('First.'))
  index.invalidate([file.path])
  await index.ensure([await put(file.path, 'Second.\n')])
  await until(async () => (await readFile(cacheFile, 'utf8')).includes('Second.'))
  await index.flush()
})

test('the cache is neither turned into JSON nor parsed on the main thread', async () => {
  const files = await filled(40, 'Invented text. '.repeat(2000))
  const stringify = JSON.stringify
  const parse = JSON.parse
  let longest = 0
  JSON.stringify = ((...args: Parameters<typeof stringify>) => { const text = stringify(...args); longest = Math.max(longest, text?.length ?? 0); return text }) as typeof stringify
  JSON.parse = ((...args: Parameters<typeof parse>) => { longest = Math.max(longest, args[0].length); return parse(...args) }) as typeof parse
  try {
    const index = opened()
    await index.ensure(files)
    await index.flush()
    const reopened = opened()
    await reopened.ensure(files)
    expect(reopened.reads).toBe(0)
  } finally {
    JSON.stringify = stringify
    JSON.parse = parse
  }
  expect((await stat(cacheFile)).size).toBeGreaterThan(1_000_000)
  expect(longest).toBeLessThan(1000)
})

test('after a crash, a document the app was told had changed is read again even with the same stamp', async () => {
  const files = [await put('a.md', 'old text\n', 1_750_000_000), await put('b.md', 'steady\n', 1_750_000_000)]
  const index = opened()
  await index.ensure(files)
  await index.flush()

  const rewritten = await put('a.md', 'new text\n', 1_750_000_000)
  expect(rewritten).toEqual(files[0])
  index.invalidate(['a.md'])
  // No flush: the process ends here. The next run finds the old cache file and the note beside it.
  const next = opened()
  await next.ensure(files)
  expect(next.get('a.md')?.content).toBe('new text\n')
  expect(next.get('b.md')?.content).toBe('steady\n')
  expect(next.reads).toBe(1)
  await next.flush()
  expect(await readdir(cacheDir)).toEqual([cacheFile.split('/').pop()!])
  await index.flush()
})

test('a change reported while the file is being written is still known after a crash', async () => {
  const files = await filled(200, 'Invented text. '.repeat(4000))
  files[7] = await put('piece-7.md', 'old text\n', STAMP)
  const index = opened()
  await index.ensure(files)
  await index.flush()
  const first = statSync(cacheFile).ino
  index.invalidate(['piece-9.md'])
  await index.ensure(files)

  const saving = index.flush()
  await Bun.sleep(0) // the rows are taken, and the file is being written
  expect(statSync(cacheFile).ino).toBe(first)
  expect(await put('piece-7.md', 'new text\n', STAMP)).toEqual(files[7])
  index.invalidate(['piece-7.md'])
  // The app dies as soon as that file is in place, before the save that follows it: what is on disk then.
  const left = await afterNextSave(first)
  expect(await savedPaths(join(left, cacheFile.split('/').pop()!))).toContain('piece-7.md')
  const next = opened(undefined, left)
  await next.ensure(files)
  expect(next.get('piece-7.md')?.content).toBe('new text\n')
  expect(next.reads).toBe(1)

  await saving
  await next.flush()
}, 15_000)

test('killed in the middle of a save, the app still finds a whole cache', async () => {
  const files = await filled(200, 'Invented text. '.repeat(4000))
  const script = `
    import { readFile } from 'node:fs/promises'
    import { SearchIndex } from ${JSON.stringify(join(import.meta.dir, '../../src/main/search-index.ts'))}
    const files = ${JSON.stringify(files)}
    const index = new SearchIndex((path) => readFile(${JSON.stringify(root + '/')} + path, 'utf8'), () => [], undefined, undefined, { root: ${JSON.stringify(root)}, dir: ${JSON.stringify(cacheDir)} })
    await index.ensure(files)
    await index.flush()
    console.log('saved')
    for (;;) { index.invalidate([]); index.clear(); await index.ensure(files); await index.flush() }
  `
  const child = Bun.spawn(['bun', '-e', script], { stdout: 'pipe', stderr: 'inherit' })
  try {
    const { value } = await child.stdout.getReader().read()
    expect(new TextDecoder().decode(value)).toContain('saved')
    await until(() => readdirSync(cacheDir).some((name) => name.endsWith('.tmp')))
  } finally {
    child.kill('SIGKILL')
    await child.exited
  }
  const reopened = opened()
  await reopened.ensure(files)
  expect(reopened.reads).toBe(0)
  expect(reopened.get('piece-199.md')?.content).toBe(await readFile(join(root, 'piece-199.md'), 'utf8'))
})

test('a temporary file left by an old crash is removed; a recent one is left alone', async () => {
  const files = await filled(2, 'Text.\n')
  const index = opened()
  await index.ensure(files)
  await index.flush()
  await writeFile(cacheFile + '.old.tmp', 'half')
  await utimes(cacheFile + '.old.tmp', 1_750_000_000, 1_750_000_000)
  await writeFile(cacheFile + '.recent.tmp', 'half')
  const reopened = opened()
  await reopened.ensure(files)
  expect(reopened.reads).toBe(0)
  expect((await readdir(cacheDir)).filter((name) => name.endsWith('.tmp'))).toEqual([cacheFile.split('/').pop() + '.recent.tmp'])
})

test('a cache written by 0.29.0-alpha.16 is read, and what is written now is the same format', async () => {
  const files = [await put('ä “quoted”.md', 'Čeština, "quotes" and a tab\t\n'), await put('b.md', '# B\n')]
  const contents = await Promise.all(files.map((file) => readFile(join(root, file.path), 'utf8')))
  const payload = JSON.stringify(files.map((file, i) => [file.path, file.modifiedAt, file.size, contents[i], ['tag']]))
  const digest = createHash('sha256').update(cacheFile.split('/').pop()!).update('\0').update(payload).digest('hex')
  const earlier = JSON.stringify({ version: 1, digest, payload })
  await mkdir(cacheDir, { recursive: true })
  await writeFile(cacheFile, earlier)

  const index = opened()
  await index.refresh(files)
  expect(index.reads).toBe(0)
  expect(files.map((file) => index.get(file.path)?.content)).toEqual(contents)
  expect(index.get('b.md')?.tags).toEqual(['tag'])

  const extra = await put('c.md', '# C\n')
  await index.refresh([...files, extra])
  await index.refresh(files)
  await index.flush()
  expect(await readFile(cacheFile, 'utf8')).toBe(earlier)
})

test('the cache, its folder and its notes are private to the user', async () => {
  const files = await filled(1, 'Text.\n')
  const index = opened()
  await index.ensure(files)
  await index.flush()
  index.invalidate([files[0].path])
  const names = await readdir(cacheDir)
  expect(names).toHaveLength(2)
  for (const name of names) expect((await stat(join(cacheDir, name))).mode & 0o777).toBe(0o600)
  expect((await stat(cacheDir)).mode & 0o777).toBe(0o700)
  await index.flush()
})

test.each([
  ['its text alone', 'x'.repeat(1024 * 1024), 33],
  ['its text as JSON', '"'.repeat(1024 * 1024), 10],
])('a cache over the size limit by %s is not written', async (_case, content, count) => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const index = new SearchIndex(async () => content, () => [], undefined, undefined, { root, dir: cacheDir })
    await index.ensure(Array.from({ length: count }, (_, i) => ({ path: `${i}.md`, modifiedAt: 1, size: 1 })))
    await index.flush()
    expect(await readdir(cacheDir).catch(() => [])).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  } finally { warn.mockRestore() }
})

test('reads of files that never arrive leave room to open a document, and quitting saves the rest', async () => {
  const local = await filled(3, 'Here.\n')
  // A named pipe with no writer holds a reading thread as an online-only file does while it downloads.
  const stalled = Array.from({ length: 12 }, (_, i) => ({ path: `pipe-${i}.md`, modifiedAt: 1, size: 1 }))
  for (const { path } of stalled) expect(Bun.spawnSync(['mkfifo', join(root, path)]).exitCode).toBe(0)
  // Its own process: the app's four file threads whatever the test runner allows, and the reads end with it.
  const script = `
    import { readFile } from 'node:fs/promises'
    import { SearchIndex } from ${JSON.stringify(join(import.meta.dir, '../../src/main/search-index.ts'))}
    const root = ${JSON.stringify(root + '/')}
    const within = (work, ms) => Promise.race([work, Bun.sleep(ms).then(() => 'waited')])
    const index = new SearchIndex((path) => readFile(root + path, 'utf8'), () => [], undefined, undefined, { root: ${JSON.stringify(root)}, dir: ${JSON.stringify(cacheDir)} })
    void index.ensure(${JSON.stringify([...local, ...stalled])})
    await Bun.sleep(700) // long enough for the first two to count as stuck
    const document = await within(readFile(root + 'piece-0.md', 'utf8'), 2000)
    const quit = await within(index.flush().then(() => 'saved'), 3000)
    console.log(JSON.stringify({ document, quit, reads: index.reads }))
    process.kill(process.pid, 'SIGKILL') // the stalled threads would hold an ordinary exit
  `
  const child = Bun.spawn(['bun', '-e', script], { stdout: 'pipe', stderr: 'inherit', env: { ...process.env, UV_THREADPOOL_SIZE: '4' } })
  const result = JSON.parse(await new Response(child.stdout).text()) as unknown
  // Three files that arrived and at most three waiting, not every one of them: one file thread stays free.
  expect(result).toEqual({ document: '# Piece 0\n\nHere.\n', quit: 'saved', reads: 6 })
  expect(await savedPaths()).toEqual(local.map((file) => file.path))
}, 15_000)

test('files on this Mac are read two at a time, over every index in the process together', async () => {
  let reading = 0
  let most = 0
  const read = async (): Promise<string> => {
    most = Math.max(most, reading += 1)
    await Bun.sleep(1)
    reading -= 1
    return 'text'
  }
  const files = Array.from({ length: 20 }, (_, i) => ({ path: `${i}.md`, modifiedAt: 1, size: 4 }))
  const first = new SearchIndex(read, () => [])
  const second = new SearchIndex(read, () => [])
  await Promise.all([first.refresh(files), first.ensure(files), second.refresh(files)])
  expect(most).toBe(2)
  expect([first.size, second.size]).toEqual([20, 20])
})

// A window's index that outlives it, and two windows on one cache file.

test('a closed window reads and saves nothing more, and leaves the note of the window opened after it', async () => {
  const { index: first, files } = await savedPair()
  await first.close()
  const late = await put('late.md', 'late\n', STAMP)
  const begun = gate()
  const arrives = gate()
  const read: string[] = []
  const closing = new SearchIndex(async (path) => {
    read.push(path)
    begun.open()
    await arrives.opens
    return readFile(join(root, path), 'utf8')
  }, () => [], undefined, undefined, { root, dir: cacheDir })
  const filling = closing.ensure([...files, late]).then(() => 'complete', () => 'told it closed')
  await begun.opens
  await closing.close()

  const live = opened()
  await live.ensure(files)
  await put('a.md', 'new text\n', STAMP)
  live.invalidate(['a.md'])
  await live.ensure(files)
  const before = await readdir(cacheDir)
  arrives.open()
  expect(await filling).toBe('told it closed')
  await closing.flush()

  expect(await relaunched(files)).toEqual({ texts: ['new text\n', 'steady\n'], reads: 1 })
  expect(await readdir(cacheDir)).toEqual(before)
  await expect(closing.ensure([await put('later.md', 'later\n', STAMP)])).rejects.toThrow('closed')
  expect(read).toEqual(['late.md'])
  await live.flush()
})

test('a save leaves out what another window was told had changed, and only then deletes its note', async () => {
  const { index: one, files } = await savedPair()
  const other = opened()
  await other.ensure(files)
  await put('a.md', 'new text\n', STAMP)
  other.invalidate(['a.md'])
  await one.ensure([await put('c.md', 'more\n', STAMP)])
  await one.flush() // it still holds the old text of a.md
  expect(await savedPaths()).toEqual(['b.md', 'c.md'])
  expect(await readdir(cacheDir)).toHaveLength(1)
  expect(await relaunched(files)).toEqual({ texts: ['new text\n', 'steady\n'], reads: 1 })
  await other.flush()
})

test('two windows saving the same cache at once never bring back an earlier text', async () => {
  const { index: one, files } = await savedPair()
  const other = opened()
  await other.ensure(files)
  await one.ensure([await put('c.md', 'more\n', STAMP)])
  const saving = one.flush()
  await put('a.md', 'new text\n', STAMP)
  other.invalidate(['a.md'])
  await other.ensure(files)
  const both = Promise.all([saving, other.flush()])
  one.invalidate(['b.md'])
  await both
  await Promise.all([one.flush(), other.flush()])
  expect((await relaunched(files)).texts).toEqual(['new text\n', 'steady\n'])
})

// Notes that could not be written, or are not whole.

test('a change that cannot be noted takes the old cache with it, and is noted again at the next one', async () => {
  const { index, files } = await savedPair()
  await put('a.md', 'new text\n', STAMP)
  chmodSync(cacheDir, 0o500)
  try { index.invalidate(['a.md']) } finally { chmodSync(cacheDir, 0o700) }
  expect((await relaunched(files)).texts).toEqual(['new text\n', 'steady\n'])
  index.invalidate(['b.md'])
  const notes = (await readdir(cacheDir)).filter((name) => name.endsWith('.stale'))
  expect(notes).toHaveLength(1)
  expect(await readFile(join(cacheDir, notes[0]), 'utf8')).toBe('["a.md","b.md"]\n')
  // In memory nothing is lost: the next save brings the cache back.
  await index.ensure(files)
  await index.flush()
  expect(await relaunched(files)).toEqual({ texts: ['new text\n', 'steady\n'], reads: 0 })
})

test('a cache that can be neither noted nor removed is not called gone, and the change is noted when it can be', async () => {
  const { index, files } = await savedPair()
  const record = cacheRecord(cacheFile)
  const warned = spyOn(console, 'warn').mockImplementation(() => {})
  chmodSync(cacheFile, 0o400)
  chmodSync(cacheDir, 0o500)
  try {
    expect([record.changed(['a.md']), record.changed(['a.md'])]).toEqual([false, false])
    expect(warned).toHaveBeenCalledTimes(1)
  } finally {
    chmodSync(cacheDir, 0o700)
    chmodSync(cacheFile, 0o600)
    warned.mockRestore()
  }
  await put('a.md', 'new text\n', STAMP)
  index.invalidate(['b.md'])
  expect((await relaunched(files)).texts).toEqual(['new text\n', 'steady\n'])
  await index.flush()
})

test('a note written only in part does not count as written', async () => {
  const { index, files } = await savedPair()
  await put('a.md', 'new text\n', STAMP)
  const write = fs.writeSync
  const short = spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: Uint8Array | string) => write(fd, Buffer.from(data as string).subarray(0, 4))) as typeof write)
  try { index.invalidate(['a.md']) } finally { short.mockRestore() }
  expect((await relaunched(files)).texts).toEqual(['new text\n', 'steady\n'])
  await index.flush()
})

test('a change that cannot be noted during a save keeps that save from standing', async () => {
  const { index, files } = await savedPair()
  await index.ensure([await put('c.md', 'more\n', STAMP)])
  const { ino } = statSync(cacheFile)
  const saving = index.flush()
  await Bun.sleep(0) // the rows are taken, and the file is being written
  await put('a.md', 'new text\n', STAMP)
  const full = spyOn(fs, 'writeSync').mockImplementation(() => { throw new Error('ENOSPC') })
  try {
    index.invalidate(['a.md'])
    const left = await afterNextSave(ino)
    const next = opened(undefined, left)
    await next.ensure(files)
    expect(next.get('a.md')?.content).toBe('new text\n')
    await saving
  } finally { full.mockRestore() }
})

test.each([
  ['cut short in a name', (text: string) => text.slice(0, 5)],
  ['cut short before its end', (text: string) => text.slice(0, -1)],
  ['empty', () => ''],
  ['not a list of names', () => '{"a":1}\n'],
])('notes that are damaged (%s) make the load a miss, and the next save replaces them', async (_case, damage) => {
  const { index, files } = await savedPair()
  await put('a.md', 'new text\n', STAMP)
  index.invalidate(['a.md'])
  const note = join(cacheDir, (await readdir(cacheDir)).find((name) => name.endsWith('.stale'))!)
  await writeFile(note, damage(await readFile(note, 'utf8')))
  const dir = join(scratch, 'after')
  cpSync(cacheDir, dir, { recursive: true })
  for (const reads of [2, 0]) {
    const next = opened(undefined, dir)
    await next.ensure(files)
    expect(files.map((file) => next.get(file.path)?.content)).toEqual(['new text\n', 'steady\n'])
    expect(next.reads).toBe(reads)
    await next.flush()
  }
  expect(await readdir(dir)).toHaveLength(1)
  await index.flush()
})

// Reads that never end.

/** An index whose `stuck` documents never arrive until `release`. */
function withStuckReads(stuck: string[], onlineOnly?: (path: string) => boolean): { index: SearchIndex; filling: Promise<void>; started: string[]; release: () => void; add: (paths: string[]) => Promise<void> } {
  const arrives = gate()
  const started: string[] = []
  const index = new SearchIndex(async (path) => {
    started.push(path)
    if (stuck.includes(path)) await arrives.opens
    return 'text'
  }, () => [], onlineOnly)
  const add = (paths: string[]): Promise<void> => index.ensure(paths.map((path) => ({ path, modifiedAt: 1, size: 4 })))
  return { index, filling: add(stuck), started, release: arrives.open, add }
}
const soon = <T>(work: Promise<T>, ms: number): Promise<T | 'still waiting'> => Promise.race([work, Bun.sleep(ms).then(() => 'still waiting' as const)])
const names = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${prefix}-${i}.md`)

test('two downloads that never end hold up no file that is on this Mac, in their own index or another', async () => {
  const away = withStuckReads(names('away', 6), (path) => path.startsWith('away'))
  const here = withStuckReads([])
  try {
    expect(await soon(here.add(names('here', 20)), 300)).toBeUndefined()
    void away.add(names('mixed', 20))
    await until(() => away.index.size === 20)
    expect(away.started.filter((path) => path.startsWith('away'))).toHaveLength(2)
  } finally { away.release() }
  await away.filling
})

test('files that looked local and never arrive give way to the next ones, but never take the last file thread', async () => {
  const stuck = withStuckReads(names('stuck', 2))
  const here = withStuckReads([])
  const more = withStuckReads([])
  let bound: ReturnType<typeof withStuckReads> | undefined
  try {
    expect(await soon(here.add(['here.md']), 2000)).toBeUndefined()
    // Eight more stuck reads of either kind: three in all may hold a thread, whatever is asked for.
    bound = withStuckReads([...names('away', 4), ...names('looks-local', 4)], (path) => path.startsWith('away'))
    await Bun.sleep(700)
    expect(stuck.started.length + bound.started.length).toBe(3)
    expect(await soon(more.add(['more.md']), 100)).toBe('still waiting')
  } finally {
    stuck.release()
    bound?.release()
  }
  await Promise.all([stuck.filling, bound.filling])
  await until(() => more.index.size === 1)
})

test.each(['closed', 'left open'])('searches asked again and again behind stuck downloads do not pile up (%s)', async (then) => {
  const stuck = withStuckReads(names('stuck', 2), () => true)
  const files = names('away', 1420).map((path) => ({ path, modifiedAt: 1, size: 4 }))
  const index = new SearchIndex(async () => 'text', () => [], () => true)
  const promises = (): number => { Bun.gc(true); return heapStats().objectTypeCounts.Promise ?? 0 }
  const before = promises()
  const asked: Array<Promise<string>> = []
  const answer = then === 'closed' ? 'told it closed' : 'complete'
  try {
    for (let i = 0; i < 20; i += 1) {
      asked.push(index.refresh(files).then(() => index.size === files.length ? 'complete' : 'told a part was all', () => 'told it closed'))
      await Bun.sleep(5)
    }
    // A few for each search, not one for each document of each search.
    expect(promises() - before).toBeLessThan(500)
    if (then === 'closed') {
      await index.close()
      expect(new Set(await Promise.all(asked))).toEqual(new Set([answer]))
    }
  } finally { stuck.release() }
  const released = performance.now()
  await Bun.sleep(0)
  expect(performance.now() - released).toBeLessThan(50)
  expect(new Set(await Promise.all(asked))).toEqual(new Set([answer]))
  expect(index.reads).toBe(then === 'closed' ? 0 : files.length)
  await stuck.filling
})

test('a queued file that arrives on this Mac is read at the next request, and one that leaves it takes no local slot', async () => {
  const away = new Set([...names('stuck', 2), 'arrives.md'])
  const waits = withStuckReads(names('stuck', 2), (path) => away.has(path))
  const local = withStuckReads(names('busy', 1))
  try {
    const first = waits.add(['arrives.md'])
    await Bun.sleep(10)
    expect(waits.started).toEqual(names('stuck', 2))
    away.delete('arrives.md')
    expect(await soon(waits.add(['arrives.md']), 300)).toBe('still waiting') // the third thread is taken
    // The one local read ends; the arrived file is next, though both downloads are still stuck.
    void waits.add(['leaves.md'])
    away.add('leaves.md')
    void waits.add(['leaves.md'])
    local.release()
    expect(await soon(first, 300)).toBeUndefined()
    await Bun.sleep(20)
    expect(waits.started).toEqual([...names('stuck', 2), 'arrives.md'])
  } finally {
    local.release()
    waits.release()
  }
  await until(() => waits.index.size === 4)
})

test('a search whose read a later one takes over waits for the later one', async () => {
  const arrives = [gate(), gate()]
  let reads = 0
  const index = new SearchIndex(async () => {
    const read = reads++
    await arrives[read].opens
    return `text ${read}`
  }, () => [])
  const file = { path: 'a.md', modifiedAt: 1, size: 6 }
  const earlier = index.refresh([file]).then(() => index.get('a.md')?.content)
  await until(() => reads === 1)
  const later = index.refresh([{ ...file, modifiedAt: 2 }])
  await until(() => reads === 2)
  arrives[0].open()
  expect(await soon(earlier, 50)).toBe('still waiting')
  arrives[1].open()
  expect(await earlier).toBe('text 1')
  await later
})

test('closing tells whoever waits that the texts are not all there', async () => {
  await put('a.md', 'here\n')
  const ws = new Workspace(root)
  const arrives = gate()
  Object.assign(ws, { searchIndex: new SearchIndex(async () => { await arrives.opens; return 'here' }, () => []) })
  const files = await ws.listFiles()
  const asked = [ws.search('here'), ws.checklistProgress(), factsReader(ws, files)].map((asking) => asking.then(() => 'complete', (error: Error) => error.message))
  try {
    await until(() => ws.searchIndex.reads > 0)
    await Bun.sleep(20)
    await ws.searchIndex.close()
    for (const told of await Promise.all(asked)) expect(told).toContain('closed before all')
    await expect(ws.search('here')).rejects.toThrow('closed before all')
    // Work that goes on in the closed Collection still reads the file it needs.
    expect((await (await factsReader(ws, files)).read(files[0])).content).toBe('here\n')
  } finally { arrives.open() }
})

test('a file with a size but no bytes on this disk is the online-only kind', async () => {
  await writeFile(join(root, 'away.md'), '')
  await truncate(join(root, 'away.md'), 100)
  await writeFile(join(root, 'empty.md'), '')
  await writeFile(join(root, 'here.md'), 'x')
  expect(['away.md', 'empty.md', 'here.md', 'gone.md'].map((path) => isOnlineOnly(join(root, path)))).toEqual([true, false, false, false])
})

test('quitting waits only so long for a save that never answers; the old cache and its notes stand', async () => {
  const { index, files } = await savedPair()
  await put('a.md', 'new text\n', STAMP)
  index.invalidate(['a.md'])
  await index.ensure(files)
  const before = await readdir(cacheDir)
  const { ino } = await stat(cacheFile)

  const post = Worker.prototype.postMessage
  const withheld: Array<() => void> = []
  Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: never[]) {
    if (message === null) withheld.push(() => post.call(this, message, ...rest))
    else post.call(this, message, ...rest)
  } as typeof post
  const started = performance.now()
  try { expect(await soon(SearchIndex.flushPending(), 1900)).toBeUndefined() } finally { Worker.prototype.postMessage = post }
  expect(performance.now() - started).toBeGreaterThan(1400)
  expect(withheld).toHaveLength(1)
  withheld[0]() // even if it finishes after all
  await Bun.sleep(100)
  expect((await stat(cacheFile)).ino).toBe(ino)
  expect(await readdir(cacheDir)).toEqual(before)
  expect(await relaunched(files)).toEqual({ texts: ['new text\n', 'steady\n'], reads: 1 })
})

test.each([[false], [true]])('a folder moved to the name another had shows its own documents, now and after a restart (documentOnly: %p)', async (documentOnly) => {
  for (const folder of ['A', 'B']) await mkdir(join(root, folder))
  await put('A/a.md', 'first\n', STAMP)
  await put('B/a.md', 'other\n', STAMP)
  const found = async (ws: Workspace, word: string): Promise<string[]> => (await ws.search(word)).matches.map((match) => match.path)
  const searched = async (ws: Workspace): Promise<string[][]> => [await found(ws, 'first'), await found(ws, 'other')]
  const ws = new Workspace(root, { searchCacheDir: cacheDir })
  expect(await searched(ws)).toEqual([['A/a.md'], ['B/a.md']])
  await ws.searchIndex.flush()

  await ws.renameFolder('A', 'Out', { documentOnly })
  await ws.renameFolder('B', 'A', { documentOnly })
  const later = join(scratch, 'later')
  cpSync(cacheDir, later, { recursive: true })
  expect(await searched(ws)).toEqual([['Out/a.md'], ['A/a.md']])
  const next = new Workspace(root, { searchCacheDir: later })
  expect(await searched(next)).toEqual([['Out/a.md'], ['A/a.md']])
  await Promise.all([ws.searchIndex.flush(), next.searchIndex.flush()])
})
