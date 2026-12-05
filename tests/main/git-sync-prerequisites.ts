import { test } from 'bun:test'
import { bundledToolFault } from '../../src/main/developer-tools'
import { measureSyncGitRenames, renameStopMessage } from '../../src/main/git-vault-sync-rename-probe'
import { createGitSyncScanner } from '../../src/main/git-vault-sync'
import { testRequiring } from '../helpers/built-output'

if (process.platform === 'darwin') {
  const fault = await bundledToolFault()
  if (fault) throw new Error('Git sync tests require bundled ' + fault + ': run bun scripts/fetch-git-tools.ts')
}

const verdict = await measureSyncGitRenames()
// Git can report success while silently moving an edit onto the other side's rename.
// Keep behavioural suites on Git that honours the merge option. The refusal has separate coverage.
export const unsafeSyncGit = verdict.honoured ? undefined : renameStopMessage(verdict.version)
const scanner = unsafeSyncGit ? undefined : await createGitSyncScanner()([])
const missingSyncScanner = scanner && 'unavailable' in scanner
  ? 'WriteFlex\'s own gitleaks is missing: run bun scripts/fetch-git-tools.ts'
  : undefined
export const missingSyncPrerequisite = unsafeSyncGit ?? missingSyncScanner
export const testWithSafeSyncGit = testRequiring(unsafeSyncGit)
export const testWithSafeSyncGitAndGitleaks = testRequiring(missingSyncPrerequisite)
export const concurrentTestWithSafeSyncGitAndGitleaks = missingSyncPrerequisite ? testRequiring(missingSyncPrerequisite) : test.concurrent
