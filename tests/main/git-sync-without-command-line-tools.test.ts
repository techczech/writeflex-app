/**
 * Ticket 13 (docs/plans/disk-writes-2026-11/tickets/13-writeflex-ships-its-own-git.md), test 1: a Mac with no Command Line
 * Tools and no Homebrew. `PATH` holds only the system folders and `DEVELOPER_DIR` names a folder that does not exist, so
 * Apple's `/usr/bin` stubs and `xcode-select` could find no developer tools. The two-clone fixture still sends and
 * receives writing with WriteFlex's own Git, and its own gitleaks still holds back a planted secret (ticket 14). Every process the
 * probe starts is one of the bundled tools. On main this stops before the first send: no Git is found, which is what
 * the Command Line Tools screen showed. The probe runs in its own Bun process with that reduced environment.
 */
import { expect, test } from 'bun:test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledGitFolder, bundledGitleaksFolder } from '../helpers/bundled-git'

const probe = String.raw`
  import { mock } from 'bun:test'
  import * as original from 'node:child_process'
  const real = { ...original }
  import { randomBytes } from 'node:crypto'
  import { readFile } from 'node:fs/promises'
  import { join } from 'node:path'
  const started = []
  const spy = (name) => (...args) => { started.push(String(args[0])); return real[name](...args) }
  const child = { ...real, spawn: spy('spawn'), spawnSync: spy('spawnSync'), execFile: spy('execFile'), execFileSync: spy('execFileSync'), exec: spy('exec'), execSync: spy('execSync') }
  mock.module('node:child_process', () => ({ ...child, default: child }))
  mock.module('child_process', () => ({ ...child, default: child }))
  const { fixture } = await import('./tests/main/git-vault-sync-fixture.ts')
  const f = await fixture()
  const out = { started }
  try {
    await f.put(f.av, 'draft.md', 'Written on Mac A, which has no developer tools.\n')
    const sent = await f.A.send(f.av)
    out.sent = sent.reason?.code ?? null
    const received = await f.B.fetchAndIntegrate(f.bv)
    out.received = received.reason?.code ?? null
    out.textOnB = await readFile(join(f.bv, 'draft.md'), 'utf8')
    const tip = () => f.git(f.base, '--git-dir', f.remote, 'rev-parse', 'main')
    const before = tip()
    const fake = 'ghp_' + randomBytes(18).toString('hex')
    await f.put(f.av, 'secret.md', 'Synthetic fixture only: ' + fake + '\n')
    const blocked = await f.A.send(f.av)
    out.blocked = blocked.reason?.code ?? null
    out.blockedDocument = blocked.reason?.document ?? null
    out.held = (blocked.held ?? []).map(h => h.path + ':' + h.cause)
    out.remoteUnchanged = tip() === before
    out.secretShown = JSON.stringify(blocked).includes(fake)
  } finally { await f.close() }
  console.log(JSON.stringify(out))
  process.exit(0)
`

test.skipIf(process.platform !== 'darwin')('no Command Line Tools and no Homebrew: two clones send and receive with WriteFlex\'s own Git, and its gitleaks holds back a planted secret', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wf-no-clt-two-macs-')))
  try {
    const env: Record<string, string> = {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', DEVELOPER_DIR: join(scratch, 'no-developer-tools'),
      HOME: join(scratch, 'home'), TMPDIR: scratch, LANG: 'en_GB.UTF-8',
    }
    const child = Bun.spawn([process.execPath, '-e', probe], { cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', env })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (code !== 0) throw new Error(`Probe failed (${code}): ${err}`)
    const r = JSON.parse(out.trim().split('\n').pop()!) as { started: string[]; sent: string | null; received: string | null; textOnB: string; blocked: string | null; blockedDocument: string | null; held: string[]; remoteUnchanged: boolean; secretShown: boolean }
    expect(r.sent).toBeNull()
    expect(r.received).toBeNull()
    expect(r.textOnB).toBe('Written on Mac A, which has no developer tools.\n')
    expect(r.blocked).toBeNull()
    expect(r.blockedDocument).toBeNull()
    expect(r.held).toEqual(['secret.md:secret'])
    expect(r.remoteUnchanged).toBe(true)
    expect(r.secretShown).toBe(false)
    // Only the bundled tools ran: never a /usr/bin stub, xcode-select, Homebrew, or a Git looked up on PATH.
    expect(r.started.length).toBeGreaterThan(0)
    expect(r.started.filter(command => !command.startsWith(bundledGitFolder + '/') && !command.startsWith(bundledGitleaksFolder + '/'))).toEqual([])
    expect(r.started.some(command => command === join(bundledGitleaksFolder, 'gitleaks'))).toBe(true)
  } finally { await rm(scratch, { recursive: true, force: true }) }
}, 120000)
