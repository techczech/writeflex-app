import { expect, test } from 'bun:test'
import type { Change } from '../../src/preload'
import { describeMarginCard, describeSettledCard } from '../../src/renderer/src/app/margin-card'
import { buildMarginModel } from '../../src/renderer/src/app/margin-model'

// 0.23 ticket 05: your own edits, held pairs, quiet fixes and settled items, in the model and the count menu (the head is gone, ticket 10).

const DOC = 'First line. Second line. Third line. Fourth line, mine.'
const NOW = Date.parse('2026-10-14T15:00:00')

function change(id: string, oldText: string, over: Partial<Change> = {}): Change {
  return {
    id, path: 'draft.md', ts: NOW - 1000, provenance: 'agent', editClass: 'content', category: 'wording', summary: id,
    oldText, newText: `${oldText}!`, status: 'pending', isCorrection: false, ...over,
  }
}
test('a held pair keeps its status on the card and answers the Held filter', () => {
  const changes = [change('h', 'Second line.', { status: 'held' }), change('a', 'First line.')]
  const model = buildMarginModel({ changes, document: DOC, view: 'margin', now: NOW })
  expect(model.heldCount).toBe(1)
  expect(describeMarginCard(model.cards.find((c) => c.id === 'h')!, 1, NOW).statusLabel).toBe('Held both')
  const held = buildMarginModel({ changes, document: DOC, view: 'margin', now: NOW, filter: { status: 'held' } })
  expect(held.cards.map((c) => c.id)).toEqual(['h'])
  expect(held.counts.total).toBe(2)
})

test('a change that also writes a new file says so on its card', () => {
  const withFile = change('nf', 'First line.', { newFile: { path: 'extra.md', content: 'x', sha256: 'h' } })
  const model = buildMarginModel({ changes: [withFile], document: DOC, view: 'margin', now: NOW })
  expect(describeMarginCard(model.cards[0], 1, NOW).newFilePath).toBe('extra.md')
  const settled = describeSettledCard({ ...withFile, status: 'accepted' }, NOW)
  expect(settled.newFilePath).toBe('extra.md')
  expect(settled.canSendOriginal).toBe(false)
})
