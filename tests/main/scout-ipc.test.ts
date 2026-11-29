import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerScoutIpcHandlers } from '../../src/main/scout-ipc'

function register() {
  const handlers = new Map<string, (event: { sender: { id: number } }, input: unknown) => unknown>()
  const opened: Array<{ state: string; path: string; line?: number }> = []
  registerScoutIpcHandlers<string>({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    stateForSender: (id) => `window-${id}`,
    openFile: async (state, path, line) => { opened.push({ state, path, line }) },
  })
  const invoke = (channel: string, input: unknown) => handlers.get(channel)!({ sender: { id: 7 } }, input)
  return { handlers, opened, invoke }
}

test('links open the existing piece in the sender window with an optional 1-based line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-scout-ipc-'))
  try {
    const piece = join(dir, 'Draft 100%25.md')
    await writeFile(piece, '# Draft\n')
    const { opened, invoke } = register()
    const path = 'path=' + encodeURIComponent(piece)
    const canonical = 'writeflex://open?' + path
    const cases: Array<[string, number?]> = [
      [canonical],
      [canonical + '&line=36', 36],
      ['writeflex://open?line=7&' + path, 7],
      [pathToFileURL(piece).href.replace(/^file:/, 'writeflex:')],
      ...['0', '-3', '2.5', 'abc', ''].map((line): [string] => [canonical + '&line=' + line]),
    ]
    for (const [url, line] of cases) {
      expect(await invoke('links:open-writeflex', url), url).toEqual({ ok: true })
      expect(opened.splice(0), url).toEqual([{ state: 'window-7', path: piece, line }])
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a malformed, foreign or dangling link is refused with a reason and opens nothing', async () => {
  const { opened, invoke, handlers } = register()
  expect([...handlers.keys()].sort()).toEqual(['archive:passage', 'archive:search', 'links:open-writeflex'])
  expect(await invoke('links:open-writeflex', 'https://example.org')).toEqual({ ok: false, reason: 'The link does not use the writeflex scheme.' })
  expect(await invoke('links:open-writeflex', 'writeflex://open?path=%2Fno%2Fsuch%2Ffile.md&line=2')).toEqual({ ok: false, reason: 'The linked piece is not an existing file.' })
  expect(await invoke('links:open-writeflex', 42)).toEqual({ ok: false, reason: 'The link is not a valid URL.' })
  expect(opened).toEqual([])
})
