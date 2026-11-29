import { describe, expect, test } from 'bun:test'
import { EditorState, type StateCommand } from '@codemirror/state'
import { history } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { markdownDialect } from '../../src/shared/markdown/dialect'
import { linesOf, listRunAt, relist } from '../../src/renderer/src/editor/list-lines'
import {
  continueLetteredList,
  indentLetteredListItem,
  outdentLetteredListItem,
} from '../../src/renderer/src/editor/list-types'
import { writerReviewing } from '../../src/renderer/src/editor/writer-review'
import { listLineIndent } from '../../src/renderer/src/editor/list-typography'
import { registryCommand } from '../../src/renderer/src/commands/registry'

/**
 * Lettered and roman lists in the editor, and changing a list's type
 * (docs/plans/2026-09-27-checkbox-lists/tickets/02; design hifi-direction-1, frames 5–6).
 */

/** A buffer; `|` in `doc` marks the caret. */
function editor(doc: string): EditorState {
  const caret = doc.indexOf('|')
  const text = caret < 0 ? doc : doc.slice(0, caret) + doc.slice(caret + 1)
  return EditorState.create({
    doc: text,
    selection: { anchor: caret < 0 ? text.length : caret },
    extensions: [markdown({ extensions: markdownDialect() }), writerReviewing(), history()],
  })
}

function run(command: StateCommand, state: EditorState): { handled: boolean; state: EditorState } {
  let next = state
  const handled = command({ state, dispatch: (tr) => { next = tr.state } })
  return { handled, state: next }
}

/** The document with `|` at the caret. */
function shown(state: EditorState): string {
  const at = state.selection.main.head
  const doc = state.doc.toString()
  return doc.slice(0, at) + '|' + doc.slice(at)
}

const enter = (doc: string): string => {
  const result = run(continueLetteredList, editor(doc))
  expect(result.handled).toBe(true)
  return shown(result.state)
}

describe('Return continues a lettered or roman list', () => {
  test('an empty item loosens a tight list, then ends it — as numbered items do', () => {
    const loosened = enter('a. one\nb. |')
    expect(loosened).toBe('a. one\n\nb. |')
    expect(enter(loosened)).toBe('a. one\n\n|')
    // An empty nested item steps back out into the list it hangs from.
    expect(enter('a. one\n   i. |')).toBe('a. one\nb. |')
  })

  test('declines on numbered and bullet items, on prose, and with the caret in the marker', () => {
    for (const doc of ['1. one|', '- one|', 'I. M. Pei designed it.|', 'etc. and so on|', 'a|. one', '```\na. code|\n```']) {
      expect(run(continueLetteredList, editor(doc)).handled).toBe(false)
    }
  })
})

describe('the list type rewrite (pure)', () => {
  test('rewrites only the items’ markers, renumbers them, and keeps every tick', () => {
    const lines = ['1. one', '2. [x] two', '   - child', '   continued', '3. three']
    expect(relist(lines, 'lower-alpha')).toEqual(['a. one', 'b. [x] two', '   - child', '   continued', 'c. three'])
    expect(relist(lines, 'lower-roman')).toEqual(['i. one', 'ii. [x] two', '   - child', '   continued', 'iii. three'])
    expect(relist(['a. one', 'b. [x] two'], 'checkboxes')).toEqual(['- [ ] one', '- [x] two'])
    expect(relist(['- [ ] one', '- [x] two'], 'decimal')).toEqual(['1. [ ] one', '2. [x] two'])
    expect(relist(['i. one', 'ii. [x] two'], 'bullet')).toEqual(['- one', '- [x] two'])
  })

  test('a list that starts at 3 keeps its start; `)` stays `)`; bullets keep their own character', () => {
    expect(relist(['3. c', '4. d'], 'lower-alpha')).toEqual(['c. c', 'd. d'])
    expect(relist(['1) one', '2) two'], 'lower-roman')).toEqual(['i) one', 'ii) two'])
    expect(relist(['* one', '* two'], 'checkboxes')).toEqual(['* [ ] one', '* [ ] two'])
    expect(relist(['- one', '- two'], 'lower-alpha')).toEqual(['a. one', 'b. two'])
  })

  test('the run is the list at the item’s indent: children inside it, other lists outside it', () => {
    const lines = linesOf(['Intro', '', 'a. one', '   i. child', 'b. two', '', 'c. three', '', 'Between', '', 'a. other'])
    expect(listRunAt(lines, 4)).toEqual({ level: 0, members: [2, 4, 6], from: 2, to: 6 })
    expect(listRunAt(lines, 3)).toEqual({ level: 3, members: [3], from: 3, to: 3 })
    // A lettered list followed by a roman one at the same indent is two lists, as the parser reads it.
    expect(listRunAt(linesOf(['c. three', 'd. four', 'iv. four', 'v. five']), 3)?.members).toEqual([2, 3])
  })
})

describe('List type commands', () => {
  test('are registered palette commands with the drawn labels', () => {
    expect(['list.type.lettered', 'list.type.roman', 'list.type.numbered', 'list.type.bullet', 'list.type.checkboxes']
      .map((id) => registryCommand(id).label)).toEqual([
      'List type: a. b. c.', 'List type: i. ii. iii.', 'List type: 1. 2. 3.', 'List type: bullet', 'List type: checkboxes',
    ])
    const state = editor('1. one|\n2. two')
    let next = state
    registryCommand('list.type.roman').run?.({ state, dispatch: (tr) => { next = tr.state } } as never)
    expect(next.doc.toString()).toBe('i. one\nii. two')
  })
})

describe('Tab nests lettered and roman items as numbered ones nest', () => {
  test('declines off lettered items so Bridle nests numbered and bullet ones', () => {
    expect(run(indentLetteredListItem, editor('1. one\n2. two|')).handled).toBe(false)
    expect(run(outdentLetteredListItem, editor('a. top|')).handled).toBe(false)
    const tabbed = editor('1. one\n2. two|')
    let next = tabbed
    registryCommand('outline.indentListItem').run?.({ state: tabbed, dispatch: (tr) => { next = tr.state } } as never)
    expect(next.doc.toString()).toBe('1. one\n  1. two')
  })
})

describe('lettered markers hang like numbered ones', () => {
  test('same indent and hanging-wrap geometry as a numbered item of the same width', () => {
    expect(listLineIndent('a. item')).toEqual(listLineIndent('1. item'))
    expect(listLineIndent('   ii. nested')).toEqual({ nestingPx: 36, leadingColumns: 3, markerColumns: 4 })
    expect(listLineIndent('b. [x] done')).toEqual(listLineIndent('1. [x] done'))
  })
})
