import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { markdownDialect } from '../../src/shared/markdown/dialect'
import { livePreview } from '../../src/renderer/src/editor/live-preview'
import { PLACES } from '../../src/renderer/src/commands/command-places'
import { actionLayoutAt, hereCount, type ActionRow } from '../../src/renderer/src/commands/actions-here'
import { COMPOSED_PREFIX, LAYOUTS } from '../../src/renderer/src/commands/actions-layout'
import { placeAt, actionsAt, type Place } from '../../src/renderer/src/commands/place'
import { registryCommand } from '../../src/renderer/src/commands/registry'

// Actions here tickets 01 and 02: the per-place row list equals the final spec with Ask the agent (ticket 03).
const DOC = `---
title: The long way
---

# The long way

## The wall builders

Every wall up here was built by hand, with [[Dry stone]] beside it.

![The ridge](ridge.png)

- first item
- [ ] buy string

> A quoted line.

| Stone | Count |
|-------|-------|
| cope  | 12    |

\`\`\`js
const stones = 12
\`\`\`
`

const stateAt = (needle: string, offset = 1, to?: number): EditorState => {
  const anchor = DOC.indexOf(needle) + offset
  const state = EditorState.create({ doc: DOC, selection: to === undefined ? { anchor } : { anchor, head: anchor + to }, extensions: [markdown({ extensions: markdownDialect() }), livePreview({ assetBaseUrl: () => '' })] })
  ensureSyntaxTree(state, DOC.length, 5_000)
  const parsed = state.update({}).state
  if (syntaxTree(parsed).length < DOC.length) throw new Error('fixture not fully parsed')
  return parsed
}

const INSERT = 'sheet.Editing.12'

/** Representative editor states for the controls that offer commands in each place. */
const CASES: Array<[Place, EditorState | null]> = [
  ['paragraph', stateAt('Every wall', 3)],
  ['selection', stateAt('Every wall', 3, 8)],
  ['heading', stateAt('The wall builders', 3)],
  ['heading-top', stateAt('The long way', 3, 0).update({ selection: { anchor: DOC.indexOf('# The long way') + 4 } }).state],
  ['list-item', stateAt('first item', 3)],
  ['task-item', stateAt('buy string', 3)],
  ['quotation', stateAt('A quoted line', 3)],
  ['table', stateAt('cope', 2)],
  ['code-block', stateAt('const stones', 3)],
  ['link', stateAt('Dry stone', 3)],
  ['image', stateAt('The ridge', 3)],
  ['metadata', stateAt('title: The long way', 3)],
  ['empty-document', EditorState.create({ doc: '' })],
  ['file', null],
  ['folder', null],
  ['focused-folder', null],
  ['outline-row', stateAt('The wall builders', 3)],
]

describe('the per-place row list is the drawn list, minus the rows whose command is new', () => {
  test('the cases cover all 17 places and the fixture lands on the place it names', () => {
    expect(CASES.map(([place]) => place).sort()).toEqual([...PLACES].sort())
    for (const [place, state] of CASES) if (state && !['file', 'folder', 'focused-folder', 'outline-row'].includes(place)) expect(placeAt(state), place).toBe(place)
  })

  test('a row never stands for a command the place does not offer: the layout needs actionsAt to offer every id it lists', () => {
    for (const [place, state] of CASES) {
      const offered = new Set(actionsAt(place, state).map((command) => command.id))
      const layout = actionLayoutAt(place, state, {})
      const shown = [...layout.groups.flatMap((group) => group.rows), ...layout.strip]
      const commands = (row: ActionRow): string[] => row.id.startsWith(COMPOSED_PREFIX) ? ['outline.makeParagraph'] : // a quotation's composed target runs makeParagraph first; the paragraph target is declared at paragraph
       row.split ? [row.split.first.id, row.split.second.id] : row.children ? row.children.flatMap((group) => group.rows.filter((kid) => !kid.inert).flatMap(commands)) : row.id === INSERT ? [] : [row.id]
      for (const row of shown) for (const id of commands(row)) expect(offered.has(id), `${place}: ${id}`).toBe(true)
    }
  })

  test('every command a layout row names exists in the registry', () => {
    for (const place of PLACES) {
      for (const item of LAYOUTS[place]) {
        const ids = item.kind === 'row' ? [item.id] : item.kind === 'split' ? [item.first, item.second] : item.kind === 'strip' ? item.cells.map((cell) => cell.id) : item.kind === 'opener' ? item.children.flatMap((kid) => kid.kind === 'row' || kid.kind === 'composed' ? [kid.id] : []) : []
        for (const id of ids) expect(() => registryCommand(id), id).not.toThrow()
      }
    }
  })
})

describe('the label map', () => {
  const labels = (place: Place, state: EditorState | null): Record<string, string> => Object.fromEntries(actionLayoutAt(place, state, {}).groups.flatMap((group) => group.rows).map((row) => [row.id, row.label]))

  test('shortened labels replace the registry’s, per place', () => {
    expect(labels('paragraph', stateAt('Every wall', 3))).toMatchObject({ 'edit.toggleComment': 'Comment', 'readAloud.start': 'Read aloud from here', 'move.block': 'Move block' })
    expect(labels('selection', stateAt('Every wall', 3, 8))).toMatchObject({ 'readAloud.start': 'Read aloud' })
    expect(labels('table', stateAt('cope', 2))).toMatchObject({ 'block.edit': 'Edit table', 'block.delete': 'Delete table' })
    expect(labels('image', stateAt('The ridge', 3))).toMatchObject({ 'block.edit': 'Edit image' })
    expect(labels('code-block', stateAt('const stones', 3))).toMatchObject({ 'block.edit': 'Edit', 'block.delete': 'Delete block' })
    expect(labels('metadata', stateAt('title: The long way', 3))).toMatchObject({ 'metadata.edit': 'Edit metadata', 'block.delete': 'Delete metadata' })
    expect(labels('heading', stateAt('The wall builders', 3))).toMatchObject({ 'fold.current': 'Fold section', 'outline.newHeadingBefore': 'New heading before this', 'outline.deleteCurrentSection': 'Delete section', 'move.section': 'Move section' })
    expect(labels('focused-folder', null)).toMatchObject({ 'folder.clearFocus': 'Clear focus' })
  })
})

describe('split rows', () => {
  const move = (): ActionRow => actionLayoutAt('paragraph', stateAt('Every wall', 3), {}).groups.flatMap((group) => group.rows).find((row) => row.id === 'move.block')!

  test('one row, two commands, each with its own key cap', () => {
    expect(move().split).toEqual({ first: { id: 'outline.moveBlockUp', label: 'Move this block up', chords: ['⌥⌘↑'] }, second: { id: 'outline.moveBlockDown', label: 'Move this block down', chords: ['⌥⌘↓'] } })
  })

  test('a rebinding shows on the cap', () => {
    const row = actionLayoutAt('paragraph', stateAt('Every wall', 3), { 'outline.moveBlockDown': '⌃⌘J' }).groups.flatMap((group) => group.rows).find((item) => item.id === 'move.block')!
    expect(row.split!.second.chords).toEqual(['⌃⌘J'])
  })

  test('the four patterns exist: Move block, Move section, Indent / outdent, Raise / lower', () => {
    const all = new Set(CASES.flatMap(([place, state]) => actionLayoutAt(place, state, {}).groups.flatMap((group) => group.rows).filter((row) => row.split).map((row) => row.id)))
    expect([...all].sort()).toEqual(['indent.item', 'level.row', 'move.block', 'move.section'])
  })
})

describe('submenus', () => {
  test('openers are not rows of the place and have no command of their own', () => {
    for (const [place, state] of CASES) {
      const rows = actionLayoutAt(place, state, {}).groups.flatMap((group) => group.rows)
      for (const row of rows.filter((item) => item.opens === 'menu')) expect(row.children!.length).toBeGreaterThan(0)
    }
    expect(hereCount('paragraph', stateAt('Every wall', 3))).toBe(9)
  })
})
