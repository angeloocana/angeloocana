import * as assert from 'remix/assert'
import { it, type TestContext } from 'remix/test'

import { whenNear } from './near.ts'

// One game card, and an IntersectionObserver the test moves by hand: `approach()` reports the card near to every
// observer still watching it, the way the browser does when a row scrolls it within a screen.
function page(t: TestContext) {
  let card = {} as Element
  let watching = new Set<{ callback: IntersectionObserverCallback, targets: Set<Element> }>()
  class FakeObserver {
    observer = { callback: (() => {}) as IntersectionObserverCallback, targets: new Set<Element>() }
    constructor(callback: IntersectionObserverCallback) { this.observer.callback = callback; watching.add(this.observer) }
    observe(el: Element) { this.observer.targets.add(el) }
    disconnect() { this.observer.targets.clear() }
  }
  let saved = { document: globalThis.document, IntersectionObserver: globalThis.IntersectionObserver }
  Object.assign(globalThis, { document: { querySelectorAll: () => [card] }, IntersectionObserver: FakeObserver })
  t.after(() => Object.assign(globalThis, saved))
  return {
    approach() {
      for (let { callback, targets } of watching) {
        if (targets.has(card)) callback([{ target: card, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      }
    },
  }
}

let settle = () => new Promise((resolve) => setImmediate(resolve))

it('starts the game on the next approach after a failed import, once', async (t) => {
  let timers = t.useFakeTimers()
  let { approach } = page(t)
  let starts = 0
  let imports = 0
  whenNear('[data-game]', new AbortController().signal, async () => {
    if (imports++ === 0) throw new Error('chunk dropped')
    return () => { starts++ }
  })

  approach()
  await settle()
  approach()
  await settle()
  assert.equal(imports, 1, 'no retry before the pause')
  timers.advance(2000)
  approach()
  await settle()
  approach()
  await settle()

  assert.equal(imports, 2)
  assert.equal(starts, 1)
})

it('never starts a game whose page unmounted during the import', async (t) => {
  let { approach } = page(t)
  let starts = 0
  let arrive!: (play: () => void) => void
  let mounted = new AbortController()
  whenNear('[data-game]', mounted.signal, () => new Promise((resolve) => { arrive = resolve }))

  approach()
  mounted.abort()
  arrive(() => { starts++ })
  await settle()

  assert.equal(starts, 0)
})

it('starts once when the card comes near twice before its code arrives', async (t) => {
  let { approach } = page(t)
  let starts = 0
  let imports = 0
  let arrive!: (play: () => void) => void
  whenNear('[data-game]', new AbortController().signal, () => { imports++; return new Promise((resolve) => { arrive = resolve }) })

  approach()
  approach()
  arrive(() => { starts++ })
  await settle()

  assert.equal(imports, 1)
  assert.equal(starts, 1)
})
