import { expect, test } from 'bun:test'
import { createDocumentOwner } from '../../src/renderer/src/app/document-owner'
import { folderIsFolio } from '../../src/renderer/src/app/folio-routing'
import { createNavigationActions, type NavigationRoute } from '../../src/renderer/src/app/navigation-actions'
import { createUnsavedRegistry } from '../../src/renderer/src/app/unsaved-registry'
import type { WriteAnswer } from '../../src/renderer/src/app/write-buffer'

const A = 'a/draft.md'
const B = 'b/draft.md'
const BOARD = 'board://'
const afterReply = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
const noop = (): void => {}
const refusal = { refused: true, message: 'Save refused by main' } as const
const saveFirst = { content: 'A updated', written: 'A updated' }

function barrier<T>() {
  const called = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<T>()
  return {
    started: called.promise,
    resolve: answer.resolve,
    reply: () => { called.resolve(); return answer.promise },
  }
}

function harness(initiallyHydrated = true) {
  const calls: string[] = []
  const declaration = barrier<{ isFolio: boolean }>()
  const resolution = barrier<{ collection: boolean }>()
  const persist = barrier<void>()
  const save = barrier<WriteAnswer>()
  const refused = (message: string, announce = true) => {
    calls.push('save refused')
    if (announce) calls.push(`status:${message}`)
  }
  const owner = createDocumentOwner({
    registry: createUnsavedRegistry(),
    buffer: path => path === A ? 'A updated' : null,
    notice: () => undefined,
    write: () => { calls.push('save:a'); return save.reply() },
    setReadOnly: noop, forgetBuffer: noop, renameBuffer: noop, replaceBuffer: noop, dirtyChanged: noop,
    report: {
      slow: noop, saved: noop, diskChanged: noop, outsideAfterWrite: noop, unknown: noop,
      refusedByNotice: (_path, message, announce = true) => refused(message, announce),
      refusedByMain: (_path, message, announce = true) => refused(message, announce),
    },
  })
  const writeflex = {
    collection: {
      status: (dir: string) => {
        calls.push(`resolve:${dir}`)
        return dir === 'a' && holdResolution ? resolution.reply() : Promise.resolve({ collection: true })
      },
    },
    readFolioDeclaration: (dir: string) => {
      calls.push(`detect:${dir}`)
      return dir === 'a' ? declaration.reply() : Promise.resolve({ isFolio: false })
    },
    folioRoom: {
      setState: (dir: string, patch: object) => {
        calls.push(`persist:${dir}:${JSON.stringify(patch)}`)
        return holdPersistence ? persist.reply() : Promise.resolve()
      },
    },
  }
  let holdPersistence = false
  let holdResolution = false
  let route: NavigationRoute = {
    workspace: initiallyHydrated ? {} : undefined,
    hydrated: initiallyHydrated,
    activeTab: initiallyHydrated ? A : null,
    piece: initiallyHydrated ? A : null,
    folder: null,
    fallbackFolder: '',
    folderFocus: null,
    collection: null,
    room: null,
    roomText: null,
    surface: {},
  }
  const actions = createNavigationActions()
  const effects = {
    flushPiece: async (path: string, mayAnnounceSaveFailure: () => boolean) =>
      (await owner.flush([path], { mayAnnounceSaveFailure })).status === 'saved',
    collectionStatus: writeflex.collection.status,
    folioDirOf: async (dir: string) => dir,
    isFolio: (dir: string) => folderIsFolio(dir, writeflex),
    writeRoomPreference: writeflex.folioRoom.setState,
    openPlan: (dir: string, view: string) => {
      calls.push(`plan:${dir}:${view}`)
      commit({ folder: dir, surface: {} })
    },
    openBoard: (dir: string) => {
      calls.push(`board folder:${dir}`, `focus:${BOARD}`)
      commit({ activeTab: BOARD, piece: null, folder: dir, surface: {} })
    },
    openFolioCards: (dir: string) => {
      calls.push('clear selection', 'plan:true', `collection:${dir}`)
      commit({ folder: dir, surface: {} })
    },
    folderReads: { declaration: writeflex.readFolioDeclaration, parts: async () => [], rememberedPath: async () => null },
    openFolder: noop,
    reportFolderFailure: noop,
    writeFollowUps: {
      isListed: () => false, openCreated: noop, openRenamed: noop,
      keepRenameFocus: noop, followTurnBack: noop, reportCreateFailure: noop,
    },
    reportSaveRefusal: () => calls.push('status:Could not save the current Piece — the Board stayed closed.'),
  }
  function commit(patch: Partial<NavigationRoute> = {}) {
    route = { ...route, ...patch }
    actions.observe({ kind: 'route-committed', route, effects })
  }
  commit()
  return {
    calls, declaration, resolution, persist, save, commit,
    openBoard: () => actions.request({ kind: 'board' }),
    openPlan: () => actions.request({ kind: 'plan', view: 'outline' }),
    choose: (choice: 'tab' | 'collection' | 'room' | 'scratchpad') => actions.observe({ kind: 'writer-choice', choice }),
    activate: (path: string) => {
      actions.observe({ kind: 'writer-choice', choice: 'tab' })
      calls.push(`tab:${path}`)
      commit({ activeTab: path, piece: path })
    },
    bind: () => commit({ workspace: {}, hydrated: false }),
    hydrate: (path: string) => commit({ hydrated: true, activeTab: path, piece: path }),
    dispose: () => actions.observe({ kind: 'window-disposed' }),
    holdFolioPersistence: () => { holdPersistence = true },
    holdFolderResolution: () => { holdResolution = true },
    editA: () => { owner.activated(A, 'A', () => 'A'); owner.edited(A, 'A updated') },
    isASaved: () => owner.isSaved(A),
  }
}

for (const isFolio of [true, false]) {
  test(`a late ${isFolio ? 'Folio' : 'Collection'} Board result cannot replace B's Board`, async () => {
    const h = harness()
    h.openBoard()
    await h.declaration.started
    h.activate(B)
    h.openBoard()
    await afterReply()
    expect(h.calls).toContain('board folder:b')
    expect(h.calls.at(-1)).toBe(`focus:${BOARD}`)
    const beforeLateA = [...h.calls]
    h.declaration.resolve({ isFolio })
    await afterReply()
    expect(h.calls).toEqual(beforeLateA)
  })
}

test('returning to A is a new navigation lifetime for its earlier Board request', async () => {
  const h = harness()
  h.openBoard()
  await h.declaration.started
  h.activate(B)
  h.activate(A)
  const beforeLateA = [...h.calls]

  h.declaration.resolve({ isFolio: true })
  await afterReply()
  expect(h.calls).toEqual(beforeLateA)
})

test('a second Board command supersedes the first in the same navigation', async () => {
  const h = harness()
  const first = h.openBoard()
  await h.declaration.started
  const second = h.openBoard()
  expect(await first).toBe('superseded')
  h.declaration.resolve({ isFolio: true })
  expect(await second).toBe('opened')

  expect(h.calls.filter(call => call.startsWith('persist:'))).toHaveLength(1)
  expect(h.calls.filter(call => call === 'collection:a')).toHaveLength(1)
})

test('a retired Board command stops after resolving its folder', async () => {
  const h = harness()
  h.holdFolderResolution()
  h.openBoard()
  await h.resolution.started
  h.activate(B)
  h.resolution.resolve({ collection: false })
  await afterReply()
  h.declaration.resolve({ isFolio: false })
  await afterReply()
  expect(h.calls).toEqual(['resolve:a', `tab:${B}`])
})

test('a Folio preference write admitted before a later tab change cannot then navigate or focus', async () => {
  const h = harness()
  h.holdFolioPersistence()
  h.openBoard()
  await h.declaration.started
  h.declaration.resolve({ isFolio: true })
  await h.persist.started
  h.activate(B)
  const beforeReply = [...h.calls]

  h.persist.resolve()
  await afterReply()
  expect(h.calls).toEqual(beforeReply)
})

test('a live Board waits for the outgoing save before opening Folio status lanes', async () => {
  const h = harness()
  h.editA()
  h.openBoard()
  await h.save.started
  expect(h.calls).toEqual(['save:a'])
  h.save.resolve(saveFirst)
  await h.declaration.started
  h.declaration.resolve({ isFolio: true })
  await afterReply()

  expect(h.isASaved()).toBe(true)
  expect(h.calls).toEqual([
    'save:a', 'resolve:a', 'detect:a', 'persist:a:{"view":"cards","split":false,"cardsByStatus":true}',
    'clear selection', 'plan:true', 'collection:a',
  ])
})

test('a live delayed save refusal keeps the Board closed and tells the writer', async () => {
  const h = harness()
  h.editA()
  h.openBoard()
  await h.save.started
  h.save.resolve(refusal)
  await afterReply()

  expect(h.isASaved()).toBe(false)
  expect(h.calls).toContain('status:Could not save the current Piece — the Board stayed closed.')
  expect(h.calls.some(call => call.startsWith('resolve:') || call.startsWith('focus:'))).toBe(false)
})

for (const result of [saveFirst, refusal]) {
  test(`a retired Board command says nothing and stays closed after its delayed save ${'refused' in result ? 'fails' : 'succeeds'}`, async () => {
    const h = harness()
    h.editA()
    h.openBoard()
    await h.save.started
    h.activate(B)
    h.openBoard()
    await afterReply()
    expect(h.calls).toContain('board folder:b')
    const beforeReply = [...h.calls]

    h.save.resolve(result)
    await afterReply()
    h.declaration.resolve({ isFolio: true })
    await afterReply()
    expect(h.isASaved()).toBe(!('refused' in result))
    expect(h.calls).toEqual('refused' in result ? [...beforeReply, 'save refused'] : beforeReply)
  })
}

test('a launch Board command waits for root binding and opens from the restored tab once', async () => {
  const h = harness(false)
  const result = h.openBoard()
  h.bind()
  expect(h.calls).toEqual([])

  h.hydrate(A)
  h.commit()
  await h.declaration.started
  h.declaration.resolve({ isFolio: false })
  await afterReply()

  expect(await result).toBe('opened')
  expect(h.calls.filter(call => call.startsWith('detect:'))).toEqual(['detect:a'])
  expect(h.calls.filter(call => call === `focus:${BOARD}`)).toHaveLength(1)
  expect(h.calls).toContain('board folder:a')
})

test('navigation before tab hydration retires a waiting Board command', async () => {
  const h = harness(false)
  h.bind()
  h.openBoard()
  h.activate(B)
  const beforeHydration = [...h.calls]

  h.hydrate(B)
  await afterReply()
  expect(h.calls).toEqual(beforeHydration)
})

test('a waiting Board command cannot open in a different workspace', async () => {
  const h = harness(false)
  h.bind()
  h.openBoard()
  h.bind()

  h.hydrate(B)
  await afterReply()
  expect(h.calls).toEqual([])
})

for (const choice of ['collection', 'room', 'scratchpad'] as const) {
  test(`a ${choice} choice supersedes Board before the next route commit`, async () => {
    const h = harness()
    const result = h.openBoard()
    await h.declaration.started
    h.choose(choice)
    h.declaration.resolve({ isFolio: true })
    expect(await result).toBe('superseded')
    await afterReply()
    expect(h.calls).toEqual(['resolve:a', 'detect:a'])
  })
}

test('an unrelated committed surface supersedes a running Board request', async () => {
  const h = harness()
  const result = h.openBoard()
  await h.declaration.started
  h.commit({ surface: {} })
  h.declaration.resolve({ isFolio: false })
  expect(await result).toBe('superseded')
  await afterReply()
  expect(h.calls).toEqual(['resolve:a', 'detect:a'])
})

test('closing and reopening a vault cannot revive its waiting Board request', async () => {
  const h = harness(false)
  h.bind()
  const waiting = h.openBoard()
  h.commit({ workspace: null })
  expect(await h.openBoard()).toBe('unavailable')
  h.bind()
  h.hydrate(A)

  expect(await waiting).toBe('superseded')
  expect(h.calls).toEqual([])
})

test('window teardown retires both waiting and running Board requests', async () => {
  const boot = harness(false)
  const waiting = boot.openBoard()
  boot.dispose()
  boot.bind()
  boot.hydrate(A)
  expect(await waiting).toBe('superseded')
  expect(boot.calls).toEqual([])
  expect(await boot.openBoard()).toBe('unavailable')

  const ready = harness()
  const running = ready.openBoard()
  await ready.declaration.started
  ready.dispose()
  ready.declaration.resolve({ isFolio: true })
  expect(await running).toBe('superseded')
  await afterReply()
  expect(ready.calls).toEqual(['resolve:a', 'detect:a'])
})

test('the navigation owner opens the launch Plan from the hydrated tab exactly once', async () => {
  const h = harness(false)
  const result = h.openPlan()
  h.bind()
  expect(h.calls).toEqual([])

  h.hydrate(A)
  h.commit()
  await afterReply()

  expect(h.calls).toEqual([
    'persist:a:{"view":"outline","split":false,"selected":{"title":"","path":"a/draft.md"}}',
    'plan:a:outline',
  ])
  expect(await result).toBe('opened')
})
