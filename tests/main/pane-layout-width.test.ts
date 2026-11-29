import { expect, test } from 'bun:test'
import { chromium } from 'playwright'
import { isolatedBrowserTest } from '../helpers/isolated-browser-test'
import { normaliseLeftPaneTab } from '../../src/renderer/src/app/pane-layout'

// The isolated browser child must register only the browser case.
if (process.env.WRITEFLEX_BROWSER_TEST_CHILD !== import.meta.path) {
  test('a saved layout whose left tab was the old Tabs tab opens on Files', () => {
    expect(normaliseLeftPaneTab('open')).toBe('files')
    expect(normaliseLeftPaneTab('outline')).toBe('outline')
    expect(normaliseLeftPaneTab('search')).toBe('search')
    expect(normaliseLeftPaneTab('files')).toBe('files')
    expect(normaliseLeftPaneTab(undefined)).toBe('files')
    expect(normaliseLeftPaneTab('nonsense')).toBe('files')
  })
}

// Exercise the real hook, React state, pointer listeners and browser storage together.
// The in-memory entry needs no app, fixture files or additional dependencies.
const harness = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { usePaneLayout, rightPaneTabsFor } from '../../src/renderer/src/app/pane-layout'
const host = document.createElement('div')
document.body.append(host)
let root
let pane
let deps
function Harness() {
  pane = usePaneLayout(deps)
  return createElement('div', { style: { width: pane.rightPaneWidth } })
}
const render = () => flushSync(() => root.render(createElement(Harness)))
const snapshot = () => ({
  tab: pane.rightTab, width: pane.rightPaneWidth, collapsed: pane.rightPaneCollapsed,
  leftWidth: pane.leftPaneWidth, leftCollapsed: pane.leftPaneCollapsed,
  ordinaryStored: localStorage.getItem('wf:rightPaneWidth'),
  scratchpadStored: localStorage.getItem('wf:scratchpadPaneWidth'),
})
const prepare = (saved = {}) => {
  if (root) flushSync(() => root.unmount())
  localStorage.clear()
  for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value)
  // At 1200px App's take-turns planner closes the left when the right is shown (R3).
  deps = { initialCollapsed: { left: true, right: false }, viewportWidth: 1200, scratchpadDocked: false, guideShown: false, onRightTabOpened() {} }
  root = createRoot(host)
}
window.paneWidthHarness = {
  prepare,
  mount: render,
  snapshot,
  reset(saved = {}) { prepare(saved); render(); return snapshot() },
  openLeft() { flushSync(() => pane.openLeftTab('files')); return snapshot() },
  mode(docked, viewportWidth = 1200) { deps = { ...deps, scratchpadDocked: docked, viewportWidth }; render(); return snapshot() },
  open(tab) { flushSync(() => pane.openRightTab(tab)); return snapshot() },
  collapse() { flushSync(() => pane.collapseRightPane()); return snapshot() },
  cycle(direction) { flushSync(() => pane.cycleRightTab(direction, rightPaneTabsFor(deps.guideShown, deps.scratchpadDocked))); return snapshot() },
  begin() { pane.startPaneResize('right')({ clientX: 600, preventDefault() {} }) },
  move(x) { flushSync(() => window.dispatchEvent(new PointerEvent('pointermove', { clientX: x }))); return snapshot() },
  end() { window.dispatchEvent(new PointerEvent('pointerup')); return snapshot() },
}
`

type WidthSnapshot = {
  tab: string; width: number; collapsed: boolean
  leftWidth: number; leftCollapsed: boolean
  ordinaryStored: string | null; scratchpadStored: string | null
}
type WidthHarness = {
  prepare: (saved?: Record<string, string>) => void
  mount: () => void
  snapshot: () => WidthSnapshot
  openLeft: () => WidthSnapshot
  reset: (saved?: Record<string, string>) => WidthSnapshot
  mode: (docked: boolean, viewportWidth?: number) => WidthSnapshot
  open: (tab: string) => WidthSnapshot
  collapse: () => WidthSnapshot
  cycle: (direction: 1 | -1) => WidthSnapshot
  begin: () => void
  move: (x: number) => WidthSnapshot
  end: () => WidthSnapshot
}

isolatedBrowserTest(import.meta.path, 'pane widths restore and resize through unavailable storage, keeping the Scratchpad cap and drag destination', async () => {
  const result = await Bun.build({
    entrypoints: [import.meta.path], target: 'browser', format: 'iife',
    plugins: [{ name: 'pane-width-hook-fixture', setup(build) {
      build.onLoad({ filter: /pane-layout-width\.test\.ts$/ }, () => ({ contents: harness, loader: 'tsx' }))
    } }],
  })
  expect(result.success).toBe(true)
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    try {
      // An origin is required for localStorage; serve only this synthetic empty document.
      await page.route('http://pane-width.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }))
      await page.goto('http://pane-width.test/')
      await page.addScriptTag({ content: await result.outputs[0].text() })
      const receipts = await page.evaluate(() => {
        // Fixture methods are browser-bundled; no input, app or content service is mocked.
        const h = (window as unknown as { paneWidthHarness: WidthHarness }).paneWidthHarness
        const initial = h.reset()
        const floating = h.open('scratchpad')
        const docked = h.mode(true)
        h.begin(); const resizing = h.move(660); const resized = h.end()
        const collapsedMode = h.mode(false)
        const redocked = h.mode(true)
        const agent = h.open('agent')
        h.begin(); h.move(560); const agentResized = h.end()
        h.open('scratchpad'); const capped = h.mode(true, 700)
        h.begin(); const capNoDrag = h.end()
        const expanded = h.mode(true)
        h.collapse(); const cycled = h.cycle(1); const cycledBack = h.cycle(-1)
        h.begin(); const switchedDuringDrag = h.open('agent'); const movedAfterSwitch = h.move(620); const finishedAfterSwitch = h.end()
        const scratchpadAfterSwitch = h.open('scratchpad')
        h.begin(); h.move(2000); const minimum = h.end()
        h.begin(); h.move(-2000); const maximum = h.end()
        const tinyCap = h.mode(true, 200)
        const restored = h.mode(true)
        const reloadedAgent = h.reset({ 'wf:leftPaneWidth': '310', 'wf:rightPaneWidth': '410', 'wf:scratchpadPaneWidth': '465' })
        h.mode(true); const reloadedScratchpad = h.open('scratchpad')
        const reloadedFloating = h.mode(false)
        const invalidSaved = h.reset({ 'wf:leftPaneWidth': '199', 'wf:rightPaneWidth': 'NaN', 'wf:scratchpadPaneWidth': '561' })
        h.mode(true)
        const invalidSavedScratchpad = h.open('scratchpad')
        return { initial, floating, docked, resizing, resized, collapsedMode, redocked, agent, agentResized, capped, capNoDrag, expanded, cycled, cycledBack, switchedDuringDrag, movedAfterSwitch, finishedAfterSwitch, scratchpadAfterSwitch, minimum, maximum, tinyCap, restored, reloadedAgent, reloadedScratchpad, reloadedFloating, invalidSaved, invalidSavedScratchpad }
      })
      expect(receipts.initial).toMatchObject({ tab: 'versions', width: 340 })
      expect(receipts.floating).toMatchObject({ tab: 'versions', width: 340 }) // the Scratchpad tab exists only while docked (R6)
      // R3/R7: the editor keeps 55% (Dominik, 6 Nov; sidebars-take-turns.test.ts).
      expect(receipts.docked).toMatchObject({ width: 540 })
      expect(receipts.resizing).toMatchObject({ width: 480, scratchpadStored: null, ordinaryStored: null })
      expect(receipts.resized).toMatchObject({ width: 480, scratchpadStored: '480', ordinaryStored: null })
      expect(receipts.collapsedMode.width).toBe(340)
      expect(receipts.redocked.width).toBe(480)
      expect(receipts.agent.width).toBe(340)
      expect(receipts.agentResized).toMatchObject({ width: 380, ordinaryStored: '380', scratchpadStored: '480' })
      expect(receipts.capped).toMatchObject({ width: 315, scratchpadStored: '480' })
      expect(receipts.capNoDrag).toMatchObject({ width: 315, scratchpadStored: '480' })
      expect(receipts.expanded.width).toBe(480)
      expect(receipts.cycled).toMatchObject({ tab: 'versions', width: 380, collapsed: false })
      expect(receipts.cycledBack).toMatchObject({ tab: 'scratchpad', width: 480 })
      expect(receipts.switchedDuringDrag.width).toBe(380)
      expect(receipts.movedAfterSwitch.width).toBe(380)
      expect(receipts.finishedAfterSwitch).toMatchObject({ ordinaryStored: '380', scratchpadStored: '460' })
      expect(receipts.scratchpadAfterSwitch.width).toBe(460)
      expect(receipts.minimum).toMatchObject({ width: 200, scratchpadStored: '200' })
      expect(receipts.maximum).toMatchObject({ width: 540, scratchpadStored: '540' })
      expect(receipts.tinyCap).toMatchObject({ width: 90, scratchpadStored: '540' })
      expect(receipts.restored.width).toBe(540)
      expect(receipts.reloadedAgent).toMatchObject({ leftWidth: 310, width: 410 })
      expect(receipts.reloadedScratchpad.width).toBe(465)
      expect(receipts.reloadedFloating.width).toBe(410)
      expect(receipts.invalidSaved).toMatchObject({ leftWidth: 268, width: 340 })
      expect(receipts.invalidSavedScratchpad.width).toBe(540)

      const storageFailures = await page.evaluate(() => {
        const h = (window as unknown as { paneWidthHarness: WidthHarness }).paneWidthHarness
        function withStorageFailure<T>(target: object, key: string, fault: PropertyDescriptor, run: () => T): T {
          const original = Object.getOwnPropertyDescriptor(target, key)!
          Object.defineProperty(target, key, fault)
          try { return run() } finally { Object.defineProperty(target, key, original) }
        }

        h.reset({ 'wf:rightPaneWidth': '410', 'wf:scratchpadPaneWidth': '465' })
        h.mode(true)
        h.open('scratchpad')
        const attempts: [string, string][] = []
        const write = withStorageFailure(Storage.prototype, 'setItem', {
          value(key: string, value: string) {
            attempts.push([key, value])
            throw new DOMException('Fixture write rejected', 'QuotaExceededError')
          },
        }, () => {
          h.begin()
          const cursorDuringDrag = document.body.style.cursor
          const moved = h.move(645)
          const released = h.end()
          const cursorAfterRelease = document.body.style.cursor
          const afterStrayMove = h.move(710)
          h.end()
          const ordinary = h.open('agent')
          const returned = h.open('scratchpad')
          return { cursorDuringDrag, moved, released, cursorAfterRelease, afterStrayMove, ordinary, returned }
        })

        const failRead = () => { throw new DOMException('Fixture read blocked', 'SecurityError') }
        const read = [
          { target: window, key: 'localStorage', fault: { get: failRead } },
          { target: Storage.prototype, key: 'getItem', fault: { value: failRead } },
        ].map(({ target, key, fault }) => {
          h.prepare({ 'wf:leftPaneWidth': '310', 'wf:rightPaneWidth': '410', 'wf:scratchpadPaneWidth': '465' })
          try {
            withStorageFailure(target, key, fault, h.mount)
          } catch (error) {
            return { key, mountError: String(error) }
          }
          const mounted = h.snapshot()
          h.mode(true, 1800)
          const leftOpened = h.openLeft()
          const docked = h.open('scratchpad')
          return { key, mounted, leftOpened, docked }
        })
        return { attempts, write, read }
      })
      expect(storageFailures.attempts).toEqual([['wf:scratchpadPaneWidth', '420']])
      expect(storageFailures.write).toMatchObject({
        cursorDuringDrag: 'col-resize',
        moved: { width: 420, scratchpadStored: '465' },
        released: { width: 420, scratchpadStored: '465' },
        cursorAfterRelease: '',
        afterStrayMove: { width: 420, scratchpadStored: '465' },
        ordinary: { tab: 'agent', width: 410 },
        returned: { tab: 'scratchpad', width: 420 },
      })
      expect(storageFailures.read).toMatchObject(['localStorage', 'getItem'].map(key => ({
        key,
        mounted: { tab: 'versions', leftWidth: 268, width: 340 },
        leftOpened: { leftCollapsed: false, leftWidth: 268 },
        docked: { tab: 'scratchpad', collapsed: false, width: 560 },
      })))
    } finally { await page.close() }
  } finally { await browser.close() }
}, 20_000)
