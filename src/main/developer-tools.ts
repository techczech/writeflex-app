/**
 * The Git that sync runs. On macOS WriteFlex carries its own Git, Git LFS and gitleaks (ticket 13) and runs only
 * those: never `/usr/bin/git` (without Apple's Command Line Tools that stub opens the install dialog), never
 * `xcode-select`, never a Homebrew folder. A packaged app finds them in `Resources/git` and `Resources/gitleaks`;
 * development and tests use the folders `scripts/fetch-git-tools.ts` fetched and verified into
 * `node_modules/.cache/writeflex`. A missing or unrunnable tool is a named fault, with no fallback to another Git.
 * Each tool's file is checked on disk before every use, and each is run once per session (`--version`) before it
 * counts as present. Windows and Linux keep `/usr/bin/git`. Electron-free.
 */
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBounded } from './bounded-child'
import { isAppleToolStub } from './apple-tool-stub'
import { bundledToolSentence, type BundledTool } from '../shared/git-sync-view'

export { isAppleToolStub }
export type { BundledTool }

function defaultFolders(): { git: string; gitleaks: string } {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  if (resources && !process.defaultApp) return { git: join(resources, 'git'), gitleaks: join(resources, 'gitleaks') }
  // The project folder: src/main in tests, out/main (or a chunk folder below it) in a development build.
  let project = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(project, 'package.json')) && dirname(project) !== project) project = dirname(project)
  const cache = join(project, 'node_modules', '.cache', 'writeflex')
  const arch = `mac-${process.arch}`
  return { git: join(cache, 'git', arch), gitleaks: join(cache, 'gitleaks', arch) }
}

/** @internal Test seams: other folders for the bundled tools, another platform. */
export const developerToolsSeams: { platform: NodeJS.Platform; git: string; gitleaks: string } = { platform: process.platform, ...defaultFolders() }

const gitCore = () => join(developerToolsSeams.git, 'libexec', 'git-core')
const paths = () => ({
  'Git': join(developerToolsSeams.git, 'bin', 'git'),
  'Git LFS': join(gitCore(), 'git-lfs'),
  'gitleaks': join(developerToolsSeams.gitleaks, 'gitleaks'),
}) satisfies Record<BundledTool, string>

export const nonInteractiveGitEnv = {
  GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false', SSH_ASKPASS: '/usr/bin/false', GCM_INTERACTIVE: 'never',
  GIT_SSH_COMMAND: '/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=5 -o ConnectionAttempts=1 -o StrictHostKeyChecking=yes',
  GIT_ALLOW_PROTOCOL: 'file:https:ssh', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
}

export function bundledGitEnv(): Record<string, string> {
  if (developerToolsSeams.platform !== 'darwin') return {}
  return {
    ...nonInteractiveGitEnv,
    GIT_EXEC_PATH: gitCore(),
    GIT_TEMPLATE_DIR: join(developerToolsSeams.git, 'share', 'git-core', 'templates'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_PAGER: 'cat',
  }
}

export function inheritedGitEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
}

/** Explicit internal overrides support disposable indexes, offline reads and the isolated rename probe. */
export function bundledGitEnvironment(overrides: Record<string, string> = {}) {
  const bundled = bundledGitEnv()
  return { ...inheritedGitEnvironment(), ...bundled, ...overrides, GIT_EXEC_PATH: bundled.GIT_EXEC_PATH, GIT_CONFIG_NOSYSTEM: '1' }
}

/** The app's tool directory and all its executable links must stay under the same boundary. */
function executableIn(folder: string, path: string) {
  try {
    const boundary = join(realpathSync(dirname(folder)), basename(folder))
    const resolved = realpathSync(path), inside = relative(boundary, resolved)
    if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep)) return
    accessSync(resolved, constants.X_OK)
    const st = statSync(resolved)
    if (st.isFile()) return st
  } catch { /* absent, not accessible or not executable */ }
}

export function bundledHttpsAvailable(): boolean {
  return developerToolsSeams.platform !== 'darwin' || ['git-remote-http', 'git-remote-https']
    .every(name => executableIn(developerToolsSeams.git, join(gitCore(), name)))
}

const VERSION_ARGS: Record<BundledTool, string[]> = { 'Git': ['--version'], 'Git LFS': ['version'], 'gitleaks': ['version'] }
const ran = new Map<BundledTool, { fingerprint: string; ok: Promise<boolean> }>()

async function toolWorks(tool: BundledTool): Promise<boolean> {
  const path = paths()[tool]
  const folder = tool === 'gitleaks' ? developerToolsSeams.gitleaks : developerToolsSeams.git
  const file = executableIn(folder, path)
  if (!file || tool === 'Git' && !executableIn(folder, join(gitCore(), 'git'))) { ran.delete(tool); return false }
  const fingerprint = [path, file.dev, file.ino, file.mtimeMs, file.ctimeMs, file.size].join(':')
  let probe = ran.get(tool)
  if (probe?.fingerprint !== fingerprint) {
    const env = tool === 'Git' ? bundledGitEnvironment() : process.env
    const ok = runBounded(path, VERSION_ARGS[tool], { timeoutMs: 10_000, env })
      .then(run => run.kind === 'exited' && run.code === 0, () => false)
    probe = { fingerprint, ok }
    ran.set(tool, probe)
    const failed = probe
    void ok.then(passed => { if (!passed) setTimeout(() => { if (ran.get(tool) === failed) ran.delete(tool) }, 60_000).unref() })
  }
  return probe.ok
}

/** Check only the tools the caller needs. The panel asks for all three. */
export async function bundledToolFault(...required: BundledTool[]): Promise<BundledTool | null> {
  if (developerToolsSeams.platform !== 'darwin') return null
  const tools = required.length ? required : Object.keys(paths()) as BundledTool[]
  for (const tool of tools) if (!(await toolWorks(tool))) return tool
  if (!required.length && !bundledHttpsAvailable()) return 'Git'
  return null
}

/** The one sentence the Sync tab and Settings show for the current fault. */
export async function missingToolsMessage(): Promise<string> {
  return bundledToolSentence((await bundledToolFault()) ?? 'Git')
}

/** The Git to run, by its concrete path, or null when the bundled one is missing or cannot run. */
export async function systemGit(): Promise<string | null> {
  if (developerToolsSeams.platform !== 'darwin') return '/usr/bin/git'
  return await bundledToolFault('Git') ? null : paths()['Git']
}

/** The bundled gitleaks, by its concrete path. Other systems: null (the scanner keeps its own lookup there). */
export function bundledGitleaks(): string | null {
  return developerToolsSeams.platform === 'darwin' ? paths()['gitleaks'] : null
}

export async function developerToolsPresent(): Promise<boolean> {
  return (await bundledToolFault()) === null
}

/** Forget the session's run check and check again. */
export function recheckDeveloperTools(): Promise<boolean> {
  ran.clear()
  return developerToolsPresent()
}
