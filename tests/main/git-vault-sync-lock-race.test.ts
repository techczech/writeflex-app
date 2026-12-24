// Replace the lock at the filesystem call itself, after WriteFlex's last check. Keep the
// old inode alive so the replacement is unambiguously a different Git operation.
import { expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireIndex, recoverTransaction } from '../../src/main/git-vault-sync-transaction'
import { syncGit } from '../../src/main/git-vault-sync-git'

const timing = { now: Date.now, sleep: async () => {}, wait: 0, poll: 1 }

for (const hardLinks of [true, false]) for (const phase of ['recovery', 'contended recovery', 'close', 'failed owner write', 'install'] as const) {
  test(`a foreign index.lock swapped in during ${phase} survives and never becomes the index${hardLinks ? '' : ' (no hard links)'}`, async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'wf-lock-'))
    const index = join(root, 'index'), lock = index + '.lock', owner = index + '.writeflex-owner.json'
    const repo = { root, index, git: syncGit(root), branch: 'main', machineId: 'test' }
    const { rename, unlink, link } = fs
    let foreign: number | undefined, saved: string | undefined
    async function replace(path: import('node:fs').PathLike) {
      if (path !== lock || foreign !== undefined) return
      await rename(lock, lock + '.aside')
      await fs.writeFile(lock, '', { flag: 'wx' })
      foreign = (await fs.lstat(lock)).ino
    }
    const remove = spyOn(fs, 'unlink').mockImplementation(async path => { await replace(path); await unlink(path) })
    const pin = spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await replace(from)
      if (!hardLinks) throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' })
      await link(from, to)
    })
    const move = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await replace(from)
      await rename(from, to)
      if (from === lock && phase === 'contended recovery') {
        saved = String(to)
        await fs.writeFile(lock, 'third writer', { flag: 'wx' })
      }
    })
    try {
      await fs.writeFile(index, 'original index')
      if (phase === 'failed owner write') await fs.mkdir(owner)
      async function run() {
        if (phase === 'failed owner write') return acquireIndex(repo, timing)
        if (phase === 'install' || phase === 'close') {
          const held = await acquireIndex(repo, timing)
          try { if (phase === 'install') await held.install(Buffer.from('prepared index')) }
          finally { await held.close() }
          return
        }
        // A dead owner and a changed birth time exercise the APFS rollback fallback.
        const pid = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid
        await fs.writeFile(lock, 'rollback')
        const { dev, ino, size, mtimeMs } = await fs.lstat(lock)
        await fs.writeFile(owner, JSON.stringify({
          app: 'WriteFlex', machineId: repo.machineId, nonce: randomUUID(), pid, dev, ino, birthtimeMs: -1,
          restored: { size, hash: createHash('sha256').update('rollback').digest('hex'), mtimeMs },
        }))
        await recoverTransaction(repo, timing)
      }
      const error = await run().then(() => undefined, e => e)
      expect(foreign).toBeDefined()
      expect(await fs.readFile(index, 'utf8')).toBe('original index')
      if (phase === 'contended recovery') {
        expect(await fs.readFile(lock, 'utf8')).toBe('third writer')
        expect(saved).toBeDefined()
      }
      expect((await fs.lstat(saved ?? lock)).ino).toBe(foreign!)
      expect(await fs.readFile(saved ?? lock, 'utf8')).toBe('')
      expect(error?.reason?.code).toBe('index-busy')
    } finally {
      move.mockRestore(); pin.mockRestore(); remove.mockRestore()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
}

test('a volume without hard links gives the written lock a new inode and still installs and releases it', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wf-lock-'))
  const index = join(root, 'index'), lock = index + '.lock', owner = index + '.writeflex-owner.json'
  const repo = { root, index, git: syncGit(root), branch: 'main', machineId: 'test' }
  const { open, lstat } = fs
  // Only the empty lock has the synthetic identity. After the first write both stat
  // calls return the actual inode, as on macOS FAT32 and exFAT.
  const empty = (st: import('node:fs').Stats) => {
    if (!st.size) st.ino = 123
    return st
  }
  const opened = spyOn(fs, 'open').mockImplementation(async (...args) => {
    const fd = await open(...args)
    if (args[0] === lock) {
      const stat = fd.stat.bind(fd)
      fd.stat = (async () => empty(await stat())) as typeof fd.stat
    }
    return fd
  })
  const inspected = spyOn(fs, 'lstat').mockImplementation((async (path: string) =>
    path === lock ? empty(await lstat(path)) : lstat(path)) as typeof lstat)
  const pin = spyOn(fs, 'link').mockImplementation(async () => {
    throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' })
  })
  try {
    await fs.writeFile(index, 'before')
    const times = await lstat(index, { bigint: true })
    const held = await acquireIndex(repo, timing)
    try {
      expect(JSON.parse(await fs.readFile(owner, 'utf8')).ino).toBe(123)
      await held.install(Buffer.from('after'), times)
      expect(JSON.parse(await fs.readFile(owner, 'utf8')).ino).toBe((await lstat(lock)).ino)
      expect(pin).toHaveBeenCalled()
    } finally { await held.close() }
    expect(await fs.readFile(index, 'utf8')).toBe('after')
    expect((await lstat(index, { bigint: true })).mtimeNs).toBeLessThanOrEqual(times.mtimeNs)
    expect(await fs.readdir(root)).toEqual(['index'])
  } finally {
    pin.mockRestore(); inspected.mockRestore(); opened.mockRestore()
    await fs.rm(root, { recursive: true, force: true })
  }
})

for (const next of ['after', 'before']) test(`the index lock's file is closed once when ${next === 'before' ? 'the index already holds the bytes' : 'a new index is installed'}`, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wf-lock-'))
  const index = join(root, 'index'), lock = index + '.lock'
  const repo = { root, index, git: syncGit(root), branch: 'main', machineId: 'test' }
  const { open } = fs
  let closes = 0
  const opened = spyOn(fs, 'open').mockImplementation(async (...args) => {
    const fd = await open(...args)
    if (args[0] === lock && args[1] === 'wx') {
      const close = fd.close.bind(fd)
      fd.close = async () => { closes += 1; await close() }
    }
    return fd
  })
  try {
    await fs.writeFile(index, 'before')
    const held = await acquireIndex(repo, timing)
    try { await held.install(Buffer.from(next)) } finally { await held.close() }
    expect(closes).toBe(1)
    expect(await fs.readFile(index, 'utf8')).toBe(next)
    expect(await fs.readdir(root)).toEqual(['index'])
  } finally {
    opened.mockRestore()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a full FAT volume that refuses the first lock write leaves no lock behind', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wf-lock-'))
  const index = join(root, 'index'), lock = index + '.lock'
  const repo = { root, index, git: syncGit(root), branch: 'main', machineId: 'test' }
  const { open, lstat } = fs
  // An empty FAT lock reports an unusable inode, so WriteFlex writes one byte before
  // recording ownership. Here that write fails as on a full disk (ENOSPC). The lock keeps
  // its synthetic identity when WriteFlex moves it to a private name before deleting it.
  const ours = (path: unknown) => String(path).startsWith(lock)
  const fat = (st: import('node:fs').Stats) => { st.ino = 2 ** 53 + 2; return st }
  const opened = spyOn(fs, 'open').mockImplementation(async (...args) => {
    const fd = await open(...args)
    if (ours(args[0])) {
      const stat = fd.stat.bind(fd)
      fd.stat = (async () => fat(await stat())) as typeof fd.stat
      fd.write = (async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) }) as typeof fd.write
    }
    return fd
  })
  const inspected = spyOn(fs, 'lstat').mockImplementation((async (path: string) =>
    ours(path) ? fat(await lstat(path)) : lstat(path)) as typeof lstat)
  try {
    await fs.writeFile(index, 'before')
    await expect(acquireIndex(repo, timing)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await fs.readdir(root)).toEqual(['index'])
  } finally {
    inspected.mockRestore(); opened.mockRestore()
    await fs.rm(root, { recursive: true, force: true })
  }
})
