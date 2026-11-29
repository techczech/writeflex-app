import { expect, test } from 'bun:test'
import { explicitSessionInstrument } from '../../src/shared/explicit-session'

test('explicit instrument states count up, count down, and complete in one fill model', () => {
  const startedAt = 1_000_000
  expect(explicitSessionInstrument({
    status: 'running', id: 's1', startedAt, lastActivityAt: startedAt, durationMs: null,
    targetWords: null, tick: false, netWords: 612,
  }, startedAt + 23 * 60_000 + 41_000)).toMatchObject({ label: '23:41 · +612 words', fillPercent: null, reached: false })
  expect(explicitSessionInstrument({
    status: 'running', id: 's2', startedAt, lastActivityAt: startedAt, durationMs: 30 * 60_000,
    targetWords: null, tick: true, netWords: 438,
  }, startedAt + 17 * 60_000 + 41_000)).toMatchObject({ label: '12:19 left · +438 words', fillPercent: 59, reached: false })
  expect(explicitSessionInstrument({
    status: 'running', id: 's3', startedAt, lastActivityAt: startedAt, durationMs: null,
    targetWords: 500, tick: false, netWords: 500,
  }, startedAt + 1_000)).toMatchObject({ fillPercent: 100, reached: true })
  expect(explicitSessionInstrument({
    status: 'completed', id: 's4', startedAt, lastActivityAt: startedAt, durationMs: 60_000,
    targetWords: null, tick: true, netWords: 10, endedAt: startedAt + 500, endReason: 'duration',
  }, startedAt + 70_000)).toMatchObject({ label: '00:00 left · +10 words', fillPercent: 100, reached: true })
})
