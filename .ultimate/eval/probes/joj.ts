import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Browser, Page } from 'playwright-core'
import { BUILD, PROJECT_TESTS, build, check, result } from './common.ts'

const PRIMARY = 'first 503 recovers and a move plays'
const TWICE = 'two 503s recover and a move plays'
const AWAY = 'retry waits out of view and recovers on return'
const LAZY = 'no eager games fetch'
const REDUCED = 'reduced motion stays idle'
const NORMAL = 'normal path starts once'
const FIXTURE = 'built site in Chromium'
const BOARD = '#jumpoverjump [data-joj-demo]'
const GAMES_URL = '/data/joj-games.json'
// One legal move by the first white piece. No downloaded game or media bytes are needed.
const GAMES = { games: [[[0, 7, 0, 6]]] }

const recovery = [[PRIMARY], [TWICE], [AWAY]]
const preservation = [[LAZY], [REDUCED], [NORMAL], [PROJECT_TESTS]]
export const RAW_POINTS = [...recovery, ...preservation]
export const POINTS = [...recovery, ...preservation.map((point) => [PRIMARY, ...point])]
export const CRITICAL = [BUILD, PRIMARY]
export const FEATURES = { 'Jump Over Jump replay': [PRIMARY, TWICE, AWAY, LAZY, REDUCED, NORMAL] }

type Attempt = { status: number; at: number }
type FailureBody = 'empty' | 'json error'

// Playwright's clock owns timers, but scroll/layout, IntersectionObserver and piece animations
// are native. Give the document a render opportunity after changing state or advancing time.
async function render(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => {
    const observer = new IntersectionObserver(() => { observer.disconnect(); done() })
    observer.observe(document.documentElement)
  }))
}

async function tick(page: Page, ms: number) {
  await page.clock.runFor(ms)
  await render(page)
}

async function reach(page: Page, near: boolean) {
  if (near) {
    await page.locator(BOARD).first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  } else {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  }
  await tick(page, 100)
  const reached = await page.locator(BOARD).first().evaluate((el, near) => {
    const box = el.getBoundingClientRect()
    return near ? box.top >= 0 && box.bottom <= innerHeight : box.top >= innerHeight * 2
  }, near)
  assert.ok(reached, `board did not reach the ${near ? 'visible' : 'far'} position`)
}

async function advance(page: Page, budget: number, signal: AbortSignal, done: () => boolean | Promise<boolean> = () => false) {
  for (let elapsed = 0; elapsed < budget; elapsed += 500) {
    signal.throwIfAborted()
    if (await done()) break
    await tick(page, 500)
  }
}

async function completeMove(page: Page, signal: AbortSignal) {
  const board = page.locator(BOARD).first()
  const destination = board.locator('.jd-squares [data-route="end"]')
  await advance(page, 6000, signal, () => board.locator('.jd-flying, [data-route="end"]').count().then(Boolean))
  // Web Animations finishes on the browser clock, not on Playwright's mocked timer clock.
  await destination.waitFor({ state: 'attached', timeout: 3000 })
  const y = await board.locator('.jd-piece[data-x="0"][data-y="7"]').evaluate((piece) =>
    (piece as HTMLElement).style.getPropertyValue('--y'))
  assert.equal(y, '6', 'the white piece did not reach the synthetic move destination')
}

async function withPage(
  browser: Browser, origin: string, signal: AbortSignal, failures: readonly FailureBody[], reduce: boolean,
  run: (page: Page, attempts: Attempt[]) => Promise<string | void>,
) {
  signal.throwIfAborted()
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: reduce ? 'reduce' : 'no-preference',
    serviceWorkers: 'block',
  })
  try {
    // Refuse non-fixture network requests, including external asset URLs and real clip media.
    const attempts: Attempt[] = []
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/media/')) return route.fulfill({ status: 404, body: '' })
      if (url.pathname !== GAMES_URL) return route.continue()
      const failure = failures[attempts.length]
      const status = failure ? 503 : 200
      const at = await page.evaluate(() => Date.now())
      attempts.push({ status, at })
      if (failure === 'json error') return route.fulfill({ status, json: { error: 'Service unavailable' } })
      if (failure === 'empty') return route.fulfill({ status, body: '' })
      return route.fulfill({ status, json: GAMES })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    await page.addInitScript(() => {
      localStorage.setItem('ao-intro', '1')
      // Same low-cost canvas fallback as the site's built-home browser tests.
      HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
        apply(target, canvas: HTMLCanvasElement, args) {
          if (args[0] === 'webgl' && canvas.matches('canvas.ice')) return null
          return Reflect.apply(target, canvas, args)
        },
      })
    })
    await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') })
    await page.clock.pauseAt(new Date('2025-01-01T00:01:00Z'))
    const response = await page.goto(origin, { waitUntil: 'load' })
    assert.equal(response?.status(), 200, 'built home did not load')
    await tick(page, 500)
    await page.locator('html.js-rails').waitFor({ state: 'attached' })
    return await run(page, attempts)
  } finally {
    await context.close()
  }
}

function trace(attempts: Attempt[]) {
  return attempts.map(({ status, at }) => `${status} at +${at - attempts[0].at}ms`).join(', ') || 'no requests'
}

function statuses(attempts: Attempt[], expected: number[], context = '') {
  assert.deepEqual(attempts.map(({ status }) => status), expected, `${context}${trace(attempts)}`)
}

export async function accept(_url: string, _shots: string, signal: AbortSignal, checkout: string) {
  const acceptance = result()
  if (!await build(acceptance, checkout, signal)) return acceptance
  let site: { baseUrl: string; close: () => Promise<void> } | undefined
  let browser: Browser | undefined
  try {
    if (!await check(acceptance, FIXTURE, async () => {
      // Use the installed checkout version and its matching browser, not the runner's Playwright.
      const { chromium } = createRequire(join(checkout, 'package.json'))('playwright') as typeof import('playwright-core')
      const { serveDist } = await import(pathToFileURL(join(checkout, 'app/test-support/serve-dist.ts')).href)
      site = await serveDist()
      browser = await chromium.launch({ headless: true, timeout: 15_000 })
    })) return acceptance
    const run = (name: string, failures: readonly FailureBody[], reduce: boolean, test: Parameters<typeof withPage>[5]) =>
      check(acceptance, name, () => withPage(browser!, site!.baseUrl, signal, failures, reduce, test))
    for (const [name, failures] of [[PRIMARY, ['empty']], [TWICE, ['json error', 'empty']]] as const) {
      await run(name, failures, false, async (page, attempts) => {
        await reach(page, true)
        await advance(page, 18_000, signal, () => attempts.length > failures.length)
        const expected = [...failures.map(() => 503), 200]
        statuses(attempts, expected)
        await completeMove(page, signal)
        statuses(attempts, expected)
        return trace(attempts)
      })
    }
    await run(AWAY, ['empty'], false, async (page, attempts) => {
      await reach(page, true)
      await advance(page, 6000, signal, () => attempts.length > 0)
      statuses(attempts, [503])
      await reach(page, false)
      await advance(page, 24_000, signal)
      statuses(attempts, [503], 'during the far interval: ')
      await reach(page, true)
      await advance(page, 6000, signal, () => attempts.length > 1)
      const away = 'no requests in 24s far from the board; after returning: '
      statuses(attempts, [503, 200], away)
      await completeMove(page, signal)
      statuses(attempts, [503, 200], away)
      return `${away}${trace(attempts)}`
    })
    await run(LAZY, [], false, async (page, attempts) => {
      await reach(page, false)
      await advance(page, 6000, signal)
      statuses(attempts, [])
      await reach(page, true)
      await advance(page, 6000, signal, () => attempts.length > 0)
      statuses(attempts, [200])
      return 'no requests away; one request on approach'
    })
    await run(REDUCED, [], true, async (page, attempts) => {
      await reach(page, true)
      await advance(page, 12_000, signal)
      statuses(attempts, [])
      const board = page.locator(BOARD).first()
      assert.equal(await board.locator('.jd-squares [data-route]').count(), 0)
      assert.equal(await board.locator('.jd-piece[data-x="0"][data-y="7"]').evaluate((piece) =>
        (piece as HTMLElement).style.getPropertyValue('--y')), '', 'the white piece left its opening position')
      return 'no requests or moves in 12s in view with reduced motion'
    })
    await run(NORMAL, [], false, async (page, attempts) => {
      await reach(page, true)
      await advance(page, 6000, signal, () => attempts.length > 0)
      statuses(attempts, [200])
      await completeMove(page, signal)
      await reach(page, false)
      await advance(page, 3000, signal)
      await reach(page, true)
      await advance(page, 8000, signal)
      statuses(attempts, [200])
      for (const board of await page.locator(BOARD).all()) {
        assert.equal(await board.locator('.jd-squares > i').count(), 64, 'board was initialized more than once')
      }
      return 'one request and one initialization per board, including after reapproach'
    })
    return acceptance
  } finally {
    try { await browser?.close() } finally { await site?.close() }
  }
}
