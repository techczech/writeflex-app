import type { registerGitSync } from '../../src/main/git-sync-app'

type ObserveAttempt = NonNullable<Parameters<typeof registerGitSync>[2]>
type Phase = Parameters<ObserveAttempt>[0]

export function trackGitSyncAttempts() {
  const attempts = new Map<Phase, Promise<unknown>>()
  const observe: ObserveAttempt = (phase, completion) => { attempts.set(phase, completion) }
  return {
    observe,
    async finished(phase: Phase) {
      const completion = attempts.get(phase)
      if (!completion) throw new Error(`No Git sync ${phase} attempt was started`)
      attempts.delete(phase)
      await completion
    },
  }
}
