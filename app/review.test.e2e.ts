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

  async function open(t: TestContext, errors?: string[]) {
    // Mount the dev router without server.ts, which would wake the publisher. Reject any write
    // that escapes a browser stub, even though the server only sees the temporary media root.
    let page = await t.serve(await createTestServer((request) =>
      request.method === 'GET' || request.method === 'HEAD' ? router.fetch(request) : new Response(null, { status: 405 }),
    ))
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
})
