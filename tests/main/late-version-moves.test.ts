/**
 * A version another computer kept arrives while a move waits for the Collection's write turn, or in its turn while it
 * is still preparing: before anything has moved, so it goes with the document like the versions read before. Every way
 * of moving a document or a folder is run with the late record put in place at both points.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeFixture } from '../helpers/cli-write-fixture'
import { recordId, recordVersion } from '../helpers/online-only-collection'
import { renameDoorWorld } from '../helpers/rename-door-world'
import { buildWriteFlexManifest } from '../../src/main/capabilities'
import { WriteSession } from '../../src/main/cli/write-session'
import { readFolioBin } from '../../src/main/folio-bin'
import { writeRoomAuthoring } from '../../src/main/folio-room-authoring'
import { readFolioPlan } from '../../src/main/plan'
import { FolioWorkspace } from '../../src/main/folio-workspace'
import { moveDocumentGuarded } from '../../src/main/guarded-document-move'
import { documentSaveSeams } from '../../src/main/guarded-document-write'
import { renameFile, renameFolder } from '../../src/main/rename-doors'
import { forgetReplicaStores } from '../../src/main/replica-versions'
import { createStandardWidget, StandardWidgetUndoDesk } from '../../src/main/standard-widgets/operations'
import { folderIdentity, operationSeams } from '../../src/main/standard-widgets/step-folders'
import { cleanUpLeftoverStep, StepJournal } from '../../src/main/standard-widgets/step-journal'
import { readOwnFolderFacts } from '../../src/main/standard-widgets/own-folder'
import { withMoveReady } from '../../src/main/version-moves'
import { VersionStore } from '../../src/main/versions'
import { atomicWriteSeams, Workspace } from '../../src/main/workspace'
import { initialOwnFolderChoice, planFingerprint, planOwnFolder } from '../../src/shared/own-folder-plan'

let root: string
let ws: Workspace
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-late-version-')))
  write({
    'a/one.md': '# One\n', 'a/two.md': '# Two\n', 'a/_a_INDEX.md': '# A\n',
    'book/intro.md': '# Intro\n', 'book/end.md': '# End\n', 'book/_book_INDEX.md': '# Book\n\n## Running order\n\n- [[Intro]]\n- [[End]]\n',
    'book/_report-structure.json': `${JSON.stringify({ schema_version: 1, content_root: '', files: [{ path: 'intro.md', role: 'section' }, { path: 'end.md', role: 'section' }] })}\n`,
    'talk/notes.md': '# Notes\n', 'talk/other.md': '# Other\n', 'talk/data.csv': 'id,name,about\n1,Ann,First\n2,Bea,Second\n',
  })
  ws = new Workspace(root)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function write(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
}

/** Hold the write turn, start `move`, and when it waits for the turn run `meanwhile`; then let it go. */
async function behindTurn<T>(workspace: Workspace, move: () => Promise<T>, meanwhile: () => void): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const holder = workspace.exclusiveAll(() => promise)
  await Bun.sleep(1)
  const moving = move()
  moving.catch(() => {})
  try {
    for (let n = 0; !workspace.writersWaiting; n += 1) { if (n > 2_000) throw new Error('The move never asked for the write turn.'); await Bun.sleep(1) }
    meanwhile()
  } finally { resolve() }
  await holder
  return moving
}

/** Where a new start of the app finds each version. */
async function places(at = root): Promise<Record<string, string>> {
  forgetReplicaStores()
  return Object.fromEntries((await new VersionStore(new Workspace(at)).list()).map((version) => [version.id, version.path]))
}

type Case = { name: string; from: string; to: string; before?: () => Promise<unknown>; move: (made: unknown) => Promise<unknown> }
const refused = <T extends { ok: boolean }>(answer: T): T => { if (!answer.ok) throw new Error(JSON.stringify(answer)); return answer }
const book = () => new FolioWorkspace(ws, 'book')
const removeIntro = async () => refused(await writeRoomAuthoring(book(), { op: 'remove', indices: [0], expected: (await readFolioPlan(ws, 'book'))!.parts })) as { ok: true; token?: string | null }
const desk = new StandardWidgetUndoDesk()
const makeWidget = async () => {
  const facts = await readOwnFolderFacts(ws, { documentPath: 'talk/notes.md', sourceFile: 'talk/data.csv', name: 'Data' })
  if (!facts.ok || !facts.needed) throw new Error('A new folder was expected.')
  const choice = { ...initialOwnFolderChoice(facts.facts), name: 'Kept' }
  return refused(await createStandardWidget(ws, desk, {
    documentPath: 'talk/notes.md', name: 'Data', sourceFile: 'talk/data.csv', documentBasis: '# Notes\n',
    recipe: { template: 'browser', template_version: 1, title: 'Data', source: { format: 'csv' }, mapping: { id: 'id', title: 'name', detail: 'about' }, views: ['list'] }, placement: { ...choice, fingerprint: planFingerprint(planOwnFolder(facts.facts, choice)) },
  }))
}

/** As the command line runs a move: a failure puts back what the session made. */
const commandLine = async (from: string, to: string, kind: 'file' | 'folder') => {
  const session = new WriteSession(ws, { confirmOwner: async () => {} })
  try { await session.move(from, to, kind) } catch (error) { await session.rollback(); throw error }
}
const agentRename = async () => {
  const rename = buildWriteFlexManifest(ws).capabilities.find((capability) => capability.name === 'housekeeping.rename_file')!
  const input = { path: 'a/one.md', newPath: 'new/moved.md' }
  const answer = await rename.execute(input, { trigger: { id: 't', source: 'user', trust: 'interactive' }, actor: 'agent', workspaceRoot: root, signal: new AbortController().signal, resolvedTouchedPaths: await rename.touchedPaths!(input) } as never)
  if (answer.isError) throw new Error(JSON.stringify(answer))
}

/** Run `arrive` in each write turn asked for from now on, once what runs in the turn first waits for something. */
function inEachTurn(workspace: Workspace, arrive: (turn: number) => void): void {
  let turns = 0
  let inside = false
  for (const ask of ['exclusive', 'exclusiveAll'] as const) {
    const asked = workspace[ask].bind(workspace) as (...args: unknown[]) => Promise<unknown>
    const watched = (...args: unknown[]) => {
      const run = args.pop() as () => Promise<unknown>
      return asked(...args, () => {
        if (inside) return run()
        inside = true
        const running = run().finally(() => { inside = false })
        arrive(turns += 1)
        return running
      })
    }
    Object.assign(workspace, { [ask]: watched })
  }
}

/** Every file and folder of the Collection with its text, but for the records delivered to it. */
const everything = () => Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).filter((path) => !path.startsWith('.writeflex')).sort()
  .map((path) => { try { return [path, readFileSync(join(root, path), 'utf8')] } catch { return [path, null] } }))

const cases: Case[] = [
  { name: 'a document', from: 'a/one.md', to: 'a/moved.md', move: () => ws.renameFile('a/one.md', 'a/moved.md') },
  { name: 'a document, only its letter case', from: 'a/one.md', to: 'a/One.md', move: () => ws.renameFile('a/one.md', 'a/One.md') },
  { name: 'a document by the guarded move', from: 'a/one.md', to: 'a/moved.md', move: () => ws.renameFile('a/one.md', 'a/moved.md', { documentOnly: true }) },
  { name: 'a folder', from: 'a/one.md', to: 'z/one.md', move: () => ws.renameFolder('a', 'z') },
  { name: 'a folder by the guarded move', from: 'a/one.md', to: 'z/one.md', move: () => ws.renameFolder('a', 'z', { documentOnly: true }) },
  { name: 'the Index Note renamed with its folder', from: 'a/_a_INDEX.md', to: 'z/_z_INDEX.md', move: () => ws.renameFolder('a', 'z', { renameIndexNote: true }) },
  { name: 'a part into the Folio bin', from: 'book/intro.md', to: 'book/.folio-bin/intro.md', move: removeIntro },
  { name: 'a part back from the bin by Undo', from: 'book/.folio-bin/intro.md', to: 'book/intro.md', before: removeIntro, move: async (made) => refused(await writeRoomAuthoring(book(), { op: 'undo', token: (made as { token: string }).token })) },
  { name: 'a part restored from the bin', from: 'book/.folio-bin/intro.md', to: 'book/intro.md', before: removeIntro, move: async () => refused(await writeRoomAuthoring(book(), { op: 'restore', id: readFolioBin({ root }, 'book').items[0]!.id })) },
  { name: 'a document into the folder of its widget', from: 'talk/notes.md', to: 'talk/Kept/notes.md', move: makeWidget },
  { name: 'a document back out of it by Undo', from: 'talk/Kept/notes.md', to: 'talk/notes.md', before: makeWidget, move: async (made) => refused(await desk.undo(ws, (made as { undoId: string }).undoId)) },
  { name: 'a document from the command line', from: 'a/one.md', to: 'new/moved.md', move: () => commandLine('a/one.md', 'new/moved.md', 'file') },
  { name: 'a folder from the command line', from: 'a/one.md', to: 'z/one.md', move: () => commandLine('a', 'z', 'folder') },
  { name: 'a document by the agent', from: 'a/one.md', to: 'new/moved.md', move: agentRename },
]

describe('A version that arrives while the move waits for the write turn goes with it', () => {
  for (const { name, from, to, before, move } of cases) {
    test(name, async () => {
      const made = await before?.()
      recordVersion(root, from, 1)
      await behindTurn(ws, () => move(made), () => { recordVersion(root, from, 2) })
      expect(await places()).toEqual({ [recordId(1)]: to, [recordId(2)]: to })
    }, 30_000)
  }

  for (const [name, to, move] of [
    ['a document renamed in the sidebar', 'notes/new.md', (world: Awaited<ReturnType<typeof renameDoorWorld>>) => renameFile(world.deps, 'notes/old.md', 'notes/new.md')],
    ['a folder renamed in the sidebar', 'kept/old.md', (world: Awaited<ReturnType<typeof renameDoorWorld>>) => renameFolder(world.deps, 'notes', 'kept')],
  ] as const) {
    test(name, async () => {
      const world = await renameDoorWorld()
      try {
        mkdirSync(join(world.root, 'notes'), { recursive: true })
        writeFileSync(join(world.root, 'notes/old.md'), '# Old\n')
        recordVersion(world.root, 'notes/old.md', 1)
        await behindTurn(world.workspace, () => move(world) as Promise<unknown>, () => { recordVersion(world.root, 'notes/old.md', 2) })
        expect(await places(world.root)).toEqual({ [recordId(1)]: to, [recordId(2)]: to })
      } finally { rmSync(world.root, { recursive: true, force: true }) }
    }, 30_000)
  }
})

describe('A version that arrives in the turn, while the move is still preparing, goes with it', () => {
  for (const { name, from, to, before, move } of cases) {
    test(name, async () => {
      const made = await before?.()
      recordVersion(root, from, 1)
      // One in each of the first four turns: the move is made in the fifth.
      const late: number[] = []
      inEachTurn(ws, (turn) => { if (turn < 5 && existsSync(join(root, from))) { late.push(turn + 1); recordVersion(root, from, turn + 1) } })
      await move(made)
      expect(late[0]).toBe(2)
      expect(await places()).toEqual(Object.fromEntries([1, ...late].map((i) => [recordId(i), to])))
    }, 30_000)

    test(`${name}: refused with nothing changed when it cannot be read`, async () => {
      const made = await before?.()
      recordVersion(root, from, 1)
      const was = everything()
      const late = join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`)
      inEachTurn(ws, (turn) => { if (turn === 1) { recordVersion(root, from, 2); chmodSync(late, 0o000) } })
      const answer = await move(made).then(() => 'moved', (error: Error) => error.message)
      expect(answer).toMatch(/WriteFlex has read 1 of the 2 entries.*Nothing was changed/)
      expect(everything()).toEqual(was)
      chmodSync(late, 0o600)
      expect(await places()).toEqual({ [recordId(1)]: from, [recordId(2)]: from })
    }, 30_000)
  }

  test('the guarded move: in the last wait before the document moves', async () => {
    recordVersion(root, 'a/one.md', 1)
    let looks = 0
    await moveDocumentGuarded(ws, 'a/one.md', 'a/moved.md', 'file', { seams: { betweenCheckAndWrite: async () => { if ((looks += 1) === 1) recordVersion(root, 'a/one.md', 2) } } })
    expect(looks).toBe(2)
    expect(await places()).toEqual({ [recordId(1)]: 'a/moved.md', [recordId(2)]: 'a/moved.md' })
  })

  for (const [name, to, link, repaired, move] of [
    ['a document', 'notes/new.md', '[[old]]', '[[new]]', (world: Awaited<ReturnType<typeof renameDoorWorld>>) => renameFile(world.deps, 'notes/old.md', 'notes/new.md')],
    ['a folder', 'kept/old.md', '[[./notes/old]]', '[[./kept/old]]', (world: Awaited<ReturnType<typeof renameDoorWorld>>) => renameFolder(world.deps, 'notes', 'kept')],
  ] as const) {
    test(`${name} renamed in the sidebar while its links are looked up; a link written meanwhile is repaired too`, async () => {
      const world = await renameDoorWorld()
      try {
        await world.write('notes/old.md', 'No title, so links name the file.\n')
        await world.write('other.md', '# Other\n')
        recordVersion(world.root, 'notes/old.md', 1)
        const deliver = () => { recordVersion(world.root, 'notes/old.md', 2); writeFileSync(join(world.root, 'other.md'), `# Other\n\n${link}\n`) }
        inEachTurn(world.workspace, (turn) => { if (turn === 1) deliver() })
        await move(world)
        expect(await places(world.root)).toEqual({ [recordId(1)]: to, [recordId(2)]: to })
        expect(await world.read('other.md')).toBe(`# Other\n\n${repaired}\n`)
        expect(world.collectionChanged).toHaveLength(1)
      } finally { rmSync(world.root, { recursive: true, force: true }) }
    }, 30_000)
  }

  test('the agent’s rename plans its links again', async () => {
    write({ 'a/one.md': 'No title, so links name the file.\n', 'ref.md': 'See [[one]].\n' })
    recordVersion(root, 'a/one.md', 1)
    inEachTurn(ws, (turn) => { if (turn === 1) { recordVersion(root, 'a/one.md', 2); write({ 'ref.md': 'See [[one]].\n\nAnd again [[one]].\n' }) } })
    await agentRename()
    expect(await places()).toEqual({ [recordId(1)]: 'new/moved.md', [recordId(2)]: 'new/moved.md' })
    expect(readFileSync(join(root, 'ref.md'), 'utf8')).toBe('See [[moved]].\n\nAnd again [[moved]].\n')
  })

  test('the command line’s move works out its plan again, once for each turn asked for again', async () => {
    recordVersion(root, 'a/one.md', 1)
    let planned = 0
    let looks = 0
    const session = new WriteSession(ws, { confirmOwner: async () => {}, seams: { betweenCheckAndWrite: async () => { if ((looks += 1) < 3) recordVersion(root, 'a/one.md', looks + 1) } } })
    await session.move('a/one.md', 'a/moved.md', 'file', async () => { planned += 1 })
    expect({ looks, planned }).toEqual({ looks: 3, planned: 2 })
    expect(await places()).toEqual({ [recordId(1)]: 'a/moved.md', [recordId(2)]: 'a/moved.md', [recordId(3)]: 'a/moved.md' })
  })

  test('a version that arrives after the first change stays where it was recorded, and the move goes on', async () => {
    recordVersion(root, 'book/intro.md', 1)
    const plan = (await readFolioPlan(ws, 'book'))!.parts
    const save = ws.saveFileWithoutReadBack.bind(ws)
    ws.saveFileWithoutReadBack = async (...args) => { await save(...args); if (!existsSync(join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`))) recordVersion(root, 'book/intro.md', 2) }
    refused(await writeRoomAuthoring(book(), { op: 'remove', indices: [0], expected: plan }))
    expect(await places()).toEqual({ [recordId(1)]: 'book/.folio-bin/intro.md', [recordId(2)]: 'book/intro.md' })
  })
})

describe('What cannot be read refuses the move before its first change', () => {
  for (const { name, from, to, before, move } of cases) {
    test(name, async () => {
      const made = await before?.()
      recordVersion(root, from, 1)
      const text = readFileSync(join(root, from), 'utf8')
      const late = join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`)
      const answer = await behindTurn(ws, () => move(made), () => { recordVersion(root, from, 2); chmodSync(late, 0o000) }).then(() => 'moved', (error: Error) => error.message)
      expect(answer).toMatch(/WriteFlex has read 1 of the 2 entries.*Nothing was changed/)
      expect(readFileSync(join(root, from), 'utf8')).toBe(text)
      if (from.toLowerCase() !== to.toLowerCase()) expect(existsSync(join(root, to))).toBe(false)
      chmodSync(late, 0o600)
      expect(await places()).toEqual({ [recordId(1)]: from, [recordId(2)]: from })
    }, 30_000)
  }

  test('a version arriving in every turn asked for: five turns, then refused', async () => {
    let turns = 0
    const exclusiveAll = ws.exclusiveAll.bind(ws)
    ws.exclusiveAll = (run) => exclusiveAll(() => { turns += 1; recordVersion(root, 'a/one.md', turns); return run() })
    await expect(ws.renameFolder('a', 'z')).rejects.toThrow(/Nothing was changed/)
    expect(turns).toBe(5)
    expect(existsSync(join(root, 'z'))).toBe(false)
  })
})

/** What the command line wrote down for Undo before the first attempt is still true when the move is made again, or it is refused. */
describe('Text written while the command line’s move waits is not lost to its Undo', () => {
  const extra = '\nA paragraph from another editor.\n'
  for (const changed of [false, true]) {
    test(`${changed ? 'the document changed meanwhile, so nothing is moved' : 'nothing else changed, so it moves and Undo brings it back'}`, async () => {
      const f = await writeFixture()
      try {
        const text = 'Original [notes](notes.md)\n'
        await f.write('draft.md', text)
        recordVersion(f.root, 'draft.md', 1)
        let looks = 0
        const betweenCheckAndWrite = async (path: string) => {
          if (path !== 'draft.md' || (looks += 1) > 1) return
          recordVersion(f.root, 'draft.md', 2)
          if (changed) await f.write('draft.md', text + extra)
        }
        const moved = await f.cli(['move', 'draft.md', 'new/draft.md'], { write: { seams: { betweenCheckAndWrite } } })
        if (changed) {
          expect(moved.json.error?.message).toMatch(/draft\.md changed while it was waiting to be moved, so it was not moved/)
          expect(await f.read('draft.md')).toBe(text + extra)
          expect(existsSync(join(f.root, 'new'))).toBe(false)
          expect(await f.journalNames()).toEqual([])
          expect(await places(f.root)).toEqual({ [recordId(1)]: 'draft.md', [recordId(2)]: 'draft.md' })
        } else {
          expect({ ok: moved.json.ok, looks }).toEqual({ ok: true, looks: 2 })
          expect(await f.read('new/draft.md')).toBe('Original [notes](../notes.md)\n')
          expect(await places(f.root)).toEqual({ [recordId(1)]: 'new/draft.md', [recordId(2)]: 'new/draft.md' })
          expect((await f.cli(['undo'])).json.ok).toBe(true)
          expect(await f.read('draft.md')).toBe(text)
        }
      } finally { await f.dispose() }
    })
  }
})

describe('A first change that failed and changed nothing is not the first change', () => {
  const noLinks = Object.assign(new Error('This disk has no hard links.'), { code: 'ENOTSUP' })
  /** The link fails; a version comes before the way without links is taken, the first time it is asked for. */
  const failing = (path: string) => {
    let asked = 0
    return { asked: () => asked, link: () => { if ((asked += 1) === 1) recordVersion(root, path, 2); throw noLinks } }
  }
  afterEach(() => { delete documentSaveSeams.link; delete atomicWriteSeams.link })

  test('a part into the bin: the backup of its Folio’s list takes the way without links', async () => {
    recordVersion(root, 'book/intro.md', 1)
    const { link, asked } = failing('book/intro.md')
    documentSaveSeams.link = async () => link()
    await removeIntro()
    expect(asked()).toBeGreaterThan(1)
    expect(await places()).toEqual({ [recordId(1)]: 'book/.folio-bin/intro.md', [recordId(2)]: 'book/.folio-bin/intro.md' })
  })

  test('a new file copied into place', async () => {
    const { link, asked } = failing('a/one.md')
    atomicWriteSeams.link = link
    let attempts = 0
    await withMoveReady(root, [], (run) => ws.exclusiveAll(run), () => { attempts += 1; return ws.saveFile('fresh.md', '# Fresh\n', { exclusive: true }) })
    expect({ attempts, asked: asked() }).toEqual({ attempts: 2, asked: 2 })
  })

  for (const known of [true, false]) {
    test(`the guarded move of a document ${known ? 'with' : 'without'} versions before`, async () => {
      if (known) recordVersion(root, 'a/one.md', 1)
      const { link, asked } = failing('a/one.md')
      await moveDocumentGuarded(ws, 'a/one.md', 'a/moved.md', 'file', { linkFile: (async () => link()) as never })
      expect(asked()).toBe(2)
      expect(existsSync(join(root, 'a/one.md'))).toBe(false)
      expect(await places()).toEqual({ ...(known ? { [recordId(1)]: 'a/moved.md' } : {}), [recordId(2)]: 'a/moved.md' })
    })
  }

  test('the guarded move when nothing comes: no attempt more, also when it makes the journal', async () => {
    recordVersion(root, 'a/one.md', 1)
    let asked = 0
    await moveDocumentGuarded(ws, 'a/one.md', 'a/moved.md', 'file', { linkFile: (async () => { asked += 1; throw noLinks }) as never })
    expect(asked).toBe(1)
    expect(await places()).toEqual({ [recordId(1)]: 'a/moved.md' })
  })

  test('Clean up: a file that could not be removed is not the first change', async () => {
    write({ 'a/sub/made.md': '# Made\n', 'a/sub/one.md': '# One\n' })
    const to = 'a/sub/one.md'
    const journal = new StepJournal(root, 'a/one.md', 'a/sub', [{ from: 'a/one.md', to }], new Map([['a', folderIdentity(root, 'a')!], ['a/sub', folderIdentity(root, 'a/sub')!]]), [])
    journal.noteCopy('a/one.md', to, Buffer.from('# One\n'))
    // Put back newest first: the file that cannot go, then the copy whose versions go back to the original.
    journal.log().push({ path: to, before: null, after: '# One\n' }, { path: 'a/sub/made.md', before: null, after: '# Made\n' })
    recordVersion(root, to, 1)
    execFileSync('/usr/bin/chflags', ['uchg', join(root, 'a/sub/made.md')])
    operationSeams.beforePutBack = (path) => { if (path === to && !existsSync(join(root, '.writeflex/replica-versions/records', `${recordId(2)}.json`))) recordVersion(root, to, 2) }
    try { await cleanUpLeftoverStep(ws, journal.record.id) } finally {
      delete operationSeams.beforePutBack
      execFileSync('/usr/bin/chflags', ['nouchg', join(root, 'a/sub/made.md')])
    }
    expect(existsSync(join(root, to))).toBe(false)
    expect(await places()).toEqual({ [recordId(1)]: 'a/one.md', [recordId(2)]: 'a/one.md' })
  })

  test('an earlier change stands: a version that comes while a later link fails does not stop the operation', async () => {
    const { link } = failing('a/one.md')
    documentSaveSeams.link = async () => link()
    let attempts = 0
    await withMoveReady(root, [], (run) => ws.exclusiveAll(run), async () => {
      attempts += 1
      await ws.saveFile('a/two.md', '# Two, again\n', { documentOnly: true })
      await ws.saveFile('fresh.md', '# Fresh\n', { documentOnly: true, exclusive: true })
    })
    expect(attempts).toBe(1)
  })
})

test('twelve renames asked for at once all go through, each with its versions', async () => {
  const names = Array.from({ length: 12 }, (_, n) => n)
  for (const n of names) { write({ [`many/${n}.md`]: `# ${n}\n` }); recordVersion(root, `many/${n}.md`, n) }
  await Promise.all(names.map((n) => ws.renameFile(`many/${n}.md`, `many/new-${n}.md`)))
  expect(await places()).toEqual(Object.fromEntries(names.map((n) => [recordId(n), `many/new-${n}.md`])))
})
