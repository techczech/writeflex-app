import { expect, test } from 'bun:test'
import { GUIDE_LINKS, isGuideLink, probeZotero } from '../../src/main/guide-connections'

test('the Zotero probe reads one path and never throws', () => {
  const asked: string[] = []
  expect(probeZotero({ databasePath: () => '/z/zotero.sqlite', exists: (path) => { asked.push(path); return true } })).toBe(true)
  expect(asked).toEqual(['/z/zotero.sqlite'])
  expect(probeZotero({ databasePath: () => '/z/zotero.sqlite', exists: () => false })).toBe(false)
  expect(probeZotero({ databasePath: () => { throw new Error('no preference file') }, exists: () => true })).toBe(false)
})

test('the renderer names a link; main holds the URL, and only two names are known', () => {
  expect(isGuideLink('zotero-download')).toBe(true)
  expect(isGuideLink('voice-settings')).toBe(true)
  expect(isGuideLink('https://example.com')).toBe(false)
  expect(isGuideLink('toString')).toBe(false)
  expect(Object.keys(GUIDE_LINKS)).toHaveLength(2)
})
