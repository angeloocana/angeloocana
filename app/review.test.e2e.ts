import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { afterAll, beforeAll, describe, it, type TestContext } from 'remix/test'
import type { Locator, Page } from 'playwright'

import type { Clip } from './content/clips.ts'
import { queueReviewRevision } from './content/review-queue.ts'

function clip(name: string, cat: Clip['cat'], source: Clip['source'], igKind?: Clip['igKind']): Clip {
  return { id: `h-${name}`, cat, label: { en: name, pt: name }, source, igKind, rejected: false, star: 0, score: 3 }
}
const river = clip('river', 'nature', 'instagram', 'reels')
const tent = clip('tent', 'camping', 'instagram', 'posts')
const trail = clip('trail', 'nature', 'phone')
const woods = clip('woods', 'nature', 'phone')
const stove = clip('stove', 'camping', 'phone')
const rain = { ...clip('rain', 'camping', 'phone'), rejected: true }
const clips = [river, tent, trail, woods, stove, rain]
const storageKey = 'rv-filters'

const sourceGroup = (page: Page) => page.getByRole('group', { name: 'Show clips from' })
const cutGroup = (page: Page) => page.getByRole('group', { name: 'Show clips whose cut is' })
const hideRejected = (page: Page) => page.getByRole('checkbox', { name: 'Hide rejected' })
const filterName = (label: string) => new RegExp(`^${label} \\d+$`)
const filterButton = (group: Locator, label: string) => group.getByRole('button', { name: filterName(label) })

async function assertPressed(group: Locator, label: string) {
  assert.equal(await filterButton(group, label).getAttribute('aria-pressed'), 'true', label)
  assert.equal(await group.getByRole('button', { pressed: true }).count(), 1, `Only ${label} is pressed`)
}

async function choose(group: Locator, label: string) {
  await filterButton(group, label).click()
  await assertPressed(group, label)
}

async function assertCards(page: Page, expected: readonly Clip[], message: string) {
  let visible = await page.locator('.rv:visible').evaluateAll((cards) => cards.map((card) => card.id))
  assert.deepEqual(visible.sort(), expected.map((clip) => clip.id).sort(), message)
}

describe('review board in a browser', () => {
  let mediaRoot: string
  let router: typeof import('./router.ts').router
  let assets: typeof import('./assets.ts').assets | undefined

  beforeAll(async () => {
    mediaRoot = mkdtempSync(join(tmpdir(), 'review-board-browser-'))
    // The router captures the media root on import. Seed its private review queue, not clips.json.
    Object.assign(process.env, { NODE_ENV: 'development', ANGELOOCANA_MEDIA: mediaRoot, REVIEW_AUTOPUBLISH: '1' })
    delete process.env.REMIX_NODE_HMR
    for (let dir of ['index', 'work', 'media']) mkdirSync(join(mediaRoot, dir))
    queueReviewRevision(mediaRoot, clips)
    writeFileSync(join(mediaRoot, 'index', 'cut-drafts.json'), JSON.stringify({ [woods.id]: [['vid', 'sample.mp4', 0, 1, 0.5]] }))
    let at = '2026-01-01T00:00:00Z'
    writeFileSync(join(mediaRoot, 'index', 'cut-checks.json'), JSON.stringify({
      [tent.id]: { state: 'edited', at }, [stove.id]: { state: 'kept', at },
    }))
    ;({ assets } = await import('./assets.ts'))
    ;({ router } = await import('./router.ts'))
  })

  afterAll(async () => {
    await assets?.close()
    if (mediaRoot) rmSync(mediaRoot, { recursive: true, force: true })
  })

  // Pages the navigation cases leave for: a stub, so the cut editor never runs clips.py.
  let visited: string[] = []
  const isStub = (path: string) => path.startsWith('/review/cut/') || path.startsWith('/away')

  async function open(t: TestContext, errors?: string[]) {
    // Mount the dev router without server.ts, which would wake the publisher. Reject any write
    // that escapes a browser stub, even though the server only sees the temporary media root.
    visited = []
    let page = await t.serve(await createTestServer((request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
      let path = new URL(request.url).pathname
      if (!isStub(path)) return router.fetch(request)
      visited.push(path)
      return new Response(`<!doctype html><title>${path}</title>`, { headers: { 'Content-Type': 'text/html' } })
    }))
    if (errors) page.on('pageerror', (error) => errors.push(error.message))
    assert.equal((await page.goto('/review'))?.status(), 200)
    // The board reads and rewrites the setting when its event handlers are installed.
    await page.waitForFunction((key) => localStorage.getItem(key) !== null, storageKey)
    return page
  }

  it('combines source, cut and rejection filters and remembers them on reload', async (t) => {
    let page = await open(t)
    let sources = sourceGroup(page)
    let cuts = cutGroup(page)
    for (let [label, expected] of [
      ['Instagram', [river, tent]], ['IG reels', [river]], ['IG posts', [tent]],
      ['Not Instagram', [trail, woods, stove, rain]], ['Phone & uploads', [trail, woods, stove, rain]], ['All', clips],
    ] as const) {
      await choose(sources, label)
      await assertCards(page, expected, label)
    }
    for (let [label, expected] of [
      ['To check', [river, trail]], ['Drafts', [woods]], ['Edited', [tent]], ['Kept', [stove]], ['All', clips],
    ] as const) {
      await choose(cuts, label)
      await assertCards(page, expected, label)
    }
    await hideRejected(page).check()
    await assertCards(page, [river, tent, trail, woods, stove], 'Hide rejected')
    await choose(sources, 'Phone & uploads')
    await assertCards(page, [trail, woods, stove], 'Phone without rejected clips')
    await choose(cuts, 'To check')
    await assertCards(page, [trail], 'Phone clips to check without rejects')

    await page.reload()
    await cuts.getByRole('button', { name: filterName('To check'), pressed: true }).waitFor()
    await assertPressed(cuts, 'To check')
    await assertPressed(sources, 'Phone & uploads')
    assert.ok(await hideRejected(page).isChecked())
    await assertCards(page, [trail], 'Same filters after reload')
  })

  it('falls back to default filters for malformed storage and stale filter names', async (t) => {
    let errors: string[] = []
    let page = await open(t, errors)
    for (let stored of ['not JSON', '{"source":"retired-source"}', '{"cut":"retired-cut"}']) {
      await page.evaluate(({ key, stored }) => localStorage.setItem(key, stored), { key: storageKey, stored })
      await page.reload()
      await page.waitForFunction(({ key, stored }) => localStorage.getItem(key) !== stored, { key: storageKey, stored })
      await assertPressed(sourceGroup(page), 'All')
      await assertPressed(cutGroup(page), 'All')
      assert.equal(await hideRejected(page).isChecked(), false)
      await assertCards(page, clips, stored)
    }
    assert.deepEqual(errors, [], 'No uncaught browser errors')
  })

  it('counts confirmed rejections and leaves a failed save visible for retry', async (t) => {
    let page = await open(t)
    await page.route('**/review', async (route) => {
      if (route.request().method() === 'GET') return route.continue()
      let patch = route.request().postDataJSON()
      if (patch.id === river.id) return route.fulfill({ json: { ...river, rejected: patch.rejected } })
      return route.fulfill({ status: 500, json: { error: 'Test write failed' } })
    })
    let cuts = cutGroup(page)
    let reject = (clip: Clip) => page.locator(`#${clip.id}`).getByRole('button', { name: 'Reject clip', exact: true }).click()
    let assertTally = async (header: string[], todo: string, nature: string) => {
      assert.deepEqual(await page.locator('[data-live], [data-rejected-count], [data-checked], [data-checkable]').allTextContents(), header)
      assert.equal(await cuts.getByRole('button', { name: `To check ${todo}`, exact: true }).count(), 1)
      assert.equal(await page.getByRole('navigation', { name: 'Categories' }).getByRole('link', { name: `Nature ${nature}`, exact: true }).count(), 1)
    }
    let waitForError = (card: Locator) => card.getByText('Could not save: Test write failed', { exact: true }).waitFor({ state: 'attached' })
    let retryButton = (card: Locator) => card.getByRole('button', { name: 'Retry save' })
    await hideRejected(page).check()
    await assertTally(['5', '1', '2', '5'], '2', '3/3')
    await choose(cuts, 'To check')
    await reject(river)
    await page.locator(`#${river.id}`).waitFor({ state: 'hidden' })
    await assertTally(['4', '2', '2', '4'], '1', '2/3')

    await reject(trail)
    let unconfirmed = page.locator(`#${trail.id}`)
    await waitForError(unconfirmed)
    assert.ok(await retryButton(unconfirmed).isVisible(), 'A failed rejection stays visible under both filters')
    await assertTally(['4', '2', '2', '4'], '1', '2/3')

    // A failed restore is still a confirmed reject, so it needs the retry exception when the filter changes.
    await choose(cuts, 'All')
    await hideRejected(page).uncheck()
    let rejected = page.locator(`#${rain.id}`)
    await rejected.getByRole('button', { name: 'Restore clip', exact: true }).click()
    await waitForError(rejected)
    await hideRejected(page).check()
    assert.ok(await retryButton(rejected).isVisible(), 'Enabling Hide rejected must leave a failed restore available for retry')
    await choose(cuts, 'To check')
    assert.ok(await retryButton(rejected).isVisible(), 'To check must leave a failed restore available for retry')
  })

  // guardReviewNavigation (review-navigation.ts): a link waits for pending review writes and asks
  // only when one was not confirmed; reload warns while one is pending.
  async function holdWrites(page: Page) {
    // Each POST waits for the test's reply; the returned function hands over the next one as it arrives.
    let waiting: ((reply: (ok: boolean) => void) => void)[] = []
    let held: ((ok: boolean) => void)[] = []
    await page.route('**/review', async (route) => {
      if (route.request().method() === 'GET') return route.continue()
      let patch = route.request().postDataJSON()
      let ok = await new Promise<boolean>((reply) => { let next = waiting.shift(); if (next) next(reply); else held.push(reply) })
      return ok
        ? route.fulfill({ json: { ...clips.find((clip) => clip.id === patch.id), ...patch } })
        : route.fulfill({ status: 500, json: { error: 'Test write failed' } })
    })
    return () => new Promise<(ok: boolean) => void>((resolve) => { let reply = held.shift(); if (reply) resolve(reply); else waiting.push(resolve) })
  }
  function recordDialogs(page: Page, accept: () => boolean = () => false) {
    let messages: string[] = []
    let waiters: [number, () => void][] = []
    page.on('dialog', (dialog) => {
      messages.push(dialog.type() === 'beforeunload' ? 'beforeunload' : `${dialog.type()}: ${dialog.message()}`)
      void (accept() ? dialog.accept() : dialog.dismiss())
      waiters = waiters.filter(([count, resolve]) => messages.length < count || void resolve())
    })
    let seen = (count: number) => new Promise<void>((resolve) => { if (messages.length >= count) resolve(); else waiters.push([count, resolve]) })
    return { messages, seen }
  }
  const star = (page: Page, clip: Clip) => page.locator(`#${clip.id} .rv-star`).click()
  const saved = (page: Page, clip: Clip) => page.locator(`#${clip.id} .rv-saved`).getByText('Saved', { exact: true }).waitFor({ state: 'attached' })
  const failed = (page: Page, clip: Clip) => page.locator(`#${clip.id}`).getByText('Could not save: Test write failed', { exact: true }).waitFor({ state: 'attached' })
  const editCut = (page: Page, clip: Clip) => page.locator(`#${clip.id} a.rv-edit`)
  const path = (page: Page) => new URL(page.url()).pathname
  // A task round trip through the page, so the guard's continuation after a reply has run.
  const settled = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
  const unconfirmed = 'confirm: Some changes could not be confirmed. Leave this page anyway?'

  it('holds a link until a pending write is confirmed, then leaves without asking', async (t) => {
    let page = await open(t)
    let nextWrite = await holdWrites(page)
    let dialogs = recordDialogs(page)
    await star(page, river)
    let reply = await nextWrite()
    await editCut(page, river).click()
    await settled(page)
    assert.equal(path(page), '/review', 'The link waits for the write')
    reply(true)
    await page.waitForURL(`**/review/cut/${river.id}`)
    assert.deepEqual(visited, [`/review/cut/${river.id}`])
    assert.deepEqual(dialogs.messages, [], 'Neither a confirm nor a beforeunload prompt after a confirmed write')
  })

  it('asks before leaving after a failed write: dismissing stays, accepting leaves without a second prompt', async (t) => {
    let page = await open(t)
    let nextWrite = await holdWrites(page)
    let answers = [false, true]
    let dialogs = recordDialogs(page, () => answers.shift()!)
    await star(page, river)
    let reply = await nextWrite()
    await editCut(page, river).click()
    reply(false)
    await dialogs.seen(1)
    await failed(page, river)
    await settled(page)
    assert.equal(path(page), '/review', 'Dismissing the confirm stays on the page')
    assert.deepEqual(visited, [])

    // The failed edit is still pending, so the next click asks again. Accepting it leaves, and the
    // guard's own navigation adds no beforeunload prompt for that pending edit.
    await editCut(page, river).click()
    await page.waitForURL(`**/review/cut/${river.id}`)
    assert.deepEqual(dialogs.messages, [unconfirmed, unconfirmed])
  })

  it('leaves modified, middle, new-tab, download, other-origin and same-page clicks to the browser', async (t) => {
    let page = await open(t)
    let nextWrite = await holdWrites(page)
    let dialogs = recordDialogs(page, () => true)
    let other = page.url().replace('127.0.0.1', 'localhost').replace('/review', '/away/other')
    await page.evaluate((other) => {
      let links = { blank: ['/away/blank', 'target', '_blank'], download: ['/away/download', 'download', ''], other: [other], same: [`/review#${'h-tent'}`] }
      for (let [id, [href, name, value]] of Object.entries(links)) {
        let link = Object.assign(document.createElement('a'), { id: `t-${id}`, href, textContent: id })
        if (name) link.setAttribute(name, value)
        document.querySelector('.rv-head')!.prepend(link)
      }
      // Runs after the guard's document listener: did the guard keep the browser from following it?
      let prevented: boolean[] = []
      Object.assign(window, { prevented })
      for (let type of ['click', 'auxclick']) addEventListener(type, (event) => prevented.push(event.defaultPrevented))
    }, other)
    const prevented = () => page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented.splice(0))
    await star(page, river)
    await nextWrite()
    await prevented()

    for (let [name, click] of [
      ['Cmd/Ctrl click', () => editCut(page, river).click({ modifiers: ['ControlOrMeta'] })],
      ['middle click', () => editCut(page, river).click({ button: 'middle' })],
      ['target=_blank', () => page.locator('#t-blank').click()],
    ] as const) {
      let [tab] = await Promise.all([page.context().waitForEvent('page'), click()])
      await tab.waitForLoadState()
      assert.ok(new URL(tab.url()).pathname.match(/^\/(review\/cut|away)\//), `${name} opens a new tab`)
      await tab.close()
      assert.deepEqual(await prevented(), [false], name)
    }
    await Promise.all([page.waitForEvent('download'), page.locator('#t-download').click()])
    assert.deepEqual(await prevented(), [false], 'download')
    await page.locator('#t-same').click()
    await page.waitForURL((url) => url.hash === '#h-tent')
    assert.deepEqual(await prevented(), [false], 'same path and search')
    assert.equal(path(page), '/review')
    assert.deepEqual(dialogs.messages, [], 'None of these unload the page')

    // Another origin is a plain navigation: the browser's beforeunload prompt is the only guard.
    await page.locator('#t-other').click()
    await page.waitForURL(other)
    assert.deepEqual(dialogs.messages, ['beforeunload'])
  })

  it('follows only the last link clicked while writes are pending', async (t) => {
    let page = await open(t)
    let nextWrite = await holdWrites(page)
    let dialogs = recordDialogs(page)
    await star(page, river)
    let riverReply = await nextWrite()
    await editCut(page, river).click()
    // A second edit is pending when the second link is clicked, so the first click's wait ends first.
    await star(page, tent)
    let tentReply = await nextWrite()
    await editCut(page, tent).click()
    riverReply(true)
    await saved(page, river)
    await settled(page)
    assert.equal(path(page), '/review', 'The first click is superseded, not followed when its wait ends')
    assert.deepEqual(dialogs.messages, [], 'Nor asked about')
    tentReply(true)
    await page.waitForURL(`**/review/cut/${tent.id}`)
    assert.deepEqual(visited, [`/review/cut/${tent.id}`])
    assert.deepEqual(dialogs.messages, [])
  })

  it('warns on reload only while a write is pending', async (t) => {
    let page = await open(t)
    let nextWrite = await holdWrites(page)
    let dialogs = recordDialogs(page)
    const reloaded = async () => {
      await page.reload()
      await page.waitForFunction((key) => localStorage.getItem(key) !== null, storageKey)
    }
    // Chromium shows beforeunload only after a user gesture, so give one in the quiet case too.
    await filterButton(sourceGroup(page), 'Instagram').click()
    await reloaded()
    assert.deepEqual(dialogs.messages, [], 'Nothing pending: reload without a prompt')

    await star(page, river)
    let reply = await nextWrite()
    // A cancelled reload never settles in Playwright; the page's own state shows it stayed.
    await page.evaluate(() => Object.assign(window, { stayed: true }))
    void page.reload().catch(() => {})
    await dialogs.seen(1)
    assert.equal(await page.evaluate(() => 'stayed' in window), true, 'Dismissing the prompt cancels the reload')
    assert.deepEqual(dialogs.messages, ['beforeunload'])
    reply(true)
    await saved(page, river)
    await star(page, river)
    let again = await nextWrite()
    again(true)
    await saved(page, river)
    await reloaded()
    assert.deepEqual(dialogs.messages, ['beforeunload'], 'Confirmed again: reload without a prompt')
  })

  // Closing a tab is not covered: headless Chromium's page.close({ runBeforeUnload: true }) closed the page
  // without a beforeunload dialog even with a write pending. Same listener as reload.
  it.skip('warns on reload again after a back/forward cache restore', 'Playwright Chromium (launched with --disable-back-forward-cache; pageshow.persisted stays false even without it) and WebKit never restore from the back/forward cache')
})
