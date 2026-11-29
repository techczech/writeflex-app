import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GuideProgressStore } from '../../src/main/guide-progress-store'
import { SettingsStore } from '../../src/main/settings'
import { GUIDE_PROGRESS_KEY, parseGuideProgress } from '../../src/shared/guide-progress'
import { guideNeedsRoom, resolveRightPaneTab, rightPaneTabsFor } from '../../src/renderer/src/app/pane-layout'

// Main's one writer of the Guide's progress (ticket 07): one settings key, any window's event, saved
// only when something changed, never in the settings changelog, and still there when the example goes.

function fresh(): { dir: string; file: string; settings: SettingsStore; store: GuideProgressStore; changes: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'wf-guide-store-'))
  const file = join(dir, 'settings.json')
  const settings = new SettingsStore(file)
  const store = new GuideProgressStore(settings)
  const changes: string[] = []
  store.onChange = (key) => changes.push(key)
  return { dir, file, settings, store, changes }
}

test('events are saved under one key, announced once each, and a repeat changes and announces nothing', async () => {
  const { dir, file, store, changes } = fresh()
  try {
    await store.commandRan('fold.current')
    await store.commandRan('fold.current')
    await store.chapterOpened('Shape the document')
    await store.chapterOpened('Not a chapter')
    await store.commandRan('')
    await store.stepDone('folder', 'walking-book')
    await store.stepDone('example')
    expect(changes).toEqual([GUIDE_PROGRESS_KEY, GUIDE_PROGRESS_KEY, GUIDE_PROGRESS_KEY, GUIDE_PROGRESS_KEY])
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(saved.values)).toEqual(['agent.mode', GUIDE_PROGRESS_KEY])
    expect(parseGuideProgress(saved.values[GUIDE_PROGRESS_KEY])).toEqual({ ran: ['fold.current'], opened: ['Shape the document'], finished: {}, steps: { folder: 'walking-book', example: true }, read: [] })
    // A tick is not "a change made in Settings".
    expect(saved.changelog).toEqual([])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the record is read again by a new store on the same file (a restart), and the example key plays no part', async () => {
  const { dir, file, settings, store } = fresh()
  try {
    await store.commandRan('fold.all')
    settings.setExampleState('removed')
    const again = new GuideProgressStore(new SettingsStore(file))
    expect(again.read().ran).toEqual(['fold.all'])
    await store.chapterFinished('Listen')
    expect(new GuideProgressStore(new SettingsStore(file)).read().finished.Listen).toBeGreaterThan(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the Guide tab is absent by default and last once opened; a chosen tab is respected, and a chosen Guide falls back to Versions (R6)', () => {
  expect(rightPaneTabsFor(false)).not.toContain('guide')
  expect(rightPaneTabsFor(true).at(-1)).toBe('guide')
  expect(rightPaneTabsFor(true)[0]).toBe('versions')
  expect(resolveRightPaneTab(null, true)).toBe('versions')
  expect(resolveRightPaneTab(null, false)).toBe('versions')
  expect(resolveRightPaneTab('guide', true)).toBe('guide')
  expect(resolveRightPaneTab('research', true)).toBe('research')
  expect(resolveRightPaneTab('scratchpad', false, true)).toBe('scratchpad')
  expect(resolveRightPaneTab('scratchpad', false, false)).toBe('versions')
  expect(resolveRightPaneTab('guide', false)).toBe('versions')
})

test('the narrow-window rule: the editor keeps 560px, so a 900px window with a 340px pane closes the Files pane', () => {
  expect(guideNeedsRoom({ viewportWidth: 900, leftWidth: 268, rightWidth: 340 })).toBe(true)
  expect(900 - 340).toBe(560)
  expect(guideNeedsRoom({ viewportWidth: 1320, leftWidth: 268, rightWidth: 340 })).toBe(false)
  expect(guideNeedsRoom({ viewportWidth: 1168, leftWidth: 268, rightWidth: 340 })).toBe(false)
  expect(guideNeedsRoom({ viewportWidth: 1167, leftWidth: 268, rightWidth: 340 })).toBe(true)
})

test('a topic read is saved under the same key, announced once, and is still there with no example folder (ticket 08)', async () => {
  const { dir, file, store, changes } = fresh()
  try {
    await store.topicRead('how.3')
    await store.topicRead('how.3')
    await store.topicRead('not-a-topic')
    expect(changes).toEqual([GUIDE_PROGRESS_KEY])
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(saved.values)).toEqual(['agent.mode', GUIDE_PROGRESS_KEY])
    expect(saved.changelog).toEqual([])
    // A new process, reading the same file: the record holds the topic; the example folder is not consulted.
    expect(new GuideProgressStore(new SettingsStore(file)).read().read).toEqual(['how.3'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Guide commands, chapter dates, first steps and topics keep their first success after reopen', async () => {
  const { dir, file, store, changes } = fresh()
  try {
    await store.commandRan('fold.current')
    await store.chapterOpened('Listen')
    await store.chapterFinished('Listen')
    await store.stepDone('folder')
    expect(store.read().steps).toEqual({})
    await store.stepDone('folder', 'walking-book')
    await store.stepDone('file', 'Chapter 1.md')
    await store.stepDone('example')
    await store.topicRead('feature.2')
    const initial = new GuideProgressStore(new SettingsStore(file)).read()
    expect(initial).toEqual({
      ran: ['fold.current'], opened: ['Listen'], finished: { Listen: expect.any(Number) },
      steps: { folder: 'walking-book', file: 'Chapter 1.md', example: true }, read: ['feature.2'],
    })

    const announcements = changes.length
    await store.commandRan('fold.current')
    await store.chapterOpened('Listen')
    await store.chapterFinished('Listen')
    await store.stepDone('folder', 'other')
    await store.stepDone('file')
    await store.topicRead('feature.2')
    await store.topicRead('how.99')
    await store.topicRead(3)
    expect(changes).toHaveLength(announcements)
    expect(new GuideProgressStore(new SettingsStore(file)).read()).toEqual(initial)

    await store.commandRan('fold.all')
    await store.topicRead('how.3')
    expect(new GuideProgressStore(new SettingsStore(file)).read()).toEqual({
      ...initial, ran: ['fold.current', 'fold.all'], read: ['feature.2', 'how.3'],
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
