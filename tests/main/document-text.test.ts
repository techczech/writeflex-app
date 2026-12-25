import { describe, expect, test } from 'bun:test'
import { commandRegistry } from '../../src/renderer/src/commands/registry'
import { needsDocumentText, WITH_TEXT, WITHOUT_TEXT } from '../../src/renderer/src/commands/document-text'

// While a document's text is on its way the editor still holds the one before it. What needs the text must not run
// then; everything else must.
describe('commands that need the text of the open document', () => {
  test('every command that runs on the editor itself is one, unless it only changes how the text is shown', () => {
    const onEditor = commandRegistry.filter((command) => 'run' in command && command.run).map((command) => command.id)
    expect(onEditor.length).toBeGreaterThan(40)
    expect(onEditor.filter((id) => !needsDocumentText(id)).sort())
      .toEqual(['edit.redo', 'edit.undo', 'view.clean', 'view.markup', 'view.raw', 'view.typewriter'])
  })
  test('so are the ones that take a version or work on the selection', () => {
    for (const id of ['file.checkpoint', 'file.nameVersion', 'app.actionsHere', 'agent.askHere', 'scratchpad.cut', 'scratchpad.putBack', 'readAloud.start']) expect([id, needsDocumentText(id)]).toEqual([id, true])
  })
  test('opening, searching, switching, settings and closing go on working', () => {
    const free = commandRegistry.filter((command) => /^(app\.(?!actionsHere)|tab\.|sidebar\.|search\.|settings\.|folder\.|theme\.)/.test(command.id)).map((command) => command.id)
    expect(free.length).toBeGreaterThan(10)
    expect(free.filter(needsDocumentText)).toEqual([])
  })
  test('exporting needs the text, managing the presets does not', () => {
    const free = commandRegistry.filter((command) => command.subgroup === 'Export and presets' && !needsDocumentText(command.id)).map((command) => command.id)
    expect(free).toEqual(['exportPresets.manage'])
  })
  test('every id named by hand is a command', () => {
    const known = new Set(commandRegistry.map((command) => command.id))
    expect([...WITH_TEXT, ...WITHOUT_TEXT].filter((id) => !known.has(id))).toEqual([])
  })
})
