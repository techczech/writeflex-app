import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { fstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import type { Duplex } from 'node:stream'

// Bun 1.3.10 closes a finished child's fourth and later pipes a second time when it collects the child, by when the
// number can belong to any open file (public EBADF failures, December 2026). setup-test-temp.ts holds such children.
test('a finished child with an extra pipe never closes a file another test has open', async () => {
  for (let i = 0; i < 10; i++) {
    const child = spawn('/bin/cat', [], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
    const closed = new Promise((resolve) => child.on('close', resolve))
    const extra = child.stdio[3] as Duplex
    extra.on('error', () => {})
    extra.resume().end()
    await closed
  }
  const files = await Promise.all(Array.from({ length: 30 }, () => open(import.meta.path)))
  for (let i = 0; i < 5; i++) { Bun.gc(true); await Bun.sleep(10) }
  const lost = files.filter((file) => { try { fstatSync(file.fd); return false } catch { return true } })
  await Promise.all(files.map((file) => file.close().catch(() => {})))
  expect(lost).toHaveLength(0)
})
