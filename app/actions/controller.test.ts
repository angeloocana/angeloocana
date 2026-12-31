import childProcess from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { afterAll, describe, it } from 'remix/test'

import { SOCIALS } from '../content.ts'
import { withReviewLock } from '../content/review-io.ts'
import { COPY } from '../copy.ts'
import { plain, postsFor } from '../content/posts.ts'
import { routes } from '../routes.ts'
import { bundleCss, bundleHref } from '../styles.ts'

// The router captures the media root on import; even an unknown review clip takes the lock.
let mediaRoot = mkdtempSync(join(tmpdir(), 'review-router-'))
process.env.ANGELOOCANA_MEDIA = mediaRoot
process.env.REVIEW_AUTOPUBLISH = '0'
let { loadClips } = await import('../content/clips.ts')
let { loadNotes, saveReview } = await import('./review-page.tsx')
let { router } = await import('../router.ts')
afterAll(() => rmSync(mediaRoot, { recursive: true, force: true }))

describe('root controller', () => {
  it('GET / returns the home page', async () => {
    let response = await router.fetch(new URL(routes.home.href(), 'http://localhost'))

    assert.equal(response.status, 200)
    assert.match(response.headers.get('Content-Type') ?? '', /text\/html/)
    let html = await response.text()
    assert.match(html, /<html[\s>]/)
    assert.match(html, /<h1[^>]*>Ângelo <em>Ocanã<\/em><\/h1>/)
    // work first: hero, career, projects, then the clips, learning, posts and contact
    let order = ['top', 'career', 'projects', 'outside', 'learning', 'posts', 'contact'].map((id) => html.indexOf(`id="${id}"`))
    assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `sections out of order: ${order}`)
  })

  it('waits on one stylesheet; a post loads only the pointer ring, no Remix client', async () => {
    let home = await (await router.fetch(new URL(routes.home.href(), 'http://localhost'))).text()
    // (a <noscript> copy of the late fonts loads only without JS)
    let head = home.slice(0, home.indexOf('</head>')).replace(/<noscript>[^]*?<\/noscript>/g, '')
    assert.match(home.slice(0, home.indexOf('</head>')), /<noscript><link rel="stylesheet" href="\/css\/fonts\.[\w-]+\.css"/)
    let blocking = [...head.matchAll(/<link rel="stylesheet"[^>]*>/g)].map(([tag]) => tag).filter((tag) => !/media="print"/.test(tag))
    assert.equal(blocking.length, 1, `home: ${blocking}`)
    // nothing fetched ahead of the first paint: the scripts start after it
    assert.doesNotMatch(head, /<link[^>]*modulepreload|<script type="module"/)
    assert.equal(blocking[0].match(/href="([^"]+)"/)?.[1], bundleHref('home'))

    let [post] = postsFor('en')
    let page = await (await router.fetch(new URL(post.url, 'http://localhost'))).text()
    let scripts = [...page.matchAll(/<script[^>]*src="([^"]+)"/g)].map(([, src]) => src)
    assert.deepEqual(scripts.map((src) => src.replace(/\.@[\w-]+/, '')), ['/assets/app/ui/public/cursor.ts'])
    assert.doesNotMatch(page, /importmap|rmx-data/)
    assert.equal([...page.matchAll(/<link rel="stylesheet"/g)].length, 1)
  })

  it('uses the author card only for posts without their own share image', async () => {
    let page = async (path: string) => (await router.fetch(new URL(path, 'http://localhost'))).text()
    let post = await page('/en/blog/programming/blood-vs-typescript/')
    let src = '/posts/blood-vs-typescript/timings.png'
    let url = `https://angeloocana.com${src}`
    assert.ok(post.includes(`<img src="${src}"`))
    assert.ok(post.includes(`property="og:image" content="${url}"`))
    assert.ok(post.includes(`name="twitter:image" content="${url}"`))
    assert.match(post, /property="og:image:width" content="1200"/)
    assert.match(post, /property="og:image:height" content="630"/)
    let alt = post.match(/property="og:image:alt" content="([^"]+)"/)?.[1]
    assert.ok(alt && alt.includes('27 ms'))
    assert.ok(post.includes(`name="twitter:image:alt" content="${alt}"`))
    for (let path of ['/en/blog/git/git-setup/', '/pt/blog/git/git-setup/']) {
      let html = await page(path)
      let image = 'https://angeloocana.com/posts/angelo-ocana.png'
      assert.ok(html.includes(`property="og:image" content="${image}"`), path)
      assert.ok(html.includes(`name="twitter:image" content="${image}"`), path)
      assert.match(html, /property="og:image:width" content="1200"/)
      assert.match(html, /property="og:image:height" content="630"/)
      assert.match(html, /property="og:image:alt" content="Ângelo Ocanã"/)
      assert.match(html, /name="twitter:image:alt" content="Ângelo Ocanã"/)
    }
    for (let path of ['/', '/pt/']) {
      let html = await page(path)
      assert.match(html, /property="og:image" content="https:\/\/angeloocana\.com\/media\/t2f\/desktop\.webp\?v=/)
      assert.doesNotMatch(html, /name="twitter:image"/)
    }
  })

  it('serves CSS only at the current bundle URL', async () => {
    let href = bundleHref('home')
    let response = await router.fetch(new URL(href, 'http://localhost'))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('Content-Type') ?? '', /^text\/css\b/)
    assert.equal(await response.text(), bundleCss('home'))

    let stale = href.replace(/\.(.)/, (_, first) => first === 'a' ? '.b' : '.a')
    let unknown = href.replace('/css/home.', '/css/unknown.')
    for (let path of [stale, unknown]) {
      assert.equal((await router.fetch(new URL(path, 'http://localhost'))).status, 404, path)
    }
  })

  it('serves every live clip in /data/clips.json', async () => {
    let response = await router.fetch(new URL(routes.clipsData.href(), 'http://localhost'))
    assert.equal(response.status, 200)
    let { clips } = (await response.json()) as { clips: { id: string }[] }
    let live = loadClips().filter((clip) => !clip.rejected).map((clip) => clip.id).sort()
    assert.deepEqual(clips.map((clip) => clip.id).sort(), live)
  })

  it('keeps HTML out of the post cards’ excerpts', async () => {
    assert.equal(plain('Hi <img style="max-width: 100%" src="x.png" /> there <!-- note -->'), 'Hi there')
    for (let lang of ['en', 'pt'] as const) {
      for (let post of postsFor(lang)) {
        assert.ok(!/[<>]|src=|style=/.test(post.excerpt), `${post.url}: ${post.excerpt}`)
      }
    }
    let html = await (await router.fetch(new URL(routes.home.href(), 'http://localhost'))).text()
    for (let [, excerpt] of html.matchAll(/<p class="post-excerpt"[^>]*>([^]*?)<\/p>/g)) {
      assert.ok(!/&lt;|src=/.test(excerpt), excerpt)
    }
  })

  it('marks the other language’s post titles and excerpts with lang', async () => {
    for (let [path, lang, other] of [[routes.pt.href(), 'pt', 'en'], [routes.home.href(), 'en', 'pt-BR']] as const) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let cards = [...html.matchAll(/<li class="slide post-card">([^]*?)<\/li>/g)].map((m) => m[1])
      let foreign = postsFor(lang).filter((post) => post.lang !== lang)
      assert.ok(cards.length === postsFor(lang).length, `${path}: ${cards.length} post cards`)
      if (lang === 'pt') assert.ok(foreign.length > 0, 'the PT page shows English posts')
      for (let [i, post] of postsFor(lang).entries()) {
        let want = post.lang === lang ? undefined : other
        let title = cards[i].match(/<h3([^>]*)>/)![1]
        let excerpt = cards[i].match(/<p([^>]*class="post-excerpt"[^>]*)>/)![1]
        assert.equal(title.match(/lang="([^"]+)"/)?.[1], want, `${path} ${post.url}: title`)
        assert.equal(excerpt.match(/lang="([^"]+)"/)?.[1], want, `${path} ${post.url}: excerpt`)
      }
    }
  })

  it('names the menu’s sections in page order, each one on the page', async () => {
    let html = await (await router.fetch(new URL(routes.home.href(), 'http://localhost'))).text()
    let menu = html.match(/<nav [^>]*class="cin-menu"[^]*?<\/nav>/)![0]
    let ids = [...menu.matchAll(/data-chapter-link="([^"]+)"/g)].map((m) => m[1])
    assert.deepEqual(ids, ['career', 'projects', 'outside', 'learning', 'posts', 'contact'])
    let at = ids.map((id) => html.indexOf(`id="${id}"`))
    assert.ok(at.every((pos, i) => pos > 0 && (i === 0 || pos > at[i - 1])), `menu out of page order: ${at}`)
  })

  it('links each product in the hero to its own row, with its own name', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let tile = html.match(/<li class="tile tile-build"[^]*?<\/ul>/)![0]
      let links = [...tile.matchAll(/<a href="([^"]+)"[^>]*aria-label="([^"]+)"/g)].map(([, href, name]) => ({ href, name }))
      assert.deepEqual(links.map((link) => link.href), ['#track2fit', '#jumpoverjump'], path)
      assert.match(links[0].name, /^track2\.fit: /)
      assert.match(links[1].name, /^Jump Over Jump: /)
      for (let { href } of links) assert.ok(html.includes(`id="${href.slice(1)}"`), `${path}: no ${href} on the page`)
    }
  })

  it('points the language flags at /pt/ and /, with full page loads, so a #section survives the switch', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let flags = [...html.matchAll(/<a ([^>]*class="lang-card[^"]*"[^>]*)>/g)].map(([, attrs]) => attrs)
      assert.deepEqual(flags.map((attrs) => attrs.match(/href="([^"]+)"/)![1]), ['/', '/pt/'], path)
      for (let attrs of flags) assert.match(attrs, /data-rmx-document/, path)
    }
    // the static host serves /pt/ (and redirects /pt there, losing the #section)
    assert.equal(routes.pt.href(), '/pt/')
  })

  // A #link to the URL the page is already on is no hash change, so Remix's client navigation would take it
  // and reload the page's frame from the server (the career fold snapped shut: "the page refreshed").
  // data-rmx-document leaves every in-page link to the browser, which only scrolls.
  it('leaves every in-page #link on the home pages to the browser, never a frame reload', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let links = [...html.matchAll(/<a ([^>]*)>/g)].map(([, attrs]) => attrs).filter((attrs) => /href="(?:\/(?:pt\/)?)?#/.test(attrs))
      assert.ok(links.length >= 20, `${path}: only ${links.length} in-page links`)
      for (let attrs of links) assert.match(attrs, /data-rmx-document/, `${path}: <a ${attrs}>`)
    }
  })

  // A post runs no Remix client (only its pointer ring): a client navigation from the home page would keep
  // the home page's runtime, and the ring would never start. Every link off the home page loads in full.
  it('loads every link from the home pages to another page in full, posts included', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let links = [...html.matchAll(/<a ([^>]*)>/g)].map(([, attrs]) => attrs).filter((attrs) => /href="\/[^/"#]/.test(attrs))
      let posts = links.filter((attrs) => /href="\/(?:en|pt)\/blog\/|href="\/Tutoriais\//.test(attrs))
      assert.equal(posts.length, postsFor(path === '/' ? 'en' : 'pt').length, `${path}: post links`)
      for (let attrs of links) assert.match(attrs, /data-rmx-document/, `${path}: <a ${attrs}>`)
    }
  })

  // media is cached for a week (worker.ts): a file pushed again must get a new URL
  it('versions every /media/ URL on the home pages with ?v=', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let urls = [...html.matchAll(/\/media\/[^"'\s)<>]+/g)].map(([url]) => url)
      assert.ok(urls.length >= 30, `${path}: only ${urls.length} media URLs`)
      for (let url of urls) assert.match(url, /\?v=[\w-]+/, `${path}: ${url}`)
    }
  })

  it('plays the lighter cuts of the hero clip: the phone one first, then the tile one', async () => {
    let html = await (await router.fetch(new URL(routes.home.href(), 'http://localhost'))).text()
    let video = html.match(/<video [^>]*tile-video[\s\S]*?<\/video>/)?.[0] ?? ''
    let sources = [...video.matchAll(/<source ([^>]*)>/g)].map((m) => m[1])
    assert.equal(sources.length, 2, 'the hero video should have a phone source and a tile source')
    assert.match(sources[0], /src="\/media\/hero\/[^"]+-phone\.mp4\?v=/)
    assert.match(sources[0], /media="\(max-width: 760px\)"/)
    assert.match(sources[1], /src="\/media\/hero\/[^"]+-tile\.mp4\?v=/)
  })

  it('lays one sheet of ice over the page without hiding it: the words and links are in the page, the canvas is out of reach', async () => {
    for (let [path, lang] of [[routes.home.href(), 'en'], [routes.pt.href(), 'pt']] as const) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let hero = html.match(/<section id="top"[\s\S]*?<\/section>/)?.[0] ?? ''
      let t = COPY[lang]
      assert.match(hero, /<h1[^>]*>Ângelo <em>Ocanã<\/em><\/h1>/)
      for (let words of [t.hi.role, t.hi.proof]) assert.ok(hero.includes(words), `${path}: ${words}`)
      for (let href of ['mailto:', '#job-shopify', '#track2fit', '#jumpoverjump', '#outside']) assert.match(hero, new RegExp(`<a [^>]*href="${href}`), `${path}: ${href}`)
      // the main social links sit on the first screen too; the footer lists them all
      let foot = html.match(/<footer[\s\S]*?<\/footer>/)?.[0] ?? ''
      for (let social of SOCIALS) {
        assert.equal(hero.includes(`href="${social.url}"`), !social.footOnly, `${path}: ${social.label} in the hero`)
        assert.ok(foot.includes(`href="${social.url}"`), `${path}: ${social.label} in the footer`)
      }
      // one canvas for the whole page, outside the hero and every row: a single fixed layer
      assert.doesNotMatch(hero, /<canvas class="ice"/, `${path}: the ice canvas should not be inside the hero`)
      let canvases = (html.match(/<canvas [^>]*>/g) ?? []).filter((c) => /class="ice"/.test(c))
      assert.equal(canvases.length, 1, `${path}: one ice canvas`)
      let [canvas] = canvases
      assert.match(canvas, /aria-hidden="true"/)
      assert.doesNotMatch(canvas, /tabindex/i)
      let main = html.match(/<main[\s\S]*?<\/main>/)?.[0] ?? ''
      assert.doesNotMatch(main, /<canvas class="ice"/, `${path}: the canvas sits over <main>, not in it`)
    }
  })

  it('names every row’s list and arrows for that row, never the same words twice', async () => {
    for (let path of [routes.home.href(), routes.pt.href()]) {
      let html = await (await router.fetch(new URL(path, 'http://localhost'))).text()
      let rows = [...html.matchAll(/<section [^>]*data-rail[^>]*aria-label="([^"]+)"[^]*?<\/section>/g)]
      assert.ok(rows.length >= 8, `${path}: ${rows.length} rows`)
      let names: string[] = []
      for (let [section, label] of rows) {
        let rail = section.match(/<ul [^>]*data-rail-track[^>]*>/)![0]
        assert.match(rail, new RegExp(`aria-label="${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), `${path}: the ${label} list is not named ${label}`)
        for (let [button] of section.matchAll(/<button [^>]*data-rail-(?:prev|next)[^>]*>/g)) names.push(button.match(/aria-label="([^"]+)"/)![1])
      }
      assert.equal(new Set(names).size, names.length, `${path}: arrows share a name: ${names}`)
    }
  })

  it('GET /pt returns the Portuguese page', async () => {
    let response = await router.fetch(new URL(routes.pt.href(), 'http://localhost'))

    assert.equal(response.status, 200)
    let html = await response.text()
    assert.match(html, /<html lang="pt-BR"/)
    assert.match(html, /Engenheiro de software staff/)
  })

  it('keeps old post URLs, in English, Portuguese and the 2015 tutorials', async () => {
    for (let path of ['/en/blog/git/git-setup/', '/pt/blog/git/git-setup/', '/Tutoriais/DicaRapida_1_Melhorar_Performance_MVC/']) {
      let response = await router.fetch(new URL(path, 'http://localhost'))
      assert.equal(response.status, 200, path)
    }
    let missing = await router.fetch(new URL('/en/blog/does-not-exist/', 'http://localhost'))
    assert.equal(missing.status, 404)
  })

  it('only advertises article translations and descriptions that exist', async () => {
    let origin = 'https://angeloocana.com'
    let stem = '/blog/functional-programming/examples/'
    for (let lang of ['en', 'pt']) {
      let path = `/${lang}${stem}`
      let html = await (await router.fetch(new URL(path, origin))).text()
      let head = html.split('</head>')[0]
      assert.ok(head.includes(`<link rel="canonical" href="${origin}${path}"`))
      assert.ok(head.includes(`hreflang="en" href="${origin}/en${stem}"`))
      assert.ok(head.includes(`hreflang="pt-BR" href="${origin}/pt${stem}"`))
      assert.ok(!/x-default|(?:name|property)="(?:og:)?description"/.test(head))
    }
  })

  it('keeps the clip review tools off outside development', async () => {
    for (let path of ['/review', '/review/cut/h-ice', '/review/moments/v226', '/review/sheet/v226', '/review/source?path=ig%3Areels%2Fx.mp4', '/review/publish']) {
      let response = await router.fetch(new URL(path, 'http://localhost'))
      assert.equal(response.status, 404, path)
    }
  })

  it('only serves development review to loopback origins, and only accepts same-origin edits', async () => {
    let nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      let local = 'http://localhost:44100'
      let external = 'http://example.com:44100'
      let read = (origin: string) => router.fetch(new URL('/review/publish', origin))
      assert.equal((await read(local)).status, 200)
      assert.equal((await read(external)).status, 404)
      let forwarded = await router.fetch(new Request(`${local}/review/publish`, { headers: { Host: 'example.com:44100' } }))
      assert.equal(forwarded.status, 404)
      for (let path of ['/review', '/review/cut/h-ice', '/review/publish', '/review/takedown/h-ice']) {
        for (let origin of [undefined, 'null', external, 'http://localhost:44101']) {
          let response = await router.fetch(new Request(`${local}${path}`, {
            method: 'POST',
            headers: origin ? { Origin: origin } : undefined,
          }))
          assert.equal(response.status, 403, `${path} from ${origin}`)
        }
      }
      let response = await router.fetch(new Request(`${local}/review`, {
        method: 'POST',
        // HMR keeps the frontend URL for Origin checks even though Host points to its backend.
        headers: { Host: '127.0.0.1:44102', Origin: local, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'not-a-clip' }),
      }))
      assert.deepEqual(await response.json(), { error: 'Unknown clip' })
      let takedown = await router.fetch(new Request(`${local}/review/takedown/h-ice`, {
        method: 'POST', headers: { Origin: local }, body: JSON.stringify({ confirm: true }),
      }))
      assert.equal(takedown.status, 409) // Not the always-on server; no publisher can start.
    } finally {
      if (nodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = nodeEnv
    }
  })

  it('serves finished local media but never exposes an interrupted promotion journal', async () => {
    let nodeEnv = process.env.NODE_ENV
    let journal = join(mediaRoot, 'media', 'clips', '.review-promotion')
    process.env.NODE_ENV = 'development'
    try {
      mkdirSync(journal, { recursive: true })
      writeFileSync(join(journal, 'review-queue.json'), '{"private":"synthetic backup"}')
      writeFileSync(join(journal, '..', 'h-fixture.mp4'), 'finished synthetic bytes')
      let get = (path: string) => router.fetch(new URL(path, 'http://localhost'))
      assert.equal((await get('/media/clips/h-fixture.mp4')).status, 200)
      assert.equal((await get('/media/clips/.review-promotion/review-queue.json')).status, 404)
    } finally {
      rmSync(journal, { recursive: true, force: true })
      if (nodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = nodeEnv
    }
  })

  it('does not treat a bodyless legacy publish request as approval to recover', async (t) => {
    let spawn = t.mock.method(childProcess, 'spawn', () => { throw new Error('Unexpected publish attempt') })
    let nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    process.env.REVIEW_AUTOPUBLISH = '1'
    let work = join(mediaRoot, 'work')
    let marker = join(work, 'publish-pending')
    try {
      mkdirSync(work, { recursive: true })
      writeFileSync(marker, 'synthetic unfinished legacy publish')
      let response = await router.fetch(new Request('http://localhost/review/publish', {
        method: 'POST', headers: { Origin: 'http://localhost' },
      }))
      assert.equal(response.status, 409)
      assert.equal((await response.json()).action, 'Recover')
      assert.equal(spawn.mock.calls.length, 0)
    } finally {
      process.env.REVIEW_AUTOPUBLISH = '0'
      rmSync(marker, { force: true })
      if (nodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = nodeEnv
    }
  })

  it('keeps board writes in receipt order while a snapshot holds the lock', async () => {
    let id = loadClips()[0].id
    let locked = Promise.withResolvers<void>()
    let releaseLock = Promise.withResolvers<void>()
    let holding = withReviewLock(mediaRoot, async () => { locked.resolve(); await releaseLock.promise })
    await locked.promise

    let readingFirst = Promise.withResolvers<void>()
    let releaseFirst = Promise.withResolvers<void>()
    let first = new Request('http://localhost/review', { method: 'POST' })
    first.json = async () => { readingFirst.resolve(); await releaseFirst.promise; return { id, note: 'First edit' } }
    let second = new Request('http://localhost/review', { method: 'POST' })
    let skippedFirst = false
    second.json = async () => { skippedFirst = true; return { id, note: 'Second edit' } }

    let one = saveReview(first)
    await readingFirst.promise
    let two = saveReview(second)
    await Promise.resolve()
    let overtook = skippedFirst
    releaseFirst.resolve()
    releaseLock.resolve()
    await Promise.all([holding, one, two])

    assert.equal(overtook, false)
    assert.equal(loadNotes()[id], 'Second edit')
  })

  // HREF.pt is '/pt/', so a link built as `${home}/#posts` came out as /pt//#posts
  it('never links to a doubled slash in a path on this site', async () => {
    let origin = 'https://angeloocana.com'
    let paths = [routes.home.href(), routes.pt.href(), ...postsFor('en').map((post) => post.url), ...postsFor('pt').map((post) => post.url)]
    for (let path of new Set(paths)) {
      let url = new URL(path, origin)
      let html = await (await router.fetch(url)).text()
      for (let [, href] of html.matchAll(/\shref="([^"]*)"/g)) {
        let target = new URL(href, url)
        // External services like Wayback use another full URL as part of their path.
        if (target.origin === origin) assert.ok(!target.pathname.includes('//'), `${path}: href="${href}"`)
      }
    }
  })

  it('sends old preview links to the home page', async () => {
    let response = await router.fetch(new URL('/concepts/cinematic', 'http://localhost'))

    assert.equal(response.status, 301)
    assert.equal(response.headers.get('Location'), '/')
  })
})
