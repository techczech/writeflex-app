/** The background ignore audit races Git with a 30s fallback. In an isolated
 * probe, finished audit deadlines should not keep the child alive at teardown.
 * Leave the deadlines unchanged while the probe is running. */
export function trackProbeAuditDeadlines() {
  const setTimeout = globalThis.setTimeout
  const deadlines = new Set<ReturnType<typeof setTimeout>>()
  globalThis.setTimeout = Object.assign((...args: Parameters<typeof setTimeout>) => {
    const timer = setTimeout(...args)
    if (args[1] === 30_000) deadlines.add(timer)
    return timer
  }, setTimeout)
  return () => {
    globalThis.setTimeout = setTimeout
    for (const deadline of deadlines) deadline.unref()
  }
}
