import type { Page } from 'playwright'

// The pointer's ring (app/ui/public/cursor.ts). Call watchRing before the page loads and ringReady before
// the first move: the home page loads the ring's script after its first paint, and a move before it runs
// is lost.
export let watchRing = (page: Page) => page.addInitScript(() => {
  document.addEventListener('load', (event) => {
    if ((event.target as HTMLScriptElement).src?.includes('/cursor.')) (window as Window & { ringReady?: boolean }).ringReady = true
  }, true)
})
export let ringReady = (page: Page) => page.waitForFunction(() => (window as Window & { ringReady?: boolean }).ringReady)

// what the ring shows: on, its mode and label, and where it is (null before its first frame)
export let ring = (page: Page) => page.locator('.cur').evaluate((el: HTMLElement) => {
  let at = el.style.transform ? new DOMMatrixReadOnly(el.style.transform) : null
  return { on: el.dataset.on ?? null, mode: el.dataset.mode ?? null, label: el.textContent, x: at?.e ?? null, y: at?.f ?? null }
})

// Waits until the ring has caught up with the pointer at x, y (within half a pixel), for at most a second:
// it eases there by elapsed time, so even a slow frame rate gets it there long before.
export let ringReaches = (page: Page, x: number, y: number) => page.waitForFunction(({ x, y }) => {
  let transform = document.querySelector<HTMLElement>('.cur')!.style.transform
  let at = transform ? new DOMMatrixReadOnly(transform) : null
  return at && Math.abs(at.e - x) < 0.5 && Math.abs(at.f - y) < 0.5
}, { x, y }, { timeout: 1000 })
