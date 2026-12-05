/**
 * Issue 257, review round 2 of PR 317: the remote-copy status per vault (src/main/remote-copy.ts). Changing the
 * records folder never hides known ignored-file gaps, and a read started under an earlier selection never publishes,
 * even when the selection comes back to the same folder.
 */
import { test, expect } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createRemoteCopy, type ProtectionHolder } from '../../src/main/remote-copy'
import { BACKUP_TOOL_RECORDS_KEY } from '../../src/shared/git-sync-settings'
import type { IgnoreAudit } from '../../src/shared/remote-protection'
import { home } from './backup-tool-records-fixture'
import { BACKUP_TOOL_READER } from '../../src/main/backup-tool-adapter'

const GAPS: IgnoreAudit = { checkedAt: Date.now(), notes: { count: 1, examples: ['draft.notes.md'] }, recovery: { count: 0, examples: [] }, history: { count: 0, examples: [] }, sources: ['.gitignore line 1'] }
test('known ignored-file gaps survive a change of records folder, to none and to another', async () => {
  const a = await home({ now: Date.now() }), b = await home({ now: Date.now() })
  try {
    let folder: string | null = a.records
    const copy = createRemoteCopy({ get: key => key === BACKUP_TOOL_RECORDS_KEY ? folder : null }, async () => false)
    const holder: ProtectionHolder = { gitFolder: true, discovery: { state: 'tools-missing' } }
    await copy.refreshProtection(a.folder, holder, false)
    expect(holder.protection?.evidence.state).toBe('protected')
    expect(holder.ignored).toBe('unavailable')
    holder.ignored = GAPS // the audit found gaps (it is throttled for five minutes from here)
    // Cleared: in a build with no default records folder, the neutral state shows at once, gaps kept.
    folder = null
    if (BACKUP_TOOL_READER?.defaultRecords('/base/writer') === null) expect(copy.currentProtection(holder)).toMatchObject({ evidence: { state: 'unavailable', reason: 'not-connected' }, ignored: GAPS })
    // A folder with no records: read afresh, gaps kept.
    folder = join(a.home, '.missingsync')
    expect(copy.currentProtection(holder)).toBeUndefined()
    await copy.refreshProtection(a.folder, holder, false)
    expect(copy.currentProtection(holder)).toMatchObject({ evidence: { state: 'unavailable', reason: 'not-installed' }, ignored: GAPS })
    folder = b.records
    expect(copy.currentProtection(holder)).toBeUndefined() // checking the new folder; the old reading is gone
    await copy.refreshProtection(a.folder, holder, false)
    // B's records describe another repository: a reading of it shows, with the gaps found earlier.
    expect(copy.currentProtection(holder)).toMatchObject({ evidence: { state: 'unavailable', reason: 'not-managed' }, ignored: GAPS })
  } finally { await rm(a.home, { recursive: true, force: true }); await rm(b.home, { recursive: true, force: true }) }
})

test('a read started under an earlier selection never publishes, even after A → B → A', async () => {
  const a = await home({ now: Date.now() }), b = await home({ now: Date.now() })
  try {
    let folder: string | null = a.records
    const coverageReached = Promise.withResolvers<void>()
    const releaseCoverage = Promise.withResolvers<void>()
    const copy = createRemoteCopy({ get: key => key === BACKUP_TOOL_RECORDS_KEY ? folder : null }, async () => {
      coverageReached.resolve()
      await releaseCoverage.promise
      return false
    })
    const holder: ProtectionHolder = { gitFolder: true, discovery: { state: 'tools-missing' } }
    const staleRead = copy.refreshProtection(a.folder, holder, false)
    try {
      // A has read protected evidence and is waiting to compare it with the checkout.
      await Promise.race([
        coverageReached.promise,
        staleRead.then(() => { throw new Error('The first read finished before comparing Git coverage') }),
      ])
      folder = b.records
      const switched = copy.refreshProtection(a.folder, holder, false)
      folder = a.records
      const returned = copy.refreshProtection(a.folder, holder, false)
      releaseCoverage.resolve()
      await Promise.all([staleRead, switched, returned])
    } finally {
      releaseCoverage.resolve()
      await staleRead
    }
    expect(holder.ignored).toBe('unavailable')
    expect(holder.protection).toBeUndefined()
    expect(copy.currentProtection(holder)).toBeUndefined()

    await copy.refreshProtection(a.folder, holder, false)
    expect(holder.protection?.evidence.state).toBe('protected')
  } finally { await rm(a.home, { recursive: true, force: true }); await rm(b.home, { recursive: true, force: true }) }
})
