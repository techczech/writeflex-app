#!/usr/bin/env node
// Splits the Bun unit suite into the public CI lanes: `main` (every test file not named below) and three shards of the
// slow real-Git sync files, run as parallel jobs in .github/workflows/tests.yml. Published as scripts/test-lanes.mjs.
// Shards are explicit file lists, balanced by per-file hosted timings from December 2026.
// `check` fails if a named file is missing or named twice; `main` is computed, so every discovered file runs exactly once.
//   node scripts/test-lanes.mjs check
//   node scripts/test-lanes.mjs list <lane>
//   node scripts/test-lanes.mjs run <lane> [extra bun test arguments]
import { opendirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const TEST_ROOT = 'tests/main' // bunfig.toml [test] root
export const SYNC_SHARDS = {
  'sync-a': [
    'git-vault-sync-two-clones.test.ts', 'git-vault-sync-documents.test.ts', 'git-vault-sync-network.test.ts',
    'git-vault-sync-labels.test.ts', 'git-vault-sync-sibling-paths.test.ts', 'git-sync-main-integration.test.ts',
    'git-vault-sync-rename-probe.test.ts', 'git-vault-sync-settings.test.ts', 'git-vault-sync-soak.test.ts',
  ],
  'sync-b': [
    'git-vault-sync-private-history.test.ts', 'git-vault-sync-large-files.test.ts', 'git-vault-sync-large-review.test.ts',
    'git-vault-sync-held-files.test.ts', 'git-sync-large-review.test.ts',
  ],
  'sync-c': [
    'git-sync-quit-send.test.tsx', 'git-vault-sync-internal-folders.test.ts', 'git-vault-sync-secrets.test.ts',
    'git-vault-sync-locks-and-recovery.test.ts', 'git-sync-events.test.ts', 'git-sync-save-burst.test.ts',
    'git-sync-off.test.ts', 'git-sync-without-developer-tools.test.tsx', 'git-sync-without-command-line-tools.test.ts',
    'git-sync-experimental-switch.test.tsx', 'remote-copy-own-sync.test.ts',
  ],
}

// Bun's own test-file rule: *.test.*, *_test.*, *.spec.*, *_spec.* with a JS/TS extension, outside node_modules.
const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/
// Files come back in raw directory order, not sorted: that is the order a plain `bun test` runs them in (checked against
// a full run on 10 Dec 2026, all 861 files). Some files leave state behind for later ones, so each lane keeps that order.
export function discover(root = TEST_ROOT) {
  const found = []
  const walk = path => {
    const dir = opendirSync(path)
    try {
      for (let entry; (entry = dir.readSync());) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        const child = join(path, entry.name)
        if (entry.isDirectory()) walk(child)
        else if (TEST_FILE.test(entry.name)) found.push(child)
      }
    } finally { dir.closeSync() }
  }
  walk(root)
  return found
}

export function lanes(files = discover(), shards = SYNC_SHARDS, root = TEST_ROOT) {
  const present = new Set(files), taken = new Map(), problems = []
  for (const [lane, names] of Object.entries(shards)) {
    for (const path of names.map(name => join(root, name))) {
      if (!present.has(path)) problems.push(`${lane}: ${path} is not a test file Bun would run`)
      if (taken.has(path)) problems.push(`${path} is in both ${taken.get(path)} and ${lane}`)
      taken.set(path, lane)
    }
  }
  if (problems.length) throw new Error('Test lanes are wrong:\n' + problems.join('\n'))
  const result = { main: files.filter(path => !taken.has(path)) }
  for (const lane of Object.keys(shards)) result[lane] = files.filter(path => taken.get(path) === lane)
  return result
}

function cli([command, lane, ...extra]) {
  const all = lanes()
  if (command === 'check') {
    const total = Object.values(all).reduce((n, list) => n + list.length, 0)
    if (total !== discover().length) throw new Error(`Lanes hold ${total} files; Bun would run ${discover().length}`)
    console.log(Object.entries(all).map(([name, list]) => `${name}: ${list.length}`).join(', ') + `; ${total} files, each once`)
    return 0
  }
  if (!all[lane]) throw new Error(`Unknown lane ${lane}; lanes: ${Object.keys(all).join(', ')}`)
  if (command === 'list') { console.log(all[lane].join('\n')); return 0 }
  if (command === 'run') {
    // An empty list would make `bun test` run every file, so a lane with no files is an error, not a pass.
    if (!all[lane].length) throw new Error(`Lane ${lane} has no test files`)
    // A leading ./ makes Bun treat each argument as a file path rather than a name filter.
    const run = spawnSync('bun', ['test', ...extra, ...all[lane].map(path => './' + path)], { stdio: 'inherit' })
    if (run.error) throw run.error
    return run.status ?? 1
  }
  throw new Error('Usage: test-lanes.mjs check | list <lane> | run <lane> [bun test arguments]')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = cli(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exitCode = 1 }
}
