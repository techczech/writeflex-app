import { expect } from 'bun:test'
import { concurrentTestWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

// Electron and timer stand-ins stay in a separate process, as in the quit regressions.
for (const mode of ['burst', 'crash'] as const) {
  concurrentTestWithSafeSyncGitAndGitleaks(`save bookkeeping: ${mode === 'burst' ? '20 saves share a status pass and send every edit at the deadline' : 'the first save survives a controller crash'}`, async () => {
    const child = Bun.spawn([process.execPath, 'tests/main/git-sync-save-burst-probe.ts', mode], { stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    console.info(out.trim())
    expect(err).toBe('')
    expect(code).toBe(0)
    const result = JSON.parse(out.trim().split('\n').at(-1)!)
    if (mode === 'burst') {
      expect(result.statusPasses).toBeLessThanOrEqual(2)
      expect(result.pendingWrites).toBe(1)
      expect(result.settingsWrites).toBe(1)
      expect(result.pendingRequests).toBe(1)
      expect(result.gitProcesses).toBeGreaterThan(0)
      expect(result.immediateState).toBe(3)
      expect(result.beforeDeadline).toBe(result.initialHead)
      expect(result.remoteText).toBe(result.expectedText)
      expect(result.pendingAfterSend).toBe(0)
    } else {
      expect(result.durableBeforeStatus).toBe(true)
      expect(result.reopenedState).toBe(3)
      expect(result.remoteText).toBe(result.expectedText)
    }
  }, 120_000)
}

async function probe(mode: string) {
  const child = Bun.spawn([process.execPath, 'tests/main/git-sync-save-burst-probe.ts', mode], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect(err).toBe('')
  expect(code).toBe(0)
  return JSON.parse(out.trim().split('\n').at(-1)!)
}

concurrentTestWithSafeSyncGitAndGitleaks('a manual send queued behind status returns its own send result and includes the latest saves', async () => {
  const result = await probe('queued-send')
  expect(result.remoteText).toBe('Latest draft while status is busy.\n')
  expect(result.pendingAtReply).toEqual([])
  expect(result.reasonAtReply).toBeUndefined()
  expect(result.second).toBe('Second save while status is busy.')
  expect(result.sendPasses).toBe(1)
  expect(result.pendingAfterSend).toBe(0)
}, 120_000)

concurrentTestWithSafeSyncGitAndGitleaks('a future-dated large index entry holds retries until its date passes or Git changes', async () => {
  const result = await probe('future-large-file')
  expect(result.reason).toMatchObject({ code: 'large-file-future-time', document: 'inspection.lfs', retryAt: expect.any(Number) })
  expect(result.reason.message).toMatch(/^The recorded time for inspection.lfs is in the future \(.+\)\. Nothing is being sent\. Correct the file's date, or wait until then; sync then carries on\.$/)
  expect(result.retryBlock).toEqual({ head: expect.any(String), index: expect.any(String), remote: expect.any(String), expiresAt: result.reason.retryAt })
  expect(result.beforeExpiry).toBe(false)
  expect(result.expired).toBe(true)
  expect(result.attemptsBeforeMovement).toBe(1)
  expect(result.sendPasses).toBe(2)
  expect(result.remoteText).toBe('Edit 1')
}, 120_000)

concurrentTestWithSafeSyncGitAndGitleaks('a save at the turn-off guard leaves sync on and a real fork private', async () => {
  const result = await probe('save-during-turn-off')
  expect(result.beforeGuard).toEqual(result.original)
  expect(result.after).toEqual(result.original)
  expect(result.enabled).toBe(true)
  expect(result.problem).toBeString()
  expect(result.warnings.some((warning: { message: string }) => warning.message.includes('while sync is off'))).toBe(false)
  expect(result.pending).toContain('draft.md')
  expect(result.sameTips).toBe(true)
  expect(result.staged).toBe('')
}, 120_000)
