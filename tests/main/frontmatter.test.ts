import { test, expect } from 'bun:test'
import { parseFrontmatter, patternFor, DEFAULT_PATTERN } from '../../src/main/frontmatter'

// ---- patternFor: an Index Note declares the columns a Collection is browsed by (PRD S32). ----

test('patternFor returns the default pattern when there is no Index Note text', () => {
  const p = patternFor(null)
  expect(p.columns).toEqual(DEFAULT_PATTERN)
  expect(p.columns).toEqual(['date', 'status', 'purpose', 'related'])
})

test('patternFor returns the default pattern for an Index Note with no pattern: key', () => {
  expect(patternFor('---\ntitle: My Folder\n---\n\nCover text.\n').columns).toEqual(DEFAULT_PATTERN)
  expect(patternFor('# No frontmatter cover\n').columns).toEqual(DEFAULT_PATTERN)
})

test("patternFor reads pattern: from the Index Note's own frontmatter (inline and dashed)", () => {
  const inline = patternFor('---\npattern: [title, venue, date]\n---\n')
  expect(inline.columns).toEqual(['title', 'venue', 'date'])
  const dashed = patternFor('---\npattern:\n  - title\n  - status\n---\n')
  expect(dashed.columns).toEqual(['title', 'status'])
})

test('a leading UTF-8 BOM does not defeat the fence check (Windows-authored files read correctly)', () => {
  // A BOM decodes to a leading U+FEFF; abstracts-archive files authored on Windows carry one. Without
  // stripping it, the fence line reads as "﻿---" and the whole file is misread as bare.
  const doc = '﻿---\ntitle: Windows-authored abstract\ntags: [gardening]\n---\n\n# Abstract\n'
  const fm = parseFrontmatter(doc)
  expect(fm).not.toBeNull()
  expect(fm!.title).toBe('Windows-authored abstract')
  expect(fm!.tags).toEqual(['gardening'])
  // patternFor routes through the same fence check, so a BOM'd Index Note still yields its columns.
  expect(patternFor('﻿---\npattern: [title, venue]\n---\n').columns).toEqual(['title', 'venue'])
})
