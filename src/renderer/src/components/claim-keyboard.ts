const ARRIVAL_CHECKS = 8
const RETRY_MS = 40

/** Focus a newly raised filter, allowing the outgoing reader to finish losing focus. */
export function claimKeyboard(element: HTMLInputElement | null): () => void {
  const modal = document.activeElement?.closest('[role="dialog"][aria-modal="true"]')
  if (!element || (modal && !modal.contains(element))) return () => {}

  const paper = element.closest('.reading-room-paper')
  const transient = (active: Element | null): boolean =>
    active === null || active === document.body || active === document.documentElement
    || (paper !== null && active.matches('.reading-room-document.hidden iframe') && paper.contains(active))

  let live = true
  let delivered = false
  let remaining = ARRIVAL_CHECKS
  let timer: number | undefined
  let frame: number | undefined

  const retire = (): void => {
    if (!live) return
    live = false
    if (timer !== undefined) window.clearTimeout(timer)
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    document.removeEventListener('focusin', focusChanged, true)
    document.removeEventListener('pointerdown', retire, true)
    document.removeEventListener('keydown', keyPressed, true)
  }
  const focusChanged = (event: FocusEvent): void => {
    if (event.target instanceof Element && event.target !== element && !transient(event.target)) retire()
  }
  const keyPressed = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') retire()
  }

  const deliver = (): void => {
    if (!live) return
    if (!element.isConnected) {
      retire()
      return
    }
    if (document.activeElement === element) {
      delivered = true
      return
    }
    element.focus()
    // An effect of focusing can itself move focus or tear down the view.
    if (live && !delivered && element.isConnected && document.activeElement === element) {
      delivered = true
      element.select()
    }
  }

  const checkArrival = (): void => {
    if (!live) return
    const active = document.activeElement
    if (active !== element && !transient(active)) {
      retire()
      return
    }
    deliver()
    if (!live) return
    if (--remaining === 0) retire()
    else timer = window.setTimeout(checkArrival, RETRY_MS)
  }

  document.addEventListener('focusin', focusChanged, true)
  document.addEventListener('pointerdown', retire, true)
  document.addEventListener('keydown', keyPressed, true)
  deliver()
  // Hiding the reader can reset focus to body after the initial focus succeeds.
  if (live) frame = window.requestAnimationFrame(checkArrival)
  return retire
}
