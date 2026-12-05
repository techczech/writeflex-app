/**
 * Child of git-sync-events.test.ts: a fresh process that runs the command line exactly as the bundled entry does
 * (writeflex-cli.ts runCommandLine), with every child-process function replaced by a spy that refuses. The report
 * must start no Git and no app; if anything tries, the attempt is printed on stderr and the exit code is 70.
 * Usage: WRITEFLEX_DATA_DIR=<profile> bun tests/main/sync-report-child.ts <writeflex arguments…>
 */
import { mock } from 'bun:test'
import * as original from 'node:child_process'
import { join } from 'node:path'

const attempts: string[] = []
const refuse = (name: string) => (...args: unknown[]) => { attempts.push(`${name} ${String(args[0])}`); throw new Error(`sync-report started a process: ${String(args[0])}`) }
const spied = { ...original, spawn: refuse('spawn'), spawnSync: refuse('spawnSync'), execFile: refuse('execFile'), execFileSync: refuse('execFileSync'), exec: refuse('exec'), execSync: refuse('execSync'), fork: refuse('fork') }
mock.module('node:child_process', () => ({ ...spied, default: spied }))
const { runCommandLine } = await import(join(process.cwd(), 'src/main/writeflex-cli.ts'))
const code = await runCommandLine(process.argv.slice(2))
if (attempts.length) { process.stderr.write('child processes: ' + attempts.join('; ') + '\n'); process.exitCode = 70 }
else process.exitCode = code
