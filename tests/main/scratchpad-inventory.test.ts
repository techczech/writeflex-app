import { describe, expect, test } from 'bun:test'
import { documentAssetsProjected, assetStillCurrent } from '../../src/shared/scratchpad-inventory'

const picture = '![Loop](assets/loop.png)'
const table = '| A | B |\n|---|---|\n| 1 | 2 |'

describe('parser-aware document assets', () => {
  test('projected inventory: pending deletion before identical assets keeps raw ranges, lines and payloads', () => {
    const gone = 'OLDGONE\n\n'
    const raw = gone + picture + '\n\n' + picture + '\n'
    const removedSpans = [{ from: 0, to: gone.length }]
    const items = documentAssetsProjected('draft.md', raw, 'live', removedSpans)
    expect(items.map(item => item.markdown)).toEqual([picture, picture])
    expect(items[0].document).toMatchObject({ from: raw.indexOf(picture), to: raw.indexOf(picture) + picture.length, line: 3 })
    expect(items[1].document).toMatchObject({ from: raw.lastIndexOf(picture), to: raw.lastIndexOf(picture) + picture.length, line: 5 })
    expect(items[0].id).not.toBe(items[1].id)
    for (const item of items) {
      expect(raw.slice(item.document!.from, item.document!.to)).toBe(picture)
      expect(assetStillCurrent(item, { raw, removedSpans })).toBe(true)
    }
    // A stale range shifted by the removed span (the old clean-coordinate bug) must not validate.
    const shifted = { ...items[0], document: { ...items[0].document!, from: items[0].document!.from - gone.length, to: items[0].document!.to - gone.length } }
    expect(assetStillCurrent(shifted, { raw, removedSpans })).toBe(false)
  })
  test('projected inventory: pending replacement before an asset, and a pending-deleted asset is not current', () => {
    const raw = 'oldwordnewword\n\n' + picture + '\n'
    const items = documentAssetsProjected('draft.md', raw, 'live', [{ from: 0, to: 'oldword'.length }])
    expect(items).toHaveLength(1)
    expect(items[0].document!.from).toBe(raw.indexOf(picture))
    expect(assetStillCurrent(items[0], { raw, removedSpans: [{ from: 0, to: 7 }] })).toBe(true)
    const deletedRaw = picture + '\n\n' + table
    const kept = documentAssetsProjected('draft.md', deletedRaw, 'live', [{ from: 0, to: picture.length }])
    expect(kept.map(item => item.kind)).toEqual(['table'])
    expect(kept[0].document!.from).toBe(deletedRaw.indexOf(table))
    expect(kept[0].document!.line).toBe(3)
  })
})
