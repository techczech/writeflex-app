import { expect, test } from 'bun:test'
import { commandRegistry } from '../../src/renderer/src/commands/registry'
import { commandAnnotations } from '../../src/renderer/src/commands/registry-annotations'
import { fuzzyScore } from '../../src/renderer/src/fuzzy'
import { lastCheckedLine } from '../../src/shared/model-refresh'

// Fix 04 : "when the provider updates its models, the list is out of date".
// Bridle does the refresh (forced `refreshModels`, empty discovery = failure); WriteFlex reports it.

const AT = new Date(2026, 9, 6, 14, 5, 0).getTime()

test('Refresh models is a keyless, palette-only Agent command the palette finds by its words', () => {
  const command = commandRegistry.find((entry) => entry.id === 'agent.refreshModels')
  expect(command).toMatchObject({ id: 'agent.refreshModels', label: 'Refresh models', group: 'Agent', surfaces: ['palette'] })
  expect(command?.keys).toBeUndefined()
  expect(commandAnnotations['agent.refreshModels']).toEqual({ class: 'settings' })
  for (const word of ['refresh models', 'new models', 'update', 'provider']) {
    const searchable = [command?.label, command?.task, ...(command?.keywords ?? [])].join(' ')
    expect(fuzzyScore(word, searchable), `not found by "${word}"`).not.toBeNull()
  }
})

test('the last-checked line reads the time of the check and says when it failed', () => {
  expect(lastCheckedLine(null, AT)).toBe('Model list not checked yet')
  expect(lastCheckedLine({ at: AT, discovery: 'succeeded' }, AT + 30_000)).toBe('Last checked just now')
  expect(lastCheckedLine({ at: AT, discovery: 'succeeded' }, AT + 5 * 60_000)).toBe('Last checked 5 min ago')
  expect(lastCheckedLine({ at: AT, discovery: 'succeeded' }, AT + 2 * 60 * 60_000)).toBe('Last checked today at 14:05')
  expect(lastCheckedLine({ at: AT, discovery: 'succeeded' }, AT + 2 * 24 * 60 * 60_000)).toBe('Last checked on 6 Oct at 14:05')
  expect(lastCheckedLine({ at: AT, discovery: 'failed', reason: 'empty-catalogue' }, AT + 2 * 60_000))
    .toBe('Last check failed 2 min ago (provider listed no models)')
  expect(lastCheckedLine({ at: AT, discovery: 'failed' }, AT)).toBe('Last check failed just now (provider error)')
  expect(lastCheckedLine({ at: AT, discovery: 'skipped', reason: 'not-signed-in' }, AT)).toBe('Last checked just now (not signed in)')
})
