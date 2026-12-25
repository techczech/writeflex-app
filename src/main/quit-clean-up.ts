/**
 * What a quit waits for once the windows have gone (index.ts, `will-quit`). It runs once, and it always settles:
 * whatever fails is logged and passed over, because an app that cannot quit is worse than one step undone.
 */
import { waitForCleanupWithTimeout } from './shutdown'

export type QuitCleanUp = {
  /** Each writer that can still be at work without a file call to show for it: a timer, a lock, a queue, a digest.
   *  In order, each with its own limit, if it has one. `false`, a failure or the limit: some of it may be undone. */
  steps: readonly { name: string; work: () => unknown; limitMs?: number }[]
  /** Closing the settings. A change being saved has no limit but `askedAgain`: the writer quits a second time. */
  closeSettings: () => Promise<void>
  askedAgain: Promise<void>
  /** Work that is under way at the end, and that no step waits for. */
  stillWriting: () => boolean
  /** A line of the log written in the same turn. Never a path, a name or a text: only which step. */
  say: (event: string, details: Record<string, unknown>) => void
}

/** True when nothing was given up, and so the app may end past held reads (under-way.ts). */
export async function cleanUpForQuit(quit: QuitCleanUp): Promise<boolean> {
  let done = true
  const undone = (event: string, details: Record<string, unknown>): void => { done = false; quit.say(event, details) }
  for (const { name, work, limitMs } of quit.steps) {
    const asked = (async () => work())().then(
      (answer) => { if (answer === false) done = false },
      () => undone('app.will-quit.step-failed', { step: name }),
    )
    if (limitMs === undefined) await asked
    else await waitForCleanupWithTimeout(asked, limitMs, () => undone('app.will-quit.step-timeout', { step: name, timeoutMs: limitMs }))
  }
  await Promise.race([
    (async () => quit.closeSettings())().catch(() => undone('settings.close.failed', { message: 'Settings flush failed during quit' })),
    quit.askedAgain.then(() => { done = false }),
  ])
  return done && !quit.stillWriting()
}
