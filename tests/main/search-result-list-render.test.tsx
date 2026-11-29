import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { SearchExcerpt } from '../../src/renderer/src/components/SearchResultList'
import type { SearchMatch } from '../../src/preload'

test('the preview clips a mark past its 200-char cap and shows the empty state with no hit', () => {
  const preview = `${'x'.repeat(195)}river`
  const hit: SearchMatch = {
    path: 'long.md', line: 1, column: 196, length: 5, preview,
    marks: [{ column: 196, length: 5 }, { column: 230, length: 5 }],
    context: { before: [], after: [] },
    snippet: { text: 'river', marks: [{ column: 1, length: 5 }] },
  }
  expect(renderToStaticMarkup(<SearchExcerpt hit={hit} />).match(/<mark>/g)).toHaveLength(1)
  expect(renderToStaticMarkup(<SearchExcerpt hit={undefined} />)).toContain('Choose a result to preview it here.')
})
