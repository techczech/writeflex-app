/** Check ticket 08: the fixed "Recent activity" sentences, chosen from event-record fields. The log and the report's
 *  counting rules are tested in git-sync-events.test.ts. */
import { expect, test } from 'bun:test'
import { activityDetail, activitySentence, activityTime, noRecordBeforeSentence, syncActivity } from '../../src/shared/git-sync-view'
import type { SyncEndRecord } from '../../src/main/git-sync-events'

const T = Date.parse('2026-12-02T16:05:00Z')
const base = { v: 1 as const, vault: '/v', vaultId: 'vault', computer: 'This Mac', trigger: 'automatic' as const }
let n = 0
const end = (minutes: number, extra: Partial<SyncEndRecord> = {}): SyncEndRecord => ({ ...base, type: 'end', id: 'op' + n++, at: new Date(T + minutes * 60_000).toISOString(), op: 'send', outcome: 'ok', ...extra })

test('each kind of operation has its fixed sentence, newest first, and no-ops have none', () => {
  const lines = syncActivity([
    end(0, { sent: { count: 2, paths: ['draft.md', 'notes.md'] } }),
    end(1, { op: 'fetch' }),
    end(2, { op: 'fetch', received: { count: 3, paths: ['a.md', 'b.md', 'c.md'], from: 'MacBook Air' } }),
    end(3, { sent: { count: 1, paths: ['notes.md'], foreign: { count: 1, authors: ['OtherSync'] } } }),
    end(4, { sent: { count: 2, paths: ['draft.md', 'draft (from MacBook Air 2026-12-02).md'] }, pairs: [{ id: 'p1', path: 'draft.md' }], received: { count: 1, paths: ['x'], from: 'MacBook Air' } }),
    end(5, { trigger: 'quit', sent: { count: 1, paths: ['draft.md'] } }),
    end(6, { op: 'fetch', alreadySent: { count: 1, authors: ['Backup Tool'] } }),
    end(7, { sent: { count: 0, paths: [] } }),
    end(8, { sent: { count: 5, paths: ['1.md', '2.md', '3.md', '4.md', '5.md'] } }),
  ])
  expect(lines.map(activitySentence)).toEqual([
    'Sent 5 documents: 1.md, 2.md and 3 more',
    'Already on the remote: sent by another tool.',
    'Sent 1 document when you quit: draft.md',
    'Kept both versions of draft.md',
    'Sent 1 document: notes.md',
    'Received 3 documents from MacBook Air',
    'Sent 2 documents: draft.md, notes.md',
  ])
  expect(lines.map(activityDetail).filter(Boolean)).toEqual(['Included 1 change committed by another tool (OtherSync).'])
})

test('a run of the same failure of the same operation is one line at its start, made good by a send carrying what it left waiting', () => {
  const lines = syncActivity([
    end(0, { outcome: 'failed', reason: 'network-unavailable', waiting: { count: 1, paths: ['draft.md'] } }),
    end(9, { outcome: 'failed', reason: 'network-unavailable', waiting: { count: 1, paths: ['draft.md'] } }),
    end(12, { op: 'fetch', outcome: 'failed', reason: 'network-unavailable' }),
    end(16, { sent: { count: 1, paths: ['draft.md'] } }),
    end(20, { op: 'fetch', outcome: 'failed', reason: 'auth-refused' }),
  ])
  expect(lines.map(activitySentence)).toEqual([
    'Could not receive: sign in',
    'Sent 1 document: draft.md',
    // A failed receive stays a receive.
    'Could not receive: offline',
    'Could not send: offline · sent at ' + new Date(T + 16 * 60_000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
  ])
  // A success between two failures ends the run.
  expect(syncActivity([end(0, { outcome: 'failed', reason: 'network-unavailable' }), end(1, { op: 'fetch' }), end(2, { outcome: 'failed', reason: 'network-unavailable' })])).toHaveLength(2)
  // A push that reached the remote and then failed here shows the failure, never hides it.
  expect(syncActivity([end(0, { outcome: 'failed', reason: 'operation-failed', sent: { count: 1, paths: ['a.md'] }, received: { count: 1, paths: ['b.md'], from: 'Mac B' } })]).map(activitySentence))
    .toEqual(['Could not send: needs attention'])
})

test('times use the short form; the coverage line names the first recorded day', () => {
  expect(activityTime(T, T + 60_000)).toMatch(/^today \d\d:\d\d$/)
  expect(activityTime(T, T + 2 * 86_400_000)).toMatch(/^Wed 2 Dec \d\d:\d\d$/)
  expect(noRecordBeforeSentence(Date.parse('2026-11-24T12:00:00Z'))).toBe('No record before Tue 24 Nov.')
})

test('"sent at" only when a later send carried every document the failure left waiting', () => {
  const at16 = new Date(T + 16 * 60_000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const failed = end(0, { outcome: 'failed', reason: 'network-unavailable', waiting: { count: 1, paths: ['draft.md'] } })
  // A later send of other documents says nothing about draft.md.
  expect(syncActivity([failed, end(16, { sent: { count: 1, paths: ['notes.md'] } })]).map(activitySentence))
    .toEqual(['Sent 1 document: notes.md', 'Could not send: offline'])
  // A later send carrying it does.
  expect(syncActivity([failed, end(16, { sent: { count: 2, paths: ['notes.md', 'draft.md'] } })]).map(activitySentence))
    .toEqual(['Sent 2 documents: notes.md, draft.md', 'Could not send: offline · sent at ' + at16])
})
