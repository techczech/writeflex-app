/**
 * When may a quit end the app although a read is held (src/main/under-way.ts)? Asked in Node, as the app runs it:
 * Bun does not say which calls are under way. A named pipe nobody writes to stands for a download that never arrives.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

setDefaultTimeout(30_000) // a call that is not on the list is looked at for 3 s
let dir: string
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wf-under-way-'))
  execFileSync('/usr/bin/mkfifo', [join(dir, 'pipe')])
  writeFileSync(join(dir, 'text'), 'Ångström '.repeat(20_000))
  const built = await Bun.build({ entrypoints: [resolve('src/main/under-way.ts')], outdir: dir, target: 'node', format: 'esm', naming: 'u.mjs' })
  expect(built.success).toBe(true)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Runs `body` with a read held, then asks whether only held reads stay. The process then ends itself. */
function ask(body: string, held = `void u.pureRead(() => p.readFile(pipe))`): { stays: boolean; ms: number; wrote: string } {
  const out = join(dir, 'out')
  rmSync(out, { force: true })
  const script = `
    import * as u from ${JSON.stringify(join(dir, 'u.mjs'))}
    import { promises as p, writeSync } from 'node:fs'
    import { spawn } from 'node:child_process'
    const pipe = ${JSON.stringify(join(dir, 'pipe'))}, out = ${JSON.stringify(out)}, text = ${JSON.stringify(join(dir, 'text'))}
    const pause = (ms) => new Promise((later) => setTimeout(later, ms))
    u.watchUnderWay()
    ${held}
    ${body}
    const from = Date.now(), stays = await u.onlyReadsStay()
    writeSync(1, JSON.stringify({ stays, ms: Date.now() - from }))
    process.kill(process.pid, 'SIGKILL')`
  const ran = spawnSync('node', ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 })
  if (!ran.stdout) throw new Error(ran.stderr)
  return { ...JSON.parse(ran.stdout), wrote: existsSync(out) ? readFileSync(out, 'utf8') : '' }
}

test('one held read and nothing else: the app may end', () => {
  const { stays, ms } = ask('')
  expect(stays).toBe(true)
  expect(ms).toBeGreaterThanOrEqual(290)
})

test('nothing held: an ordinary end, at once', () => {
  expect(ask('', '')).toMatchObject({ stays: false })
})

test('a listed read that is in no file call does not stand for a write that is', () => {
  expect(ask(`void u.pureRead(() => new Promise(() => {})); void p.writeFile(pipe, 'x')`, '').stays).toBe(false)
  expect(ask(`void u.pureRead(() => new Promise(() => {})); void p.writeFile(pipe, 'x')`).stays).toBe(false)
})

test('a read is on the list for the one file call that began with it, and for no later one', () => {
  expect(ask(`void u.pureRead(async () => { await p.stat(text); await p.writeFile(pipe, 'x') }); await pause(50)`, '').stays).toBe(false)
  expect(ask(`void u.pureRead(async () => { await pause(1); await p.readFile(pipe) }); await pause(50)`, '').stays).toBe(false)
  expect(ask(`void u.pureRead(() => Promise.all([p.readFile(pipe), p.writeFile(pipe, 'x')]))`, '').stays).toBe(false)
})

test('a write in several steps, with pauses between them, is finished first', () => {
  const steps = `void (async () => { for (let i = 0; i < 8; i++) { await p.appendFile(out, String(i)); await pause(110) } })()`
  expect(ask(steps)).toMatchObject({ stays: true, wrote: '01234567' })
})

test('a file whose opening answers and whose reading does not is still one held read', () => {
  // Opened for both, so opening the pipe answers; its reading then waits.
  expect(ask('', `const { constants } = await import('node:fs'); const file = await p.open(pipe, constants.O_RDWR); void u.pureRead(() => file.read(Buffer.alloc(9), 0, 9))`).stays).toBe(true)
})

test('a helper program, or a held call that is not listed: the app waits as before', () => {
  expect(ask(`spawn('/bin/sleep', ['6'], { stdio: 'ignore' })`).stays).toBe(false)
  expect(ask(`void p.readFile(pipe)`).stays).toBe(false)
})
