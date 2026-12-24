/** One scenario of history-online-only.test.ts, in a process of its own: the files of the Collection behave as
 *  online-only ones from its start (online-only-files.cjs, preloaded). Prints one JSON line. */
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { documentPath, documentText, recordId, recordVersion, versionsOf } from './online-only-collection'
import { folioDeclaration, folioDeclarationReady } from '../../src/main/folio-declaration'
import { moveDocumentGuarded } from '../../src/main/guarded-document-move'
import { OpenCollections } from '../../src/main/open-collections'
import { SyncReplicaSession } from '../../src/main/sync-replica-session'
import { replicaAwareReader, readVersionContent } from '../../src/main/version-content'
import { versionTextReader } from '../../src/main/cli/history-store'
import * as moves from '../../src/main/version-moves'
import { VersionStore } from '../../src/main/versions'
import { Workspace } from '../../src/main/workspace'

type OnlineOnly = { syncWaits: Array<{ sync: string; stack: string[] }>; longestBlock(): number; stalled: Array<{ path: string; stack: string[] }>; resetBlocks(): void; delivered(): number; add(path: string): void; here(path: string): void; failing: boolean; code: string; renamed?: () => void }
const files = (globalThis as unknown as { onlineOnly: OnlineOnly }).onlineOnly
const [scenario = '', root = '', count = '0', appData = ''] = process.argv.slice(2)
const records = Number(count)
const ws = new Workspace(root)
const versions = new VersionStore(ws)
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const ids = (list: Array<{ id: string }>): string[] => list.map((version) => version.id)
const took = async (work: () => Promise<unknown>): Promise<number> => { const from = performance.now(); await work(); return Math.round(performance.now() - from) }
const refusal = (work: () => Promise<unknown>): Promise<string> => (async () => work())().then(() => 'not refused', (error: Error) => `${error.name}: ${error.message}`)
const pending = (work: Promise<unknown>, ms: number): Promise<boolean> => Promise.race([work.then(() => false, () => false), pause(ms).then(() => true)])
const owner = new OpenCollections()
let changed = 0
/** What opening a Collection in OneDrive starts, as windows.ts and ipc.ts do. */
const openCollection = async (): Promise<SyncReplicaSession> => {
  await owner.open(root)
  const session = new SyncReplicaSession(ws, { versionsChanged: () => { changed += 1 } }, { device: 'This-Mac', settleMs: 0, quietMs: 50, recoveryDir: appData, disposeGraceMs: 200 })
  void session.reconcile()
  return session
}
const save = async (session: SyncReplicaSession, path: string, from: string, to: string): Promise<void> => {
  const basis = { kind: 'disk' as const, text: from }
  session.beforeSave(path, basis)
  const saved = await ws.saveEditorText(path, to, basis)
  session.saved(path, saved.written, basis)
}
const text = (path: string): string | null => existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null
/** Run `move`, and `meanwhile` while it is waiting for a download. */
const during = async (move: () => Promise<unknown>, meanwhile: () => void): Promise<string> => {
  const answer = refusal(move)
  await pause(60)
  meanwhile()
  return answer
}
const named = (path: string) => versions.append({ path, name: `Of ${path}`, author: { name: 'Writer' } })
const journal = join(root, '.writeflex/versions.jsonl')
const facts = () => ({ longestBlock: Math.round(files.longestBlock()), syncWaits: files.syncWaits.length, firstSyncWait: files.syncWaits[0] ?? null, stalled: files.stalled })

const scenarios: Record<string, () => Promise<Record<string, unknown>>> = {
  /** Start-up, opening, switching, saving and listing while 1,700 records are still being delivered. */
  async everyday() {
    const session = await openCollection()
    session.localVersions()
    await ws.readFile(documentPath(1))
    await ws.readFile(documentPath(2))
    await save(session, documentPath(1), documentText(1), `${documentText(1)}More.\n`)
    const early = ids(await versions.list({ path: documentPath(3) }, { arrived: true }))
    const deliveredEarly = files.delivered()
    await pause(300)
    await save(session, documentPath(1), `${documentText(1)}More.\n`, `${documentText(1)}More still.\n`)
    const whole = ids(await versions.list({ path: documentPath(3) }))
    const early2 = early.every((id) => whole.includes(id))
    const result = { ...facts(), deliveredEarly, early: early.length, earlyIsPart: early2, whole, changed }
    await session.dispose()
    return result
  },
  /** What the window asks about a document's folder when it is opened: online-only Index Notes and manifests. */
  async folio() {
    const { folioPlace } = await import('../../src/main/folio-place')
    const { resolveTabGroups } = await import('../../src/main/tab-groups')
    const { folderFocusKind } = await import('../../src/main/folder-focus')
    const { readFolioRoom } = await import('../../src/main/folio-room')
    const place = await folioPlace(ws, 'book/one.md')
    const groups = await resolveTabGroups(ws, ['book/one.md', documentPath(1)])
    const focus = [await folderFocusKind(ws, 'book'), await folderFocusKind(ws, 'area-1')]
    const room = await readFolioRoom(ws, 'book')
    const nested = [(await folioDeclarationReady(ws, 'novel')).isFolio, (await folioDeclarationReady(ws, 'novel/part')).isFolio]
    const result = { ...facts(), place: place?.dir ?? null, groups, focus, parts: room !== null, nested }
    // Now that every note is here: the synchronous answer, which nothing concluded without a note may have changed.
    return { ...result, nestedAfter: [folioDeclaration(ws, 'novel').isFolio, folioDeclaration(ws, 'novel/part').isFolio] }
  },
  /** The history is never delivered: neither its records nor its journal. */
  async stalled() {
    let session!: SyncReplicaSession
    const open = await took(async () => { session = await openCollection() })
    const first = await took(() => ws.readFile(documentPath(1)))
    const second = await took(() => ws.readFile(documentPath(2)))
    const saved = await took(() => save(session, documentPath(1), documentText(1), 'Saved.\n'))
    const moving = ws.renameFile(documentPath(2), 'area-2/moved.md')
    void moving.catch(() => {})
    const moveWaits = await pending(moving, 500)
    const meanwhile = await took(() => ws.readFile(documentPath(5)))
    const refused = await refusal(() => moves.versionHistoryRead(root, 100))
    let notice = 'made a claim'
    try { moves.waitingVersionHistory(root) } catch (error) { notice = (error as Error).name }
    return {
      ...facts(), open, first, second, saved, moveWaits, meanwhile, refused, notice, offered: await refusal(() => moves.versionHistoryRead(root, 100)) === 'not refused',
      text: text(documentPath(1)), unmoved: existsSync(join(root, documentPath(2))) && !existsSync(join(root, 'area-2/moved.md')),
    }
  },
  /** A rename, a version read for a restore, and an attachment asked for while records are still arriving. */
  async operations() {
    writeFileSync(join(root, 'map.tsv'), `${documentPath(3)}\tarea-3/outside.md\n`)
    renameSync(join(root, documentPath(3)), join(root, 'area-3/outside.md'))
    const reader = replicaAwareReader(root, async () => null, versionTextReader(root))
    const last = records - 1
    const restored = readVersionContent(versions, reader, { path: documentPath(last), id: recordId(last) })
    const renamed = ws.renameFile(documentPath(2), 'area-2/moved.md')
    const deliveredThen = files.delivered()
    const restoredText = (await restored)?.content ?? null
    await renamed
    const { reattachVersionHistory } = await import('../../src/main/version-history-reattach')
    const attached = await ws.exclusiveAll(() => reattachVersionHistory(ws, { map: 'map.tsv' }, async () => {}))
    return {
      ...facts(), deliveredThen, text: restoredText, attached: (attached as { attached: number }).attached,
      moved: ids(await versions.list({ path: 'area-2/moved.md' })), left: ids(await versions.list({ path: documentPath(2) })),
      outside: ids(await versions.list({ path: 'area-3/outside.md' })), leftOutside: ids(await versions.list({ path: documentPath(3) })),
    }
  },
  /** One record cannot be read; then it can. */
  async unreadable() {
    const record = join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`)
    chmodSync(record, 0o000)
    const shown = ids(await versions.list({ path: documentPath(2) }))
    const refused = await refusal(() => ws.renameFile(documentPath(2), 'area-2/moved.md'))
    const unmoved = existsSync(join(root, documentPath(2)))
    chmodSync(record, 0o600)
    await ws.renameFile(documentPath(2), 'area-2/moved.md')
    return { ...facts(), shown, refused, unmoved, moved: ids(await versions.list({ path: 'area-2/moved.md' })) }
  },
  /** A record sync delivers after an operation's first change neither refuses its later steps nor its roll-back. */
  async lateArrival() {
    const late = join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`)
    const bytes = readFileSync(late)
    rmSync(late)
    const strict = await moves.betweenTurns(root, (whole) => whole(async () => {
      moves.prepareVersionMove(root, documentPath(1), 'area-1/moved.md').cancel()
      writeFileSync(late, bytes)
      const move = moves.prepareVersionMove(root, documentPath(2), 'area-2/moved.md')
      move.cancel()
      return 'kept going'
    }))
    let outside = 'not refused'
    try { moves.prepareVersionMove(root, documentPath(2), 'area-2/moved.md') } catch (error) { outside = (error as Error).name }
    return { ...facts(), strict, outside, whole: ids(await versions.list({ path: documentPath(2) })) }
  },
}

Object.assign(scenarios, {
  /** Another program changes the place a move goes to, or what it moves, while the move waits for a download. */
  async racedMoves() {
    await moves.versionHistoryRead(root)
    const other = 'Another writer.\n'
    const plain = await during(() => ws.renameFile(documentPath(1), 'area-1/new.md'), () => writeFileSync(join(root, 'area-1/new.md'), other))
    const files1 = [text(documentPath(1)), text('area-1/new.md')]

    // What the guarded move was told to move is replaced while it waits.
    const { dev, ino } = lstatSync(join(root, documentPath(2)))
    const guarded = await during(() => ws.renameFile(documentPath(2), 'area-2/new.md', { documentOnly: true, expectedSource: { dev, ino } }), () => {
      writeFileSync(join(root, 'area-2/.other'), other)
      renameSync(join(root, 'area-2/.other'), join(root, documentPath(2)))
    })
    const files2 = [text(documentPath(2)), text('area-2/new.md')]

    // The name the Index Note takes with its folder. Wherever the folder stands at that moment.
    await named('area-3/_area-3_INDEX.md')
    const at = () => existsSync(join(root, 'area-3')) ? 'area-3' : 'zone'
    const index = await during(() => ws.renameFolder('area-3', 'zone', { renameIndexNote: true }), () => writeFileSync(join(root, at(), '_zone_INDEX.md'), other))
    const files3 = [text('area-3/_area-3_INDEX.md'), text('area-3/_zone_INDEX.md')]
    rmSync(join(root, at(), '_zone_INDEX.md'))

    // A folder made at the target of a guarded folder move that waits for a record sync has just delivered.
    const record = join(root, '.writeflex/replica-versions/records', `${recordId(0)}.json`)
    const deliver = (n: number): void => {
      const late = join(root, '.writeflex/replica-versions/records', `${recordId(n)}.json`)
      writeFileSync(late, readFileSync(record, 'utf8').replace(recordId(0), recordId(n)))
      files.add(late)
    }
    // A part goes back to its Folio from the bin, and a file takes its name while the history is waited for.
    const binned = '# Binned\n'
    mkdirSync(join(root, 'book/.folio-bin'))
    writeFileSync(join(root, 'book/.folio-bin/kept.md'), binned)
    deliver(9_998)
    const folder = await during(() => moveDocumentGuarded(ws, 'area-0', 'attic', 'folder'), () => mkdirSync(join(root, 'attic')))
    const before = facts()
    const files4 = [text(documentPath(4)), readdirSync(join(root, 'attic')).length]

    const { FolioWorkspace } = await import('../../src/main/folio-workspace')
    const { restoreFromBin } = await import('../../src/main/folio-bin')
    const fws = new FolioWorkspace(ws, 'book')
    deliver(9_999)
    const bin = await during(() => restoreFromBin(fws, 'file:kept.md').then((answer) => { if (!answer.ok) throw new Error(answer.message) }), () => writeFileSync(join(root, 'book/kept.md'), other))
    const files5 = [text('book/kept.md'), text('book/kept 2.md')]

    // Only the letter case changes: moved after the wait, with its versions.
    const caseOnly = await during(() => ws.renameFile(documentPath(5), 'area-1/Doc-5.md'), () => {})
    return {
      ...before, plain, files1, guarded, files2, index, files3, folder, files4, bin, files5, caseOnly,
      caseNames: readdirSync(join(root, 'area-1')).filter((name) => name.toLowerCase() === 'doc-5.md'), caseVersions: ids(await versions.list({ path: 'area-1/Doc-5.md' })),
    }
  },
  /** A record that cannot be read arrives between the move of a folder and that of its Index Note. */
  async twoSteps() {
    await named('area-3/_area-3_INDEX.md')
    const late = join(root, '.writeflex/replica-versions/records', `${recordId(9_999)}.json`)
    files.renamed = () => { if (!existsSync(late)) { writeFileSync(late, '{}'); chmodSync(late, 0o000) } }
    const app = await refusal(() => ws.renameFolder('area-3', 'zone', { renameIndexNote: true }))
    const names = readdirSync(root).filter((name) => ['area-3', 'zone'].includes(name))
    // The command line's two steps, and its putting back of the first when the second fails.
    rmSync(late)
    const { WriteSession } = await import('../../src/main/cli/write-session')
    const session = new WriteSession(ws, { confirmOwner: async () => {} })
    const cli = await refusal(async () => { await session.move('area-2', 'loft', 'folder'); await session.move('loft/_area-2_INDEX.md', 'loft/_loft_INDEX.md', 'file') })
    const back = await session.rollback()
    return { ...facts(), app, names, index: text('zone/_zone_INDEX.md'), versions: (await versions.list({ path: 'zone/_zone_INDEX.md' }, { arrived: true })).length, cli, back: back.problems, put: text('area-2/_area-2_INDEX.md') }
  },
  /** Several Collections whose history never comes, one of them closed again; one on this disk beside them. */
  async neighbour() {
    const stalled = ['two', 'three', 'four', 'five'].map((name) => join(root, name))
    const closed = readdirSync(root).filter((name) => name !== 'here' && !stalled.includes(join(root, name))).map((name) => join(root, name))
    for (const path of closed) { await owner.open(path); await owner.close(path) }
    const open = (path: string): void => { const store = new VersionStore(new Workspace(path)); void store.list({}, { arrived: true }).catch(() => {}); void folioDeclarationReady(new Workspace(path), 'novel').catch(() => {}) }
    open(stalled[0]!)
    await pause(50)
    const own = join(root, 'here')
    await owner.open(own)
    const store = new VersionStore(new Workspace(own))
    const work = Promise.all([store.append({ path: 'a.md', name: 'A', author: { name: 'Me' } }), store.append({ path: 'a.md', name: 'B', author: { name: 'Me' } })]).then(() => store.list({ path: 'a.md' }, { arrived: true }))
    const held = await pending(work, 1_000)
    stalled.slice(1).forEach(open)
    await pause(200)
    return { ...facts(), held, list: held ? [] : (await work).map((version) => version.name).sort() }
  },
  /** The journal is asked for and its download fails; later it can be had. */
  async failed() {
    for (const n of [1, 3]) await ws.readFile(documentPath(n))
    const shown = await refusal(() => versions.list({ path: documentPath(1) }))
    const saved = await took(async () => { await ws.saveEditorText(documentPath(1), 'Saved.\n', { kind: 'disk', text: documentText(1) }) })
    const guarded = await refusal(() => ws.saveFile(documentPath(3), 'Saved too.\n', { documentOnly: true }))
    const renamed = await refusal(() => ws.renameFile(documentPath(2), 'area-2/moved.md'))
    const unmoved = existsSync(join(root, documentPath(2))) && !existsSync(join(root, 'area-2/moved.md'))
    const note = await refusal(() => folioDeclarationReady(ws, 'book'))
    const before = facts()
    files.failing = false
    await ws.renameFile(documentPath(2), 'area-2/moved.md')
    const later = { noteLater: (await folioDeclarationReady(ws, 'book')).isFolio, moved: ids(await versions.list({ path: 'area-2/moved.md' })) }
    // The same for the copy an unfinished move is recognised by: its bytes decide where the versions are.
    writeFileSync(join(root, 'area-0/copy.md'), readFileSync(join(root, documentPath(4))))
    moves.prepareVersionMove(root, documentPath(4), 'area-0/copy.md', true)
    files.add(join(root, 'area-0/copy.md'))
    files.failing = true
    const waits = files.syncWaits.length
    const copy = await refusal(() => versions.list({ path: 'area-0/copy.md' }))
    const copyWaits = files.syncWaits.length - waits
    files.failing = false
    const copied = ids(await versions.list({ path: 'area-0/copy.md' }))
    return { ...before, ...later, shown, saved, guarded, renamed, unmoved, note, text: text(documentPath(1)), copy, copyWaits, copied }
  },
  /** A record still to be downloaded arrives while a rename waits for the write turn: a save meanwhile does not wait for it. */
  async lateBehindTurn() {
    await moves.versionHistoryRead(root)
    const { promise, resolve } = Promise.withResolvers<void>()
    const holder = ws.exclusiveAll(() => promise)
    await pause(20)
    let moved = false
    const move = ws.renameFile(documentPath(2), 'area-2/moved.md').then(() => { moved = true })
    while (!ws.writersWaiting) await pause(5)
    const late = recordVersion(root, documentPath(2), 9_999)
    files.add(join(root, '.writeflex/replica-versions/records', `${late}.json`))
    resolve()
    await holder
    await pause(20) // the rename has looked, and left the turn
    const saved = await took(() => ws.exclusiveAll(async () => { writeFileSync(join(root, 'area-1/saved.md'), 'Saved.\n') }))
    const first = moved
    await move
    return { ...facts(), saved, first, late, moved: ids(await versions.list({ path: 'area-2/moved.md' })), left: ids(await versions.list({ path: documentPath(2) })) }
  },
  /** The app stops in the middle of a rename or a copy; then the document is saved before the journal has come. */
  async crashedMove() {
    const crash = async (n: number, to: string, at: string, copy: boolean, done: (from: string, to: string) => void): Promise<Record<string, unknown>> => {
      const from = documentPath(n)
      await moves.versionHistoryRead(root)
      moves.prepareVersionMove(root, from, to, copy)
      done(join(root, from), join(root, to))
      files.add(journal)
      for (const words of ['One.\n', 'Two.\n']) await ws.saveFile(at, words)
      await moves.versionHistoryRead(root)
      const shown = ids(await versions.list({ path: at }))
      const held = ids(moves.readHeldBackVersions(root).filter((version) => version.path === from))
      const waiting = moves.waitingVersionHistory(root)
      const { attached, refused } = moves.followVersionMap(root, `${from}\t${at}\n`, undefined, true)
      const after = await versions.list({ path: at })
      const opened = (await readVersionContent(versions, replicaAwareReader(root, async () => null), { path: at, id: after[0]!.id }))?.content
      return { shown, held, waiting, attached, refused, after: ids(after), opened, text: text(at) }
    }
    return {
      ...facts(),
      renamed: await crash(1, 'area-1/moved.md', 'area-1/moved.md', false, renameSync),
      notRenamed: await crash(2, 'area-2/moved.md', documentPath(2), false, () => {}),
      copied: await crash(3, 'copied.md', 'copied.md', true, (from, to) => { copyFileSync(from, to); rmSync(from) }),
    }
  },
  /** As above, but the save is refused, the document goes back to its old name, and another takes the new one. */
  async refusedSave() {
    await moves.versionHistoryRead(root)
    const from = documentPath(2), to = 'area-2/moved.md'
    moves.prepareVersionMove(root, from, to)
    renameSync(join(root, from), join(root, to))
    files.add(journal)
    const saved = await refusal(() => ws.saveFile(to, 'Edited.\n', { beforeCommit: () => { throw new Error('refused') } }))
    renameSync(join(root, to), join(root, from))
    writeFileSync(join(root, to), 'Unrelated.\n', { flag: 'wx' })
    await moves.versionHistoryRead(root)
    moves.settleVersionMoves(root, true)
    const finish = readFileSync(journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((row) => row.kind === 'version-paths-finish').map((row) => row.state)
    return { ...facts(), saved, finish, source: ids(await versions.list({ path: from })), target: ids(await versions.list({ path: to })), held: moves.waitingVersionHistory(root) }
  },
  /** The copy an unfinished move is recognised by was not delivered; then it is emptied, removed or replaced. */
  async failedCopyGone() {
    const answers: Record<string, unknown> = {}
    for (const [n, name] of ['empty', 'removed', 'replaced'].entries()) {
      const from = documentPath(n + 1), to = `copy-${name}.md`, at = join(root, to)
      await moves.versionHistoryRead(root)
      copyFileSync(join(root, from), at)
      moves.prepareVersionMove(root, from, to, true)
      files.add(at)
      const failed = await refusal(() => versions.list({ path: from }))
      if (name === 'empty') writeFileSync(at, '')
      else if (name === 'removed') rmSync(at)
      else { writeFileSync(`${at}.new`, 'Another writer.\n'); renameSync(`${at}.new`, at) }
      files.here(at)
      // At once, without another download: the synchronous step no longer refuses.
      const atOnce = await refusal(async () => moves.waitingVersionHistory(root))
      answers[name] = { failed, atOnce, source: ids(await versions.list({ path: from })), copy: ids(await versions.list({ path: to })) }
    }
    return { ...facts(), ...answers }
  },
  /** The journal opens but cannot be read; and it is replaced by another while it is being read. */
  async journalChanges() {
    files.code = 'EACCES'
    const denied = await refusal(() => versions.list({ path: documentPath(2) }))
    files.failing = false
    const later = ids(await versions.list({ path: documentPath(2) }))
    writeFileSync(journal, readFileSync(journal)) // a new form of the file, so that it is read again
    files.add(journal)
    const listed = versions.list({ path: 'book/one.md' })
    await pause(60)
    const row = { id: 'v_new', path: 'book/one.md', name: 'New', author: { name: 'Writer' }, ts: 1_600_000_100_000 }
    writeFileSync(`${journal}.new`, `${JSON.stringify(row)}\n`)
    renameSync(`${journal}.new`, journal)
    files.add(journal)
    return { denied, later, listed: ids(await listed), ...facts() }
  },
} satisfies typeof scenarios)

const result = await scenarios[scenario]!()
console.log(JSON.stringify(result))
process.exit(0)
