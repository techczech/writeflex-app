import { expect, test } from 'bun:test'
import { SettingsStore } from '../../src/main/settings'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createColourPick } from '../../src/renderer/src/editor/read-aloud-colour-pick'

test('against the real settings store: dozens of ticks leave exactly one changelog row, old = pre-pick colour', async () => {
  const store = new SettingsStore(join(await mkdtemp(join(tmpdir(), 'wf-ra-pick-')), 'settings.json'))
  store.set('readAloud.colour', 'blue', 'Read-aloud highlight', { log: false })
  const pick = createColourPick({
    read: () => String(store.get('readAloud.colour')),
    apply: (value, log) => store.set('readAloud.colour', value, 'Read-aloud highlight', { log }),
    setTimer: () => 1,
    clearTimer: () => {},
  })
  for (let tick = 0; tick < 40; tick++) pick.tick(`#${(tick * 6).toString(16).padStart(2, '0')}3050`)
  expect(store.changelog()).toEqual([])
  pick.commit()
  const log = store.changelog()
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ key: 'readAloud.colour', old: 'blue', new: '#ea3050' })
})

test('read-aloud colour previews produce one settings-history entry per committed choice', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'wf-ra-pick-')), 'settings.json')
  const store = new SettingsStore(path)
  const key = 'readAloud.colour'
  store.set(key, 'blue', 'Read-aloud highlight', { log: false })
  let pending: (() => void) | undefined
  const timer = { fire: () => pending?.() }
  const pick = createColourPick({
    read: () => String(store.get(key)),
    apply: (value, log) => store.set(key, value, 'Read-aloud highlight', { log }),
    setTimer: (callback) => { pending = callback; return 1 },
    clearTimer: () => { pending = undefined },
  })

  pick.commit()
  for (const sample of [
    { ticks: ['#abcdef', 'blue'], finish: () => pick.commit(), colour: 'blue', entries: [] },
    { ticks: ['#101010', '#202020', '#303030'], finish: () => pick.commit(), colour: '#303030', entries: [['blue', '#303030']] },
    { ticks: ['#111111', '#222222'], finish: timer.fire, colour: '#222222', entries: [['#303030', '#222222'], ['blue', '#303030']] },
  ]) {
    const before = store.changelog().length
    for (const colour of sample.ticks) {
      pick.tick(colour)
      expect(store.get(key)).toBe(colour)
      expect(store.changelog()).toHaveLength(before)
    }
    expect(typeof pending).toBe('function')
    sample.finish()
    expect(pending).toBeUndefined()
    const reopened = new SettingsStore(path)
    expect(reopened.get(key)).toBe(sample.colour)
    expect(reopened.changelog().map((row) => [row.old, row.new])).toEqual(sample.entries)
  }
})
