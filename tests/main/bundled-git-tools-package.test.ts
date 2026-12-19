/**
 * Ticket 13, packaging half (asked for by the release coordinator): every Mach-O file of the Git, Git LFS and gitleaks
 * WriteFlex carries is signed and links only /usr/lib and /System, so the hardened runtime's library validation accepts
 * it. Always checked on the staged folders (development and tests use them); with WRITEFLEX_PACKAGED_APP naming a
 * built `.app` (for example a `--dir` package), checked inside its Resources too, and each tool is run from there.
 * Set WRITEFLEX_PACKAGED_HARDENED=1 for a release build: hardened runtime, timestamp and the team named in WRITEFLEX_PACKAGED_TEAM.
 */
import { expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkBundledTools, linkedLibraries } from '../../scripts/lib/bundled-git-tools-check'
import { bundledGitFolder, bundledGitleaksFolder } from '../helpers/bundled-git'

const app = process.env.WRITEFLEX_PACKAGED_APP

test.skipIf(process.platform !== 'darwin')('the staged Git, Git LFS and gitleaks are signed and link only system libraries', () => {
  const { files, problems } = checkBundledTools([bundledGitFolder, bundledGitleaksFolder])
  expect(problems).toEqual([])
  for (const tool of ['bin/git', 'libexec/git-core/git-lfs', 'libexec/git-core/git-remote-http']) expect(files).toContain(join(bundledGitFolder, tool))
  expect(files).toContain(join(bundledGitleaksFolder, 'gitleaks'))
  // Git Credential Manager's .NET runtime is not carried: it links outside /usr/lib and would need JIT entitlements.
  expect(files.filter(file => /credential-manager|\.dylib$/.test(file))).toEqual([])
})

test.skipIf(!app)('inside the packaged app every bundled Mach-O is signed, links only system libraries, and each tool runs', () => {
  const output = execFileSync(process.execPath, ['scripts/check-bundled-git-tools.ts', app!, ...(process.env.WRITEFLEX_PACKAGED_HARDENED === '1' ? ['--hardened'] : [])], { encoding: 'utf8' })
  expect(output).toContain('git version 2.56.1')
  expect(output).toContain('git-lfs/3.8.1')
  expect(output).toContain('gitleaks 8.30.1')
  expect(output).toContain('One send to a local bare repository arrived.')
  expect(output).toContain('Bundled Git tools: all checks passed.')
}, 60000)

test('Mach-O inspection reads weak, re-exported and lazy dylib loads', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-mach-o-'))
  try {
    const paths = ['/usr/lib/weak.dylib', '/usr/lib/reexport.dylib', '/usr/lib/lazy.dylib']
    const header = Buffer.alloc(32)
    header.writeUInt32LE(0xfeedfacf)
    header.writeUInt32LE(paths.length, 16)
    const commands = [0x80000018, 0x8000001f, 0x20].map((command, i) => {
      const record = Buffer.alloc(64)
      record.writeUInt32LE(command)
      record.writeUInt32LE(record.length, 4)
      record.writeUInt32LE(24, 8)
      record.write(paths[i]!, 24)
      return record
    })
    header.writeUInt32LE(commands.length * 64, 20)
    const file = join(scratch, 'mach-o')
    writeFileSync(file, Buffer.concat([header, ...commands]))
    expect(linkedLibraries(file)).toEqual(paths)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test.skipIf(process.platform !== 'darwin')('the hardened check requires the release team and refuses a different signer', () => {
  expect(() => checkBundledTools([bundledGitleaksFolder], { hardened: true })).toThrow(/team identifier/i)
  const checked = checkBundledTools([bundledGitFolder, bundledGitleaksFolder], { hardened: true, expectedTeam: 'TESTTEAM01' })
  expect(checked.problems).toContainEqual(expect.stringContaining('git-lfs does not have the expected signing team TESTTEAM01'))
})

const gitleaksEntitlements = resolve(import.meta.dir, '../../build/entitlements.gitleaks.plist')
/** A copy of the staged gitleaks, ad-hoc signed with the hardened runtime and, if given, these entitlements. */
const signGitleaksCopy = (file: string, plist?: string) => {
  copyFileSync(join(bundledGitleaksFolder, 'gitleaks'), file)
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime',
    ...(plist ? ['--entitlements', plist] : []), file], { stdio: 'pipe' })
}
/** Only a Mac with System Integrity Protection on kills a hardened binary that maps executable memory without the
 *  entitlement. The Mac Studio (SIP off) and GitHub's hosted runners (SIP off) run it, so they cannot prove the
 *  entitlement is needed; the laptop can. The entitled copy is checked on every Mac in the next test. */
const sipEnabled = (): boolean => {
  const csrutil = spawnSync('/usr/bin/csrutil', ['status'], { encoding: 'utf8' })
  // A failed read must fail the run, not quietly skip the kill check.
  if (csrutil.error || csrutil.status !== 0) throw new Error(`csrutil status failed: ${csrutil.error?.message ?? csrutil.stderr}`)
  return /status: enabled/.test(csrutil.stdout)
}
const enforcesExecutableMemoryRule = process.platform === 'darwin' && !process.env.CI && sipEnabled()

test.skipIf(!enforcesExecutableMemoryRule)('hardened gitleaks without its executable-memory entitlement is killed (needs a Mac with SIP on, not hosted CI)', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-gitleaks-denied-'))
  try {
    const without = join(scratch, 'without-entitlement')
    signGitleaksCopy(without)
    const denied = spawnSync(without, ['version'], { cwd: scratch, encoding: 'utf8', timeout: 5000 })
    expect(denied.error).toBeUndefined()
    expect(denied.signal === 'SIGKILL' || denied.status === 137).toBe(true)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test.skipIf(process.platform !== 'darwin')('ad-hoc hardened gitleaks runs with its signed executable-memory entitlement', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-gitleaks-runtime-'))
  const entitlements = gitleaksEntitlements
  const signCopy = signGitleaksCopy
  const launch = (file: string, args: string[]) => spawnSync(file, args, { cwd: scratch, encoding: 'utf8', timeout: 5000 })
  try {
    const git = join(scratch, 'git'), scannerDir = join(scratch, 'gitleaks')
    mkdirSync(git)
    mkdirSync(scannerDir)
    const scanner = join(scannerDir, 'gitleaks')
    signCopy(scanner, entitlements)
    const version = launch(scanner, ['version'])
    expect(version.error).toBeUndefined()
    expect(version.status).toBe(0)
    expect(version.stdout.trim()).toBe('8.30.1')

    const input = join(scratch, 'scan-input')
    mkdirSync(input)
    writeFileSync(join(input, 'note.md'), 'An ordinary note for the signing test.\n')
    const scan = launch(scanner, ['dir', input, '--no-banner', '--redact'])
    expect(scan.error).toBeUndefined()
    expect(scan.status).toBe(0)

    // Two properly shaped Mach-O copies exercise the checker without a release certificate.
    const other = join(git, 'gitleaks')
    signCopy(other)
    const entitlementProblems = () => checkBundledTools([git, scannerDir], {
      hardened: true, expectedTeam: 'TESTTEAM01', gitleaksPath: scanner,
    }).problems.filter(problem => problem.includes('entitlement'))
    expect(entitlementProblems()).toEqual([])

    signCopy(other, entitlements)
    expect(entitlementProblems()).toEqual([expect.stringContaining(other)])

    const extra = join(scratch, 'extra.plist')
    writeFileSync(extra, readFileSync(entitlements, 'utf8').replace('</dict>',
      '<key>com.apple.security.cs.allow-jit</key><true/></dict>'))
    signCopy(scanner, extra)
    expect(entitlementProblems()).toEqual([expect.stringContaining(other), expect.stringContaining(scanner)])

    signCopy(other)
    signCopy(scanner)
    expect(entitlementProblems()).toEqual([expect.stringContaining(scanner)])
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}, 60000)
