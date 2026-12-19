// Git vault sync: Network and retries.
// Guards ADR-0055 parcel 1c and parcel 4: rejected pushes retry within a bound, unreachable remotes stop without change, network calls have their own time limit, and identical no-progress work is not retried.
// Real `git`, a bare remote and two clones through the shared fixture; no Electron.
import { test, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { writeFile, chmod, rename, mkdir, link, symlink, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureForFile, tree, snapshot, text } from './git-vault-sync-fixture'
import { testWithSafeSyncGit, testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const fixture = fixtureForFile()

const timeout = 60_000

testWithSafeSyncGitAndGitleaks('a real rejected push fetches, integrates and succeeds on a bounded retry', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'draft.md', 'A sent after the remote moves.\n'); let pushes = 0
    const engine = f.engineA({ checkpoint: async phase => { if (phase === 'before-push' && ++pushes === 1) { await f.put(f.b, 'second.md', 'B moved the remote.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date') } } })
    expect((await engine.send(f.av)).state).toBe('up-to-date'); expect(pushes).toBe(2)
    expect(await text(f.a, 'second.md')).toBe('B moved the remote.\n'); await f.B.fetchAndIntegrate(f.bv); expect(await tree(f.a)).toEqual(await tree(f.b))
  } finally { await f.close() }
}, timeout)

test('missing local remote returns its location and leaves dirty writing, index and HEAD unchanged', async () => {
  const f = await fixture()
  try {
    const missing = join(f.base, 'not-a-remote.git')
    f.git(f.a, 'remote', 'set-url', 'origin', missing); await f.put(f.a, 'draft.md', 'Unsent writing stays here.\n')
    const before = await snapshot(f), result = await f.A.send(f.av)
    expect(result.state).toBe('stopped'); expect(result.reason).toMatchObject({
      code: 'remote-not-found', place: missing,
      message: 'WriteFlex could not find ' + missing + ', or no longer has access to it. Nothing can be sent or received until that is put right. Your writing is saved on this Mac.',
    })
    expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGit('network calls have a separately configurable longer bound and kill a timed-out upload pack', async () => {
  const { bundledGit } = await import('../helpers/bundled-git')
  const f = await fixture()
  try {
    // The remote side starts, leaves a marker, then stalls for two seconds before serving the fetch with WriteFlex's own Git.
    const script = join(f.base, 'slow-upload-pack.sh'), started = join(f.base, 'upload-pack-started')
    await writeFile(script, '#!/bin/sh\n: > "' + started + '"\nsleep 2\nexec "' + bundledGit + '" upload-pack "$@"\n'); await chmod(script, 0o700)
    f.git(f.a, 'config', 'remote.origin.uploadpack', script)
    // Success leg: the fetch outlives the 1 s local Git limit because network calls take their own bound. That bound is
    // generous here (test-only), so a slow runner cannot turn the two-second stall into a false network failure.
    const began = Date.now()
    const r = await f.engineA({ gitTimeoutMs: 1000, networkTimeoutMs: 30_000 }).fetchAndIntegrate(f.av)
    expect(r.reason).toBeUndefined(); expect(Date.now() - began).toBeGreaterThanOrEqual(1500)
    // Failure leg: a started upload pack that outlives a short network bound is killed and leaves the repository as it was.
    await rm(started, { force: true })
    const before = await snapshot(f)
    const failed = await f.engineA({ gitTimeoutMs: 1000, networkTimeoutMs: 100 }).fetchAndIntegrate(f.av)
    expect(existsSync(started)).toBe(true)
    expect(failed.reason?.code).toBe('network-unavailable'); expect(await snapshot(f)).toEqual(before)
  } finally { await f.close() }
}, timeout)

test('M2 scheduler blocks identical no-progress work until new bytes arrive',async()=>{
 const f=await fixture();try{
  const {SendProgress,pendingFingerprint}=await import('../../src/main/git-sync-progress')
  await f.put(f.a,'.bridle/journal.jsonl','{"ts":1}\n')
  const paths=['.bridle/journal.jsonl'], guard=new SendProgress(), first=await pendingFingerprint(f.a,paths,f.gitEnv)
  expect(guard.shouldSend(first)).toBe(true);expect(guard.completed(first,first,true)).toBe(true)
  expect(guard.shouldSend(await pendingFingerprint(f.a,paths,f.gitEnv))).toBe(false)
  await f.put(f.a,'.bridle/journal.jsonl','{"ts":1}\n{"ts":2}\n')
  expect(guard.shouldSend(await pendingFingerprint(f.a,paths,f.gitEnv))).toBe(true)
 }finally{await f.close()}
},120000)

testWithSafeSyncGit('an unreachable host is offline while a missing branch on a reachable repository is a fault', async () => {
  const f = await fixture()
  try {
    f.git(f.a, 'remote', 'set-url', 'origin', 'ssh://127.0.0.1:1/fixture.git')
    expect((await f.A.fetchAndIntegrate(f.av)).reason?.code).toBe('network-unavailable')
    f.git(f.a, 'remote', 'set-url', 'origin', f.remote)
    f.git(f.a, 'switch', '-c', 'local-branch')
    // A fresh vault pin permits checking the new branch so the transport sees the missing ref.
    expect((await f.A.setEnabled(f.av, true)).reason).toBeUndefined()
    expect((await f.A.fetchAndIntegrate(f.av)).reason?.code).toBe('operation-failed')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a failed pending inspection is distinct from an empty pending list', async () => {
  const f = await fixture()
  try {
    await f.put(f.a, 'draft.md', 'Still waiting.\n')
    const index = join(f.a, '.git', 'index')
    const engine = f.engineA({ checkpoint: async phase => {
      if (phase === 'before-push') {
        await rename(index, index + '.fixture-copy')
        await mkdir(index)
      }
    } })
    const remote = f.git(f.remote, 'rev-parse', 'HEAD')
    const r = await engine.send(f.av)
    expect(r.reason).toBeDefined()
    expect(r.pendingUnknown).toBe(true)
    expect(f.git(f.remote, 'rev-parse', 'HEAD')).toBe(remote)
  } finally { await f.close() }
}, timeout)

test.skipIf(process.platform !== 'darwin')('a missing bundled HTTPS helper is a named Git fault before sending', async () => {
  const { developerToolsSeams } = await import('../../src/main/developer-tools')
  const { bundledGit, bundledGitFolder } = await import('../helpers/bundled-git')
  const f = await fixture()
  const original = developerToolsSeams.git
  try {
    const incomplete = join(f.base, 'incomplete-git'), core = join(incomplete, 'libexec', 'git-core')
    await mkdir(core, { recursive: true })
    await mkdir(join(incomplete, 'bin'))
    await link(bundledGit, join(incomplete, 'bin', 'git'))
    for (const name of ['git', 'git-lfs']) await link(join(bundledGitFolder, 'libexec', 'git-core', name), join(core, name))
    await symlink('git-remote-http', join(core, 'git-remote-https'))
    f.git(f.a, 'remote', 'set-url', 'origin', 'https://127.0.0.1:1/fixture.git')
    developerToolsSeams.git = incomplete
    const stopped = await f.A.send(f.av)
    expect(stopped.reason).toMatchObject({ code: 'tools-missing', message: expect.stringContaining("WriteFlex's own copy of Git") })
    await symlink(join(bundledGitFolder, 'libexec/git-core/git-remote-http'), join(core, 'git-remote-http'))
    expect((await f.A.send(f.av)).reason).toEqual(stopped.reason)
  } finally { developerToolsSeams.git = original; await f.close() }
}, timeout)

test.skipIf(process.platform !== 'darwin')('an HTTPS authentication refusal explains Keychain and the supported sign-in routes', async () => {
  const { developerToolsSeams } = await import('../../src/main/developer-tools')
  const { bundledGit, standInGitFolder } = await import('../helpers/bundled-git')
  const { stopSentence } = await import('../../src/shared/git-sync-view')
  const f = await fixture()
  const original = developerToolsSeams.git
  try {
    const shell = '#!/bin/sh\nfor arg do\n  if [ "$arg" = fetch ]; then echo "fatal: Authentication failed" >&2; exit 128; fi\ndone\nexec "' + bundledGit + '" "$@"\n'
    const { folder } = await standInGitFolder(join(f.base, 'auth-refusal'), shell)
    f.git(f.a, 'remote', 'set-url', 'origin', 'https://example.invalid/vault.git')
    developerToolsSeams.git = folder
    const failed = await f.A.fetchAndIntegrate(f.av)
    expect(failed.reason?.code).toBe('auth-refused')
    expect(stopSentence(failed.reason!)).toBe("WriteFlex sync cannot read a password stored only in the macOS Keychain, so sign in with gh auth login followed by gh auth setup-git, or use an SSH address.")
  } finally { developerToolsSeams.git = original; await f.close() }
}, timeout)

test.skipIf(process.platform !== 'darwin')('a signed-in account without access, or a local permission error, does not blame the Keychain', async () => {
  const { developerToolsSeams } = await import('../../src/main/developer-tools')
  const { bundledGit, standInGitFolder } = await import('../helpers/bundled-git')
  const { stopSentence, stopSentences } = await import('../../src/shared/git-sync-view')
  const f = await fixture()
  const original = developerToolsSeams.git
  try {
    f.git(f.a, 'remote', 'set-url', 'origin', 'https://example.invalid/vault.git')
    const refusals = ['fatal: unable to access \'https://example.invalid/vault.git/\': The requested URL returned error: 403', 'error: cannot open .git/FETCH_HEAD: Permission denied']
    for (const [index, line] of refusals.entries()) {
      const shell = '#!/bin/sh\nfor arg do\n  if [ "$arg" = fetch ]; then echo "' + line + '" >&2; exit 128; fi\ndone\nexec "' + bundledGit + '" "$@"\n'
      developerToolsSeams.git = (await standInGitFolder(join(f.base, 'refusal-' + index), shell)).folder
      const failed = await f.A.fetchAndIntegrate(f.av)
      expect(failed.reason?.code).toBe('auth-refused')
      expect(stopSentence(failed.reason!)).toBe(stopSentences['auth-refused'])
    }
  } finally { developerToolsSeams.git = original; await f.close() }
}, timeout)
