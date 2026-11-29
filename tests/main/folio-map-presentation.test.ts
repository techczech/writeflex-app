import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapFilePath } from '../../src/main/folio-map'
import { readFolioRoom } from '../../src/main/folio-room'
import { Workspace } from '../../src/main/workspace'
import { mixedFolio } from '../fixtures/folio-room/folio-room-fixtures'

test('a reopened Map resolves Canvas cards in the Folio and reports an unreadable canvas', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-map-presentation-'))
  try {
    const { dir } = await mixedFolio(root)
    const workspace = new Workspace(root)
    const canvas = join(root, mapFilePath({ root, folioDir: dir }))
    const rectangle = { x: 0, y: 0, width: 240, height: 130 }
    const nodes = [
      { ...rectangle, id: 'intro', type: 'file', file: 'before/move/mixed/intro.md' },
      { ...rectangle, id: 'copy', type: 'file', file: 'mixed/intro.md' },
      { ...rectangle, id: 'costs', type: 'file', file: 'mixed/costs.md' },
      { ...rectangle, id: 'idea', type: 'text', text: '[[Results]]' },
    ]
    const edges = ['intro', 'copy'].map(fromNode => ({ id: fromNode, fromNode, toNode: 'costs', label: 'path', toEnd: 'arrow' }))
    const ready = '\ufeff' + JSON.stringify({ nodes, edges, foreign: { keep: true } }, null, '\t').replaceAll('\n', '\r\n') + '\r\n'
    await writeFile(canvas, ready)
    const map = (await readFolioRoom(workspace, dir))!.map!
    expect(map.state).toBe('ready')
    expect(map.document?.style).toEqual({ bom: '\ufeff', eol: '\r\n', indent: '\t', newline: true })
    expect(map.document?.root.foreign).toEqual({ keep: true })
    expect(map.nodes.map(({ title, resolvedPath, duplicate }) => [title, resolvedPath, duplicate])).toEqual([
      ['Intro', 'mixed/intro.md', false], ['Intro', 'mixed/intro.md', true], ['Costs', 'mixed/costs.md', false], ['Results', null, false],
    ])
    expect(map.nodes[3].partIndex).toBe(3)
    expect(map.pathOrder).toMatchObject({ valid: true, parts: [1, 4], nodes: ['intro', 'costs'] })
    expect(await readFile(canvas, 'utf8')).toBe(ready)

    for (const source of ['{"nodes":"bad"}', '{invalid']) {
      await writeFile(canvas, source)
      expect((await readFolioRoom(workspace, dir))!.map).toMatchObject({
        state: 'unreadable', document: null, nodes: [], pathOrder: { valid: false },
      })
      expect(await readFile(canvas, 'utf8')).toBe(source)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
