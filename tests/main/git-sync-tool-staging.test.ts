import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test.skipIf(process.platform !== 'darwin')('a matching stamp cannot reuse an altered or incomplete staged tool tree', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-staging-'))
  try {
    const scripts = join(scratch, 'scripts')
    const downloads = join(scratch, 'node_modules/.cache/writeflex/git-tools-downloads')
    mkdirSync(scripts)
    mkdirSync(downloads, { recursive: true })
    copyFileSync(new URL('../../scripts/fetch-git-tools.ts', import.meta.url), join(scripts, 'fetch-git-tools.ts'))
    const tools: Record<string, object> = {}
    for (const name of ['git', 'gitleaks']) {
      const tree = join(scratch, name)
      mkdirSync(tree)
      if (name === 'git') {
        mkdirSync(join(tree, 'libexec/git-core'), { recursive: true })
        writeFileSync(join(tree, 'libexec/git-core/git'), 'Original Git helper', { mode: 0o755 })
      } else {
        writeFileSync(join(tree, 'gitleaks'), 'Original gitleaks', { mode: 0o755 })
        writeFileSync(join(tree, 'LICENSE'), 'Original licence')
      }
      const archive = join(scratch, name + '.tar.gz')
      execFileSync('/usr/bin/tar', ['-czf', archive, '-C', tree, '.'])
      const bytes = readFileSync(archive)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      writeFileSync(join(downloads, sha256.slice(0, 16) + '-' + name + '.tar.gz'), bytes)
      tools[name] = { version: 'fixture', releasePage: 'fixture', licences: [], archives: { 'mac-arm64': { url: 'https://github.com/example/fixture/releases/download/v1/' + name + '.tar.gz', sha256 } } }
    }
    writeFileSync(join(scripts, 'git-tools.json'), JSON.stringify({ pinned: 'fixture', tools }))
    const stage = () => execFileSync(process.execPath, [join(scripts, 'fetch-git-tools.ts'), '--arch', 'arm64'])
    stage()
    const git = join(downloads, '../git/mac-arm64/libexec/git-core/git')
    const scanner = join(downloads, '../gitleaks/mac-arm64/gitleaks')
    const extra = join(downloads, '../gitleaks/mac-arm64/unexpected')
    writeFileSync(git, 'Altered helper')
    chmodSync(scanner, 0o644)
    writeFileSync(extra, 'Unexpected file')
    stage()
    expect(readFileSync(git, 'utf8')).toBe('Original Git helper')
    expect(() => readFileSync(extra)).toThrow()
    expect(() => execFileSync('/bin/test', ['-x', scanner])).not.toThrow()
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})
