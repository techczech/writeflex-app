import { expect, test } from 'bun:test'
import { cleanUpForQuit, type QuitCleanUp } from '../../src/main/quit-clean-up'

const never = new Promise<never>(() => {})
function quit(over: Partial<QuitCleanUp> = {}) {
  const said: string[] = []
  const run = cleanUpForQuit({
    steps: [], closeSettings: async () => {}, askedAgain: never, stillWriting: () => false,
    say: (event, details) => { said.push(`${event} ${details.step ?? ''}`.trim()) }, ...over,
  })
  return { run, said }
}

test('every step finished: the app may end past held reads', async () => {
  const ran: string[] = []
  const { run, said } = quit({ steps: ['a', 'b'].map((name) => ({ name, limitMs: 50, work: async () => { await Bun.sleep(5); ran.push(name) } })) })
  expect(await run).toBe(true)
  expect(ran).toEqual(['a', 'b'])
  expect(said).toEqual([])
})

for (const [what, work, line] of [
  ['is refused', () => false, undefined],
  ['is refused later', async () => false, undefined],
  ['throws', () => { throw new Error('/Users/someone/secret.md') }, 'app.will-quit.step-failed x'],
  ['rejects', () => Promise.reject(new Error('no')), 'app.will-quit.step-failed x'],
  ['never settles', () => never, 'app.will-quit.step-timeout x'],
] as const) test(`a step that ${what}: the next ones still run, the quit goes on, and the end is an ordinary one`, async () => {
  let next = false, closed = false
  const { run, said } = quit({ steps: [{ name: 'x', limitMs: 20, work }, { name: 'y', limitMs: 20, work: () => { next = true } }], closeSettings: async () => { closed = true } })
  expect(await run).toBe(false)
  expect([next, closed]).toEqual([true, true])
  expect(said).toEqual(line ? [line] : [])
})

test('work that no step waits for, at the end: an ordinary end', async () => {
  expect(await quit({ stillWriting: () => true }).run).toBe(false)
})

test('settings that cannot be closed: said, and an ordinary end', async () => {
  const { run, said } = quit({ closeSettings: () => { throw new Error('no') } })
  expect(await run).toBe(false)
  expect(said).toEqual(['settings.close.failed'])
})

test('settings still being saved are waited for until the writer quits again', async () => {
  let again!: () => void
  const { run } = quit({ closeSettings: () => never, askedAgain: new Promise<void>((resolve) => { again = resolve }) })
  expect(await Promise.race([run, Bun.sleep(60).then(() => 'waiting')])).toBe('waiting')
  again()
  expect(await run).toBe(false)
})
