import { describe, expect, test } from 'bun:test'
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { makePlainParagraph, makeTaskList } from '../../src/renderer/src/editor/block-marks'
import { composeCommands, deleteBlock, duplicateBlock, turnIntoCodeBlock } from '../../src/renderer/src/editor/block-actions'
import { makeHeadingAtSurroundingLevel } from '@app-patterns/outline'
import { registryCommand } from '../../src/renderer/src/commands/registry'
import { toggleBulletList } from '../../src/renderer/src/editor/block-marks'

// Actions here menu, ticket 02: each new text command is one transaction (one undo step) with a defined caret.
type Result = { doc: string; handled: boolean; anchor: number; head: number; undone: string; steps: number }

function run(command: StateCommand, doc: string, anchor: number, head?: number): Result {
  let state = EditorState.create({ doc, selection: EditorSelection.single(anchor, head ?? anchor), extensions: [history()] })
  let steps = 0
  const handled = command({ state, dispatch: (tr) => { steps += 1; state = tr.state } })
  const after = state
  let back = state
  undo({ state: back, dispatch: (tr) => { back = tr.state } })
  return { doc: after.doc.toString(), handled, anchor: after.selection.main.anchor, head: after.selection.main.head, undone: back.doc.toString(), steps }
}
/** Run with the caret where `|` stands in the text (and a selection to a second `|`, if there is one). */
function at(command: StateCommand, marked: string): Result {
  const first = marked.indexOf('|')
  const second = marked.indexOf('|', first + 1)
  const doc = marked.replace(/\|/g, '')
  return run(command, doc, first, second === -1 ? first : second - 1)
}
const undoes = (result: Result, original: string): void => { expect(result.undone).toBe(original) }

describe('block.duplicate', () => {
  test('the metadata is not a block to duplicate', () => {
    expect(at(duplicateBlock, '---\ntitle: x|\n---\n\nBody').doc).not.toBe('---\ntitle: x\n---\n\n---\ntitle: x\n---\n\nBody')
  })
})

describe('block.delete at prose', () => {
  test('a paragraph between two others goes with the blank line after it', () => {
    const result = at(deleteBlock, 'One\n\nTw|o\n\nThree')
    expect(result.doc).toBe('One\n\nThree')
    expect(result.anchor).toBe('One\n\n'.length)
    expect(result.steps).toBe(1)
    undoes(result, 'One\n\nTwo\n\nThree')
  })
  test('a list item goes with its children and leaves the neighbours a list', () => {
    expect(at(deleteBlock, '- a\n- b|\n  - b1\n- c').doc).toBe('- a\n- c')
    expect(at(deleteBlock, '- a|\n  - a1\n- b').doc).toBe('- b')
  })
  test('the last item of a list before a paragraph keeps the blank line between them', () => {
    expect(at(deleteBlock, '- a\n- b|\n\nPara').doc).toBe('- a\n\nPara')
  })
  test('the last block, the only block, and a quotation', () => {
    expect(at(deleteBlock, 'One\n\nTw|o').doc).toBe('One')
    expect(at(deleteBlock, 'Only| one').doc).toBe('')
    expect(at(deleteBlock, 'One\n\n> quo|te\n> more\n\nTwo').doc).toBe('One\n\nTwo')
  })
  test('an empty document has nothing to delete', () => {
    expect(at(deleteBlock, '|').handled).toBe(false)
  })
})

describe('a quotation’s Turn into (composed)', () => {
  const into = (target: StateCommand, marked: string): Result => at(composeCommands(makePlainParagraph, target, { wholeBlock: true }), marked)
  test('Heading: the quote marker goes and the heading comes, as one undo step', () => {
    const result = at(composeCommands(makePlainParagraph, makeHeadingAtSurroundingLevel), 'Intro\n\n> A quo|ted line\n> second\n\nAfter')
    expect(result.doc).toMatch(/^Intro\n\n#+ A quoted line\n> second\n\nAfter$/)
    expect(result.steps).toBe(1)
    undoes(result, 'Intro\n\n> A quoted line\n> second\n\nAfter')
  })
  test('Bullet list, Task list and Code block', () => {
    expect(into(toggleBulletList, '> a qu|ote').doc).toBe('- a quote')
    expect(into(makeTaskList, '> a qu|ote').doc).toBe('- [ ] a quote')
    expect(into(turnIntoCodeBlock, '> a qu|ote\n> two').doc).toBe('```\na quote\ntwo\n```')
  })
  test('a command that declines declines the pair', () => {
    expect(composeCommands(makePlainParagraph, () => false)({ state: EditorState.create({ doc: '> x' }), dispatch: () => { throw new Error('dispatched') } })).toBe(false)
  })
})

describe('registry', () => {
  test('the six commands are registered, palette-listed, with a task group; ⇧⌘D is block.duplicate and duplicateLine is keyless', () => {
    for (const id of ['block.duplicate', 'edit.inlineCode', 'edit.clearFormatting', 'turn.taskList', 'turn.codeBlock', 'turn.table']) {
      const command = registryCommand(id)
      expect(command.surfaces, id).toContain('palette')
      expect(command.task, id).toBe('Write')
      expect(command.run, id).toBeDefined()
    }
    expect(registryCommand('block.duplicate').keys).toBe('Shift-Mod-d')
    expect(registryCommand('edit.duplicateLine').keys).toBeUndefined()
  })
})
