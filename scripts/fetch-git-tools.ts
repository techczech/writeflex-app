// Fetches and stages the Git, Git LFS and gitleaks that WriteFlex carries for vault sync on macOS (ticket 13).
//
//   bun scripts/fetch-git-tools.ts [--arch arm64]
//
// Pinned in scripts/git-tools.json. Each archive and licence text is downloaded once over HTTPS into
// node_modules/.cache/writeflex/git-tools-downloads and its SHA-256 is checked on every run, cached or fresh; a mismatch
// stops the run and nothing is staged. The tools are staged in node_modules/.cache/writeflex/git/mac-<arch> and
// node_modules/.cache/writeflex/gitleaks/mac-<arch>: the app reads them there in development and tests, and
// electron-builder copies them to Resources/git and Resources/gitleaks (package.json build.mac.extraResources). The
// staged file inventory is checked against the verified bytes before a staged tree is reused. This runs at install
// (postinstall) and before every macOS package. Network is used here only, never at run time.
// Other systems: nothing to fetch (Windows and Linux keep their own Git).
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

type Download = { url: string; sha256: string }
type Licence = Download & { file: string }
type Tool = { version: string; releasePage: string; archives: Record<string, Download>; licences: Licence[] } & Record<string, unknown>
type Manifest = { pinned: string; tools: { git: Tool; gitleaks: Tool } }

const project = join(import.meta.dir, '..')
const manifest: Manifest = JSON.parse(await readFile(join(import.meta.dir, 'git-tools.json'), 'utf8'))
const cache = join(project, 'node_modules/.cache/writeflex')
const downloads = join(cache, 'git-tools-downloads')
const archFlag = process.argv.indexOf('--arch')
const arch = archFlag > 0 ? process.argv[archFlag + 1] : process.arch
const key = `mac-${arch}`

if (process.platform !== 'darwin') {
  console.log('fetch-git-tools: nothing to fetch on this system (WriteFlex carries its own Git on macOS only).')
  process.exit(0)
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const ALLOWED_HOSTS = /^(?:github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|raw\.githubusercontent\.com)$/

/** The file's verified bytes: from the download cache when present, else from the pinned HTTPS URL. */
async function fetchVerified(item: Download): Promise<Buffer> {
  const url = new URL(item.url)
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.test(url.hostname)) throw new Error(`Refusing a download outside GitHub over HTTPS: ${item.url}`)
  const file = join(downloads, item.sha256.slice(0, 16) + '-' + url.pathname.split('/').pop())
  let bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
  if (bytes) {
    if (sha256(bytes) !== item.sha256) throw new Error(`The cached download ${file} does not match its pinned SHA-256. Delete it and run again.`)
    return bytes
  }
  const response = await fetch(item.url, { redirect: 'follow', headers: { 'User-Agent': 'writeflex-build' }, signal: AbortSignal.timeout(300_000) })
  const final = new URL(response.url || item.url)
  if (final.protocol !== 'https:' || !ALLOWED_HOSTS.test(final.hostname)) throw new Error(`The download of ${item.url} was redirected outside GitHub: ${final.hostname}`)
  if (!response.ok) throw new Error(`Download failed for ${item.url}: HTTP ${response.status}`)
  bytes = Buffer.from(await response.arrayBuffer())
  const actual = sha256(bytes)
  if (actual !== item.sha256) throw new Error(`SHA-256 mismatch for ${item.url}: expected ${item.sha256}, got ${actual}. Nothing was staged.`)
  await mkdir(downloads, { recursive: true })
  const temporary = await mkdtemp(join(downloads, '.download-'))
  const partial = join(temporary, 'verified')
  try {
    await writeFile(partial, bytes, { flag: 'wx' })
    await rename(partial, file)
  } finally { await rm(temporary, { recursive: true, force: true }) }
  return bytes
}

/** dugite-native's Git without Git Credential Manager (a .NET runtime of about 110 MB that the hardened runtime
 *  would refuse) and without scalar. Git, its helpers, Git LFS, the merge tools and the templates stay. */
async function pruneGit(root: string): Promise<void> {
  const core = join(root, 'libexec/git-core')
  for (const name of await readdir(core)) {
    const keep = (/^git(-.*)?$/.test(name) && !name.startsWith('git-credential-manager')) || name === 'mergetools'
    if (!keep) await rm(join(core, name), { recursive: true, force: true })
  }
  await rm(join(root, 'bin/scalar'), { force: true })
  await rm(join(root, 'share/bash-completion'), { recursive: true, force: true })
}

function gitNotice(tool: Tool): string {
  return `# Git and Git LFS in WriteFlex

WriteFlex runs this Git only for vault sync on macOS.

- Git ${tool.version}, licensed under the GNU General Public License version 2 (COPYING). Source: ${tool.gitSource}
- Built by ${tool.build}. Build recipe: ${tool.releasePage}
- Git LFS ${tool.gitLfsVersion}, MIT licence (GIT-LFS-LICENSE.md). Source: ${tool.gitLfsSource}
- Git Credential Manager and scalar, which dugite-native also ships, are removed.
- Archive: ${tool.archives[key].url} (SHA-256 ${tool.archives[key].sha256})
- Pinned ${manifest.pinned}.
`
}

function gitleaksNotice(tool: Tool): string {
  return `# gitleaks in WriteFlex

WriteFlex runs gitleaks only to check writing for passwords and keys before vault sync sends it.

- gitleaks ${tool.version}, MIT licence (LICENSE). Source: ${tool.source}
- Archive: ${tool.archives[key].url} (SHA-256 ${tool.archives[key].sha256})
- Pinned ${manifest.pinned}.
`
}

type StagedEntry = { path: string; mode?: number; sha256?: string; link?: string }

async function inventory(root: string): Promise<StagedEntry[]> {
  const result: StagedEntry[] = []
  const visit = async (directory: string) => {
    for (const name of (await readdir(join(root, directory))).sort()) {
      const path = join(directory, name), file = join(root, path)
      if (path === '.staged.json') continue
      const info = await lstat(file)
      if (info.isSymbolicLink()) result.push({ path, link: await readlink(file) })
      else if (info.isDirectory()) {
        result.push({ path, mode: info.mode & 0o7777 })
        await visit(path)
      } else if (info.isFile()) result.push({ path, mode: info.mode & 0o7777, sha256: sha256(await readFile(file)) })
      else throw new Error('Unexpected entry in Git tool staging: ' + path)
    }
  }
  await visit('')
  return result
}

async function reusable(dest: string, stamp: string, files: StagedEntry[]) {
  try {
    if (!(await lstat(dest)).isDirectory()) return false
    const path = join(dest, '.staged.json')
    if (!(await lstat(path)).isFile() || await readFile(path, 'utf8') !== stamp) return false
    return JSON.stringify(await inventory(dest)) === JSON.stringify(files)
  } catch { return false }
}

async function stage(name: 'git' | 'gitleaks', layout: (root: string) => Promise<void>, notice: string): Promise<void> {
  const tool = manifest.tools[name]
  const archive = tool.archives[key]
  if (!archive) throw new Error('No pinned ' + name + ' build for ' + key + ' in scripts/git-tools.json.')
  const archiveBytes = await fetchVerified(archive)
  const licences = await Promise.all(tool.licences.map(async licence => ({ name: licence.file, bytes: await fetchVerified(licence) })))
  const dest = join(cache, name, key)
  await mkdir(dirname(dest), { recursive: true })
  const work = await mkdtemp(dest + '.staging-')
  try {
    // Derive the inventory from the pinned bytes on every run. The staged tree and its stamp share a mutable cache.
    execFileSync('/usr/bin/tar', ['-xzf', '-', '-C', work], { input: archiveBytes, stdio: ['pipe', 'inherit', 'inherit'] })
    await layout(work)
    for (const licence of licences) await writeFile(join(work, licence.name), licence.bytes)
    await writeFile(join(work, 'NOTICE.md'), notice)
    const files = await inventory(work)
    const stamp = JSON.stringify({ layout: 2, archive: archive.sha256, files })
    if (await reusable(dest, stamp, files)) {
      console.log('fetch-git-tools: verified staged ' + name + ' ' + tool.version + ' (' + key + ').')
      return
    }
    await writeFile(join(work, '.staged.json'), stamp, { flag: 'wx' })
    await rm(dest, { recursive: true, force: true })
    await rename(work, dest)
    console.log('fetch-git-tools: staged ' + name + ' ' + tool.version + ' (' + key + ') in ' + dest)
  } finally { await rm(work, { recursive: true, force: true }) }
}

await stage('git', pruneGit, gitNotice(manifest.tools.git))
await stage('gitleaks', async root => {
  for (const name of await readdir(root)) if (name !== 'gitleaks' && name !== 'LICENSE') await rm(join(root, name), { recursive: true, force: true })
}, gitleaksNotice(manifest.tools.gitleaks))
