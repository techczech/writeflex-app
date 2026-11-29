import { expect, test } from 'bun:test'
import { sectionKeyTarget, visibleSectionRange } from '../../src/shared/folio-sections'

test('collapsed navigation and shift ranges use visible indexes, never hidden section members', () => {
  const visible = [0, 1, 4, 5]
  expect(sectionKeyTarget(visible, 1, 'ArrowDown')).toBe(4)
  expect(sectionKeyTarget(visible, 4, 'ArrowUp')).toBe(1)
  expect(sectionKeyTarget(visible, 4, 'Home')).toBe(0)
  expect(sectionKeyTarget(visible, 0, 'End')).toBe(5)
  expect(visibleSectionRange(visible, 1, 4)).toEqual([1, 4])
  expect(visibleSectionRange(visible, 4, 0)).toEqual([0, 1, 4])
})
