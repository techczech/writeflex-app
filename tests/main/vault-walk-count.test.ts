import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const FILES = Array.from({ length: 20 }, (_, index) => `notes/n${String(index).padStart(2, '0')}.md`)

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wf-walk-count-'))
  for (const folder of ['.writeflex', 'notes/deep', 'empty']) await mkdir(join(root, folder), { recursive: true })
  await writeFile(join(root, '.writeflex/vault.json'), JSON.stringify({ name: 'Walk count' }))
  for (const file of [...FILES, 'notes/deep/last.md', 'top.md']) await writeFile(join(root, file), `# ${file}\n`)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

// Only this child replaces fs exports, so the rest of the suite keeps the real ones.
const probe = String.raw`
  import { mock } from 'bun:test'
  import * as fs from 'node:fs/promises'
  import { relative } from 'node:path'
  const { readdir, stat } = fs
  const root = process.env.WF_WALK_ROOT
  const read = {}
  let inFlight = 0
  let most = 0
  void mock.module('node:fs/promises', () => ({
    ...fs,
    readdir: (path, options) => {
      const folder = relative(root, String(path))
      read[folder] = (read[folder] ?? 0) + 1
      return readdir(path, options)
    },
    stat: async (path, options) => {
      if (!String(path).endsWith('.md')) return stat(path, options)
      most = Math.max(most, ++inFlight)
      try { return await stat(path, options) } finally { inFlight -= 1 }
    },
  }))
  const { Workspace } = await import('./src/main/workspace.ts')
  const { VaultIndexService } = await import('./src/main/vault-index-service.ts')
  const ws = new Workspace(root)
  const result = {}
  for (const [name, list] of [['listFiles', () => ws.listFiles()], ['listFilesIn', () => ws.listFilesIn('notes', { recursive: false })]]) {
    most = 0
    const paths = (await list()).map((file) => file.path)
    result[name] = { paths, most }
  }
  for (const folder of Object.keys(read)) delete read[folder]
  const index = await new VaultIndexService({ cacheDir: null }).get(ws)
  console.log(JSON.stringify({ ...result, indexed: index !== null, read }))
`

async function run(): Promise<any> {
  const child = Bun.spawn([process.execPath, '-e', probe], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: { ...process.env, WF_WALK_ROOT: root },
    stdout: 'pipe', stderr: 'pipe',
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
  return JSON.parse(stdout)
}

test('file listings stat a folder in bounded batches and keep the listing order', async () => {
  const { listFiles, listFilesIn } = await run()
  expect(listFiles).toEqual({ paths: ['notes/deep/last.md', ...FILES, 'top.md'], most: 8 })
  expect(listFilesIn).toEqual({ paths: FILES, most: 8 })
})

test('building the vault index reads each folder of the tree once', async () => {
  const { indexed, read } = await run()
  expect(indexed).toBe(true)
  expect(read).toEqual({ '': 1, notes: 1, 'notes/deep': 1, empty: 1 })
})
