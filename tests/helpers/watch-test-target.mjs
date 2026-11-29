import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

// Vite ignores these path components even in ancestors of the synthetic project.
export function makeViteWatchTestRoot(repo) {
  const temp = realpathSync(tmpdir())
  const viteIgnored = temp.split(sep).some(part => ['.git', 'node_modules', 'test-results'].includes(part))
  const parent = viteIgnored ? join(repo, 'out') : temp
  if (viteIgnored) mkdirSync(parent, { recursive: true })
  return mkdtempSync(join(parent, 'wf-reader-watch-'))
}

// Exercise real file changes through the application's watch port without depending on FSEvents delivery.
export function watchTestTarget(folder, name, listener, identityOnly = false) {
  const path = join(folder, name)
  const events = new EventEmitter()
  const signature = () => {
    const stat = statSync(path, { throwIfNoEntry: false, bigint: true })
    if (!stat) return null
    const identity = `${stat.dev}:${stat.ino}`
    return identityOnly ? identity : `${identity}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  }
  // Establish the baseline synchronously so an immediate replacement is observable.
  let previous = signature()
  const timer = setInterval(() => {
    let next
    try { next = signature() }
    catch (error) { clearInterval(timer); events.emit('error', error); return }
    if (next === previous) return
    previous = next
    listener(name)
  }, 25)
  return { close: () => clearInterval(timer), on: events.on.bind(events) }
}

export async function waitForWatch(check, description, timeoutMs = 3000) {
  const deadline = performance.now() + timeoutMs
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(`No watch notice for ${description}`)
    await pause(25)
  }
}
