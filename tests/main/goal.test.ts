import { expect, test } from 'bun:test'
import { removeFrontmatterKeys, setFrontmatterKeys } from '../../src/main/capabilities'

// ---- The goal:set write path (setFrontmatterKeys + removeFrontmatterKeys) ---------------------

test('setting a goal rewrites only the frontmatter — the body survives byte-for-byte', () => {
  const doc = '---\ntitle: T\n---\n\nOne line.\n\nTwo.\n'
  expect(setFrontmatterKeys(doc, { goal: '50', due: '2026-08-15' })).toBe(
    '---\ntitle: T\ngoal: 50\ndue: 2026-08-15\n---\n\nOne line.\n\nTwo.\n',
  )
})

for (const eol of ['\n', '\r\n'] as const) {
  test(`setting a goal refuses a trailing-space spelling collision (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const doc = `---${eol}goal : 500${eol}---${eol}${eol}Body stays.${eol}`
    expect(() => setFrontmatterKeys(doc, { goal: '900' }, 'goals.md'))
      .toThrow(/goals\.md.*line 2 reads .*goal : 500/)
    expect(doc).toBe(`---${eol}goal : 500${eol}---${eol}${eol}Body stays.${eol}`)
  })
}

test('removeFrontmatterKeys clears goal and due, keeping other keys and the exact body', () => {
  const doc = '---\ntitle: T\ngoal: 50\ndue: 2026-08-15\n---\n\nBody stays.\n'
  expect(removeFrontmatterKeys(doc, ['goal', 'due'])).toBe('---\ntitle: T\n---\n\nBody stays.\n')
})

test('removing the only keys removes the whole block — bare files stay bare (ADR-0008)', () => {
  expect(removeFrontmatterKeys('---\ngoal: 50\n---\n\nBody.\n', ['goal', 'due'])).toBe('Body.\n')
})

test('removeFrontmatterKeys is a no-op on bare files, missing keys, and an empty key list', () => {
  expect(removeFrontmatterKeys('Bare prose.\n', ['goal'])).toBe('Bare prose.\n')
  const doc = '---\ntitle: T\n---\nBody.\n'
  expect(removeFrontmatterKeys(doc, ['goal', 'due'])).toBe(doc)
  expect(removeFrontmatterKeys(doc, [])).toBe(doc)
})

test('goal clear refuses an unsafe unrelated entry and preserves the complete document', () => {
  const doc = '---\ngoal: 500\nauthors:\n  - name: Ada\n---\n\nBody stays.\n'
  expect(() => removeFrontmatterKeys(doc, ['goal', 'due'], 'goals.md'))
    .toThrow(/goals\.md.*cannot safely rewrite this block: line 4 reads .*name: Ada/)
  expect(doc).toBe('---\ngoal: 500\nauthors:\n  - name: Ada\n---\n\nBody stays.\n')
})
