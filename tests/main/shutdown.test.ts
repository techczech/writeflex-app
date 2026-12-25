import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('quit cleanup exposes a bounded wait helper', async () => {
  const shutdown = await import('../../src/main/shutdown') as Record<string, unknown>
  expect(typeof shutdown.waitForCleanupWithTimeout).toBe('function')
})

test('quit cleanup stops waiting when its deadline wins and reports the timeout', async () => {
  const { waitForCleanupWithTimeout } = await import('../../src/main/shutdown')
  let warnings = 0
  const never = new Promise<void>(() => {})
  const result = await waitForCleanupWithTimeout(never, 10, () => { warnings += 1 })
  expect(result).toBe('timed-out')
  expect(warnings).toBe(1)
})

test('main-process diagnostics serialise timestamped lifecycle lines', async () => {
  const { MainProcessDiagnostics } = await import('../../src/main/shutdown')
  const root = await mkdtemp(join(tmpdir(), 'wf-main-diagnostics-'))
  const path = join(root, 'main-process.log')
  try {
    const diagnostics = new MainProcessDiagnostics(path)
    await diagnostics.record('window.closed', { windowId: 7 }, 123)
    expect((await readFile(path, 'utf8')).trim()).toBe('{"ts":123,"event":"window.closed","windowId":7}')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a line written at once is there in the same turn, after the lines before it', async () => {
  const { MainProcessDiagnostics } = await import('../../src/main/shutdown')
  const root = await mkdtemp(join(tmpdir(), 'wf-main-diagnostics-'))
  const path = join(root, 'main-process.log')
  try {
    const diagnostics = new MainProcessDiagnostics(path)
    await diagnostics.record('first', {}, 1)
    diagnostics.recordNow('second', { count: 3 }, 2)
    expect(readFileSync(path, 'utf8')).toBe('{"ts":1,"event":"first"}\n{"ts":2,"event":"second","count":3}\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a line written at once outlives a line whose writing had already begun', async () => {
  const { MainProcessDiagnostics } = await import('../../src/main/shutdown')
  const root = await mkdtemp(join(tmpdir(), 'wf-main-diagnostics-'))
  const path = join(root, 'main-process.log')
  try {
    const diagnostics = new MainProcessDiagnostics(path)
    await diagnostics.record('first', {}, 1)
    // At every moment of the slower writing: before it has read the file, while it holds its copy, and at the end.
    for (let turns = 0; turns < 12; turns++) {
      const slow = diagnostics.record('slow', { turns }, 2)
      for (let i = 0; i < turns; i++) await new Promise((next) => setImmediate(next))
      diagnostics.recordNow('at once', { turns }, 3)
      await slow
    }
    const lines = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(lines.filter((line) => line.event === 'at once').map((line) => line.turns)).toEqual([...Array(12).keys()])
    expect(lines).toHaveLength(25)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
