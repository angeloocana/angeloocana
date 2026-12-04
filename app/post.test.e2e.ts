import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { ring, ringReaches, ringReady, watchRing } from './test-support/cursor-ring.ts'
import { serveDist } from './test-support/serve-dist.ts'

const gitPost = 'blog/git/git-setup/'
const tutorial = '/Tutoriais/DicaRapida_1_Melhorar_Performance_MVC/'

describe('posts in a browser', () => {
  it('lets readers switch languages and reach the whole article at 320px', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 320, height: 720 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`/en/${gitPost}`)
    await page.evaluate(() => document.fonts.ready)

    await page.keyboard.press('Tab')
    assert.equal(await page.locator(':focus').textContent(), 'Skip to content')
    await page.keyboard.press('Enter')
    assert.equal(await page.locator(':focus').getAttribute('id'), 'main')
    let code = page.locator('.post-body pre').first()
    assert.ok(await code.evaluate((el) => el.scrollWidth <= el.clientWidth))

    for (let lang of ['pt', 'en']) {
      let face = page.locator(`.lang-${lang} .lang-face`)
      await page.evaluate(() => document.fonts.ready)
      let box = await face.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= 320, `flag ${lang} fits`)
      await face.click()
      await page.waitForURL(`**/${lang}/${gitPost}`)
    }
  })

  it('starts an inline tutorial only on Play and keeps a normal YouTube link', async (t) => {
    let page = await t.serve(await serveDist())
    let requests: string[] = []
    await page.route('https://www.youtube-nocookie.com/**', (route) => {
      requests.push(route.request().url())
      return route.fulfill({ contentType: 'text/html', body: '<title>Video player</title>' })
    })
    for (let key of ['Space', 'Enter']) {
      requests.length = 0
      let response = await page.goto(tutorial)
      assert.ok(response?.headers()['content-security-policy'], 'Play runs under the shipped CSP')
      let play = page.getByRole('button', { name: 'Tocar o vídeo (carrega o YouTube)' })
      await play.scrollIntoViewIfNeeded()
      assert.equal(await page.locator('.post-video iframe').count(), 0)
      assert.equal(requests.length, 0)
      assert.equal(await page.locator('.post-video figcaption a').getAttribute('href'), 'https://www.youtube.com/watch?v=HG8WBYvoOdA')

      let box = await play.boundingBox()
      let embed = 'https://www.youtube-nocookie.com/embed/HG8WBYvoOdA?autoplay=1'
      await Promise.all([page.waitForResponse(embed), play.press(key)])
      assert.deepEqual(requests, [embed])
      let player = await page.locator('.post-video iframe').boundingBox()
      assert.equal(player?.height, box?.height)
      assert.equal(player?.width, box?.width)
    }
  })
  // a post loads only the ring's script, no Remix client
  it('trails the pointer with the ring, and hides it when the pointer leaves the page', async (t) => {
    let page = await t.serve(await serveDist())
    await page.setViewportSize({ width: 1440, height: 900 })
    await watchRing(page)
    // a slow phone: ten frames a second (the ring is the only thing animating on a post). Easing per frame,
    // the ring took seconds to catch up here; easing by time, it still does well within one.
    await page.addInitScript(() => {
      let frame = requestAnimationFrame.bind(window)
      window.requestAnimationFrame = (callback) => window.setTimeout(() => frame(callback), 100)
    })
    await page.goto(`/en/${gitPost}`)
    await ringReady(page)
    await page.mouse.move(100, 100)
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.cur')?.dataset.on === 'true')
    await page.mouse.move(1300, 800)
    await ringReaches(page, 1300, 800)
    // off the left edge: Chromium sends the document a pointerleave
    await page.mouse.move(-5, 400)
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.cur')!.dataset.on === 'false')
  })
})
