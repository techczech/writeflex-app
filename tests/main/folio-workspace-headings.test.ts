import { expect, test } from 'bun:test'
import { outlineHeadingRows } from '../../src/shared/folio-workspace-headings'
import { DEFAULT_ROOM_STATE, mergeRoomState, readRoomState } from '../../src/shared/folio-room'
import type { FolioOutlineFile } from '../../src/shared/folio-outline'

const file: FolioOutlineFile = { path: 'paper/a.md', title: 'Chapter', heading: 'own', headings: [
  { level: 1, text: 'Chapter', line: 4 }, { level: 2, text: 'Methods', line: 8 },
  { level: 4, text: 'Participants', line: 12 }, { level: 2, text: 'Results', line: 20 },
  { level: 3, text: 'Scores', line: 25 },
] }
test('headings nest under the nearest shallower heading, including skipped levels; the part title is not repeated', () => {
  expect(outlineHeadingRows(file).map(row => [row.text, row.depth])).toEqual([
    ['Methods', 0], ['Participants', 1], ['Results', 0], ['Scores', 1],
  ])
  expect(outlineHeadingRows({ ...file, heading: 'none' })[0].text).toBe('Chapter')
})
test('expanded paths survive the app-state round trip and a tab change; invalid patches leave them intact', () => {
  const state = mergeRoomState(DEFAULT_ROOM_STATE, { outlineExpanded: ['paper/a.md', 'paper/a.md', 'paper/b.md'] })
  expect(readRoomState(JSON.parse(JSON.stringify(state))).outlineExpanded).toEqual(['paper/a.md', 'paper/b.md'])
  expect(mergeRoomState(state, { view: 'text' }).outlineExpanded).toEqual(['paper/a.md', 'paper/b.md'])
  expect(mergeRoomState(state, { outlineExpanded: [9] }).outlineExpanded).toEqual(state.outlineExpanded)
  expect(readRoomState({ outlineExpanded: [9] }).outlineExpanded).toBeUndefined()
  expect(mergeRoomState(state, { outlineExpanded: [] }).outlineExpanded).toEqual([])
})

test('heading and disclosure keys are documented locally and never claimed by the app chord table', async () => {
  const { commandRegistry } = await import('../../src/renderer/src/commands/registry')
  for (const id of ['folio.room.toggleHeadings', 'folio.room.openHeading']) {
    expect(commandRegistry.find(command => command.id === id)).toMatchObject({ surfaces: ['sheet'], claimsChord: false })
  }
})
