import { expect, test } from 'bun:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsStore } from '../../src/main/settings'
import {
  READ_ALOUD_COLOUR_SETTING,
  READ_ALOUD_INK,
  READ_ALOUD_MIN_CONTRAST,
  READ_ALOUD_PAPER,
  READ_ALOUD_PRESET_IDS,
  READ_ALOUD_STRENGTH_SETTING,
  composite,
  contrastRatio,
  hexToRgb,
  normaliseReadAloudColour,
  normaliseReadAloudStrength,
  readAloudTokens,
  readAloudWashes,
  type ReadAloudTheme,
} from '../../src/renderer/src/editor/read-aloud-colours'

const tokens = readFileSync(new URL('../../src/renderer/src/styles/tokens.css', import.meta.url), 'utf8')
const THEMES: ReadAloudTheme[] = ['light', 'dark']

function tokenColour(theme: ReadAloudTheme, name: string): ReturnType<typeof hexToRgb> {
  const block = theme === 'dark' ? /\[data-theme="dark"\]\{([^}]*)\}/.exec(tokens)![1] : /:root\{([^}]*)\}/.exec(tokens)![1]
  const declarations = new Map([...block.matchAll(/(--[a-z-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()]))
  const value = declarations.get(name)
  const alias = value?.match(/^var\((--[a-z-]+)\)$/)?.[1]
  const hex = alias ? declarations.get(alias) : value
  if (!hex) throw new Error(`Missing ${theme} colour token ${name}`)
  return hexToRgb(hex)
}

test('the contrast constants are the real page and ink colours of both themes', () => {
  for (const theme of THEMES) {
    expect(READ_ALOUD_PAPER[theme]).toEqual(tokenColour(theme, '--bg-pane'))
    expect(READ_ALOUD_INK[theme]).toEqual(tokenColour(theme, '--prose-ink'))
  }
})

test('contrast: for every preset at Strong, in both themes, the editor ink on the word wash reaches 4.5:1', () => {
  for (const theme of THEMES) {
    const paper = tokenColour(theme, '--bg-pane')
    const ink = tokenColour(theme, '--prose-ink')
    for (const preset of READ_ALOUD_PRESET_IDS) {
      const washes = readAloudWashes(preset, 'strong', theme)
      // The word sits inside the sentence inside the paragraph: all three washes are stacked.
      const underParagraph = composite(washes.hue, washes.alphas.paragraph, paper)
      const underSentence = composite(washes.hue, washes.alphas.sentence, underParagraph)
      const underWord = composite(washes.hue, washes.alphas.word, underSentence)
      expect(contrastRatio(ink, underWord)).toBeGreaterThanOrEqual(READ_ALOUD_MIN_CONTRAST)
    }
  }
})

test('contrast also holds for a custom colour, however bright', () => {
  for (const theme of THEMES) {
    for (const hex of ['#ffe600', '#00ff88', '#ffffff', '#000000', '#ff0000']) {
      const washes = readAloudWashes(hex, 'strong', theme)
      const word = composite(washes.hue, washes.alphas.word, composite(washes.hue, washes.alphas.sentence, composite(washes.hue, washes.alphas.paragraph, READ_ALOUD_PAPER[theme])))
      expect(contrastRatio(READ_ALOUD_INK[theme], word)).toBeGreaterThanOrEqual(READ_ALOUD_MIN_CONTRAST)
    }
  }
})

test('stored values normalise: unknown colours and strengths fall back to Terracotta and Medium', () => {
  expect(normaliseReadAloudColour(undefined)).toBe('terracotta')
  expect(normaliseReadAloudColour('Blue')).toBe('blue')
  expect(normaliseReadAloudColour('#ABCDEF')).toBe('#abcdef')
  expect(normaliseReadAloudColour('red')).toBe('terracotta')
  expect(normaliseReadAloudColour('#fff')).toBe('terracotta')
  expect(normaliseReadAloudStrength('strong')).toBe('strong')
  expect(normaliseReadAloudStrength('loud')).toBe('medium')
})

test('the tokens the app sets are the one hue and the three washes', () => {
  const set = readAloudTokens('blue', 'strong', 'light')
  expect(Object.keys(set).sort()).toEqual(['--ra-hue', '--ra-paragraph', '--ra-sentence', '--ra-word'])
  expect(set['--ra-hue']).toBe('rgb(46 107 230)')
  expect(set['--ra-word']).toBe('rgba(46, 107, 230, 0.52)')
})

test('the choice persists across launches in the settings file, silently', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-ra-colour-'))
  const path = join(dir, 'settings.json')
  const store = new SettingsStore(path)
  store.set(READ_ALOUD_COLOUR_SETTING, 'blue', 'Read-aloud highlight', { log: false })
  store.set(READ_ALOUD_STRENGTH_SETTING, 'strong', 'Highlight strength', { log: false })
  const reloaded = new SettingsStore(path)
  expect(normaliseReadAloudColour(reloaded.get(READ_ALOUD_COLOUR_SETTING))).toBe('blue')
  expect(normaliseReadAloudStrength(reloaded.get(READ_ALOUD_STRENGTH_SETTING))).toBe('strong')
  expect(JSON.parse(await readFile(path, 'utf8'))).toBeDefined()
})
