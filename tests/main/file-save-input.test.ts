import { expect, test } from 'bun:test'
import { parseFileSaveInput } from '../../src/main/file-mutation-input'

test('a malformed backup receipt is dropped and the save still goes ahead', () => {
  const parsed = parseFileSaveInput({ path: 'draft.md', content: 'Text', basis: { kind: 'new' }, receipt: { docEpoch: 'x' } })
  expect(parsed.path).toBe('draft.md')
  expect(parsed.receipt).toBeUndefined()
})
