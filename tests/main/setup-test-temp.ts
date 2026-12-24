import { afterAll } from 'bun:test'
import { finishTestTempRoot, startTestTempRoot } from '../helpers/test-temp-root'

// bunfig [test] preload: one scratch root for the whole `bun test` process.
// `process.on('exit')` does not fire reliably under bun test, so the removal runs in a preload-level
// afterAll (after the last test file, failures included); the exit hook stays as a second chance.
const run = startTestTempRoot()
let done = false
const finish = (): void => {
  if (done) return
  done = true
  const start = performance.now()
  try { finishTestTempRoot(run) }
  finally { console.info(`[test-temp] run-root cleanup: ${Math.round(performance.now() - start)} ms`) }
}
// The full suite measured 5,848 ms removing thousands of fixtures (r50). Give only this
// final housekeeping hook 30s; cleanup stays synchronous and removal errors still fail the run.
afterAll(finish, 30_000)
process.on('exit', finish)

// Bun.spawn / Bun.spawnSync without `env` hand the child the environment bun started with, not the
// TMPDIR set above, so probe children would create their folders in the real temp dir. Default to the live env.
//
// Bun 1.3.10 also closes a finished child's fourth and later stdio pipes twice: when they end, and again when it
// collects the child object, by when the number can belong to any open file, whose own close then fails with EBADF.
// Such children (node:child_process and Playwright start theirs through Bun.spawn too) are held until the run ends.
// Node and Electron do not do this, nor does Bun 1.5.0: remove the hold once the tests run on a Bun without the fault.
// finished-child-extra-pipes.test.ts checks it. A child that is itself Bun, but not `bun test`, does not load this file.
const heldChildren: unknown[] = []
type SpawnFn = (cmd: unknown, options?: Record<string, unknown>) => unknown
for (const name of ['spawn', 'spawnSync'] as const) {
  const original = Bun[name] as unknown as SpawnFn
  const wrapped: SpawnFn = (cmd, options) => {
    const single = cmd && typeof cmd === 'object' && !Array.isArray(cmd) ? cmd as Record<string, unknown> : null
    const child = single
      ? original.call(Bun, { ...single, env: single.env ?? process.env }, options)
      : original.call(Bun, cmd, { ...options, env: options?.env ?? process.env })
    const stdio = (single ?? options)?.stdio
    if (Array.isArray(stdio) && stdio.length > 3) heldChildren.push(child)
    return child
  }
  ;(Bun as unknown as Record<string, unknown>)[name] = wrapped
}
