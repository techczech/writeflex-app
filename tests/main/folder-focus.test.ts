import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsStore } from '../../src/main/settings'
import { Workspace } from '../../src/main/workspace'
import {
  applyFolderFocus,
  describeFolderFocus,
  folderFocusKind,
  normaliseFocusPath,
  restoreFolderFocus,
} from '../../src/main/folder-focus'
import { MANIFEST_NAME } from '../../src/main/folio'
import { buildTree, focusTree } from '../../src/renderer/src/sidebar-tree'

/**
 * Focus a folder (ticket 03): the focus is a workspace-relative folder path on the root's recents
 * entry in main's settings — the record that reopens the root — so it survives a relaunch, and a
 * folder that has gone clears silently on the next bind.
 */

let dir: string
let root: string
let settingsPath: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wf-folder-focus-'))
  root = join(dir, 'writing')
  settingsPath = join(dir, 'userData', 'settings.json')
  await mkdir(join(root, 'talks', 'ai-2026', 'parts'), { recursive: true })
  await writeFile(join(root, 'talks', 'ai-2026', 'parts', '01.md'), '# Opening')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('each root keeps its own focus; one window never sees another root\'s', async () => {
  const other = join(dir, 'other')
  await mkdir(join(other, 'notes'), { recursive: true })
  const settings = new SettingsStore(settingsPath)
  settings.touchRecent(root)
  settings.touchRecent(other)
  applyFolderFocus(settings, new Workspace(root), 'talks')
  applyFolderFocus(settings, new Workspace(other), 'notes')
  expect(restoreFolderFocus(settings, new Workspace(root))).toBe('talks')
  expect(restoreFolderFocus(settings, new Workspace(other))).toBe('notes')
})

test('the renderer cannot focus a file, a missing folder, or a path outside the Workspace', async () => {
  const settings = new SettingsStore(settingsPath)
  settings.touchRecent(root)
  const ws = new Workspace(root)
  expect(() => applyFolderFocus(settings, ws, 'talks/ai-2026/parts/01.md')).toThrow('Not a folder')
  expect(() => applyFolderFocus(settings, ws, 'nowhere')).toThrow('Not a folder')
  expect(() => applyFolderFocus(settings, ws, '../elsewhere')).toThrow('workspace-relative')
  expect(() => applyFolderFocus(settings, ws, '/etc')).toThrow('workspace-relative')
  expect(() => applyFolderFocus(settings, ws, 42)).toThrow('workspace-relative')
  expect(settings.folderFocus(root)).toBeNull()
  // The root itself is not a focus: it clears.
  applyFolderFocus(settings, ws, 'talks')
  expect(applyFolderFocus(settings, ws, '')).toBeNull()
})

test('focus paths are normalised to their stored form', () => {
  expect(normaliseFocusPath('talks/ai-2026/')).toBe('talks/ai-2026')
  expect(() => normaliseFocusPath('talks//ai-2026')).toThrow()
  expect(() => normaliseFocusPath('talks/./ai-2026')).toThrow()
})

test('reopening a root keeps its focus, and a corrupt record is dropped on load', async () => {
  const settings = new SettingsStore(settingsPath)
  settings.touchRecent(root)
  settings.setFolderFocus(root, 'talks')
  settings.touchRecent(join(dir, 'x'))
  settings.touchRecent(root)
  expect(settings.folderFocus(root)).toBe('talks')

  await writeFile(settingsPath, JSON.stringify({ recents: [{ root, openedAt: 1, focus: 7 }] }))
  expect(new SettingsStore(settingsPath).folderFocus(root)).toBeNull()
})

test('the kind picks the Search switch label: a Folio, a folder with an Index Note, a plain folder', async () => {
  const ws = new Workspace(root)
  expect(await folderFocusKind(ws, 'talks')).toBe('folder')
  await writeFile(join(root, 'talks', '_talks_INDEX.md'), '# Talks')
  expect(await folderFocusKind(ws, 'talks')).toBe('collection')
  await writeFile(join(root, 'talks', 'ai-2026', MANIFEST_NAME), JSON.stringify({ files: [] }))
  expect(await describeFolderFocus(ws, 'talks/ai-2026')).toEqual({ path: 'talks/ai-2026', kind: 'folio' })
  expect(await describeFolderFocus(ws, null)).toBeNull()
})

test('Files restores and clears the writer’s focus as the workspace changes across reopens', async () => {
  const settings = new SettingsStore(settingsPath)
  settings.touchRecent(root)
  await writeFile(join(root, 'outside.md'), '# Other work')
  const workspace = new Workspace(root)
  const focused = 'talks/ai-2026'
  expect(applyFolderFocus(settings, workspace, focused)).toBe(focused)

  const visibleRows = async (saved: SettingsStore): Promise<string[]> => {
    const reopened = new Workspace(root)
    saved.touchRecent(root)
    const focus = restoreFolderFocus(saved, reopened)
    const { files, folders } = await reopened.listFilesAndFolders()
    return focusTree(buildTree(files, folders), focus).map(row => row.path)
  }
  const relaunched = new SettingsStore(settingsPath)
  expect(await visibleRows(relaunched)).toEqual([focused])
  expect(JSON.parse(await readFile(settingsPath, 'utf8')).recents[0]).toMatchObject({ root, focus: focused })

  expect(applyFolderFocus(relaunched, workspace, null)).toBeNull()
  const cleared = new SettingsStore(settingsPath)
  expect(await visibleRows(cleared)).toEqual(['talks', 'outside.md'])
  expect(cleared.recents()[0]).toEqual({ root, openedAt: expect.any(Number) })

  expect(applyFolderFocus(cleared, workspace, focused)).toBe(focused)
  await rm(join(root, focused), { recursive: true, force: true })
  const missing = new SettingsStore(settingsPath)
  expect(await visibleRows(missing)).toEqual(['talks', 'outside.md'])
  expect(new SettingsStore(settingsPath).folderFocus(root)).toBeNull()
})
