/**
 * Ticket 11 (disk-writes plan) and check 13: with WriteFlex's sync on for a vault, the remote-copy status comes from the
 * commit WriteFlex last confirmed on the remote and the bytes on disk now, never from the backup tool's records. A decoy
 * records reading (protected, current, fresh) says the opposite of the truth in every case. Real Git, a bare remote.
 */
import { expect } from 'bun:test'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureForFile } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks as test } from './git-sync-prerequisites'
import { createHash, randomBytes } from 'node:crypto'
import { routeOf, type GitView } from '../../src/shared/git-sync-view'
import type { GitVaultSyncResult } from '../../src/main/git-vault-sync-types'
import { presentProtection, turnOnCaution, type RemoteProtection } from '../../src/shared/remote-protection'

const fixture = fixtureForFile()
const decoyProtection = (verifiedAt: number): RemoteProtection => ({ tool: { name: 'OtherSync', remote: 'GitHub' }, ignored: { checkedAt: verifiedAt, notes: { count: 0, examples: [] }, recovery: { count: 0, examples: [] }, history: { count: 0, examples: [] }, sources: [] }, readAt: Date.now(),
  evidence: { state: 'protected', unit: 'decoy', verifiedAt, head: 'a'.repeat(40), root: '/decoy', branch: 'main', coverage: { kind: 'current' } } })
/** The panel's own derivation: the engine's real result into gitState and routeOf, then presentProtection with the decoy. */
const panel = (result: GitVaultSyncResult, extra: Partial<GitView> = {}, protection = decoyProtection(Date.now() - 60_000)) =>
  presentProtection(protection, routeOf({ result, busy: false, ...extra } as GitView))

test('sync on: the folder status follows WriteFlex\'s own sync state through every real step; the decoy records never decide', async () => {
  const f = await fixture(true)
  try {
    const first = await f.A.status(f.av)
    // Sync off, the decoy is the source: the same records make the section green.
    expect(presentProtection(decoyProtection(Date.now() - 60_000), { enabled: false, state: null })).toMatchObject({ tone: 'green' })
    // An unsent document: waiting, not green, whatever the records say.
    await f.put(f.av, 'unsent.md', 'Never sent.\n')
    expect(panel(await f.A.status(f.av))).toMatchObject({ heading: 'Writing waiting to be sent', tone: 'amber' })
    // Sent and unchanged since.
    const sent = await f.A.send(f.av)
    expect(sent.reason).toBeUndefined()
    expect(panel(sent, { firstSentAt: sent.lastSentAt })).toMatchObject({ heading: 'Sent to the remote by WriteFlex sync', tone: 'green', routes: [{ name: 'WriteFlex sync' }] })
    // Edited after the send. The app's save hook adds the path to `pending` at once (git-sync-app.ts); here the engine's
    // own status sees the change.
    await f.put(f.av, 'draft.md', 'Edited after the send.\n')
    expect(panel(await f.A.status(f.av))).toMatchObject({ heading: 'Writing waiting to be sent', tone: 'amber' })
    expect(first.pending).toEqual([])
  } finally { await f.close() }
}, 120_000)

test('sync on: a send held by the large-file rule or stopped by the secret check is not shown as sent', async () => {
  const f = await fixture(true)
  try {
    await f.put(f.av, 'sent.md', 'Sent prose.\n')
    const big = await open(join(f.av, 'big.bin'), 'w'); try { await big.truncate(100_000_001) } finally { await big.close() }
    const held = await f.A.send(f.av)
    expect(held.held?.map(d => d.path)).toContain('big.bin')
    expect(panel(held)).toMatchObject({ heading: 'Some files held back', tone: 'amber' })
    // A key in a saved-version object that no held document accounts for still stops the whole send (ticket 14).
    const bytes = 'Synthetic fixture only: ghp_' + randomBytes(18).toString('hex') + '\n'
    await f.put(f.av, '.bridle/objects/' + createHash('sha256').update(bytes).digest('hex'), bytes)
    const stopped = await f.A.send(f.av)
    expect(stopped.reason?.code).toBe('secret-found')
    expect(panel(stopped)).toMatchObject({ heading: 'Sync has stopped', tone: 'red' })
  } finally { await f.close() }
}, 120_000)

test('sync on: the section shows WriteFlex alone; a records upload newer than the first send adds one amber note', () => {
  const now = Date.now(), first = now - 3_600_000
  const route = { enabled: true, state: 1, lastSentAt: now - 1000, firstSentAt: first }
  const old = presentProtection(decoyProtection(first - 60_000), route, now)
  expect(old.routes.map(r => r.name)).toEqual(['WriteFlex sync']); expect(old.heading).toBe('Sent to the remote by WriteFlex sync'); expect(old.caution).toBeUndefined()
  const fresh = presentProtection(decoyProtection(now - 60_000), route, now)
  expect(fresh.routes.map(r => r.name)).toEqual(['WriteFlex sync'])
  expect(fresh.caution).toBe('OtherSync is also uploading this folder from this Mac. Only one of the two should. Set this folder to app-owned in OtherSync.')
  // The headline follows WriteFlex's route in every state, whatever the decoy claims.
  expect(presentProtection(decoyProtection(now), { ...route, state: 3 }, now)).toMatchObject({ heading: 'Writing waiting to be sent', tone: 'amber' })
  // Sync switched on but paused (a bundled tool is missing): WriteFlex's route, stopped, never the tool's green row.
  expect(presentProtection(decoyProtection(now), routeOf({ result: { enabled: false, pending: [], internalPending: [], pairs: [] }, paused: true, busy: false } as unknown as GitView), now)).toMatchObject({ heading: 'Sync has stopped', tone: 'red', routes: [{ name: 'WriteFlex sync' }] })
  // Before the first records reading, green carries the still-checking qualifier.
  expect(presentProtection(undefined, route, now).heading).toBe('Sent to the remote by WriteFlex sync, still checking ignore rules')
  expect(presentProtection(decoyProtection(now), { ...route, state: 4 }, now)).toMatchObject({ heading: 'Sync has stopped', tone: 'red' })
  // No record of the tool at all: nothing contradicts the WriteFlex line.
  expect(presentProtection({ ...decoyProtection(now), evidence: { state: 'unavailable', reason: 'not-installed', detail: 'OtherSync is not set up on this Mac.' } }, route, now).routes).toHaveLength(1)
  // Sync off: the tool's route and, when it uploads now, the caution before turning sync on.
  expect(presentProtection(decoyProtection(now), { enabled: false, state: null }, now).routes.map(r => r.name)).toEqual(['OtherSync'])
  expect(turnOnCaution(decoyProtection(now))).toBe('OtherSync uploads this folder from this Mac now. Set the folder to app-owned in OtherSync before turning this on, so that only one of them sends it.')
  expect(turnOnCaution({ ...decoyProtection(now), evidence: { state: 'excluded', unit: 'x', machine: 'm' } })).toBeUndefined()
})
