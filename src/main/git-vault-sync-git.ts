import { bundledToolSentence, macHttpsAuthSentence, remoteNotFoundSentence } from '../shared/git-sync-view'
/** Argument-array Git transport, bounded in time/output. Raw stderr never leaves this module. */
import { spawn } from 'node:child_process'
import { chmod, mkdtemp, open, writeFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { refuse, GitSyncFailure } from './git-vault-sync-types'
import { systemGit, bundledGitEnvironment, bundledHttpsAvailable, bundledToolFault, developerToolsSeams, inheritedGitEnvironment, nonInteractiveGitEnv } from './developer-tools'
export type GitOutput = { code: number; out: Buffer; rejected: boolean; auth: boolean; /** No usable sign-in reached the host: nothing stored that Git could read, or the host refused it. */ signIn?: boolean; remoteMissing?: boolean; connectionFailed?: boolean }
class GitCommandTimeout extends Error {}
type RemoteLocation = { host: string; repository: string; localPath?: string; protocol?: 'https' }

export type SyncGit = ReturnType<typeof syncGit>
export function syncGit(cwd: string, trustedEnv: Record<string, string> = {}, timeoutMs = 20_000, networkTimeoutMs = 180_000) {
  const bundled = developerToolsSeams.platform === 'darwin'
  const inherited = inheritedGitEnvironment()
  async function run(args: readonly string[], extra: Record<string, string> = {}, input?: Buffer, limitMs = timeoutMs): Promise<GitOutput> {
    const git = await systemGit()
    if (!git) refuse('tools-missing', bundledToolSentence('Git'))
    if (args[0] === 'lfs' && await bundledToolFault('Git LFS')) refuse('tools-missing', bundledToolSentence('Git LFS'))
    // Git diff refreshes stat entries even with optional locks disabled. Let it verify
    // content against a disposable index, so reads neither mutate the real index nor
    // mistake an inode replacement for unsent writing.
    if (args[0] === 'diff' && !extra.GIT_INDEX_FILE) {
      const folder = await mkdtemp(join(tmpdir(), 'writeflex-diff-'))
      try {
        const index = await text(['rev-parse', '--path-format=absolute', '--git-path', 'index'])
        const copy = join(folder, 'index'), handle = await open(index, 'r')
        let second: number
        try { second = Math.floor((await handle.stat()).mtimeMs / 1000); await writeFile(copy, await handle.readFile()) } finally { await handle.close() }
        // Git checks an entry by content only while its mtime is not older than the index file's (racy rule): a
        // same-size in-place edit in the checkout's second matches the old stat block. A copy newer than the index
        // would hide that edit, so it keeps the index's second (rounded down: more entries checked, never fewer).
        await utimes(copy, second, second)
        // Git never runs its index writer here, whose racy pass would read every racy entry (large files included), not
        // only the pathspec's; the copy is thrown away, so the write was never needed. A read-only folder stops Git
        // creating the lock; where chmod does not apply (Windows), a lock already beside the copy does the same.
        if (process.platform === 'win32') await writeFile(copy + '.lock', '', { flag: 'wx' })
        else await chmod(folder, 0o500)
        return await run(['-c', 'diff.autoRefreshIndex=true', ...args], { ...extra, GIT_INDEX_FILE: copy }, input, limitMs)
      } finally { await chmod(folder, 0o700).catch(() => {}); await rm(folder, { recursive: true, force: true }) }
    }
    return new Promise((resolve, reject) => {
      const env = bundled ? bundledGitEnvironment({ ...trustedEnv, ...extra }) : { ...inherited, ...trustedEnv, ...nonInteractiveGitEnv, ...extra }
      const child = spawn(git, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false',
        '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'core.quotePath=false', '-c', 'diff.autoRefreshIndex=false', ...args],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true, windowsHide: true })
      let bytes = 0, stderr = '', done = false
      const output: Buffer[] = []
      const kill = () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill('SIGKILL') } }
      const finish = (failure?: Error) => {
        if (done) return
        done = true; clearTimeout(timer)
        if (failure) { kill(); reject(failure) }
        else resolve({ code: child.exitCode ?? -1, out: Buffer.concat(output),
          rejected: /non-fast-forward|fetch first|stale info/i.test(stderr),
          auth: /authentication failed|permission denied|could not read username|could not read password|terminal prompts disabled|HTTP[^\n]*40[13]|returned error: 40[13]/i.test(stderr),
          signIn: /authentication failed|could not read username|could not read password|terminal prompts disabled|HTTP[^\n]*401|returned error: 401/i.test(stderr),
          remoteMissing: /(?:repository|project)[^\n]*not found|returned error: 404/i.test(stderr),
          connectionFailed: /could not resolve (?:host|hostname|proxy)|failed to connect|couldn.t connect|connect to host[^\n]*connection (?:refused|timed out)|network is unreachable|no route to host|connection timed out|operation timed out/i.test(stderr) })
      }
      const timer = setTimeout(() => finish(new GitCommandTimeout('Git did not finish in time.')), limitMs)
      child.stdout.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 64 * 1024 * 1024) finish(new Error('Git output exceeded the safe limit.')); else output.push(chunk) })
      child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 65536) stderr += chunk.toString().slice(0, 65536 - stderr.length) })
      child.on('error', () => finish(new Error('Git could not start.')))
      child.on('close', () => finish())
      child.stdin.on('error', () => { /* exit status reports a rejected input */ })
      child.stdin.end(input)
    })
  }
  async function ok(args: readonly string[], extra?: Record<string, string>, input?: Buffer): Promise<Buffer> {
    const result = await run(args, extra, input)
    if (result.code !== 0) refuse('operation-failed', `Git could not finish ${args[0] === '-c' ? 'commit-tree' : args[0]} (exit ${result.code}). Your writing is safe on this Mac.`)
    return result.out
  }
  const text = async (args: readonly string[], extra?: Record<string, string>) => (await ok(args, extra)).toString().trimEnd()
  async function network(args: readonly string[], location?: RemoteLocation): Promise<GitOutput> {
    const offline = () => new GitSyncFailure({
      code: 'network-unavailable', message: 'The remote host could not be reached.', connectionConfirmed: true,
    })
    if (location?.protocol === 'https' && !bundledHttpsAvailable()) refuse('tools-missing', bundledToolSentence('Git'))
    let result: GitOutput
    try { result = await run(args, { LC_ALL: 'C' }, undefined, networkTimeoutMs) }
    catch (error) {
      if (error instanceof GitSyncFailure) throw error
      if (error instanceof GitCommandTimeout) throw offline()
      refuse('operation-failed', 'Git could not finish contacting the repository.')
    }
    if (result.code === 0) return result
    const missingLocal = location?.localPath
      ? await stat(location.localPath).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ENOTDIR')
      : false
    if (location && (missingLocal || result.remoteMissing)) {
      const place = location.localPath ?? location.host + '/' + location.repository
      throw new GitSyncFailure({ code: 'remote-not-found', place,
        message: remoteNotFoundSentence(place) })
    }
    if (result.auth) refuse('auth-refused', bundled && result.signIn && location?.protocol === 'https'
      ? macHttpsAuthSentence : 'Git sign-in was refused. Check the existing Git credentials or SSH key, then try again.')
    if (result.rejected) return result
    if (result.connectionFailed) throw offline()
    refuse('operation-failed', 'Git could not finish contacting the repository.')
  }
  return { run, ok, text, network }
}
export function nul(buffer: Buffer): string[] { return buffer.toString().split('\0').filter(Boolean) }
export function safePath(path: string): boolean {
  return !!path && !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') && path.split('/').every(p => p !== '..' && p !== '.' && p !== '' && p.toLowerCase() !== '.git')
}
export function machineState(path: string): boolean { return path.split('/').some(p => p.toLowerCase() === '.writeflex' || p.toLowerCase() === '.bridle') }
export type TreeEntry = { mode: string; oid: string }
export async function entries(git: SyncGit, tree: string): Promise<Map<string, TreeEntry>> {
  const map = new Map<string, TreeEntry>()
  for (const record of nul(await git.ok(['ls-tree', '-rz', tree]))) {
    const tab = record.indexOf('\t'), match = /^(\d+) blob ([a-f0-9]+)$/.exec(record.slice(0, tab))
    const path = record.slice(tab + 1)
    if (!match || !safePath(path)) refuse('unsupported', 'This repository has a path or file type that automatic sync cannot safely update.')
    map.set(path, { mode: match[1], oid: match[2] })
  }
  return map
}

/** Raw blob application cannot emulate checkout filters or platform newline conversion. */
export async function checkConversions(git: SyncGit, paths: string[], indexEnv: Record<string, string> = {}, cached = false): Promise<void> {
  if (!paths.length) return
  const attrs = nul(await git.ok(['check-attr', ...(cached ? ['--cached'] : []), '-z', '--stdin', 'filter', 'eol', 'text'], indexEnv, Buffer.from(paths.join('\0') + '\0')))
  for (let i = 0; i < attrs.length; i += 3) if (!['unspecified', 'unset'].includes(attrs[i + 2])) refuse('content-conversion', 'A Git content filter or line-ending conversion applies here. Update this repository with Git before syncing.', attrs[i])
  const autocrlf = await git.run(['config', '--get', 'core.autocrlf'])
  const eol = await git.run(['config', '--get', 'core.eol'])
  if (['true', 'input'].includes(autocrlf.out.toString().trim()) || eol.out.toString().trim() === 'crlf') refuse('content-conversion', 'This repository uses Git line-ending conversion. Update it with Git before syncing.', paths[0])
}
export const excludedSyncPath = (path: string): boolean => path.split('/').some(part => part === '.DS_Store' || /^\.writeflex-sync-.*\.tmp$/.test(part))
