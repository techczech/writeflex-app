/**
 * The search index reads with `pureReadText` (src/main/under-way.ts): the same text as `readFile(path, 'utf8')`, in
 * steps that a quit need not wait for. Asked in Node, as the app runs it: Bun does not say which calls are under way.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { constants } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CloudPresence } from '../../src/main/cloud-presence'
import { Workspace } from '../../src/main/workspace'

setDefaultTimeout(30_000)
let dir: string
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wf-pure-read-'))
  const built = await Bun.build({ entrypoints: [resolve('src/main/under-way.ts')], outdir: dir, target: 'node', format: 'esm', naming: 'u.mjs' })
  expect(built.success).toBe(true)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Runs `body` in Node and gives what it returns. `steps` holds how much each read asked for; `unlisted` counts the
 *  file calls of a step that were not on the list; `whenSized` runs just after the size was asked for; `most` is all that one read gives. */
function inNode(body: string): unknown {
  const script = `
    import * as u from ${JSON.stringify(join(dir, 'u.mjs'))}
    import * as fs from 'node:fs'
    const p = fs.promises, file = ${JSON.stringify(join(dir, 'file.md'))}, STEP = 512 * 1024
    fs.writeFileSync(file, '')
    const handle = await p.open(file), calls = Object.getPrototypeOf(handle), { read, stat } = calls
    await handle.close()
    let steps = [], unlisted = 0, most = Infinity, whenSized = () => {}
    const looked = (call) => { queueMicrotask(() => {
      const now = u.underWay(), files = Object.entries(now.calls).reduce((sum, [kind, n]) => sum + (kind.startsWith('FSReq') ? n : 0), 0)
      if (now.listedReads.length !== files || files === 0) unlisted += 1 // the call before may still be there, answered
    }); return call }
    calls.read = function (...a) { steps.push(a[2]); return looked(read.call(this, a[0], a[1], Math.min(a[2], most))) }
    calls.stat = function (...a) { return looked(stat.apply(this, a)).then((info) => { whenSized(); return info }) }
    const told = (work) => work.then((text) => ({ text }), ({ name, message, code }) => ({ name, message, code }))
    const result = await (async () => { ${body} })()
    fs.writeSync(1, JSON.stringify(result))`
  const ran = spawnSync('node', ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 25_000 })
  if (!ran.stdout) throw new Error(ran.stderr)
  return JSON.parse(ran.stdout)
}

test('the text is the one readFile gives, and every step is on the list', () => {
  expect(inNode(`
    const near = (n, bytes) => Buffer.concat([Buffer.alloc(STEP + n, 'a'), Buffer.from(bytes), Buffer.from(' end')])
    const cases = {
      empty: '', one: 'a', 'a mark of byte order': '\\uFEFF# Canal', 'only that mark': '\\uFEFF', 'a mark within': 'a\\uFEFFb', 'line ends': 'a\\r\\nb\\n',
      'not UTF-8': Buffer.from([0x61, 0xff, 0xfe, 0xc3, 0x28, 0xe2, 0x82, 0x62]), 'cut at the end': Buffer.from([0x61, 0xf0, 0x9f, 0x9a]),
      'one step': Buffer.alloc(STEP, 'a'), 'one step less one': Buffer.alloc(STEP - 1, 'a'), 'one step and one': Buffer.alloc(STEP + 1, 'a'), 'three steps': Buffer.alloc(3 * STEP, 'é'),
      ...Object.fromEntries([-3, -2, -1].flatMap((n) => [['a character across a step ' + n, near(n, '🚤')], ['bytes that are none, there ' + n, near(n, [0xe2, 0x82, 0xf0, 0x9f])]])),
      long: 'Ångström, Čapek, 運河 🚤\\n'.repeat(100_000),
    }
    const differ = []
    for (const [name, text] of Object.entries(cases)) {
      fs.writeFileSync(file, text)
      if (await u.pureReadText(file) !== await p.readFile(file, 'utf8')) differ.push(name)
    }
    return { differ, unlisted, longest: Math.max(...steps) }`)).toEqual({ differ: [], unlisted: 0, longest: 512 * 1024 })
})

test('an ordinary document is one read, and a long one is not many', () => {
  expect(inNode(`
    fs.writeFileSync(file, 'x'.repeat(5_000)); await u.pureReadText(file); const small = steps.length; steps = []
    fs.writeFileSync(file, 'x'.repeat(10_000_000)); await u.pureReadText(file)
    return { small, large: steps.length }`)).toEqual({ small: 1, large: 20 })
})

test('a read that gives less than was asked for is not taken for the end', () => {
  expect(inNode(`
    const text = 'Ångström, 運河 🚤\\n'.repeat(300)
    fs.writeFileSync(file, text); most = 1_000
    return { same: await u.pureReadText(file) === text, unlisted }`)).toEqual({ same: true, unlisted: 0 })
})

test('a file that grows or shrinks once its size is known: all that is there is read, and no more', () => {
  expect(inNode(`
    const wrong = []
    for (const [from, to] of [[0, 10], [100, 101], [100, 102], [100, 5_000], [100, 3 * STEP], [STEP, STEP + 1], [STEP - 1, STEP], [2 * STEP, 5 * STEP], [100, 0], [100, 99], [3 * STEP, 10], [3 * STEP, STEP]]) {
      fs.writeFileSync(file, 'a'.repeat(from))
      const later = 'é'.repeat(Math.floor(to / 2)) + 'b'.repeat(to % 2)
      whenSized = () => fs.writeFileSync(file, later)
      if (await u.pureReadText(file) !== later) wrong.push([from, to])
    }
    return { wrong, unlisted }`)).toEqual({ wrong: [], unlisted: 0 })
})

test('a file longer than a string can be is refused before a byte is read, as readFile refuses it', () => {
  const { ours, theirs, read } = inNode(`
    const { constants } = await import('node:buffer')
    fs.truncateSync(file, constants.MAX_STRING_LENGTH + 1)
    const ours = await told(u.pureReadText(file)), read = steps.length
    return { ours, theirs: await told(p.readFile(file, 'utf8')), read }`) as { ours: object; theirs: object; read: number }
  expect(ours).toEqual(theirs)
  expect(ours).toMatchObject({ name: 'RangeError' })
  expect(read).toBe(0)
})

test('a held file is one listed read, whatever step it is held at', () => {
  execFileSync('/usr/bin/mkfifo', [join(dir, 'pipe')])
  expect(inNode(`
    void u.pureReadText(${JSON.stringify(join(dir, 'pipe'))})
    const out = u.underWay().listedReads.length
    fs.writeSync(1, JSON.stringify(out)); process.kill(process.pid, 'SIGKILL')`)).toBe(1)
})

test('Search leaves out the text of a file that is too long, and does not fail', async () => {
  const root = join(dir, 'vault')
  mkdirSync(root)
  writeFileSync(join(root, 'Locks.md'), 'The survey of the canal.\n')
  writeFileSync(join(root, 'The survey.md'), 'here') // an empty one would count as one only in the cloud
  truncateSync(join(root, 'The survey.md'), constants.MAX_STRING_LENGTH + 1)
  const found = async (cloud: boolean): Promise<string[]> => {
    const workspace = new Workspace(root)
    if (cloud) workspace.cloud = new CloudPresence()
    return (await workspace.search('survey')).matches.map((match) => match.path).sort()
  }
  expect(await found(false)).toEqual(['Locks.md'])
  expect(await found(true)).toEqual(['Locks.md', 'The survey.md']) // in a cloud folder, by its name
})
