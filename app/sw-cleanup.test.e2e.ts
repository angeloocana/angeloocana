// Returning visitors may still run the old Gatsby site's offline service worker, which answers every
// navigation from its cache. public/sw.js replaces it on the next update check: it must clear the caches,
// unregister and reload the open tabs onto the live site.
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { serveDist } from './test-support/serve-dist.ts'

const STALE = 'OLD GATSBY PAGE'
// Stands in for gatsby-plugin-offline: precache the app shell, take control, serve navigations from the cache.
const GATSBY_WORKER = `
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open('gatsby-precache').then((cache) => cache.put('/', new Response(
    '<!doctype html><title>${STALE}</title><h1>${STALE}</h1>', { headers: { 'Content-Type': 'text/html' } }))))
  self.skipWaiting()
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') event.respondWith(caches.match('/'))
})
`

describe('the old Gatsby service worker cleanup', () => {
  it('clears the caches, unregisters and reloads an open tab onto the live home page', async (t) => {
    let overrides = new Map([['/sw.js', GATSBY_WORKER]])
    let page = await t.serve(await serveDist(overrides))

    await page.goto('/')
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
    })
    await page.reload()
    assert.equal(await page.title(), STALE, 'the old worker answers the navigation from its cache')
    assert.deepEqual(await page.evaluate(() => caches.keys()), ['gatsby-precache'])

    overrides.delete('/sw.js')
    let reloaded = page.waitForEvent('load')
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update() })
    await reloaded
    assert.match(await page.title(), /^Ângelo Ocanã/, 'the tab reloaded on its own onto the live site')
    assert.equal(await page.locator(`text=${STALE}`).count(), 0)
    assert.deepEqual(await page.evaluate(() => caches.keys()), [])
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null)
  })

  it('serves the live home page at the old offline app shell address', async (t) => {
    let page = await t.serve(await serveDist())
    let response = await page.goto('/offline-plugin-app-shell-fallback/')
    assert.equal(response?.status(), 200)
    assert.match(await page.title(), /^Ângelo Ocanã/)
  })
})
