/** What one send or receive actually did, for the sync event log (git-sync-events.ts). The engine records only
 *  what it already holds at its push and installation boundaries (paths from trees it read, the merge's installed
 *  list); it runs no Git for the record while it holds the repository queue or the installation lock. The optional
 *  enrichment below (commits of other tools, work already on the remote) runs after the operation's own result is
 *  settled, compares commits with commits, has one overall time limit, and is skipped at quit. Any failure there
 *  marks the record `unmeasured`; nothing in measurement can stop or fail the operation. */
import type { SyncGit } from './git-vault-sync-git'
import { SYNC_EVENT_PATHS, type SyncEndRecord, type SyncReceived, type SyncSent } from './git-sync-events'

export type SyncFacts = {
  sent?: SyncSent
  received?: SyncReceived
  /** Pair identity → the local document it keeps. */
  pairs: Map<string, string>
  alreadySent?: { count: number; authors: string[] }
  unmeasured?: true
  /** Revisions in hand when the remote was first looked at, for enrichment after the operation. */
  looked?: { git: SyncGit; prefix: string; head: string; remote: string; previous?: string }
  /** The pushed range, when this operation's push advanced the remote with a change. */
  pushed?: { tip: string; remote: string }
  /** Documents this operation held back because the secret check flagged them (paths only, ticket 14). */
  held?: { count: number; paths: string[] }
}
export const ENRICH_LIMIT_MS = 2000
export const newFacts = (): SyncFacts => ({ pairs: new Map() })
export const boundedPaths = (paths: string[]) => paths.slice(0, SYNC_EVENT_PATHS)
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 60) || 'unnamed'
const WRITEFLEX_EMAIL = 'writeflex@localhost'

/** Optional facts, after the operation: at most `limitMs` in all; an error or the limit marks the record unmeasured. */
export async function enrich(facts: SyncFacts, computerName: string, limitMs = ENRICH_LIMIT_MS): Promise<void> {
  const looked = facts.looked, pushed = facts.pushed
  if (!looked || (!pushed && (!looked.previous || looked.previous === looked.remote))) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const found: Pick<SyncFacts, 'alreadySent'> & { foreign?: SyncSent['foreign'] } = {}
  const work = (async () => {
    found.alreadySent = await alreadySentByOthers(looked.git, looked.head, looked.remote, looked.previous, looked.prefix, computerName)
    if (pushed) found.foreign = await foreignCommits(looked.git, pushed.tip, pushed.remote)
    return true
  })()
  try {
    const finished = await Promise.race([work, new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), limitMs); timer.unref?.() })])
    if (!finished) { facts.unmeasured = true; work.catch(() => undefined); return }
    if (found.alreadySent) facts.alreadySent = found.alreadySent
    if (found.foreign && facts.sent) facts.sent = { ...facts.sent, foreign: found.foreign }
  } catch { facts.unmeasured = true }
  finally { clearTimeout(timer) }
}

type Commit = { author: string; committer: string; email: string }
async function commits(git: SyncGit, args: string[]): Promise<Commit[]> {
  const out = await git.ok(['log', '-z', '--max-count=200', '--format=%an%x1f%cn%x1f%ce', ...args])
  return out.toString().split('\0').filter(Boolean).map(entry => {
    const [author = '', committer = '', email = ''] = entry.replace(/^\n/, '').split('\x1f')
    return { author, committer, email }
  })
}
const madeByWriteFlex = (c: Commit) => c.email === WRITEFLEX_EMAIL && c.committer.startsWith('WriteFlex on ')
const summary = (list: Commit[]) => ({ count: list.length, authors: [...new Set(list.map(c => clean(c.author)))].slice(0, 5) })

/** Commits in a pushed range that WriteFlex did not make (another tool committed them here). */
export async function foreignCommits(git: SyncGit, tip: string, remote: string): Promise<SyncSent['foreign']> {
  const others = (await commits(git, [tip, '--not', remote])).filter(c => !madeByWriteFlex(c))
  return others.length ? summary(others) : undefined
}

/**
 * Commits this Mac had (reachable from its branch) that are now on the remote but were not on it when this
 * WriteFlex last looked: something other than this WriteFlex sent them. WriteFlex commits from another computer
 * arrived from elsewhere and are left out. Limited to the vault's own folder.
 */
export async function alreadySentByOthers(git: SyncGit, head: string, remote: string, previous: string | undefined, prefix: string, computerName: string): Promise<SyncFacts['alreadySent']> {
  if (!previous || previous === remote) return undefined
  if ((await git.run(['cat-file', '-e', previous + '^{commit}'])).code !== 0) return undefined
  const base = await git.run(['merge-base', head, remote])
  if (base.code !== 0) return undefined
  const shared = base.out.toString().trim()
  const list = (await commits(git, [shared, '--not', previous, ...(prefix ? ['--', `:(top,literal)${prefix}`] : [])]))
    .filter(c => !madeByWriteFlex(c) || c.committer === 'WriteFlex on ' + computerName)
  return list.length ? summary(list) : undefined
}

export function factsRecord(facts: SyncFacts): Pick<SyncEndRecord, 'sent' | 'received' | 'pairs' | 'pairCount' | 'alreadySent' | 'held' | 'unmeasured'> {
  return {
    ...(facts.held ? { held: facts.held } : {}),
    ...(facts.sent ? { sent: facts.sent } : {}),
    ...(facts.received ? { received: facts.received } : {}),
    ...(facts.pairs.size ? { pairs: [...facts.pairs].slice(0, SYNC_EVENT_PATHS).map(([id, path]) => ({ id, path })), pairCount: facts.pairs.size } : {}),
    ...(facts.alreadySent ? { alreadySent: facts.alreadySent } : {}),
    ...(facts.unmeasured ? { unmeasured: true as const } : {}),
  }
}
