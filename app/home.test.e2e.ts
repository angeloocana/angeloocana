// The home page in a real browser, against the built site in dist/ (run `npm run test:browser`, which builds
// first). Media is not in git, so /media answers 404 here; tests that need playback make their own video.
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import type { Locator, Page } from 'playwright'

import catalog from './content/clips.json' with { type: 'json' }
import { watchCspViolations } from './test-support/csp-violations.ts'
import { ring, ringReaches, ringReady, watchRing } from './test-support/cursor-ring.ts'
import { serveDist } from './test-support/serve-dist.ts'
import type { ClipData } from './ui/public/clip-card.ts'
import { COLORS, LIMITS } from './ui/public/pool-tiles-domain.ts'

// A playable clip for the tests: media is not in git, and the test browser (Playwright's Chromium) plays
// no H.264, so the browser records a half-second WebM of a canvas once, and every /media/ video request
// gets it. Nothing is written to disk.
async function recordClip(page: Page): Promise<Buffer> {
  await page.goto('about:blank')
  let bytes = await page.evaluate(async () => {
    let canvas = document.createElement('canvas')
    canvas.width = 54
    canvas.height = 96
    let g = canvas.getContext('2d')!
    let recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: 'video/webm;codecs=vp8' })
    let parts: Blob[] = []
    recorder.ondataavailable = (event) => parts.push(event.data)
    let n = 0
    let draw = setInterval(() => { g.fillStyle = n++ % 2 ? '#2a6f7a' : '#7a2a6f'; g.fillRect(0, 0, 54, 96) }, 50)
    recorder.start()
    await new Promise((resolve) => setTimeout(resolve, 600))
    recorder.stop()
    await new Promise((resolve) => (recorder.onstop = resolve))
    clearInterval(draw)
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
  })
  return Buffer.from(bytes)
}

async function serveClipVideo(page: Page) {
  let clip = await recordClip(page)
  await page.route('**/media/**/*.mp4*', (route) => route.fulfill({ body: clip, contentType: 'video/webm' }))
}

// Real, decodable images without the private media folder.
let screenImage = { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="120"><rect width="60" height="120" fill="lime"/></svg>' }
let serveScreens = (page: Page) => page.route('**/media/t2f/*.webp*', (route) => route.fulfill(screenImage))

let waitForPlayingClip = (page: Page, selector: string) => page.waitForFunction((selector) => {
  return [...document.querySelectorAll<HTMLVideoElement>(selector)].some((video) => !video.paused && video.currentTime > 0)
}, selector, { timeout: 8000 })

// A returning visitor by default, without the title card. Use the site's no-WebGL fallback
// instead of rendering ice in software unless the test needs the unmodified canvas.
let open = async (page: Page, path: string, { webgl = false, firstVisit = false } = {}) => {
  await page.addInitScript(({ webgl, firstVisit }) => {
    if (!firstVisit) {
      try { localStorage.setItem('ao-intro', '1') } catch {}
    }
    if (!webgl) {
      let getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = new Proxy(getContext, {
        apply(target, canvas: HTMLCanvasElement, args) {
          if (args[0] === 'webgl' && canvas.matches('canvas.ice')) return null
          return Reflect.apply(target, canvas, args)
        },
      })
    }
  }, { webgl, firstVisit })
  let response = await page.goto(path, { waitUntil: 'load' })
  await page.waitForSelector('html.js-rails', { state: 'attached' })
  return response
}
let scrollTo = (page: Page, id: string) => page.evaluate((id) => document.getElementById(id)!.scrollIntoView({ behavior: 'instant' }), id)
// the card at the start of a row: where its first card sits when the row is not scrolled
let cardAtStart = ({ row, expected }: { row: string; expected?: string }) => {
  let track = document.querySelector<HTMLElement>(`#${row} [data-rail-track]`)
  if (!track) return
  let cards = ([...track.children] as HTMLElement[]).filter((el) => el.offsetWidth)
  if (!cards.length) return
  let start = track.getBoundingClientRect().left + cards[0].offsetLeft - track.offsetLeft
  let id = cards.find((el) => Math.abs(el.getBoundingClientRect().left - start) < 8)?.id
  return expected === undefined || id === expected ? id : undefined
}
let firstCard = (page: Page, row: string) => page.evaluate(cardAtStart, { row })
let waitForFirstCard = (page: Page, row: string, expected: string) => page.waitForFunction(cardAtStart, { row, expected })

let currentChapters = (page: Page) => page.locator('[data-chapter-link][aria-current]').evaluateAll((links) =>
  links.map((link) => [link.getAttribute('data-chapter-link'), link.getAttribute('aria-current')]))
async function checkChapter(page: Page, id: string) {
  await page.locator(`[data-chapter-link="${id}"][aria-current="location"]`).waitFor({ state: 'attached', timeout: 3000 })
  assert.deepEqual(await currentChapters(page), [[id, 'location']])
}
let waitForFlagHashes = (page: Page, hash: string) => page.waitForFunction((hash) => {
  let flags = [...document.querySelectorAll<HTMLAnchorElement>('.lang-card')]
  return flags.length === 2 && flags.every((flag) => flag.hash === hash)
}, hash)
let waitForClip = (page: Page, flag: string, clip: string) => page.waitForFunction(({ flag, clip }) => {
  let track = document.querySelector<HTMLElement>('#outside [data-rail-track]')!
  let target = document.getElementById(clip)
  let link = document.querySelector<HTMLAnchorElement>(flag)
  if (!target || track.classList.contains('is-jumping') || link?.hash !== `#${clip}`) return false
  let row = track.getBoundingClientRect()
  let box = target.getBoundingClientRect()
  return Math.min(row.right, box.right) - Math.max(row.left, box.left) >= box.width / 2
}, { flag, clip }, { timeout: 6000 })

// A hobby chip, the way a visitor reaches it: on a phone the chips scroll sideways in their own strip, and one
// out of sight there is brought into view along it, then pressed where it shows. Left to Playwright, the
// click scrolled the page as well, and on a busy machine that took the page off the row. It waits for the
// page's scripts (a language switch has just loaded a new page) and for the career row above to finish
// easing to its height (--lift, rails/rows.ts: once the page is at rest, it moves what follows), and keeps
// the chip on screen meanwhile.
async function pressChip(page: Page, selector: string) {
  await page.waitForFunction(() => document.documentElement.classList.contains('js-rails'))
  let at = await page.locator(selector).first().evaluate((el) => new Promise<{ x: number; y: number }>((done) => {
    let strip = el.closest<HTMLElement>('.clip-chips')!
    let career = document.querySelector<HTMLElement>('#career')!
    let careerRail = career.querySelector<HTMLElement>('[data-rail-track]')!
    let last = ''
    let still = 0
    let tick = () => {
      let box = el.getBoundingClientRect()
      if (box.top < 60 || box.bottom > innerHeight) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      strip.scrollLeft += el.getBoundingClientRect().left - strip.getBoundingClientRect().left - 16
      box = el.getBoundingClientRect()
      let lift = parseFloat(career.style.getPropertyValue('--lift')) || 0
      let eased = Math.abs(parseFloat(getComputedStyle(careerRail).marginBottom) + lift) < 1
      let now = `${box.x},${box.y}`
      still = eased && now === last ? still + 1 : 0
      last = now
      if (still >= 5) done({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
      else requestAnimationFrame(tick)
    }
    tick()
  }))
  await page.mouse.click(at.x, at.y)
}

async function pickTravel(page: Page, flag: string) {
  await scrollTo(page, 'outside')
  await pressChip(page, '#outside [data-rail-cat="travel"]')
  await page.waitForSelector('#outside [data-rail-cat="travel"][aria-pressed="true"]')
  // The chip jumps to the first Travel clip in the shuffled rail, even if another clip shares its view.
  let clip = (await page.locator('#outside [data-rail-track] [data-cat="travel"]').first().getAttribute('id'))!
  await waitForClip(page, flag, clip)
  assert.equal(new URL(page.url()).hash, `#${clip}`)
  return clip
}

async function carryClip(page: Page, clip: string, flag: string, url: RegExp) {
  await page.click(flag)
  await page.waitForURL(url)
  assert.equal(new URL(page.url()).hash, `#${clip}`)
  await waitForClip(page, `.lang-card:not(${flag})`, clip)
}

// The page's other language opened at a #clip-… gets that clip dealt last, after every Travel clip: the clip
// is not in the page, the row has to load it and the browser has to clamp its scroll to reach it.
async function dealLinkedLast(page: Page) {
  await page.route('**/data/clips.json', async (route) => {
    let hash = new URL(route.request().frame().url()).hash
    if (!hash.startsWith('#clip-')) return route.continue()
    let response = await route.fetch()
    let json = await response.json() as { clips: { id: string; cat: string; score: number }[] }
    let linked = json.clips.find((clip) => `#clip-${clip.id}` === hash)!
    let tail = [...json.clips.filter((clip) => clip.cat === 'travel' && clip !== linked), linked]
    tail.forEach((clip, i) => { clip.score = -25 * (i + 1) })
    await route.fulfill({ response, json })
  })
}
let allClips = (page: Page) => page.waitForFunction(() => {
  let track = document.querySelector<HTMLElement>('#outside [data-rail-track]')!
  return track.querySelectorAll('[data-clip]').length === Number(track.dataset.total)
})
// where a row comes to rest: its scroll unchanged over five frames (snapping included)
let resting = (page: Page, row: string) => page.evaluate((row) => new Promise<number>((done) => {
  let track = document.querySelector<HTMLElement>(`#${row} [data-rail-track]`)!
  let last = -1
  let still = 0
  let tick = () => {
    still = track.scrollLeft === last ? still + 1 : 0
    last = track.scrollLeft
    if (still >= 5) done(last)
    else requestAnimationFrame(tick)
  }
  tick()
}), row)
let frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

// Posts has a counter and all its cards are present in the built HTML. At this viewport the start
// shows one post and a sliver of the next; further along the row, multiple posts fit.
async function openPosts(page: Page, path: string) {
  await page.setViewportSize({ width: 920, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, path)
  await scrollTo(page, 'posts')
  return page.locator('#posts [data-rail-track]')
}
let postRailView = (track: Locator) => track.evaluate((el) => {
  let row = el.getBoundingClientRect()
  let cards = [...el.querySelectorAll(':scope > .post-card')]
  let visible = cards.flatMap((card, i) => {
    let box = card.getBoundingClientRect()
    let overlap = Math.min(row.right, box.right) - Math.max(row.left, box.left)
    return overlap / box.width >= 0.6 ? [i + 1] : []
  })
  return { visible, total: cards.length }
})
// Wait for a real scroll event so the live region's debounce is armed before advancing the clock.
let scrollRail = (track: Locator, fraction: number) => track.evaluate((el, fraction) => new Promise<void>((done) => {
  el.addEventListener('scroll', () => done(), { once: true })
  el.scrollTo({ left: (el.scrollWidth - el.clientWidth) * fraction, behavior: 'instant' })
}), fraction)

// Pause before navigation so loading the page and its scripts doesn't spend any of the flight delay.
async function openHero(page: Page, { firstVisit = false } = {}) {
  let time = Date.now()
  await page.clock.install({ time })
  await page.clock.pauseAt(time + 60_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/', { firstVisit })
  await page.evaluate(async () => { await document.fonts.ready })
  let route = page.locator('[data-flight]')
  let state = () => route.getAttribute('data-flight')
  let at = async (ms: number) => page.clock.runFor(ms - await page.evaluate(() => performance.now()))
  return { route, state, at }
}

// Wait for the browser to deliver intersections after scrolling, accounting for the fixed menu.
let flightIntersection = (route: Locator) => route.evaluate((el) => new Promise<number>((done) => {
  let observer = new IntersectionObserver(([entry]) => {
    observer.disconnect()
    done(entry.intersectionRatio)
  }, { rootMargin: '-64px 0px 0px' })
  observer.observe(el)
}))

// The Tic Tac Toe board, on Playwright's clock: time flows until half the board is on screen and the AI has
// opened its first game (two seconds later), then stops, so each move after that lands only when the test
// runs the clock past its timer (1 s for the AI's reply, 2 s for a new game's opening).
async function openTicTacToe(page: Page) {
  await page.clock.install()
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/')
  let board = page.locator('#tictactoe [data-ttt]')
  let words = JSON.parse((await board.getAttribute('data-words'))!) as { thinking: string; yourMove: string; x: string; o: string; empty: string }
  let status = board.locator('[data-ttt-status]')
  assert.equal(await board.locator(`[data-ttt-cell][aria-label$=": ${words.x}"]`).count(), 0)
  await board.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await board.locator(`[data-ttt-cell][aria-label$=": ${words.x}"]`).waitFor({ timeout: 8000 })
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 20))
  let cells = board.locator('[data-ttt-cell]')
  // each square's mark, read from its name ("Row 1, column 1: X")
  let marks = () => cells.evaluateAll((list, words) => list.map((cell) => {
    let mark = cell.getAttribute('aria-label')!.split(': ').pop()
    return mark === words.x ? 'X' : mark === words.o ? 'O' : mark === words.empty ? '' : `?${mark}`
  }), words)
  let state = async () => ({ marks: await marks(), status: await status.textContent() })
  return { board, cells, words, marks, state, status }
}
let count = (marks: string[], mark: string) => marks.filter((m) => m === mark).length

// The pool tile designer in More projects, brought into view along its row and built (its tiles appear once
// it comes near). Each tile's colour is read from its name ("Row 1, column 1: White"), in the page's words.
async function openPool(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size)
  await open(page, '/')
  let pool = page.locator('#more-projects [data-pool]')
  await pool.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }))
  await resting(page, 'more-projects')
  let tiles = pool.locator('[data-pool-grid] > button')
  await tiles.first().waitFor()
  let words = JSON.parse((await pool.getAttribute('data-words'))!) as { cell: string; names: string[] }
  let name = (color: string) => words.names[COLORS.indexOf(color)]
  let colors = () => tiles.evaluateAll((list) => list.map((tile) => tile.getAttribute('aria-label')!.split(': ').pop()!))
  let tile = (x: number, y: number) => pool.locator(`[data-pool-grid] > button[data-x="${x}"][data-y="${y}"]`)
  return { pool, tiles, words, name, colors, tile }
}

describe('home page in a browser', () => {
  it('boots the static home and its offline fallback under the shipped CSP', async (t) => {
    let page = await t.serve(await serveDist())
    let violations = await watchCspViolations(page)
    for (let path of ['/', '/pt/', '/offline-plugin-app-shell-fallback/']) {
      let response = await open(page, path, { webgl: true })
      assert.ok(response?.headers()['content-security-policy'], path)
      assert.ok(await page.evaluate(() => document.documentElement.classList.contains('cin-seen')), 'the hashed intro ran')
    }
    assert.deepEqual(violations, [])
  })

  it('lights only the menu link whose section has passed the middle of the screen', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 720 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await open(page, '/')
    await page.evaluate(async () => { await document.fonts.ready })
    assert.equal(await page.evaluate(() => scrollY), 0)
    assert.deepEqual(await currentChapters(page), [])

    let chapters = await page.locator('[data-chapter-link]').evaluateAll((links: HTMLAnchorElement[]) =>
      links.map((link) => link.hash.slice(1)))
    assert.ok(chapters.length > 1)
    for (let [i, id] of chapters.entries()) {
      let position = (offset: number) => page.locator(`#${id}`).evaluate((el, offset) => {
        window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - innerHeight / 2 - offset, behavior: 'instant' })
        return el.getBoundingClientRect().top - innerHeight / 2
      }, offset)
      // Both sides of the crossing, without the scroll clamping at the bottom for Contact.
      assert.ok(await position(24) > 0, `${id} has not crossed the middle`)
      await frames(page)
      assert.deepEqual(await currentChapters(page), i ? [[chapters[i - 1], 'location']] : [], `before ${id}`)
      let offset = await position(-24)
      assert.ok(Math.abs(offset + 24) < 2, `${id} crossed the middle without clamping (${offset}px)`)
      await checkChapter(page, id)
    }
  })

  it('lights Contact at the very bottom even when the footer is below the middle', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 1600 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await open(page, '/')
    await page.evaluate(async () => { await document.fonts.ready })
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await page.waitForFunction(() => Math.abs(document.documentElement.scrollHeight - innerHeight - scrollY) < 1)
    let belowMiddle = await page.locator('#contact').evaluate((el) => el.getBoundingClientRect().top - innerHeight / 2)
    assert.ok(belowMiddle > 0, `the footer never reached the middle (${belowMiddle}px)`)
    await checkChapter(page, 'contact')
  })

  it('keeps the section, and the job, when the language changes', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'learning')
    await waitForFlagHashes(page, '#learning')
    await page.click('.lang-pt')
    await page.waitForURL('**/pt/#learning')
    // the page scrolls there smoothly (base.css): it lands within a couple of seconds
    await page.waitForFunction(() => Math.abs(document.getElementById('learning')!.getBoundingClientRect().top) < 120, null, { timeout: 4000 })

    // a job picked in the career: the other language opens with that job as the row's first card
    await scrollTo(page, 'career')
    await page.click('#career a[href="#job-kinaxis"]')
    await waitForFlagHashes(page, '#job-kinaxis')
    await page.click('.lang-en')
    await page.waitForURL(/\/#job-kinaxis$/)
    await waitForFirstCard(page, 'career', 'job-kinaxis')
  })

  it('keeps the clip in view when the language changes, both ways', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    // Deal the incoming clip last so the browser clamps its scroll. Put the next Travel pick close
    // enough that the old hash clip stays visible after the visitor asks to carry a different one.
    await page.route('**/data/clips.json', async (route) => {
      let hash = new URL(route.request().frame().url()).hash
      if (!hash.startsWith('#clip-')) return route.continue()
      let response = await route.fetch()
      let json = await response.json() as { clips: { id: string; cat: string; score: number }[] }
      let linked = json.clips.find((clip) => `#clip-${clip.id}` === hash)!
      let nature = json.clips.find((clip) => clip.id === 'cbb1ca253')!
      let tail = [...json.clips.filter((clip) => clip.cat === 'travel' && clip !== linked), nature, linked]
      tail.forEach((clip, i) => { clip.score = -25 * (i + 1) })
      await route.fulfill({ response, json })
    })
    let track = page.locator('#outside [data-rail-track]')
    let atEnd = () => track.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft < 2)
    await open(page, '/')
    let first = await pickTravel(page, '.lang-pt')
    await carryClip(page, first, '.lang-pt', /\/pt\/#clip-/)
    assert.ok(await atEnd(), 'the Portuguese rail reached its scroll limit')
    let second = await pickTravel(page, '.lang-en')
    assert.notEqual(second, first)
    assert.equal(await track.evaluate((el, id) => {
      let row = el.getBoundingClientRect()
      let box = document.getElementById(id)!.getBoundingClientRect()
      return Math.min(row.right, box.right) - Math.max(row.left, box.left) >= box.width / 2
    }, first), true, 'the previous clip is still in view')
    await carryClip(page, second, '.lang-en', /\/#clip-/)
    assert.ok(await atEnd(), 'the English rail reached its scroll limit')
    await carryClip(page, second, '.lang-pt', /\/pt\/#clip-/)

    // A horizontal wheel gesture moves away from the hash clip; the flag follows the first clip there.
    await track.hover()
    let delta = await track.evaluate((el) => document.getElementById('clip-h-ice')!.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft - el.scrollLeft)
    await page.mouse.wheel(delta, 0)
    await waitForClip(page, '.lang-en', 'clip-h-ice')
  })

  it('works at phone width: the menu, More, Career sideways, and the switch keeps a job and a clip', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, '/')
    // the menu: two sections and More; More opens the rest, a pick goes there and closes it
    let toggle = page.locator('.menu-toggle')
    assert.equal(await toggle.isVisible(), true)
    assert.equal(await page.locator('#menu-more a[data-chapter-link="learning"]').isVisible(), false)
    await toggle.click()
    assert.equal(await page.locator('.menu-drop').evaluate((d) => (d as HTMLDetailsElement).open), true)
    await page.locator('#menu-more a[data-chapter-link="learning"]').click()
    assert.equal(await page.locator('.menu-drop').evaluate((d) => (d as HTMLDetailsElement).open), false)
    await page.waitForFunction(() => Math.abs(document.getElementById('learning')!.getBoundingClientRect().top) < 120, null, { timeout: 4000 })
    await checkChapter(page, 'learning')
    assert.equal(await toggle.getAttribute('data-current'), '')
    // Escape closes it and gives the focus back to the button
    await toggle.click()
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.activeElement?.matches('.menu-toggle')), true)

    // Career scrolls sideways, a card at a time; the hero's Shopify tile lands on the job itself
    await scrollTo(page, 'career')
    await checkChapter(page, 'career')
    assert.equal(await toggle.getAttribute('data-current'), null)
    let track = page.locator('#career [data-rail-track]')
    assert.ok(await track.evaluate((el) => el.scrollWidth > el.clientWidth * 3), 'the career is a sideways row')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.click('.tile-career .tile-link')
    await page.waitForFunction(() => location.hash === '#job-shopify')
    await waitForFirstCard(page, 'career', 'job-shopify')
    await scrollTo(page, 'career')
    await waitForFlagHashes(page, '#job-shopify')

    // Move one job along, without picking a link. Both flags follow the scroll, not the address.
    await track.evaluate((el) => {
      el.scrollTo({ left: document.getElementById('job-kinaxis')!.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft, behavior: 'instant' })
    })
    await waitForFlagHashes(page, '#job-kinaxis')
    assert.equal(new URL(page.url()).hash, '#job-shopify')
    // the switch keeps a job, then a clip, at phone width too
    await page.click('.lang-pt')
    await page.waitForURL(/\/pt\/#job-kinaxis$/)
    await waitForFirstCard(page, 'career', 'job-kinaxis')
    let clip = await pickTravel(page, '.lang-en')
    await carryClip(page, clip, '.lang-en', /\/#clip-/)
  })

  // The linked card (rails/rows.ts): what the visitor does wins over a #clip-… still on its way, the flag
  // carries where a chip is taking the row, Back keeps the page where it was left, and on a phone the page
  // lands on the clip itself.
  it('leaves the row where a sideways wheel took it while a #clip-… waits for the clips', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    let release!: () => void
    let held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/data/clips.json', async (route) => { await held; await route.continue() })
    await open(page, '/#clip-h-ice')
    let track = page.locator('#outside [data-rail-track]')
    // Send the wheel input, then apply its scroll without WebKit's momentum. Stop on a starred
    // clip so snap keeps the same position when the unstarred clips are shuffled.
    await track.evaluate((el) => {
      let left = document.getElementById('clip-h-iron')!.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft
      el.dispatchEvent(new WheelEvent('wheel', { deltaX: left - el.scrollLeft, bubbles: true }))
      el.scrollTo({ left, behavior: 'instant' })
    })
    let left = await resting(page, 'outside')
    assert.equal(await firstCard(page, 'outside'), 'clip-h-iron')
    release()
    await allClips(page)
    let after = await resting(page, 'outside')
    assert.ok(Math.abs(after - left) < 2, `the row went from ${left} to ${after}px`)
  })

  it('does not let a pending chip overwrite a newer career pick when the clips arrive', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    let release!: () => void
    let held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/data/clips.json', async (route) => { await held; await route.continue() })
    await open(page, '/')
    await scrollTo(page, 'outside')
    await pressChip(page, '#outside [data-rail-cat="travel"]')
    await page.waitForSelector('#outside [data-rail-cat="travel"][aria-busy="true"]')
    await scrollTo(page, 'career')
    await page.click('#career a[href="#job-kinaxis"]')
    await page.waitForFunction(() => location.hash === '#job-kinaxis')
    release()
    await allClips(page)
    await frames(page)
    assert.equal(new URL(page.url()).hash, '#job-kinaxis')
    assert.equal(await page.locator('#outside [data-rail-cat="travel"]').getAttribute('aria-pressed'), 'false')
  })

  it('carries the clip a chip is sliding to, when the flag is pressed on the way', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    // every Travel clip dealt last, so the trip there is long
    await page.route('**/data/clips.json', async (route) => {
      let response = await route.fetch()
      let json = await response.json() as { clips: { cat: string; score: number }[] }
      json.clips.filter((clip) => clip.cat === 'travel').forEach((clip, i) => { clip.score = -25 * (i + 1) })
      await route.fulfill({ response, json })
    })
    await open(page, '/pt/')
    await scrollTo(page, 'outside')
    await allClips(page)
    await pressChip(page, '#outside [data-rail-cat="travel"]')
    let clip = (await page.locator('#outside [data-rail-track] [data-cat="travel"]').first().getAttribute('id'))!
    // still on the way: the row is sliding, and the Travel clip isn't in view yet
    let onTheWay = await page.evaluate((id) => {
      let track = document.querySelector<HTMLElement>('#outside [data-rail-track]')!
      return track.classList.contains('is-jumping') && document.getElementById(id)!.getBoundingClientRect().left > innerWidth
    }, clip)
    assert.ok(onTheWay, 'the flag is pressed while the row is still sliding')
    await frames(page)
    await page.click('.lang-en')
    await page.waitForURL(/\/#clip-/)
    assert.equal(new URL(page.url()).hash, `#${clip}`)
  })

  it('comes back from a post to the posts, not to a clip the chips left in the address', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    // every Travel clip dealt last: the clip in the address is not in the page, and has to load
    await page.route('**/data/clips.json', async (route) => {
      let response = await route.fetch()
      let json = await response.json() as { clips: { cat: string; score: number }[] }
      json.clips.filter((clip) => clip.cat === 'travel').forEach((clip, i) => { clip.score = -25 * (i + 1) })
      await route.fulfill({ response, json })
    })
    await open(page, '/')
    let clip = await pickTravel(page, '.lang-pt')
    await scrollTo(page, 'posts')
    let link = page.locator('#posts .post-card a').first()
    let href = (await link.getAttribute('href'))!
    await link.click()
    await page.waitForURL(`**${href}`)
    await page.waitForSelector('main.post-main')
    await page.goBack()
    await page.waitForURL((url) => url.hash === `#${clip}`)
    await page.waitForFunction(() => document.documentElement.classList.contains('js-rails'))
    await allClips(page)
    await frames(page)
    let posts = await page.evaluate(() => {
      let box = document.getElementById('posts')!.getBoundingClientRect()
      return { top: Math.round(box.top), bottom: Math.round(box.bottom) }
    })
    assert.ok(posts.top < 450 && posts.bottom > 450, `Posts at ${posts.top} to ${posts.bottom}px`)
  })

  it('lands the carried clip itself under the menu after a language switch on a phone', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 390, height: 844 })
    await dealLinkedLast(page)
    await open(page, '/')
    let clip = await pickTravel(page, '.lang-pt')
    await page.click('.lang-pt')
    await page.waitForURL(/\/pt\/#clip-/)
    await waitForClip(page, '.lang-en', clip)
    await allClips(page)
    await page.waitForFunction((id) => {
      let top = document.getElementById(id)!.getBoundingClientRect().top
      let header = document.querySelector('.cin-nav')!.getBoundingClientRect().bottom
      return top >= header && top < 200
    }, clip, { timeout: 6000 })
  })

  // the other language's flag carries the clip in view (#clip-…): the page lands with the clip under the menu,
  // and nothing above it (the career's height, its folded tags) moves it on the way
  it('lands a #clip-… under the menu on a phone', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => { try { localStorage.setItem('ao-intro', '1') } catch {} })
    await page.goto('/pt/#clip-h-iron', { waitUntil: 'load' })
    await page.waitForTimeout(2500)
    let { top, header } = await page.evaluate(() => ({ top: document.getElementById('clip-h-iron')!.getBoundingClientRect().top, header: document.querySelector('.cin-nav')!.getBoundingClientRect().bottom }))
    assert.ok(top >= header && top < 200, `the clip's top at ${top}px, the menu ends at ${header}px`)
  })

  it('drags the clips row past four pixels and swallows only the click that follows the drag', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.context().route('https://www.instagram.com/**', (route) => route.fulfill({ body: 'Instagram' }))
    await open(page, '/')
    await scrollTo(page, 'outside')
    await allClips(page)
    await page.evaluate(async () => { await document.fonts.ready })
    let track = page.locator('#outside [data-rail-track]')
    let card = track.locator('.clip:has(.clip-ig)').first()
    await card.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'start', behavior: 'instant' }))
    let left = await resting(page, 'outside')
    let link = card.locator('.clip-ig')
    let href = (await link.getAttribute('href'))!
    let linkBox = (await link.boundingBox())!
    let copy = card.locator('.clip-copy')
    // Press in the padding below the caption, where there's no text, link or natively draggable image.
    let start = await copy.evaluate((el, x) => ({
      x: Math.round(x),
      y: Math.round(el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).paddingBottom) / 2),
    }), linkBox.x + linkBox.width / 2)
    let state = () => track.evaluate((el) => ({ left: el.scrollLeft, dragging: el.classList.contains('is-dragging') }))
    // Down on padding and up over the link hit different elements. Read the actual trailing click at the
    // track, where the browser sends it; no popup alone wouldn't prove that the handler swallowed it.
    let clicks = await track.evaluateHandle((el) => {
      let events: Event[] = []
      el.addEventListener('click', (event) => { events.push(event) }, { capture: true })
      return events
    })
    let prevented = () => clicks.evaluate((events) => events.map((event) => event.defaultPrevented))

    await page.mouse.move(start.x, start.y)
    assert.ok(await copy.evaluate((el, { x, y }) => document.elementFromPoint(x, y) === el, start), 'the press hits caption padding')
    await page.mouse.down()
    await page.mouse.move(start.x - 4, start.y)
    assert.deepEqual(await state(), { left, dragging: false }, 'a four-pixel move does not drag')
    await page.mouse.up()
    assert.deepEqual(await prevented(), [false], 'the four-pixel move still clicks')

    let dx = -48
    await page.mouse.move(start.x, start.y)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(start.x + dx, start.y)
    assert.deepEqual(await state(), { left, dragging: false }, 'the right button does not drag')
    await page.mouse.up({ button: 'right' })

    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + dx, start.y)
    let during = await state()
    assert.equal(during.dragging, true)
    assert.ok(Math.abs(during.left - left + dx) <= 1, `the row scrolled ${during.left - left}px for a ${dx}px drag`)
    let drop = (await link.boundingBox())!
    assert.ok(drop.x < start.x + dx && start.x + dx < drop.x + drop.width, 'the release is over the link')
    await page.mouse.move(start.x + dx, drop.y + drop.height / 2)
    let url = page.url()
    await page.mouse.up()
    assert.equal((await state()).dragging, false)
    assert.deepEqual(await prevented(), [false, true], 'the click after a drag was swallowed')
    assert.equal(page.url(), url)
    assert.equal(page.context().pages().length, 1)
    await clicks.dispose()

    let [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
    await popup.waitForURL(href)
    await popup.close()

    await link.hover()
    left = await resting(page, 'outside')
    linkBox = (await link.boundingBox())!
    let x = Math.round(linkBox.x + linkBox.width / 2)
    let y = Math.round(linkBox.y + linkBox.height / 2)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y)
    assert.deepEqual(await state(), { left, dragging: false }, 'a press on a link does not drag the row')
    await page.mouse.up()
  })

  it('does not drag a row from a button or selectable text', async (t) => {
    let page = await t.serve(await serveDist())
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let { pool } = await openPool(page, { width: 1440, height: 900 })
    let track = page.locator('#more-projects [data-rail-track]')
    let state = () => track.evaluate((el) => ({ left: el.scrollLeft, dragging: el.classList.contains('is-dragging') }))
    let button = pool.locator('[data-pool-clear]')
    await button.hover()
    let left = await resting(page, 'more-projects')
    let box = (await button.boundingBox())!
    let y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(box.x - 10, y)
    assert.deepEqual(await state(), { left, dragging: false }, 'a press on a button does not drag the row')
    await page.mouse.up()

    let text = track.locator('.pool-card .job-built')
    await text.hover()
    left = await resting(page, 'more-projects')
    let line = await text.evaluate((el) => {
      let range = document.createRange()
      range.selectNodeContents(el.firstChild!)
      return range.getClientRects()[0].toJSON() as { x: number; y: number; width: number; height: number }
    })
    y = line.y + line.height / 2
    await page.mouse.move(line.x + line.width * 0.75, y)
    await page.mouse.down()
    await page.mouse.move(line.x + line.width * 0.25, y)
    assert.deepEqual(await state(), { left, dragging: false }, 'a press on letters does not drag the row')
    await page.mouse.up()
    assert.ok(await text.evaluate((el) => {
      let selection = getSelection()!
      return el.contains(selection.anchorNode) && selection.toString().trim().length > 0
    }), 'the mouse selected letters in the card')
  })

  it('plays a clip near the screen, takes its player away once it is far, and gives it back', async (t) => {
    let page = await t.serve(await serveDist())
    await serveClipVideo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'outside')
    // the first clips get players and play (muted, looping)
    let firstClip = page.locator('#outside [data-clip]').first()
    let id = await firstClip.getAttribute('data-clip')
    let player = `#outside [data-clip="${id}"] video.clip-video`
    await waitForPlayingClip(page, player)
    // far along the row: its player goes, and only a handful exist at once
    let track = page.locator('#outside [data-rail-track]')
    await track.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    await page.waitForFunction((id) => !document.querySelector(`#outside [data-clip="${id}"] video`), id, { timeout: 5000 })
    let players = await page.locator('#outside video.clip-video').count()
    assert.ok(players > 0 && players <= 12, `${players} players at once`)
    // back again: a new player, playing
    await track.evaluate((el) => { el.scrollLeft = 0 })
    await waitForPlayingClip(page, player)
  })

  it('replays a Jump Over Jump move when the board comes into view', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    let board = page.locator('#jumpoverjump [data-joj-demo]').first()
    await board.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
    await board.locator('.jd-squares [data-route="end"]').waitFor({ state: 'attached', timeout: 8000 })
  })

  it('lands an in-flight Jump Over Jump piece on reduced motion or Pause and resumes at the next move', async (t) => {
    let page = await t.serve(await serveDist())
    // Two steps set up two jumps, each over the piece that just stepped out of its own row.
    let game = [[0, 7, 1, 6], [0, 0, 1, 1], [1, 7, 1, 5], [1, 0, 1, 2]]
    await page.route('**/data/joj-games.json', (route) => route.fulfill({ json: { games: [game] } }))
    await openHero(page)
    let board = page.locator('#jumpoverjump [data-joj-demo]').first()
    await board.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await board.locator('.jd-squares > i').first().waitFor()
    let landed = () => board.locator('[data-route="end"]').evaluateAll((ends) => ends.map((el) => [...el.parentElement!.children].indexOf(el)))
    for (let [ply, [, , x, y]] of game.entries()) {
      // The clock runs the turn timers. Web Animations use real time, so finish the setup moves and
      // slow each jump mid-arc to leave ample time to toggle motion.
      await page.clock.runFor(5000)
      await board.evaluate((el, setup) => {
        for (let animation of el.getAnimations({ subtree: true })) {
          if (setup) animation.finish()
          else { animation.playbackRate = 0.01; animation.currentTime = 150 }
        }
      }, ply < 2)
      if (ply >= 2) {
        assert.equal(await board.locator('.jd-flying').count(), 1)
        if (ply === 2) await page.emulateMedia({ reducedMotion: 'reduce' })
        else await page.locator('.menu-pause').click()
        await page.locator('html.is-paused').waitFor()
        assert.equal(await board.locator('.jd-flying, .jd-ripple').count(), 0)
        assert.equal(await board.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
        await page.clock.runFor(5000)
      }
      assert.deepEqual(await landed(), [y * 8 + x], `move ${ply + 1}`)
      if (ply === 2) {
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.locator('html.is-paused').waitFor({ state: 'detached' })
      }
    }
  })

  it('replays Jump Over Jump games after a failed fetch, on the next approach', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    let fails = 1
    await page.route('**/data/joj-games.json', (route) => (fails-- > 0 ? route.fulfill({ status: 503, body: '' }) : route.continue()))
    let failed = page.waitForResponse((response) => response.url().endsWith('/data/joj-games.json') && response.status() === 503)
    await open(page, '/')
    let board = page.locator('#jumpoverjump [data-joj-demo]').first()
    await board.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
    await (await failed).finished()
    // after the 2 s pause the board, still in view, is watched again: the games come, and a move plays
    await board.locator('.jd-squares [data-route="end"]').waitFor({ state: 'attached', timeout: 12000 })
  })

  it('plays Tic Tac Toe: the AI opens once the board is seen, answers your move and ignores the rest', async (t) => {
    let page = await t.serve(await serveDist())
    let { cells, words, marks, state, status } = await openTicTacToe(page)
    // the AI started the first game (X), two seconds after half the board came on screen
    let opened = await marks()
    assert.equal(count(opened, 'X'), 1)
    assert.equal(count(opened, ''), 8)
    assert.equal(await status.textContent(), words.yourMove)
    // a taken square does nothing (aria-disabled, so Playwright has to be told to press it anyway)
    await cells.nth(opened.indexOf('X')).click({ force: true })
    assert.deepEqual(await state(), { marks: opened, status: words.yourMove })
    // an empty one takes your mark and is out of play; the AI's turn
    let mine = opened.indexOf('')
    await cells.nth(mine).click()
    let played = await marks()
    assert.deepEqual(played, opened.map((m, i) => (i === mine ? 'O' : m)))
    assert.equal(await cells.nth(mine).getAttribute('aria-disabled'), 'true')
    assert.equal(await status.textContent(), words.thinking)
    // a press during the AI's turn does nothing
    await cells.nth(played.indexOf('')).click({ force: true })
    assert.deepEqual(await state(), { marks: played, status: words.thinking })
    // a second later the AI answers
    await page.clock.runFor(1000)
    let answered = await marks()
    assert.equal(count(answered, 'X'), 2)
    assert.equal(count(answered, 'O'), 1)
    assert.equal(answered[mine], 'O')
    assert.equal(await status.textContent(), words.yourMove)
  })

  // whoever didn't start the last game starts the next: you start the second, the AI the third
  it('drops the AI move pending from an old Tic Tac Toe game when a new game starts', async (t) => {
    let page = await t.serve(await serveDist())
    let { board, cells, words, marks, state } = await openTicTacToe(page)
    let newGame = board.locator('[data-ttt-new]')
    await newGame.click()
    assert.deepEqual(await state(), { marks: Array(9).fill(''), status: words.yourMove })
    // your move in the second game, the AI's reply due in a second; half way there, a third game
    await cells.nth(4).click()
    assert.equal(count(await marks(), 'X'), 1)
    await page.clock.runFor(500)
    await newGame.click()
    assert.deepEqual(await state(), { marks: Array(9).fill(''), status: words.thinking })
    // the old reply's time passes and nothing lands; the AI opens the new game two seconds after it began
    await page.clock.runFor(1000)
    assert.deepEqual(await state(), { marks: Array(9).fill(''), status: words.thinking })
    await page.clock.runFor(1000)
    let opened = await marks()
    assert.equal(count(opened, 'X'), 1)
    assert.equal(count(opened, ''), 8)
    assert.equal(await board.locator('[data-ttt-status]').textContent(), words.yourMove)
  })

  it('lines up the partly shown next job only when reached by Tab', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'career')
    await page.evaluate(async () => { await document.fonts.ready })
    let track = page.locator('#career [data-rail-track]')
    let jobs = track.locator(':scope > .job')
    let first = jobs.nth(0)
    let next = jobs.nth(1)
    let bounds = (card: Locator) => card.evaluate((el) => {
      let track = el.parentElement!
      let row = track.getBoundingClientRect()
      let box = el.getBoundingClientRect()
      return {
        shown: (Math.min(row.right, box.right) - Math.max(row.left, box.left)) / box.width,
        offset: box.left - row.left - parseFloat(getComputedStyle(track).paddingLeft),
      }
    })
    let start = await resting(page, 'career')
    let firstBounds = await bounds(first)
    assert.equal(firstBounds.shown, 1, 'the first job is fully shown')
    assert.ok(firstBounds.offset > 3, 'the first job is not already at the start')
    await track.locator('.intro a').last().focus()
    await page.keyboard.press('Tab')
    assert.ok(await first.locator('a[href]').first().evaluate((el) => el === document.activeElement && el.matches(':focus-visible')))
    assert.equal(await resting(page, 'career'), start, 'Tab to the fully shown job leaves the row in place')

    await first.evaluate((el) => el.scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'instant' }))
    let left = await resting(page, 'career')
    let { shown } = await bounds(next)
    assert.ok(shown > 0 && shown < 0.98, `the next job is partly shown (${shown})`)

    let nextLink = next.locator('a[href]').first()
    // The link is already clickable, even though the rest of the card is cut off. Don't open the external site.
    assert.ok(await nextLink.evaluate((el) => {
      let box = el.getBoundingClientRect()
      let row = el.closest('[data-rail-track]')!.getBoundingClientRect()
      return box.left >= row.left && box.right <= row.right && box.top >= 0 && box.bottom <= innerHeight
    }), 'the next job link is already in view')
    await nextLink.evaluate((el) => el.addEventListener('click', (event) => event.preventDefault(), { once: true }))
    await nextLink.click()
    assert.ok(await nextLink.evaluate((el) => el === document.activeElement && !el.matches(':focus-visible')))
    assert.equal(await resting(page, 'career'), left, 'a mouse click leaves the row in place')

    await first.locator('a[href]:visible, button:enabled:visible').last().focus()
    await page.keyboard.press('Tab')
    assert.ok(await nextLink.evaluate((el) => el === document.activeElement && el.matches(':focus-visible')))
    await waitForFirstCard(page, 'career', (await next.getAttribute('id'))!)
    assert.ok(await resting(page, 'career') > left, 'Tab to the next job moves the row')
    let { offset } = await bounds(next)
    assert.ok(Math.abs(offset) <= 3, `the next job is ${offset}px from the row's start after settling`)
  })

  // A copy of the career row under its own AbortController, on Playwright's clock: a scroll queues one update
  // for the next frame, and that update arms the row's --lift timer. Aborted before the frame, neither runs.
  it('drops a row update queued before teardown, and a remounted row updates again', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 390, height: 844 })
    let time = Date.now()
    await page.clock.install({ time })
    await open(page, '/')
    await page.clock.pauseAt(time + 60_000)
    await page.evaluate(async () => {
      let rows = '/assets/app/ui/public/rails/rows.ts.js'
      let { setUpRail } = await import(rows)
      let rail = document.querySelector('#career')!.cloneNode(true) as HTMLElement
      rail.id = 'career-copy'
      document.querySelector('#career')!.after(rail)
      let stub = { motion: { reduced: true }, clips: { shuffle() {}, async loadMore() { return true } } }
      let mount = () => {
        let controller = new AbortController()
        setUpRail(rail, { signal: controller.signal, ...stub })
        return controller
      }
      Object.assign(window, { copy: { mount, controller: mount() } })
    })
    let scroll = (to: 'start' | 'middle') => page.evaluate((to) => {
      let track = document.querySelector<HTMLElement>('#career-copy [data-rail-track]')!
      track.scrollLeft = to === 'start' ? 0 : (track.scrollWidth - track.clientWidth) / 2
      let frames = 0
      let raf = window.requestAnimationFrame
      window.requestAnimationFrame = (callback) => { frames++; return raf(callback) }
      track.dispatchEvent(new Event('scroll'))
      track.dispatchEvent(new Event('scroll'))
      window.requestAnimationFrame = raf
      return frames
    }, to)
    let state = () => page.evaluate(() => {
      let rail = document.querySelector<HTMLElement>('#career-copy')!
      let track = rail.querySelector<HTMLElement>('[data-rail-track]')!
      return { start: rail.hasAttribute('data-at-start'), lift: rail.style.getPropertyValue('--lift'), peek: track.style.getPropertyValue('--peek-r') }
    })
    await page.clock.runFor(1000)
    let atStart = await state()
    assert.equal(atStart.start, true)

    assert.equal(await scroll('middle'), 1, 'two scrolls in a frame queue one update')
    await page.clock.runFor(2000)
    let inMiddle = await state()
    assert.equal(inMiddle.start, false)
    assert.notEqual(inMiddle.lift, atStart.lift, 'the --lift timer the update armed ran')

    await scroll('start')
    await page.evaluate(() => (window as unknown as { copy: { controller: AbortController } }).copy.controller.abort())
    await page.clock.runFor(2000)
    assert.deepEqual(await state(), inMiddle, 'nothing runs after teardown')

    await page.evaluate(() => {
      let { copy } = window as unknown as { copy: { mount(): AbortController; controller: AbortController } }
      copy.controller = copy.mount()
    })
    assert.equal((await state()).start, true, 'a remounted row updates at once')
    await page.clock.runFor(2000)
    assert.deepEqual(await state(), atStart)
  })

  it('tabs into a partly shown clip without moving the row, then moves along it with the arrow keys', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'outside')
    await allClips(page)
    let track = page.locator('#outside [data-rail-track]')
    await track.locator('.intro a').focus()
    let link = track.locator('.clip-ig[tabindex="0"]')
    await link.evaluate((el) => {
      let track = el.closest<HTMLElement>('[data-rail-track]')!
      let card = el.closest<HTMLElement>('.clip')!
      // Hold the row between snap points so the browser can focus the visible link without snapping.
      track.style.scrollSnapType = 'none'
      track.scrollTo({ left: card.offsetLeft - track.offsetLeft + card.offsetWidth / 3, behavior: 'instant' })
    })
    let left = await resting(page, 'outside')
    assert.ok(await link.evaluate((el) => {
      let row = el.closest('[data-rail-track]')!.getBoundingClientRect()
      let card = el.closest('.clip')!.getBoundingClientRect()
      let box = el.getBoundingClientRect()
      return card.left < row.left - card.width * 0.02 && box.left >= row.left && box.right <= row.right
    }), 'the clip is cut off on the left but its Instagram link is visible')
    await page.keyboard.press('Tab')
    assert.ok(await link.evaluate((el) => el === document.activeElement && el.matches(':focus-visible')))
    assert.equal(await resting(page, 'outside'), left, 'Tab to the clip leaves the row in place')
    await track.evaluate((el) => { el.style.removeProperty('scroll-snap-type') })

    let links = () => page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('#outside .clip-ig')].map((a) => a.tabIndex))
    let before = await page.evaluate(() => [...document.querySelectorAll('#outside .clip-ig')].indexOf(document.activeElement!))
    await page.keyboard.press('ArrowRight')
    let after = await page.evaluate(() => [...document.querySelectorAll('#outside .clip-ig')].indexOf(document.activeElement!))
    assert.equal(after, before + 1)
    assert.equal((await links()).filter((i) => i === 0).length, 1, 'one clip link in the Tab order')

    // the arrow buttons: the way back comes on once the row has moved, and takes the focus when the way on runs out
    await scrollTo(page, 'track2fit')
    let prev = page.locator('#track2fit [data-rail-prev]')
    assert.equal(await prev.isDisabled(), true)
    await page.locator('#track2fit [data-rail-next]').focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('#track2fit [data-rail-prev]')!.disabled)
    // each press pages the row along; the next waits for it to come to rest (on a busy machine a fixed pause
    // ran out of presses before the end)
    for (let i = 0; i < 12 && !(await page.locator('#track2fit [data-rail-next]').isDisabled()); i++) {
      await page.keyboard.press('Enter')
      await resting(page, 'track2fit')
    }
    assert.equal(await page.evaluate(() => document.activeElement?.matches('#track2fit [data-rail-prev]')), true, 'focus moves to the way back at the end')
  })

  it('loads every clip after a failed fetch, on the next try', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    let fails = 1
    await page.route('**/data/clips.json', (route) => (fails-- > 0 ? route.fulfill({ status: 503, body: '' }) : route.continue()))
    let failed = page.waitForResponse((response) => response.url().endsWith('/data/clips.json') && response.status() === 503)
    await open(page, '/')
    await scrollTo(page, 'outside')
    await (await failed).finished()
    let total = await page.evaluate(() => Number(document.querySelector<HTMLElement>('#outside [data-rail-track]')!.dataset.total))
    assert.ok(await page.evaluate(() => document.querySelectorAll('#outside [data-clip]').length) < total, 'the failed load added nothing')
    await pressChip(page, '#outside [data-rail-cat]')
    await page.waitForFunction((n) => document.querySelectorAll('#outside [data-clip]').length === n, total)
  })

  it('deals the complete clips row and fills its cards in both languages', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let track = page.locator('#outside [data-rail-track]')
    let cards = track.locator('[data-clip]')
    let readCards = () => cards.evaluateAll((els) => els.map((el) => ({
      id: el.getAttribute('data-clip')!,
      star: el.getAttribute('data-star'),
      cat: el.getAttribute('data-cat'),
      name: el.querySelector('.clip-cat')?.textContent ?? null,
      caption: el.querySelector('.clip-label')?.textContent ?? null,
      hasInstagram: el.querySelector('.clip-ig') !== null,
    })))
    let liveIds = catalog.filter((clip) => !clip.rejected).map((clip) => clip.id).sort()

    for (let lang of ['en', 'pt'] as const) {
      let path = lang === 'pt' ? '/pt/' : '/'
      await open(page, path)
      let before = await readCards()
      let inPage = new Set(before.map((card) => card.id))
      let url = new URL((await track.getAttribute('data-more'))!, page.url()).href
      let response = await page.request.get(url)
      assert.equal(response.ok(), true, `${path}: built clips JSON`)
      let data = await response.json() as { names: Record<typeof lang, Record<string, string>>; clips: ClipData[] }
      let starred = data.clips.filter((clip) => clip.star !== 0).map((clip) => clip.id)
      let incoming = data.clips.filter((clip) => !inPage.has(clip.id))
      let first = incoming[0]
      assert.ok(first, `${path}: clips still to load`)
      // If the real cards don't cover an omission, omit that field on one incoming card without adding an ID.
      if (!incoming.some((clip) => !clip.label[lang] || clip.captionRejected)) first.captionRejected = true
      if (!incoming.some((clip) => !clip.ig)) delete first.ig
      // The build already deals the clips. Group the feed by hobby so a missing browser deal can't pass.
      data.clips.sort((a, b) => b.star - a.star || (a.star === 0 ? a.cat.localeCompare(b.cat) : 0))
      await page.route(url, (route) => route.fulfill({ json: data }), { times: 1 })

      await scrollTo(page, 'outside')
      // Wait for an incoming card, not an exact count: duplicates must fail the count check below.
      await track.locator(`[data-clip="${first.id}"]`).first().waitFor({ state: 'attached' })
      let after = await readCards()
      let ids = after.map((card) => card.id)
      assert.equal(new Set(ids).size, ids.length, `${path}: no duplicate data-clip IDs`)
      assert.deepEqual(ids.sort(), liveIds, `${path}: exactly the live clips`)

      for (let row of [before, after]) {
        let stars = starred.slice(0, row.length)
        assert.deepEqual(row.filter((card) => card.star !== '0').map((card) => card.id), stars, `${path}: starred order`)
        assert.deepEqual(row.slice(0, stars.length).map((card) => card.id), stars, `${path}: starred clips first`)
      }

      // The 10-point penalty for either of the last two categories outweighs any gap in score plus jitter.
      // A repeat is allowed when every remaining clip is from one of those two categories.
      let recent = after.slice(0, starred.length).slice(-2).map((card) => card.cat)
      let rest = after.slice(starred.length)
      for (let [i, card] of rest.entries()) {
        if (recent.includes(card.cat)) {
          assert.equal(rest.slice(i + 1).some((next) => !recent.includes(next.cat)), false, `${path}: ${card.id} repeated ${card.cat} while another hobby could take a turn`)
        }
        recent = [...recent.slice(-1), card.cat]
      }

      let byId = new Map(incoming.map((clip) => [clip.id, clip]))
      for (let card of after) {
        let clip = byId.get(card.id)
        if (!clip) continue
        assert.equal(card.name, data.names[lang][clip.cat], `${path}: ${clip.id} category name`)
        assert.equal(card.caption, clip.captionRejected ? null : clip.label[lang] || null, `${path}: ${clip.id} caption`)
        assert.equal(card.hasInstagram, Boolean(clip.ig), `${path}: ${clip.id} Instagram link`)
      }
    }
  })

  it('counts posts through the last mostly visible card and fills the progress bar in both languages', async (t) => {
    let page = await t.serve(await serveDist())
    let counter = page.locator('#posts [data-rail-count]')
    for (let path of ['/', '/pt/']) {
      let track = await openPosts(page, path)
      let { total, visible } = await postRailView(track)
      let start = visible.at(-1)!
      let checkCount = async (seen: number) => {
        let text = `${seen} / ${total}`
        await counter.getByText(text, { exact: true }).waitFor()
        // Check the rendered fill, not just the custom property that drives it.
        await frames(page)
        let { fill, width } = await counter.locator('i').evaluate((el) => ({
          fill: parseFloat(getComputedStyle(el, '::after').width),
          width: el.getBoundingClientRect().width,
        }))
        assert.ok(width > 0 && Math.abs(fill - width * seen / total) < 0.1, `${path} ${text}: ${fill}px of ${width}px`)
      }
      assert.ok(start > 0 && start < total, `${path}: the row starts with ${start} of ${total} posts`)
      await checkCount(start)

      await scrollRail(track, 0.5)
      let middle = (await postRailView(track)).visible.at(-1)!
      assert.ok(middle > start && middle < total, `${path}: ${middle} posts counted at mid-row`)
      await checkCount(middle)

      await scrollRail(track, 1)
      assert.ok(await track.evaluate((el) => Math.abs(el.scrollWidth - el.clientWidth - el.scrollLeft) < 1), 'at the end of the row')
      await checkCount(total)
    }
  })

  it('announces the settled post position only with focus in the row and only when it changes', async (t) => {
    let page = await t.serve(await serveDist())
    await page.clock.install()
    let track = await openPosts(page, '/')
    let live = page.locator('#posts [data-rail-live][aria-live="polite"]')
    let words = JSON.parse((await page.locator('main').getAttribute('data-at'))!) as { one: string; some: string }
    let position = async (form: 'one' | 'some') => {
      let { visible, total } = await postRailView(track)
      assert.ok(form === 'one' ? visible.length === 1 : visible.length > 1, `visible posts: ${visible}`)
      return words[form].replace('{a}', String(visible[0])).replace('{b}', String(visible.at(-1))).replace('{n}', String(total))
    }
    let focus = (link: Locator) => link.evaluate((el) => {
      el.focus({ preventScroll: true })
      return el === document.activeElement
    })
    assert.ok(await focus(track.locator('.post-card > a').first()), 'a post link has focus')
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 20))

    await scrollRail(track, 0.25)
    assert.equal(await live.textContent(), '', 'no announcement when scrolling starts')
    await page.clock.runFor(125)
    await scrollRail(track, 0.5)
    await page.clock.runFor(249)
    assert.equal(await live.textContent(), '', 'the last scroll restarts the debounce')
    await page.clock.runFor(1)
    let middle = await position('some')
    assert.equal(await live.textContent(), middle)

    await scrollRail(track, 0)
    await page.clock.runFor(250)
    let start = await position('one')
    assert.equal(await live.textContent(), start)

    let stopWatching = await live.evaluateHandle((el) => {
      let writes = 0
      let observer = new MutationObserver((records) => { writes += records.length })
      observer.observe(el, { childList: true, characterData: true, subtree: true })
      return () => { observer.disconnect(); return writes }
    })
    // Scroll out and back without settling anywhere else. The same position must not be announced again.
    await scrollRail(track, 0.5)
    await scrollRail(track, 0)
    await page.clock.runFor(250)
    assert.equal(await live.textContent(), start)
    assert.equal(await stopWatching.evaluate((stop) => stop()), 0, 'the same position did not rewrite the live region')
    await stopWatching.dispose()

    assert.ok(await focus(page.locator('.lang-pt')), 'the language link outside Posts has focus')
    await scrollRail(track, 0.5)
    await page.clock.runFor(250)
    assert.equal(await position('some'), middle, 'scrolled to a different position')
    assert.equal(await live.textContent(), start, 'outside focus leaves the live region unchanged')
  })

  it('works with storage blocked: controls and the career index show', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    let errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(() => {
      for (let key of ['sessionStorage', 'localStorage']) Object.defineProperty(window, key, { get() { throw new DOMException('blocked', 'SecurityError') } })
    })
    await page.goto('/', { waitUntil: 'load' })
    await page.waitForFunction(() => document.documentElement.classList.contains('js-rails'))
    await scrollTo(page, 'career')
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.career-index li')!).opacity === '1')
    assert.equal(await page.locator('#career .rail-bar').evaluate((el) => getComputedStyle(el).visibility), 'visible')
    await page.click('.menu-pause')
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-paused')), true, 'the pause still works')
    assert.deepEqual(errors, [])
  })

  it('updates every visible pause button when one is pressed', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    let buttons = page.locator('[data-pause]:visible')
    let mismatches = (paused: boolean) => buttons.evaluateAll((buttons: HTMLButtonElement[], paused) =>
      buttons.filter((button) => button.hasAttribute('data-paused') !== paused ||
        button.getAttribute('aria-label') !== (paused ? button.dataset.play : button.dataset.pauseLabel))
        .map((button) => button.className), paused)
    let count = await buttons.count()
    assert.ok(count > 1, 'more than one pause button is visible')
    assert.deepEqual(await mismatches(false), [])

    await page.locator('.menu-pause').click()
    assert.equal(await page.locator('html.is-paused').count(), 1)
    assert.equal(await buttons.count(), count)
    assert.deepEqual(await mismatches(true), [])
  })

  it('keeps motion paused after a reload and plays a nearby clip when resumed', async (t) => {
    let page = await t.serve(await serveDist())
    await serveClipVideo(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'outside')
    let clip = '#outside video.clip-video'
    await waitForPlayingClip(page, clip)

    let pause = page.locator('.menu-pause')
    await pause.click()
    await page.reload()
    await page.waitForSelector('html.js-rails')
    assert.equal(await page.locator('html.is-paused').count(), 1, 'motion is still paused after reload')

    await scrollTo(page, 'outside')
    await pause.click()
    assert.equal(await page.locator('html.is-paused').count(), 0)
    await waitForPlayingClip(page, clip)
  })

  it('starts the hero flight at 2.5 seconds and cues the ice at landing, not on replay', async (t) => {
    let page = await t.serve(await serveDist())
    let { route, state, at } = await openHero(page, { firstVisit: true })
    let cues = await page.evaluateHandle(() => {
      let count = 0
      addEventListener('ao-landing', () => count++)
      return () => count
    })
    assert.equal(await state(), 'wait')
    assert.ok(await flightIntersection(route) > 0.9)
    assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
    // Move onto the route before it flies so pointerenter can't trigger the replay instead of the click.
    await route.hover()
    await at(2499)
    assert.equal(await state(), 'wait', 'not before 2.5 seconds')
    await at(2500)
    assert.equal(await state(), 'fly')

    let plane = route.locator('.hi-plane')
    let firstFlight = await plane.evaluateHandle((el) => el.getAnimations()[0])
    let land = () => plane.evaluate((el) => new Promise<void>((done) => {
      el.addEventListener('animationend', () => done(), { once: true })
      el.getAnimations()[0].finish()
    }))
    assert.equal(await cues.evaluate((count) => count()), 0)
    await land()
    assert.equal(await cues.evaluate((count) => count()), 1)
    await route.click()
    assert.ok(await plane.evaluate((el, first) => el.getAnimations().some((flight) => flight !== first), firstFlight), 'click starts another flight')
    await land()
    assert.equal(await cues.evaluate((count) => count()), 1)
    await firstFlight.dispose()
    await cues.dispose()
  })

  it('does not cue the ice if the tab hid during the first flight', async (t) => {
    let page = await t.serve(await serveDist())
    let { route, at } = await openHero(page, { firstVisit: true })
    assert.ok(await flightIntersection(route) > 0.9)
    await at(2500)
    let cues = await route.locator('.hi-plane').evaluate((plane) => new Promise<number>((done) => {
      let count = 0
      addEventListener('ao-landing', () => count++)
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Reflect.deleteProperty(document, 'visibilityState')
      document.dispatchEvent(new Event('visibilitychange'))
      plane.addEventListener('animationend', () => done(count), { once: true })
      plane.getAnimations()[0].finish()
    }))
    assert.equal(cues, 0)
  })

  it('holds the hero flight while the route is out of view or the tab is hidden', async (t) => {
    let page = await t.serve(await serveDist())
    let { route, state, at } = await openHero(page)
    await scrollTo(page, 'outside')
    assert.equal(await flightIntersection(route), 0)
    await at(2500)
    assert.equal(await state(), 'wait', 'out of view at take-off time')

    await route.evaluate((el) => {
      let box = el.getBoundingClientRect()
      window.scrollTo({ top: scrollY + box.top - 64 + box.height * 0.15, behavior: 'instant' })
    })
    let visible = await flightIntersection(route)
    assert.ok(visible > 0.8 && visible < 0.9, `partly visible: ${visible}`)
    assert.equal(await state(), 'wait', 'partly behind the menu')

    // Keep scrolling deterministic without relying on Chromium to background a second tab.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      window.scrollTo({ top: 0, behavior: 'instant' })
    })
    assert.ok(await flightIntersection(route) > 0.9)
    await page.clock.runFor(500)
    assert.equal(await state(), 'wait', 'in view but the tab is hidden')

    await scrollTo(page, 'outside')
    assert.equal(await flightIntersection(route), 0)
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'visibilityState')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(500)
    assert.equal(await state(), 'wait', 'tab visible but route still off screen')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await route.and(page.locator('[data-flight="fly"]')).waitFor()
  })

  it('keeps the hero plane landed while paused and flies once motion resumes', async (t) => {
    let page = await t.serve(await serveDist())
    let { route, state, at } = await openHero(page)
    assert.ok(await flightIntersection(route) > 0.9)
    let pause = page.getByRole('button', { name: 'Pause motion' }).first()
    await pause.click()
    assert.equal(await state(), 'landed')
    await at(2500)
    assert.equal(await state(), 'landed', 'does not take off while paused')
    await route.click()
    assert.equal(await state(), 'landed', 'click cannot take off while paused')
    await page.getByRole('button', { name: 'Play motion' }).first().click()
    assert.equal(await state(), 'fly')
  })

  it('keeps the hero plane and devices still under reduced motion, then restores flight and pointer tilt', async (t) => {
    let page = await t.serve(await serveDist())
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let { route, state, at } = await openHero(page)
    assert.equal(await state(), 'landed')
    assert.ok(await flightIntersection(route) > 0.9)
    await at(2500)
    assert.equal(await state(), 'landed', 'does not take off under reduced motion')
    await route.click()
    assert.equal(await state(), 'landed', 'click cannot take off under reduced motion')

    let visual = page.locator('#track2fit .intro-visual')
    let move = async (x: number, y: number) => {
      await visual.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      let box = (await visual.boundingBox())!
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y)
    }
    let tilt = () => visual.evaluate((el) => {
      let style = getComputedStyle(el)
      return ['--mx', '--my'].map((name) => Number(style.getPropertyValue(name)))
    })
    await move(0.25, 0.75)
    assert.deepEqual(await tilt(), [0, 0], 'mouse movement has no effect under reduced motion')

    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await route.and(page.locator('[data-flight="fly"]')).waitFor()
    await move(0.25, 0.75)
    let [left, bottom] = await tilt()
    assert.ok(left >= -1 && left < 0 && bottom > 0 && bottom <= 1, `bottom left tilt: ${left}, ${bottom}`)
    await move(0.75, 0.25)
    let [right, top] = await tilt()
    assert.ok(right > 0 && right <= 1 && top >= -1 && top < 0, `top right tilt: ${right}, ${top}`)
    await page.mouse.move(1, 1)
    assert.deepEqual(await tilt(), [0, 0], 'leaving the cluster resets the tilt')
  })

  for (let [input, skip] of [
    ['wheel', (page: Page) => page.mouse.wheel(0, 1)],
    ['key', (page: Page) => page.keyboard.press('a')],
    ['pointer press', (page: Page) => page.mouse.click(10, 80)],
  ] as const) {
    it(`skips the first-visit title on ${input} and starts the hero flight at 1.2 seconds`, async (t) => {
      let page = await t.serve(await serveDist())
      let { route, state, at } = await openHero(page, { firstVisit: true })
      assert.equal(await page.locator('html.cin-seen, html.cin-skip').count(), 0)
      assert.ok(await flightIntersection(route) > 0.9)
      assert.equal(await state(), 'wait')
      await at(200)
      await skip(page)
      await page.waitForSelector('html.cin-skip')
      assert.equal(await page.locator('.cin-intro').evaluate((el) => getComputedStyle(el).display), 'none')
      await at(1199)
      assert.equal(await state(), 'wait', 'not before 1.2 seconds')
      await at(1200)
      assert.equal(await state(), 'fly')
    })
  }

  it('keeps device hover still during Pause and reduced motion, then lifts and switches on hover', async (t) => {
    let page = await t.serve(await serveDist())
    await serveScreens(page)
    await openHero(page)
    let device = page.locator('#track2fit .hv-phone')
    await device.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    let hover = async () => {
      let box = (await device.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      assert.ok(await device.evaluate((el) => el.matches(':hover')))
    }
    let state = () => device.evaluate((el) => {
      let style = getComputedStyle(el)
      return { scale: style.scale, tilted: !new DOMMatrix(style.transform).isIdentity, screen: [...el.querySelectorAll('.screen')].findIndex((img) => img.matches('.on')) }
    })
    let rest = await state()
    let pause = page.locator('.menu-pause')
    await pause.click()
    await hover()
    assert.deepEqual(await state(), rest, 'paused')
    await pause.click()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.locator('html.is-paused').waitFor()
    await hover()
    assert.deepEqual(await state(), rest, 'reduced motion')
    await page.mouse.move(1, 1)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.locator('html.is-paused').waitFor({ state: 'detached' })
    await hover()
    await device.locator('.screen').nth(1).and(page.locator('.on')).waitFor()
    await device.evaluate((el) => { for (let a of el.getAnimations()) if (a instanceof CSSTransition) a.finish() })
    assert.deepEqual(await state(), { scale: '1.06', tilted: true, screen: 1 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.locator('html.is-paused').waitFor()
    assert.deepEqual(await state(), { ...rest, screen: 1 }, 'stops while still hovered')
  })

  it('holds the last device screen across slow ticks and discards a swap interrupted by Pause', async (t) => {
    let page = await t.serve(await serveDist())
    await serveScreens(page)
    let session = Promise.withResolvers<void>()
    let history = Promise.withResolvers<void>()
    await page.route('**/media/t2f/phone-session.webp*', async (route) => { await session.promise; await route.fulfill(screenImage) })
    await page.route('**/media/t2f/phone-history.webp*', async (route) => { await history.promise; await route.fulfill(screenImage) })
    await openHero(page)
    let shots = page.locator('#top .td-phone img.screen')
    let shown = () => shots.evaluateAll((shots) => shots.flatMap((img, i) => img.matches('.on') ? [i] : []))
    await shots.first().evaluate((img: HTMLImageElement) => img.decode())
    await page.clock.runFor(5200)
    assert.deepEqual(await shown(), [0], 'two ticks, still waiting for the second screen')
    session.resolve()
    await shots.nth(1).and(page.locator('.on')).waitFor()
    await page.clock.runFor(2600)
    let pause = page.locator('.menu-pause')
    await pause.click()
    await pause.click()
    history.resolve()
    await shots.nth(2).evaluate((img: HTMLImageElement) => img.decode())
    assert.deepEqual(await shown(), [1], 'resuming does not revive a cancelled swap')
  })

  // The hero's phone cycles its screens on Playwright's clock (rails/media.ts): one step per 2.6 s tick, the
  // screen after the shown one already loading, and none while paused, off screen or under reduced motion.
  it('cycles a device stack one screen per tick, loading the next ahead, and holds it while still', async (t) => {
    let page = await t.serve(await serveDist())
    await serveScreens(page)
    await openHero(page)
    let stack = page.locator('#top .td-phone [data-cycle]')
    let state = () => stack.evaluate((stack) => {
      let shots = [...stack.querySelectorAll(':scope > img.screen')]
      let on = shots.flatMap((shot, i) => shot.classList.contains('on') ? [i] : [])
      return { on, loaded: shots.map((shot) => shot.hasAttribute('src') && !shot.hasAttribute('data-src')) }
    })
    let tick = async (expected?: number) => {
      await page.clock.runFor(2600)
      if (expected !== undefined) await stack.locator('img.screen').nth(expected).and(page.locator('.on')).waitFor()
    }
    let start = await state()
    let n = start.loaded.length
    assert.ok(n >= 3, `${n} screens`)
    assert.equal(start.on.length, 1)
    // after load, the screen after the shown one is already there (preload, or the step before)
    assert.ok(start.loaded[(start.on[0] + 1) % n], 'the next screen has its file before it shows')

    // a full round, one screen per tick, wrapping after the last; each time the one after it is loading
    for (let step = 1; step <= n; step++) {
      let shown = (start.on[0] + step) % n
      await tick(shown)
      let { on, loaded } = await state()
      assert.deepEqual(on, [shown], `tick ${step}`)
      assert.ok(loaded[(shown + 1) % n], `tick ${step}: the next screen has its file`)
    }
    let at = (await state()).on
    assert.deepEqual(at, start.on, 'back at the first screen it showed')

    // paused: ticks pass and nothing steps; playing again, it steps
    let pause = page.locator('.menu-pause')
    await pause.click()
    await tick()
    await tick()
    assert.deepEqual((await state()).on, at, 'still while paused')
    await pause.click()
    await tick((at[0] + 1) % n)
    assert.deepEqual((await state()).on, [(at[0] + 1) % n], 'steps again once playing')
    at = (await state()).on

    // scrolled off screen: still; back on screen: it steps
    await scrollTo(page, 'outside')
    await tick()
    assert.deepEqual((await state()).on, at, 'still off screen')
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await tick((at[0] + 1) % n)
    assert.deepEqual((await state()).on, [(at[0] + 1) % n], 'steps again on screen')
    at = (await state()).on

    // reduced motion turned on: still
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForSelector('html.is-paused')
    await tick()
    assert.deepEqual((await state()).on, at, 'still under reduced motion')
  })

  // The hero's clip is the biggest file on the first screen: it waits for the page's load event, and then for
  // the browser to be idle. One image is held so the page stays loading while its scripts run.
  it('gives the hero video its file only after the page has loaded', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => { try { localStorage.setItem('ao-intro', '1') } catch {} })
    let release!: () => void
    let held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/badges/app-store-en.svg', async (route) => { await held; await route.continue() })
    let events: string[] = []
    page.on('request', (request) => { if (/\.mp4(\?|$)/.test(request.url())) events.push(new URL(request.url()).pathname) })
    page.on('load', () => events.push('load'))

    await page.goto('/', { waitUntil: 'commit' })
    await page.waitForFunction(() => document.documentElement.classList.contains('js-rails'))
    let hero = page.locator('video[data-autoplay="idle"]')
    let sources = await hero.evaluate((video) => [...video.querySelectorAll('source')].map((s) => new URL(s.src).pathname))
    // the scripts are running and the browser has been idle twice, but the page has not loaded
    await page.evaluate(() => new Promise((done) => requestIdleCallback(() => requestIdleCallback(done))))
    assert.equal(await page.evaluate(() => document.readyState), 'interactive')
    assert.deepEqual(events, [], 'no request for the video before load')

    release()
    let request = await page.waitForRequest((request) => sources.includes(new URL(request.url()).pathname))
    assert.ok(sources.includes(new URL(request.url()).pathname))
    assert.deepEqual(events.slice(0, 2), ['load', new URL(request.url()).pathname])
  })

  // a post runs no Remix client, only its pointer ring: the home page's post links load it in full, so the
  // ring starts there (with a client navigation the home page's runtime stayed and the ring never came)
  it('opens a post from the home page as its own page, where the pointer ring follows, and comes back', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, '/')
    await scrollTo(page, 'posts')
    let link = page.locator('#posts .post-card a').first()
    let href = (await link.getAttribute('href'))!
    await page.evaluate(() => { (window as Window & { homeRuntime?: boolean }).homeRuntime = true })
    let documents: string[] = []
    page.on('request', (request) => { if (request.resourceType() === 'document') documents.push(new URL(request.url()).pathname) })
    await link.click()
    await page.waitForURL(`**${href}`)
    await page.waitForSelector('main.post-main')
    // a full page load: a new window (the home page's runtime is gone) with the post's own document
    assert.deepEqual(documents, [href])
    assert.equal(await page.evaluate(() => (window as Window & { homeRuntime?: boolean }).homeRuntime), undefined)
    assert.equal(await page.evaluate(() => !!document.getElementById('rmx-data')), false)
    await page.mouse.move(300, 300)
    await page.mouse.move(420, 360, { steps: 4 })
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.cur')?.dataset.on === 'true')
    await page.goBack()
    await page.waitForURL((url) => url.pathname === '/')
    await page.waitForFunction(() => document.documentElement.classList.contains('js-rails'))
  })

  it('trails the pointer with the ring, and grows it over a clip and a link but hides it over a button', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await watchRing(page)
    await open(page, '/')
    await ringReady(page)
    assert.equal((await ring(page)).on, null)
    await page.mouse.move(100, 100)
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.cur')?.dataset.on === 'true')
    // once the pointer stops, the ring eases all the way to it, by time and not by frame
    await page.mouse.move(1300, 800)
    await ringReaches(page, 1300, 800)

    let modes = []
    for (let selector of ['#outside .clip-ig[tabindex="0"]', 'header a[data-chapter-link="career"]', '.cin-btn']) {
      let target = page.locator(selector).first()
      await target.scrollIntoViewIfNeeded()
      await target.hover()
      let { on, mode, label } = await ring(page)
      modes.push({ on, mode, label })
    }
    assert.deepEqual(modes, [
      { on: 'true', mode: 'Instagram', label: 'Instagram' },
      { on: 'true', mode: 'link', label: '' },
      { on: 'true', mode: 'none', label: '' },
    ])
  })

  it('hides the ring while reduced motion is on, and brings it back at the pointer when it is turned off', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await watchRing(page)
    await open(page, '/')
    await ringReady(page)
    await page.mouse.move(200, 200)
    await ringReaches(page, 200, 200)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.cur')!.dataset.on === 'false')
    // every transform the ring takes from here on
    await page.evaluate(() => {
      let cur = document.querySelector<HTMLElement>('.cur')!
      let seen: string[] = (window as Window & { seen?: string[] }).seen = []
      new MutationObserver(() => seen.push(cur.style.transform)).observe(cur, { attributeFilter: ['style'] })
    })
    await page.mouse.move(600, 300, { steps: 5 })
    await frames(page)
    let hidden = await ring(page)
    assert.deepEqual({ on: hidden.on, x: hidden.x, y: hidden.y }, { on: 'false', x: 200, y: 200 })

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await frames(page) // the media query's change event comes with the next rendering step
    await page.mouse.move(900, 500)
    await ringReaches(page, 900, 500)
    assert.equal((await ring(page)).on, 'true')
    // it started where the pointer is, not where it was before reduced motion
    assert.deepEqual(await page.evaluate(() => (window as Window & { seen?: string[] }).seen), ['translate3d(900px, 500px, 0px)'])
  })

  it('never shows the ring on a touch screen', async (t) => {
    let server = await serveDist()
    let page = await t.serve(server)
    let context = await page.context().browser()!.newContext({ baseURL: server.baseUrl, hasTouch: true, viewport: { width: 1440, height: 900 } })
    try {
      let touch = await context.newPage()
      await watchRing(touch)
      await open(touch, '/')
      await ringReady(touch)
      assert.equal(await touch.evaluate(() => matchMedia('(pointer: coarse)').matches), true)
      await touch.mouse.move(300, 300)
      await touch.mouse.move(700, 400, { steps: 5 })
      await frames(touch)
      assert.deepEqual(await ring(touch), { on: null, mode: null, label: '', x: null, y: null })
    } finally {
      await context.close()
    }
  })

  // Without JS: More (a native <details>) opens the sections under it on a phone, and every clip's Instagram
  // link is an ordinary Tab stop (the one-stop roving tabindex comes with the script)
  it('works without JS: More opens on a phone, and the clip links are in the Tab order', async (t) => {
    let page = await t.serve(await serveDist())
    let cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setScriptExecutionDisabled', { value: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/', { waitUntil: 'load' })
    await page.locator('.cin-intro').waitFor({ state: 'hidden' }) // the title card's own CSS fade
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('js-rails')), false)
    let learning = page.locator('#menu-more a[data-chapter-link="learning"]')
    assert.equal(await learning.isVisible(), false)
    await page.click('.menu-toggle')
    assert.equal(await learning.isVisible(), true)
    await learning.click()
    await page.waitForURL('**/#learning')
    // a job's tags all show (no "+12 more" to press)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#job-kinaxis .job-tech li')].filter((li) => li.offsetWidth).length), 18)
    let clips = await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('#outside .clip-ig')].map((a) => a.tabIndex))
    assert.ok(clips.length >= 10, `${clips.length} clip links`)
    assert.deepEqual(clips.filter((i) => i !== 0), [], 'every clip link is a Tab stop')
  })

  it('holds still for reduced motion: no ice, nothing looping, no video', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    await open(page, '/', { webgl: true })
    await page.waitForTimeout(3000) // past load and idle, when the ice would come
    assert.deepEqual(requests.filter((url) => url.includes('ice-gl')), [], 'the ice code is never fetched')
    let still = await page.evaluate(() => ({
      paused: document.documentElement.classList.contains('is-paused'),
      ice: document.documentElement.dataset.ice,
      looping: document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity).length,
      playing: [...document.querySelectorAll('video')].filter((v) => !v.paused).length,
      pauses: [...document.querySelectorAll<HTMLButtonElement>('[data-pause]')].filter((b) => !b.hidden).length,
    }))
    assert.deepEqual(still, { paused: true, ice: 'off', looping: 0, playing: 0, pauses: 0 })
  })

  it('shows pause buttons and resumes motion when reduced motion is turned off', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await open(page, '/')
    let buttons = page.locator('[data-pause]')
    let visible = page.locator('[data-pause]:visible')
    let count = await buttons.count()
    assert.ok(count > 1)
    assert.equal(await visible.count(), 0)
    assert.equal(await page.locator('svg.sync-art').evaluate((svg: SVGSVGElement) => svg.animationsPaused()), true)

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForFunction(() => !document.documentElement.classList.contains('is-paused') &&
      document.querySelector<SVGSVGElement>('svg.sync-art')?.animationsPaused() === false)
    assert.equal(await visible.count(), count)
  })
  it('paints the pool tiles: swatches, a tap, a mouse drag, arrow keys, size steppers and Clear', async (t) => {
    let page = await t.serve(await serveDist())
    let { pool, tiles, name, colors, tile } = await openPool(page, { width: 1440, height: 900 })
    let swatches = pool.locator('[data-pool-color]')
    let pressed = () => swatches.evaluateAll((list) => list.map((b) => b.getAttribute('aria-pressed')))
    let red = COLORS[6]
    let yellow = COLORS[4]

    // a swatch is the only one pressed
    await pool.locator(`[data-pool-color="${red}"]`).click()
    assert.deepEqual(await pressed(), COLORS.map((c) => String(c === red)))

    // a tap paints one tile, named in the chosen colour
    await pool.locator(`[data-pool-color="${yellow}"]`).click()
    assert.deepEqual(await pressed(), COLORS.map((c) => String(c === yellow)))
    assert.notEqual((await tile(2, 3).getAttribute('aria-label'))!.split(': ').pop(), name(yellow))
    await tile(2, 3).click()
    assert.ok((await tile(2, 3).getAttribute('aria-label'))!.endsWith(`: ${name(yellow)}`))

    // one quick mouse move across a row paints every tile it passes over, not only where it lands
    await pool.locator(`[data-pool-color="${red}"]`).click()
    let row = 1
    let before = (await colors()).slice(row * 18, row * 18 + 18)
    assert.ok(before.slice(1, 17).some((c) => c !== name(red)), 'the row is not red yet')
    let from = (await tile(1, row).boundingBox())!
    let to = (await tile(16, row).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 1 })
    await page.mouse.up()
    let after = (await colors()).slice(row * 18, row * 18 + 18)
    assert.deepEqual(after.slice(1, 17), Array(16).fill(name(red)))
    assert.deepEqual([after[0], after[17]], [before[0], before[17]], 'the tiles outside the drag keep their colour')

    // one Tab stop among the tiles, and the arrow keys move it
    let stop = () => tiles.evaluateAll((list) => {
      let stops = list.filter((b) => (b as HTMLButtonElement).tabIndex === 0) as HTMLElement[]
      return stops.map((b) => `${b.dataset.x},${b.dataset.y}${b === document.activeElement ? ' focused' : ''}`)
    })
    await tile(2, 3).focus()
    assert.deepEqual(await stop(), ['2,3 focused'])
    for (let [key, at] of [['ArrowRight', '3,3'], ['ArrowDown', '3,4'], ['ArrowLeft', '2,4'], ['ArrowUp', '2,3']]) {
      await page.keyboard.press(key)
      assert.deepEqual(await stop(), [`${at} focused`], key)
    }

    // the steppers resize the grid, and say when they reach a limit
    let rows = pool.locator('[data-pool-out="nRows"]')
    let cols = pool.locator('[data-pool-out="nCols"]')
    let moreRows = pool.locator('[data-pool-step="nRows"][data-by="1"]')
    let fewerCols = pool.locator('[data-pool-step="nCols"][data-by="-1"]')
    await moreRows.click()
    assert.equal(await rows.textContent(), '10')
    assert.equal(await tiles.count(), 10 * 18)
    for (let n = 10; n < LIMITS.nRows[1]; n++) await moreRows.click()
    assert.equal(await moreRows.getAttribute('aria-disabled'), 'true')
    await moreRows.click({ force: true }) // Playwright waits on an aria-disabled button; a visitor can still press it
    assert.equal(await rows.textContent(), String(LIMITS.nRows[1]))
    for (let n = 18; n > LIMITS.nCols[0]; n--) await fewerCols.click()
    assert.equal(await cols.textContent(), String(LIMITS.nCols[0]))
    assert.equal(await fewerCols.getAttribute('aria-disabled'), 'true')
    assert.equal(await pool.locator('[data-pool-step="nCols"][data-by="1"]').getAttribute('aria-disabled'), 'false')
    assert.equal(await tiles.count(), LIMITS.nRows[1] * LIMITS.nCols[0])

    // Clear leaves every tile white
    await pool.locator('[data-pool-clear]').click()
    assert.deepEqual(await colors(), Array(LIMITS.nRows[1] * LIMITS.nCols[0]).fill(name('#ffffff')))
  })

  it('paints the pool bigger on a phone: the board opens in a dialog, and Done or Escape puts it back', async (t) => {
    let page = await t.serve(await serveDist())
    let { pool } = await openPool(page, { width: 390, height: 844 })
    let big = pool.locator('[data-pool-big]')
    let where = () => page.evaluate(() => ({
      open: document.querySelector<HTMLDialogElement>('[data-pool-dialog]')!.open,
      inDialog: !!document.querySelector('[data-pool-dialog] [data-pool]'),
      inCard: !!document.querySelector('.pool-card > [data-pool]'),
      focus: document.activeElement?.matches('[data-pool-big]') ?? false,
    }))
    for (let close of ['Done', 'Escape']) {
      await big.click()
      assert.deepEqual(await where(), { open: true, inDialog: true, inCard: false, focus: false }, close)
      if (close === 'Done') await page.locator('[data-pool-dialog] [data-pool-done]').click()
      else await page.keyboard.press('Escape')
      // the dialog's close event, which puts the board back, comes a moment after it closes
      await page.waitForFunction(() => !!document.querySelector('.pool-card > [data-pool]'))
      assert.deepEqual(await where(), { open: false, inDialog: false, inCard: true, focus: true }, close)
    }
  })
})
