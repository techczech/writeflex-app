/** `writeflex sync-report` (plan disk-writes-2026-11, ticket 08): what Git vault sync did in one vault on this
 *  Mac, read from the machine-local event log alone. It lists and reads files: no Git, no app, no settings
 *  migration, and nothing is written. */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { SYNC_EVENT_FOLDER, readSyncEvents, summariseSyncEvents, type SyncSummary } from './git-sync-events'
import { inLine } from './cli/terminal-text'

export const SEVEN_DAYS = 7 * 86_400_000

export type SyncReport = SyncSummary & {
  vault: { path: string; id: string }
  machine: { id?: string; computer: string; from: 'log' | 'this-computer' }
  period: { since: string; until: string }
  log: string
}

export function syncReport(root: string, profile: string, since: number, until = Date.now()): SyncReport {
  let vault: string
  try { vault = realpathSync(root) } catch { vault = resolve(root) }
  const id = createHash('sha256').update(vault).digest('hex'), log = join(profile, SYNC_EVENT_FOLDER)
  const summary = summariseSyncEvents(readSyncEvents(log, since, until, id), id, since, until)
  const machine = summary.machine ? { ...summary.machine, from: 'log' as const } : { computer: hostname().replace(/\.local$/i, ''), from: 'this-computer' as const }
  return { ...summary, vault: { path: vault, id }, machine, period: { since: new Date(since).toISOString(), until: new Date(until).toISOString() }, log }
}

const iso = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z')
const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)

export function syncReportText(report: SyncReport): string {
  const lines = [
    `Sync report for ${inLine(report.vault.path)}`,
    `This Mac: ${inLine(report.machine.computer)}${report.machine.id ? ` (sync installation ${inLine(report.machine.id)})` : ''}${report.machine.from === 'this-computer' ? ' (from this computer: the log has no record for this vault)' : ''}`,
    `Period: ${iso(Date.parse(report.period.since))} to ${iso(Date.parse(report.period.until))} (UTC)`,
  ]
  const c = report.coverage
  if (c.state === 'unavailable') {
    lines.push(c.why === 'no-log'
      ? `Coverage unavailable: there is no sync event log on this Mac (${inLine(report.log)}). These are not zero counts: nothing was recorded.`
      : `Coverage unavailable: the sync event log on this Mac (${inLine(report.log)}) has no readable record of this vault. These are not zero counts: nothing was recorded.`)
    return lines.join('\n')
  }
  lines.push(c.state === 'complete' ? 'Coverage: complete for the period.' : `Coverage: partial.${c.noRecordBefore !== undefined ? ` No record before ${iso(c.noRecordBefore)}.` : ''}`)
  for (const gap of c.gaps) lines.push(`  Not recorded: ${plural(gap.lost, 'record')} between ${iso(gap.from)} and ${iso(gap.to)} (${gap.cause === 'day-limit' ? "the day's log was full" : 'the log could not be written'}).`)
  if (c.unreadable) lines.push(`  Unreadable: ${plural(c.unreadable, 'line')} in the log could not be read.`)
  if (c.unmeasured) lines.push(`  Not measured: ${plural(c.unmeasured, 'operation')} ran, but part of what ${c.unmeasured === 1 ? 'it' : 'they'} did could not be read for the record; the counts may be low.`)
  const n = report.counts!
  lines.push(
    `Sent: ${plural(n.sends, 'send')} (${plural(n.documentsSent, 'document')})`,
    `Received: ${plural(n.receives, 'receive')} (${plural(n.documentsReceived, 'document')})`,
    `New conflicts (both versions kept): ${n.conflicts}`,
    `Failed: ${plural(n.failures, 'operation')}`,
    `Already on the remote, sent by another tool: ${plural(n.alreadySent, 'operation')}`,
    `No change: ${plural(n.noChange, 'operation')}`,
    `Unfinished (interrupted, or outcome unknown): ${plural(n.unfinished, 'operation')}`,
    `Started: ${plural(n.started, 'operation')}`,
  )
  if (report.failures.length) {
    lines.push('Failures:')
    for (const f of report.failures) lines.push(`  ${iso(f.at)}  ${f.op === 'send' ? 'send' : 'receive'}${f.trigger === 'quit' ? ' at quit' : ''}  ${inLine(f.reason)}${f.sent ? '  (the remote had already received this send)' : ''}`)
  }
  return lines.join('\n')
}
