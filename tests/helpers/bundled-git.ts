/**
 * The Git, Git LFS and gitleaks WriteFlex carries on macOS (src/main/developer-tools.ts), as fetched and verified by
 * scripts/fetch-git-tools.ts at install. Tests run these, never the machine's own Git or gitleaks, so the Git sync
 * suites do not depend on the Command Line Tools, Homebrew, or the version of Git a machine happens to have.
 */
import { constants } from 'node:fs'
import { chmod, cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundledGitEnv, developerToolsSeams } from '../../src/main/developer-tools'

export const bundledGitFolder = developerToolsSeams.git
export const bundledGitleaksFolder = developerToolsSeams.gitleaks
export const bundledGit = join(bundledGitFolder, 'bin', 'git')
/** Git LFS as the bundled Git runs it: from its own exec path, never a Homebrew copy. */
export const bundledGitLfs = join(bundledGitFolder, 'libexec', 'git-core', 'git-lfs')
/** Exec path, templates and no system configuration: what every bundled Git command needs. */
export const bundledEnv = bundledGitEnv()

/** An empty `bin` folder beside the bundled Git's real helpers and templates; the caller writes `bin/git`. */
export async function linkBundledHelpers(folder: string): Promise<void> {
  await mkdir(join(folder, 'bin'), { recursive: true })
  await cp(join(bundledGitFolder, 'libexec'), join(folder, 'libexec'), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  await symlink(join(bundledGitFolder, 'share'), join(folder, 'share'))
}

/**
 * A stand-in for the bundled Git folder whose `bin/git` is a script (by default one that hands over to the bundled
 * Git), with the real helpers and templates linked in. Point `developerToolsSeams.git` at `folder`.
 */
export async function standInGitFolder(folder: string, script = `#!/bin/sh\nexec "${bundledGit}" "$@"\n`): Promise<{ folder: string; wrapper: string }> {
  await linkBundledHelpers(folder)
  const wrapper = join(folder, 'bin', 'git')
  await writeFile(wrapper, script); await chmod(wrapper, 0o755)
  return { folder, wrapper }
}
