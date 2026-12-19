import { expect, test } from 'bun:test'
import { allBindableCommands, allCommands } from '../../src/renderer/src/commands/registry'
import { buildCommandPaletteSections, type AppCommand } from '../../src/renderer/src/components/CommandPalette'

test('the transport bar is mounted before the editor in normal flow and Read aloud does not open the picker', async () => {
  const app = await Bun.file(new URL('../../src/renderer/src/app/App.tsx', import.meta.url)).text()
  const css = await Bun.file(new URL('../../src/renderer/src/styles/app.css', import.meta.url)).text()
  const barIndex = app.indexOf('<ReadAloudBar')
  const editorIndex = app.indexOf('<EditorPane')

  expect(barIndex).toBeGreaterThan(-1)
  expect(editorIndex).toBeGreaterThan(barIndex)
  expect(app).not.toContain('(showPicker = true)')
  expect(app).not.toContain("if (showPicker) openOverlay('voice')")
  expect(app).not.toContain('<VoicePicker')
  expect(app).not.toContain("openOverlay('voice')")
  expect(app).not.toContain("from '../components/VoicePicker'")

  const barRules = [...css.matchAll(/\.read-aloud-bar(?:[^{]*)\{([^}]*)\}/g)]
    .map((match) => match[1])
    .join('\n')
  expect(barRules).not.toBe('')
  expect(barRules).not.toMatch(/position\s*:\s*(?:absolute|fixed)/)
  expect(barRules).toMatch(/display\s*:\s*grid/)
  expect(barRules).toMatch(/grid-template-columns\s*:\s*minmax\(0,1fr\)\s+auto\s+minmax\(0,1fr\)/)

  const transportRule = css.match(/\.read-aloud-bar-transport\{([^}]*)\}/)?.[1] ?? ''
  expect(transportRule).toMatch(/grid-column\s*:\s*2/)
  expect(transportRule).toMatch(/justify-self\s*:\s*center/)
})

test('manual scrolling and pointer-down in document text pause without reviving follow suspension', async () => {
  const editor = await Bun.file(new URL('../../src/renderer/src/components/EditorPane.tsx', import.meta.url)).text()
  const app = await Bun.file(new URL('../../src/renderer/src/app/App.tsx', import.meta.url)).text()
  const readAloud = await Bun.file(new URL('../../src/renderer/src/editor/read-aloud.ts', import.meta.url)).text()

  expect(editor).toContain('onManualReadAloudScroll')
  expect(editor).toContain('onDocumentPointerDown')
  expect(editor).toContain('pointerdown(event, view)')
  expect(editor).toContain('view.contentDOM.contains(event.target as Node)')
  expect(app).toContain('onManualReadAloudScroll={pauseReadAloudOnManualScroll}')
  expect(app).toContain('onDocumentPointerDown={pauseReadAloudAtCaret}')
  expect(editor).not.toContain('resumeReadAloudFollow')
  expect(editor).not.toContain('createReadAloudFollowController')
  expect(readAloud).not.toContain('createReadAloudFollowController')
})

test('every read-aloud command is reachable in the Keycap Ledger', () => {
  const commands = allBindableCommands().filter((command) => command.id.startsWith('readAloud.'))
  expect(commands.map((command) => command.id).sort()).toEqual([
    'readAloud.chooseVoice',
    'readAloud.faster',
    'readAloud.nextParagraph',
    'readAloud.nextSentence',
    'readAloud.pauseResume',
    'readAloud.previousParagraph',
    'readAloud.previousSentence',
    'readAloud.returnToReading',
    'readAloud.slower',
    'readAloud.start',
    'readAloud.stop',
  ])
  expect(commands.find((command) => command.id === 'readAloud.chooseVoice')?.label).toBe('Read aloud settings…')
})

test('read-aloud transport commands are findable by the writer\'s palette vocabulary', () => {
  const transportIds = new Set([
    'readAloud.nextSentence',
    'readAloud.previousSentence',
    'readAloud.nextParagraph',
    'readAloud.previousParagraph',
  ])
  const commands: AppCommand[] = allCommands()
    .filter((command) => transportIds.has(command.id))
    .map((command) => ({
      id: command.id,
      label: command.label,
      group: command.task,
      subgroup: command.subgroup,
      icon: () => null,
      run: () => {},
    }))

  for (const query of ['read aloud']) {
    const sections = buildCommandPaletteSections({
      mode: 'commands',
      query,
      files: [],
      folders: [],
      commands,
      skills: [],
      activeFile: null,
      recentIds: [],
    })
    const resultIds = sections.flatMap((section) => section.items)
      .filter((item) => item.kind === 'command')
      .map((item) => item.command.id)
    expect(resultIds.sort(), query).toEqual([...transportIds].sort())
  }
})
