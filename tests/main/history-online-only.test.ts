/**
 * Version history that OneDrive has not downloaded yet must never hold up the app. Each scenario runs in a
 * process of its own in which the files of a synthetic Collection behave as online-only ones: the first read
 * of a file waits for its "download", and a synchronous read holds the whole thread while it does.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { documentPath, documentText, onlineOnlyCollection, versionsOf } from '../helpers/online-only-collection'

const top = realpathSync(mkdtempSync(join(tmpdir(), 'wf-online-only-')))
afterAll(() => rmSync(top, { recursive: true, force: true }))

type Options = { records: number; ms: number; stall?: string; fail?: string; several?: boolean }
const LIMIT_MS = 45_000
async function run(scenario: string, { records, ms, stall, fail, several }: Options): Promise<any> {
  const folder = join(top, scenario)
  mkdirSync(folder)
  let root = onlineOnlyCollection(folder, records)
  if (several) {
    const one = root
    root = join(folder, 'all')
    for (const name of ['one', 'two', 'three', 'four', 'five']) cpSync(one, join(root, name), { recursive: true })
    mkdirSync(join(root, 'here'))
    writeFileSync(join(root, 'here/a.md'), '# A\n')
  }
  const child = Bun.spawn([process.execPath, '--preload', join(import.meta.dir, '../helpers/online-only-files.cjs'), join(import.meta.dir, '../helpers/history-online-only-child.ts'), scenario, root, String(records), join(folder, 'app-data')], {
    env: { ...process.env, WRITEFLEX_ONLINE_ONLY: JSON.stringify({ root, ms, ...(stall ? { stall } : {}), ...(fail ? { fail } : {}) }) }, stdout: 'pipe', stderr: 'pipe', timeout: LIMIT_MS,
  })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  await child.exited
  const line = out.trim().split('\n').at(-1) ?? ''
  if (!line.startsWith('{')) throw new Error(`${scenario} gave no answer (exit ${child.exitCode}, ${child.signalCode}): ${err.slice(-2000)}`)
  return JSON.parse(line)
}

const RECORDS = 1_700
const results = new Map<string, Promise<any>>()
beforeAll(() => {
  const start = (name: string, options: Options): void => { const work = run(name, options); work.catch(() => {}); results.set(name, work) }
  start('stalled', { records: 12, ms: 1, stall: '^\\.writeflex/' })
  start('operations', { records: 400, ms: 2 })
  start('folio', { records: 3, ms: 5 })
  start('unreadable', { records: 80, ms: 1 })
  start('lateArrival', { records: 80, ms: 1 })
  start('racedMoves', { records: 80, ms: 250 })
  start('twoSteps', { records: 12, ms: 1 })
  start('neighbour', { records: 12, ms: 1, stall: '/(\\.writeflex|novel)/', several: true })
  start('failed', { records: 80, ms: 1, fail: '^(\\.writeflex/versions\\.jsonl|book/_book_INDEX\\.md|area-0/copy\\.md)$' })
  start('crashedMove', { records: 80, ms: 400 })
  start('lateBehindTurn', { records: 80, ms: 600 })
  start('refusedSave', { records: 80, ms: 400 })
  start('failedCopyGone', { records: 80, ms: 1, fail: '^copy-' })
  start('journalChanges', { records: 80, ms: 250, fail: '^\\.writeflex/versions\\.jsonl$' })
})

test('start-up, opening, switching, saving and listing never wait for 1,700 online-only records', async () => {
  // Timed on its own: the other scenarios have finished, so a pause here is this scenario's.
  await Promise.allSettled([...results.values()])
  const DELIVERY_MS = 2
  const result = await run('everyday', { records: RECORDS, ms: DELIVERY_MS })
  expect(result.firstSyncWait).toBeNull()
  // No machine can wait for every record in less than 1,700 x 2 ms = 3,400 ms; the source that did wait held the
  // thread for 4,500 to 5,700 ms. This source holds it for 30 to 80 ms, and for up to 500 ms on an overloaded Mac.
  // Half the least possible wait stands clear of both. `firstSyncWait` above catches a wait for even one record.
  expect(result.longestBlock).toBeLessThan(RECORDS * DELIVERY_MS / 2)
  // The list was answered with part of the history, and was told when more had arrived.
  expect(result.deliveredEarly).toBeLessThan(RECORDS)
  expect(result.earlyIsPart).toBe(true)
  expect(result.changed).toBeGreaterThan(1)
  expect(result.whole).toEqual(versionsOf(3, RECORDS))
}, 120_000)

test('a document opens and saves although the history is never delivered', async () => {
  const result = await results.get('stalled')!
  expect(result.firstSyncWait).toBeNull()
  expect(result.text).toBe('Saved.\n')
  for (const step of ['open', 'first', 'second', 'meanwhile'] as const) expect(result[step]).toBeLessThan(500)
  expect(result.saved).toBeLessThan(1_000)
  // Each of these keeps one of Node's file threads: one Collection takes few of them.
  expect(result.stalled.length).toBeGreaterThan(0)
  expect(result.stalled.length).toBeLessThan(4)
}, 60_000)

test('a move with undelivered history waits, then is refused with nothing moved; the notice makes no claim', async () => {
  const result = await results.get('stalled')!
  expect(result.moveWaits).toBe(true)
  expect(result.refused).toMatch(/^VersionHistoryNotRead: .*Nothing was changed/)
  expect(result.unmoved).toBe(true)
  expect(result.notice).toBe('VersionHistoryNotRead')
  expect(result.offered).toBe(false)
}, 60_000)

test('a rename, a restore and an attachment asked for while records arrive act on the whole history', async () => {
  const result = await results.get('operations')!
  expect(result.deliveredThen).toBeLessThan(400)
  expect(result.firstSyncWait).toBeNull()
  expect(result.text).toBe('# Document 39\n\nVersion 399.\n')
  expect(result.moved).toEqual(versionsOf(2, 400))
  expect(result.left).toEqual([])
  expect(result.attached).toBe(1)
  expect(result.outside).toEqual(versionsOf(3, 400))
  expect(result.leftOutside).toEqual([])
}, 60_000)

test('a record that cannot be read is left out of the list, refuses a move, and is read later', async () => {
  const result = await results.get('unreadable')!
  const all = versionsOf(2, 80)
  expect(result.shown).toEqual(all.slice(0, -1))
  expect(result.refused).toMatch(/^VersionHistoryNotRead: WriteFlex has read 79 of the 80/)
  expect(result.unmoved).toBe(true)
  expect(result.moved).toEqual(all)
}, 60_000)

test('a record that arrives after an operation’s first change counts as arriving after the operation', async () => {
  const result = await results.get('lateArrival')!
  expect(result.strict).toBe('kept going')
  expect(result.outside).toBe('VersionHistoryNotRead')
  expect(result.whole).toEqual(versionsOf(2, 80))
}, 60_000)

test('what a window asks about a document’s Folio never waits on an online-only Index Note', async () => {
  const result = await results.get('folio')!
  expect(result.firstSyncWait).toBeNull()
  expect(result).toMatchObject({ place: 'book', groups: { 'book/one.md': 'book', 'area-1/doc-1.md': 'area-1' }, focus: ['folio', 'collection'], parts: true })
  // Of two nested Index Notes the inner one wins, as it does when both are on this disk.
  expect(result.nested).toEqual(result.nestedAfter)
  expect(result.nested).toEqual([false, true])
}, 60_000)

const OTHER = 'Another writer.\n'

test('a file made at the target while a move waits for a download is never replaced', async () => {
  const result = await results.get('racedMoves')!
  expect(result.plain).toMatch(/already exists/)
  expect(result.files1).toEqual([documentText(1), OTHER])
  // What was judged is what is moved: the file that took its name meanwhile stays.
  expect(result.guarded).toMatch(/^NotADocumentPathError|changed|not the/i)
  expect(result.files2).toEqual([OTHER, null])
  expect(result.index).toMatch(/already holds a file of that name/)
  expect(result.files3).toEqual(['# Area 3\n', OTHER])
  expect(result.folder).toMatch(/GuardedMoveRefused/)
  expect(result.files4).toEqual([documentText(4), 0])
  expect(result.bin).toBe('not refused')
  expect(result.files5).toEqual([OTHER, '# Binned\n'])
  expect(result.caseOnly).toBe('not refused')
  expect(result.caseNames).toEqual(['Doc-5.md'])
  expect(result.caseVersions).toEqual(versionsOf(5, 80))
  expect(result.firstSyncWait).toBeNull()
}, 60_000)

test('a record that arrives between the steps of a folder rename leaves neither half done', async () => {
  const result = await results.get('twoSteps')!
  expect(result.app).toBe('not refused')
  expect(result.names).toEqual(['zone'])
  expect(result.index).toBe('# Area 3\n')
  expect(result.versions).toBe(1)
  // The command line's session: both steps made, and both put back when asked.
  expect(result.cli).toBe('not refused')
  expect(result.back).toEqual([])
  expect(result.put).toBe('# Area 2\n')
}, 60_000)

test('a Collection whose history never comes holds up no other, open or closed', async () => {
  const result = await results.get('neighbour')!
  expect(result.held).toBe(false)
  expect(result.list).toEqual(['A', 'B'])
  // However many Collections stall, four of Node's sixteen file threads stay free.
  expect(result.stalled.length).toBeGreaterThan(4)
  expect(result.stalled.length).toBeLessThanOrEqual(12)
}, 60_000)

test('a journal whose download failed is not read again while the app waits, and is asked for later', async () => {
  const result = await results.get('failed')!
  expect(result.firstSyncWait).toBeNull()
  expect(result.shown).toMatch(/^VersionHistoryNotRead: /)
  expect(result.text).toBe('Saved.\n')
  expect(result.saved).toBeLessThan(1_000)
  expect(result.guarded).toBe('not refused')
  expect(result.renamed).toMatch(/^VersionHistoryNotRead: .*Nothing was changed/)
  expect(result.unmoved).toBe(true)
  expect(result.note).toMatch(/has not been downloaded/)
  expect(result.noteLater).toBe(true)
  expect(result.moved).toEqual(versionsOf(2, 80))
  expect(result.copy).toMatch(/^VersionHistoryNotRead: /)
  expect(result.copyWaits).toBe(0)
  expect(result.copied).toEqual(versionsOf(4, 80))
}, 60_000)

test('a rename or a copy cut short, and saved before the journal has come: its versions are held back, and can be attached', async () => {
  const result = await results.get('crashedMove')!
  for (const [n, move] of [[1, 'renamed'], [2, 'notRenamed'], [3, 'copied']] as const) {
    const all = versionsOf(n, 80)
    expect(result[move]).toMatchObject({ shown: [], held: all, attached: 1, refused: [], after: all, text: 'Two.\n' })
    expect(result[move].waiting).toEqual([{ from: documentPath(n), count: all.length }])
    expect(result[move].opened).toBe(`# Document ${n}\n\nVersion ${40 + n}.\n`)
  }
}, 60_000)

test('a version that arrives while a rename waits for the write turn is downloaded outside it, and goes with the document', async () => {
  const result = await results.get('lateBehindTurn')!
  expect(result.first).toBe(false)
  expect(result.saved).toBeLessThan(300)
  expect(result.moved).toEqual([result.late, ...versionsOf(2, 80)])
  expect(result.left).toEqual([])
  expect(result.firstSyncWait).toBeNull()
}, 60_000)

test('a rename put back after a refused save is cancelled: another document at the target gets no versions', async () => {
  const result = await results.get('refusedSave')!
  expect(result.saved).toBe('Error: refused')
  expect(result).toMatchObject({ finish: ['cancelled'], source: versionsOf(2, 80), target: [], held: [] })
}, 60_000)

test('a copy that failed to download stops counting once it is empty, gone or another file', async () => {
  const result = await results.get('failedCopyGone')!
  for (const [n, name] of [[1, 'empty'], [2, 'removed'], [3, 'replaced']] as const) {
    expect(result[name].failed).toMatch(/^VersionHistoryNotRead: /)
    expect(result[name]).toMatchObject({ atOnce: 'not refused', source: versionsOf(n, 80), copy: [] })
  }
}, 60_000)

test('a journal that opens but cannot be read, or is replaced while it is read, is asked for again and never holds the app', async () => {
  const result = await results.get('journalChanges')!
  expect(result.denied).toMatch(/^VersionHistoryNotRead: /)
  expect(result.later).toEqual(versionsOf(2, 80))
  expect(result.listed).toEqual(['v_new'])
  expect(result.firstSyncWait).toBeNull()
}, 60_000)
