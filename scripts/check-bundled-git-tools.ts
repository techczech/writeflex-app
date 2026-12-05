// Checks the Git, Git LFS and gitleaks inside a packaged WriteFlex (ticket 13):
//
//   bun scripts/check-bundled-git-tools.ts "release/mac-arm64/WriteFlex.app" [--hardened --team TEAM_ID]
//
// Every Mach-O file under Contents/Resources/git and Contents/Resources/gitleaks must have a valid signature and link
// only /usr/lib and /System libraries; with --hardened (a release build) also the hardened runtime, a secure timestamp
// and the exact signing entitlements. Then each tool runs from inside the app (`--version`), and the app's Git makes one commit
// and sends it to a local bare repository, all in a throwaway folder with no user or system Git configuration.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkBundledTools } from './lib/bundled-git-tools-check'

const app = process.argv[2]
if (!app?.endsWith('.app')) { console.error('usage: bun scripts/check-bundled-git-tools.ts <App.app> [--hardened --team TEAM_ID]'); process.exit(2) }
const resources = join(resolve(app), 'Contents', 'Resources')
const git = join(resources, 'git'), gitleaks = join(resources, 'gitleaks')
const gitleaksPath = join(gitleaks, 'gitleaks')
const teamArg = process.argv.indexOf('--team')
const expectedTeam = teamArg >= 0 ? process.argv[teamArg + 1] : process.env.WRITEFLEX_PACKAGED_TEAM
const { files, problems } = checkBundledTools([git, gitleaks], { hardened: process.argv.includes('--hardened'), expectedTeam, gitleaksPath })
console.log(`Mach-O files checked: ${files.length}`)
for (const file of files) console.log('  ' + file.slice(resources.length + 1))
const scratch = mkdtempSync(join(tmpdir(), 'wf-bundled-tools-check-'))
try {
  const env = { PATH: '/usr/bin:/bin', HOME: scratch, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_EXEC_PATH: join(git, 'libexec', 'git-core'), GIT_TEMPLATE_DIR: join(git, 'share', 'git-core', 'templates') }
  const run = (command: string, args: string[], cwd = scratch) => execFileSync(command, args, { cwd, env, encoding: 'utf8' }).trim()
  console.log(run(join(git, 'bin', 'git'), ['--version']))
  console.log(run(join(git, 'bin', 'git'), ['lfs', 'version']))
  console.log('gitleaks ' + run(gitleaksPath, ['version']))
  const remote = join(scratch, 'remote.git'), clone = join(scratch, 'clone'), g = (...args: string[]) => run(join(git, 'bin', 'git'), args, clone)
  run(join(git, 'bin', 'git'), ['init', '-q', '--bare', '--initial-branch=main', remote])
  run(join(git, 'bin', 'git'), ['clone', '-q', remote, clone])
  writeFileSync(join(clone, 'draft.md'), 'Sent by the Git inside WriteFlex.\n')
  g('add', 'draft.md'); g('-c', 'user.name=Check', '-c', 'user.email=check@example.com', 'commit', '-q', '-m', 'Check')
  g('push', '-q', 'origin', 'main')
  const sent = run(join(git, 'bin', 'git'), ['--git-dir', remote, 'show', 'main:draft.md'])
  if (sent !== 'Sent by the Git inside WriteFlex.') problems.push('The send to the local bare repository did not arrive.')
  else console.log('One send to a local bare repository arrived.')
} catch (error) {
  problems.push('Running the bundled tools failed: ' + (error instanceof Error ? error.message : String(error)))
} finally { rmSync(scratch, { recursive: true, force: true }) }
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
console.log('Bundled Git tools: all checks passed.')
