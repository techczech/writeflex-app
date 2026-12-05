/**
 * A version save asks Git for its author. On a Mac without Apple's Command Line Tools `/usr/bin/git` is a stub that opens
 * the system install dialog however it is run, so WriteFlex runs its own bundled Git (developer-tools.ts), checked on
 * disk before every lookup, and otherwise falls back to this computer's user name without starting any Git.
 * The probe runs in its own Bun process because it mocks `node:child_process` to record every launch.
 */
import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitRefusal } from '../../src/backup-helper/git-refusal'
import { bundledGit, bundledEnv, bundledGitleaksFolder, standInGitFolder } from '../helpers/bundled-git'

const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }

const probe = String.raw`
  import { mock } from 'bun:test'
  import * as original from 'node:child_process'
  const real = { ...original }
  import { renameSync } from 'node:fs'
  const { root, gitFolder, gitleaksFolder, wrapper, mode } = JSON.parse(process.env.WF_PROBE)
  const started = []
  const spy = (name) => (...args) => { started.push(String(args[0])); return real[name](...args) }
  const child = { ...real, spawn: spy('spawn'), spawnSync: spy('spawnSync'), execFile: spy('execFile'), execFileSync: spy('execFileSync') }
  mock.module('node:child_process', () => ({ ...child, default: child }))
  const tools = await import('./src/main/developer-tools.ts')
  tools.developerToolsSeams.git = gitFolder
  tools.developerToolsSeams.gitleaks = gitleaksFolder
  tools.developerToolsSeams.platform = 'darwin'
  const { humanAuthorForWorkspace } = await import('./src/main/versions.ts')
  const out = { started }
  if (mode === 'other-repo') process.env.GIT_DIR = root + '-elsewhere/.git'
  out.first = (await humanAuthorForWorkspace(root)).name
  if (mode === 'vanish') { renameSync(wrapper, wrapper + '.gone'); out.mark = started.length; out.second = (await humanAuthorForWorkspace(root)).name }
  console.log(JSON.stringify(out))
  process.exit(0)
`

async function lookup(mode: 'missing' | 'present' | 'vanish' | 'other-repo') {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wf-author-no-clt-')))
  try {
    const root = join(scratch, 'collection'), gitFolder = join(scratch, 'bundled-git')
    await mkdir(root); execFileSync(bundledGit, ['init', '-q'], { cwd: root, env: { ...gitEnv, ...bundledEnv } })
    execFileSync(bundledGit, ['config', 'user.name', 'Test Mac'], { cwd: root, env: { ...gitEnv, ...bundledEnv } })
    if (mode === 'other-repo') {
      const elsewhere = root + '-elsewhere'
      await mkdir(elsewhere)
      execFileSync(bundledGit, ['init', '-q'], { cwd: elsewhere, env: { ...gitEnv, ...bundledEnv } })
      execFileSync(bundledGit, ['config', 'user.name', 'Elsewhere'], { cwd: elsewhere, env: { ...gitEnv, ...bundledEnv } })
    }
    // A stand-in for WriteFlex's own Git folder whose git hands over to the bundled one; missing: no git in it.
    const { wrapper } = await standInGitFolder(gitFolder)
    if (mode === 'missing') await rm(wrapper)
    const child = Bun.spawn([process.execPath, '-e', probe], {
      cwd: new URL('../..', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe',
      env: { ...gitEnv, HOME: join(scratch, 'home'), TMPDIR: scratch, WF_PROBE: JSON.stringify({ root, gitFolder, gitleaksFolder: bundledGitleaksFolder, wrapper, mode }) },
    })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (code !== 0) throw new Error(`Probe failed (${code}): ${err}`)
    return { ...(JSON.parse(out.trim().split('\n').pop()!) as { started: string[]; first: string; second?: string; mark?: number }), wrapper }
  } finally { await rm(scratch, { recursive: true, force: true }) }
}
const runsGit = (command: string) => /(^|\/)(git|xcrun)$/.test(command)

test.skipIf(process.platform !== 'darwin')('without WriteFlex\'s own Git a version\'s author falls back to the user name and no Git starts', async () => {
  const r = await lookup('missing')
  expect(r.started.filter(runsGit)).toEqual([])
  expect(r.started.filter(c => c.startsWith('/usr/bin/'))).toEqual([])
  expect(r.first).not.toBe('Test Mac')
}, 60000)

test.skipIf(process.platform !== 'darwin')('with the bundled Git the author comes from it, never the /usr/bin stub', async () => {
  const r = await lookup('present')
  expect(r.first).toBe('Test Mac')
  expect(r.started).toContain(r.wrapper)
  expect(r.started.filter(c => c.startsWith('/usr/bin/'))).toEqual([])
}, 60000)

test.skipIf(process.platform !== 'darwin')('the bundled Git removed while the app runs: the next lookup starts no Git and falls back', async () => {
  const r = await lookup('vanish')
  expect(r.first).toBe('Test Mac')
  expect(r.started.slice(r.mark).filter(runsGit)).toEqual([])
  expect(r.second).not.toBe('Test Mac')
}, 60000)

test.skipIf(process.platform !== 'darwin')('Backup\'s helper never runs Apple\'s stub, also through a link, and never Git looked up on PATH', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wf-backup-stub-')))
  try {
    const link = join(scratch, 'git'), config = async (tools?: object) => { const file = join(scratch, `config-${Math.random()}.json`); await writeFile(file, JSON.stringify({ configVersion: tools ? 2 : 1, ...(tools ? { tools } : {}) })); return file }
    await symlink('/usr/bin/git', link)
    expect(gitRefusal(['run', '--config', await config({ git: link, gitleaks: 'x' })])).toContain('stub')
    expect(gitRefusal(['preview', `--config=${await config({ git: '/usr/bin/git', gitleaks: 'x' })}`, '--vault', 'v'])).toContain('stub')
    expect(gitRefusal(['run', '--config', await config()])).toContain('names its Git program')
    expect(gitRefusal(['run', '--config', await config({ git: bundledGit, gitleaks: 'x' })])).toBeNull()
    expect(gitRefusal(['status', '--runtime-dir', scratch])).toBeNull()
  } finally { await rm(scratch, { recursive: true, force: true }) }
})

test.skipIf(process.platform !== 'darwin')('an inherited Git directory cannot redirect version attribution', async () => {
  expect((await lookup('other-repo')).first).toBe('Test Mac')
}, 60000)
