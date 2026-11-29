import { expect, test } from 'bun:test'
import { createPlayer } from '../../src/renderer/src/editor/read-aloud-player'
import { fakeSpeechEngine } from '../../src/renderer/src/editor/speech-engine'

const OPTS = { announce: 'silent' as const, changes: [] }
const SOURCE = 'First sentence here. Second sentence here.\n\nSecond paragraph opens.'

test('rate nudges by exactly 0.1 and clamps at both ends', () => {
  const base = fakeSpeechEngine()
  const appliedRates: number[] = []
  const player = createPlayer({
    ...base,
    setRate(rate: number) {
      appliedRates.push(rate)
    },
  }, () => {})
  player.nudgeRate(0.1)
  player.nudgeRate(0.1)
  expect(player.state().rate).toBeCloseTo(1.2, 5)
  expect(appliedRates.slice(0, 2)).toEqual([1.1, 1.2])
  for (let i = 0; i < 50; i++) player.nudgeRate(0.1)
  expect(player.state().rate).toBe(2.5)
  for (let i = 0; i < 50; i++) player.nudgeRate(-0.1)
  expect(player.state().rate).toBe(0.5)
})

test('an exact rate change keeps the reading position and does not restart speech', () => {
  const base = fakeSpeechEngine()
  const appliedRates: number[] = []
  const player = createPlayer({
    ...base,
    setRate(rate: number) {
      appliedRates.push(rate)
    },
  }, () => {})
  player.start(SOURCE, 0, OPTS)
  base.emitBoundary(SOURCE.indexOf('Second sentence'))
  const positionBefore = player.state().sourceOffset
  const utterancesBefore = base.spoken.length
  const exactRatePlayer = player as typeof player & { setRate?: (rate: number) => void }

  expect(typeof exactRatePlayer.setRate).toBe('function')
  if (!exactRatePlayer.setRate) return
  exactRatePlayer.setRate(1.6)

  expect(player.state().rate).toBe(1.6)
  expect(player.state().sourceOffset).toBe(positionBefore)
  expect(base.spoken.length).toBe(utterancesBefore)
  expect(appliedRates).toEqual([1.6])
})

test('resume restarts from the caret sentence, not from where the voice stopped', () => {
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})
  player.start(SOURCE, 0, OPTS)
  engine.emitBoundary(0)
  player.pause()
  const caret = SOURCE.indexOf('Second sentence')
  const resumedAt = engine.spoken.length
  player.resume(SOURCE, caret, OPTS)
  expect(engine.spoken[resumedAt].startsWith('Second sentence here.')).toBe(true)
})

test('a level-one heading queues the following body paragraph before the heading ends', () => {
  const source = '# Heading one\n\nBody prose follows.'
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})

  player.start(source, source.indexOf('Heading'), { announce: 'announce', changes: [] })

  expect(engine.spoken).toEqual([
    'Heading, level one: Heading one.',
    'Body prose follows.',
  ])
  engine.emitEnd()
  engine.emitBoundary(0)
  expect(player.state().sourceOffset).toBe(source.indexOf('Body prose'))
})

test('a genuine synthesis failure stops playback instead of leaving speaking true', () => {
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})
  player.start(SOURCE, 0, OPTS)
  if ('emitError' in engine && typeof engine.emitError === 'function') {
    engine.emitError('synthesis-failed')
  }
  expect(player.state().speaking).toBe(false)
})

test('the interrupted error from a deliberate restart is not published as a playback failure', () => {
  const engine = fakeSpeechEngine()
  const states: any[] = []
  const player = createPlayer(engine, (state) => states.push(state))
  player.start(SOURCE, 0, OPTS)
  const restartStatesFrom = states.length

  player.resume(SOURCE, SOURCE.indexOf('Second sentence'), OPTS)

  expect(states.slice(restartStatesFrom).every((state) => state.speaking)).toBe(true)
  expect(player.state().speaking).toBe(true)
})

test('Read aloud speaks prose and strips the Markdown used to present it', () => {
  const cases = [
    { name: 'heading and announcement', source: '## The Grammar of Attention\n\nPlain prose here.', announce: 'announce', spoken: 'Heading, level two: The Grammar of Attention. Plain prose here.' },
    { name: 'heading in silent mode', source: '## The Grammar of Attention\n\nPlain prose here.', spoken: 'The Grammar of Attention. Plain prose here.' },
    { name: 'emphasis and wikilink', source: 'This is *emphatically* true, as [[metaphor-partiality|the partiality note]] argues.', spoken: 'This is emphatically true, as the partiality note argues.' },
    { name: 'Markdown link', source: 'See [the note](https://example.com/x?y=1) for more.', spoken: 'See the note for more.' },
    { name: 'list and task items', source: '- first item\n1. second item\n- [x] finished item', spoken: 'first item. second item. finished item.' },
    { name: 'unpunctuated list item', source: '- buy milk', spoken: 'buy milk.' },
    { name: 'unpunctuated prose', source: 'buy milk', spoken: 'buy milk' },
    { name: 'quotation', source: '> quoted line here.', spoken: 'quoted line here.' },
  ] as const
  for (const sample of cases) {
    const engine = fakeSpeechEngine()
    const player = createPlayer(engine, () => {})
    player.start(sample.source, 0, { ...OPTS, announce: 'announce' in sample ? sample.announce : 'silent' })
    for (let step = 0; step <= sample.source.split('\n').length && player.state().speaking; step++) engine.emitEnd()
    expect(player.state().speaking, sample.name).toBe(false)
    expect(engine.spoken.join(' '), sample.name).toBe(sample.spoken)
  }
})

test.each([
  { name: 'equals Setext heading', source: 'Title\n=====', opts: OPTS, spoken: 'Title.' },
  { name: 'dash Setext heading', source: 'Title\n-----', opts: OPTS, spoken: 'Title.' },
  {
    name: 'announced dash Setext heading',
    source: 'Title\n-----',
    opts: { ...OPTS, announce: 'announce' as const },
    spoken: 'Heading, level two: Title.',
  },
])('Read aloud omits the underline of a $name', ({ source, opts, spoken }) => {
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})

  player.start(source, 0, opts)

  expect(engine.spoken).toEqual([spoken])
  engine.emitBoundary(spoken.indexOf('Title'), 'word')
  expect(player.state().word).toEqual({ from: 0, to: 5 })
  engine.emitEnd()
  expect(player.state().speaking).toBe(false)
})

test('Read aloud advances past a Setext underline and goes back to its title', () => {
  const source = 'Intro.\n\nTitle\n=====\nBody prose.'
  const titleFrom = source.indexOf('Title')
  const bodyFrom = source.indexOf('Body prose')
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})

  player.start(source, titleFrom, OPTS)
  expect(engine.spoken).toEqual(['Title.', 'Body prose.'])

  engine.emitEnd()
  expect(player.state().sourceOffset).toBe(bodyFrom)
  player.skipParagraph(-1)
  expect(player.state().sourceOffset).toBe(titleFrom)
  expect(engine.spoken.slice(-2)).toEqual(['Title.', 'Body prose.'])
})

test('Read aloud keeps a standalone thematic break silent between an ATX heading and prose', () => {
  const source = '## Title\n---\n\nBody prose.'
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})

  player.start(source, 0, { ...OPTS, announce: 'announce' })
  for (let step = 0; step < 3 && player.state().speaking; step++) engine.emitEnd()

  expect(engine.spoken.filter(Boolean)).toEqual(['Heading, level two: Title.', 'Body prose.'])
  expect(player.state().speaking).toBe(false)
})

test('Read aloud moves the word mark with voice boundaries across sentences and paragraphs', () => {
  const source = 'The **schema** is clear. Second sentence ends, here.\n\nNext paragraph.'
  const engine = fakeSpeechEngine()
  const player = createPlayer(engine, () => {})
  player.start(source, 0, OPTS)
  const first = engine.spoken[0]
  expect(first).toBe('The schema is clear. Second sentence ends, here.')
  expect(engine.spoken[1]).toBe('Next paragraph.')
  expect(player.state().word).toBeNull()

  for (const [point, kind, word] of [
    ['schema', 'word', 'schema'],
    ['Second', 'sentence', null],
    ['ends', 'word', 'ends'],
  ] as const) {
    engine.emitBoundary(first.indexOf(point), kind)
    expect(player.state().sourceOffset, point).toBe(source.indexOf(point))
    expect(player.state().word, point).toEqual(word === null ? null : {
      from: source.indexOf(word), to: source.indexOf(word) + word.length,
    })
  }

  const lastWord = player.state().word
  player.pause()
  expect(player.state().word).toEqual(lastWord)
  player.continuePaused()
  expect(player.state().word).toEqual(lastWord)
  engine.emitEnd()
  expect(player.state()).toMatchObject({ sourceOffset: source.indexOf('Next'), word: null, speaking: true })
  engine.emitBoundary(0, 'word')
  expect(player.state().word).toEqual({ from: source.indexOf('Next'), to: source.indexOf('Next') + 4 })
  player.stop()
  expect(player.state()).toMatchObject({ speaking: false, word: null })
})
