import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { exportBundle } from '../../src/main/export'
import { gatherFolio } from '../../src/main/folio-version-members'
import { previewFolio } from '../../src/main/folio-version-preview'
import type { ReconcileReport } from '../../src/main/sync-reconcile'
import { SyncReplicaSession } from '../../src/main/sync-replica-session'
import { Workspace } from '../../src/main/workspace'

let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'wf-input-audit-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

test('an unreadable part cannot be counted as having no Folio attachments', async () => {
  await mkdir(join(root, 'paper'))
  await writeFile(join(root, 'paper/_paper_INDEX.md'), '# Paper\n\n## Running order\n\n- [[./part.md|Part]]\n')
  await writeFile(join(root, 'paper/part.md'), '# Part\n\n![Chart](chart.png)\n')
  await writeFile(join(root, 'paper/chart.png'), 'fixture image bytes')
  const workspace = new Workspace(root)
  expect((await gatherFolio(workspace, 'paper')).insertedBy).toEqual({ 'paper/chart.png': ['paper/part.md'] })
  const read = workspace.readFile.bind(workspace)
  const fault = spyOn(workspace, 'readFile').mockImplementation((path) =>
    path === 'paper/part.md' ? Promise.reject(Object.assign(new Error('Synthetic read failure'), { code: 'EIO' }))
      : read(path))
  try {
    await expect(gatherFolio(workspace, 'paper')).rejects.toThrow('WriteFlex could not read paper/part.md to check its attachments.')
  } finally { fault.mockRestore() }
})

test('failed inserted-file reads cannot match a saved version of an empty file', async () => {
  const path = 'chart.png'
  await writeFile(join(root, path), 'this image is not empty')
  const workspace = new Workspace(root)
  const emptyHash = createHash('sha256').digest('hex')
  const stores = {
    workspace,
    changes: { list: async () => [] },
    versions: { list: async () => [{ id: 'v1', snapshotId: 's1', path, name: 'Empty original', ts: 1 }] },
    snapshotHash: async () => emptyHash,
  }
  const gathered = {
    dir: '', indexPath: '_index.md', files: [{ role: 'inserted' as const, path }], notWritten: [], insertedBy: {},
  }
  const preview = await previewFolio({
    ...stores,
    readBytes: async () => { throw new Error('Synthetic read failure') },
  }, gathered)
  expect(preview.entries[0]).toMatchObject({ hash: null, version: null })

  await writeFile(join(root, path), '')
  const empty = await previewFolio({ ...stores, readBytes: file => readFile(join(root, file)) }, gathered)
  expect(empty.entries[0]).toMatchObject({ bytes: 0, hash: emptyHash, version: { id: 'v1' } })
})

test('a truncated Folio manifest cannot produce a successful Word export from fallback rows', async () => {
  const dir = 'paper'
  await mkdir(join(root, dir))
  await writeFile(join(root, dir, 'part.md'), '# Part\n\nManuscript text.\n')
  await writeFile(join(root, dir, 'spare.md'), '# Spare\n\nUnselected text.\n')
  await writeFile(join(root, dir, '_report-structure.json'), '{"files":[{"path":"part.md"}')
  const target = join(root, 'paper.docx')
  const result = await Promise.allSettled([exportBundle(new Workspace(root), { dir, format: 'docx', target })])
  expect(existsSync(target)).toBe(false)
  expect(result[0]?.status).toBe('rejected')
})

test('an unlisted reconciliation folder is reported as deferred', async () => {
  const workspace = new Workspace(root)
  await mkdir(join(root, 'chapters'))
  await writeFile(join(root, 'chapters/draft.md'), '# Original\n')
  await writeFile(join(root, 'chapters/draft-Mac.md'), '# Copy\n')
  let finishRetry!: (report: ReconcileReport) => void
  const retried = new Promise<ReconcileReport>((resolve) => { finishRetry = resolve })
  const session = new SyncReplicaSession(workspace, {
    reconciled: (report) => { if (report.divergent.length) finishRetry(report) },
  }, { device: 'Mac', settleMs: 0, retryMs: 1, recoveryDir: join(root, '.test-recovery') })
  const fault = spyOn(workspace, 'listFilesIn').mockRejectedValueOnce(Object.assign(new Error('Synthetic read failure'), { code: 'EIO' }))
  try {
    const report = await session.reconcile(['chapters'])
    expect(report?.deferred).toEqual([{ path: 'chapters', reason: 'Synthetic read failure' }])
    expect(await readFile(join(root, 'chapters/draft-Mac.md'), 'utf8')).toBe('# Copy\n')
    expect(await retried).toEqual({
      setAside: [],
      divergent: [{ copy: 'chapters/draft-Mac.md', original: 'chapters/draft.md' }],
      deferred: [],
    })
  } finally {
    await session.dispose()
    fault.mockRestore()
  }
})

test('the packaged import checker fails when only the main bundle exists', async () => {
  const output = join(root, 'out')
  await mkdir(join(output, 'main'), { recursive: true })
  await writeFile(join(output, 'main', 'bootstrap.js'), 'export {}\n')
  const checker = resolve(import.meta.dir, '../../scripts/check-packaged-imports.ts')
  const check = (dir: string) => Bun.spawnSync([process.execPath, checker, dir], { stdout: 'pipe', stderr: 'pipe' })
  const missingPreload = check(output)
  expect({ exitCode: missingPreload.exitCode, message: missingPreload.stderr.toString() }).toEqual({
    exitCode: 1,
    message: expect.stringMatching(/preload/i),
  })

  await mkdir(join(output, 'preload'))
  expect(check(output).exitCode).toBe(1)
  await writeFile(join(output, 'preload', 'index.cjs'), 'module.exports = {}\n')
  expect(check(output).exitCode).toBe(0)

  const preloadOnly = join(root, 'preload-only')
  await mkdir(join(preloadOnly, 'preload'), { recursive: true })
  await writeFile(join(preloadOnly, 'preload', 'index.cjs'), 'module.exports = {}\n')
  const missingMain = check(preloadOnly)
  expect(missingMain.exitCode).toBe(1)
  expect(missingMain.stderr.toString()).toContain(join(preloadOnly, 'main'))
})
