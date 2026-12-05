import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { allPosts } from '../app/content/posts.ts'
import { bundleHref, isBundle } from '../app/styles.ts'

const DIST = new URL('../dist/', import.meta.url)
const DIST_PATH = fileURLToPath(DIST)
const SITE = 'https://angeloocana.com'

let files: Promise<Set<string>> | undefined
function emittedFiles() {
  return files ??= readdir(DIST, { recursive: true, withFileTypes: true }).then((entries) => new Set(entries
    .filter((entry) => entry.isFile())
    .map((entry) => `/${relative(DIST_PATH, join(entry.parentPath, entry.name)).split(sep).join('/')}`)))
}

async function redirectRules() {
  let text = await readFile(new URL('_redirects', DIST), 'utf8')
  return text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => {
    let [source, target, status, ...extra] = line.split(/\s+/)
    assert.ok(target && status && extra.length === 0, `Malformed redirect: ${line}`)
    assert.match(source, /^\/[^:*]*\*?$/, `Unsupported redirect source: ${source}`)
    assert.match(target, /^(\/|https:\/\/)/, `Expected an absolute redirect target: ${line}`)
    if (target.includes(':splat')) assert.ok(source.endsWith('*'), `Missing splat in redirect source: ${line}`)
    return { source, target, status }
  })
}

function matchesSource(source: string, path: string) {
  return source.endsWith('*') ? path.startsWith(source.slice(0, -1)) : path === source
}

describe('static build cache rules', () => {
  it('revalidates the cleanup worker and caches only the three asset directories for a year', async () => {
    let headers = await readFile(new URL('_headers', DIST), 'utf8')
    let rules: string[] = []
    let pattern = ''
    for (let line of headers.split('\n')) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue
      if (/^\S/.test(line)) pattern = line.trim()
      else if (/^\s+Cache-Control\s*:/i.test(line)) rules.push(`${pattern}: ${line.slice(line.indexOf(':') + 1).trim()}`)
    }
    let immutable = 'public, max-age=31536000, immutable'
    assert.deepEqual(rules.sort(), [
      `/assets/*: ${immutable}`,
      `/css/*: ${immutable}`,
      `/fonts/*: ${immutable}`,
      '/sw.js: no-cache',
    ])
  })

  it('ships the fingerprinted scripts and current CSS bundles referenced by the HTML', async () => {
    let emitted = await emittedFiles()
    let checked = new Set<string>()
    for (let file of emitted) {
      if (!file.endsWith('.html')) continue
      let html = await readFile(join(DIST_PATH, file), 'utf8')
      // Import map keys are aliases, not files the browser fetches. Keep only the target URLs.
      let references = html.replace(/<script\b[^>]*\stype=["']importmap["'][^>]*>([^]*?)<\/script\s*>/gi, (_, json) => {
        let targets: string[] = []
        JSON.parse(json, (_key, value) => {
          if (typeof value === 'string') targets.push(JSON.stringify(value))
          return value
        })
        return targets.join(' ')
      })
      // Includes preload links, inline script URLs and the islands' serialized module URLs.
      for (let [, href] of references.matchAll(/["'`](\/(?:assets|css)\/[^"'`\s<>]+)["'`]/g)) {
        if (checked.has(href)) continue
        checked.add(href)
        let path = decodeURIComponent(new URL(href, SITE).pathname)
        let reference = `${file} references ${href}`
        if (href.startsWith('/assets/')) {
          assert.match(path, /\.@[\w-]+(?:\.[^./]+)+$/, `${reference} without a fingerprint`)
        } else {
          let [name] = href.slice('/css/'.length).split('.')
          assert.ok(isBundle(name), `${reference} with an unknown bundle name`)
          assert.equal(href, bundleHref(name), reference)
        }
        assert.ok(emitted.has(path), `${reference} but no file was emitted at ${path}`)
      }
    }
    for (let prefix of ['/assets/', '/css/']) {
      assert.ok([...checked].some((href) => href.startsWith(prefix)), `No ${prefix} URLs found in emitted HTML`)
    }
  })

  it('ships every font referenced by the font stylesheets', async () => {
    let emitted = await emittedFiles()
    let styles = new URL('../public/styles/', import.meta.url)
    for (let file of await readdir(styles)) {
      if (!/^fonts.*\.css$/.test(file)) continue
      let css = await readFile(new URL(file, styles), 'utf8')
      for (let [, href] of css.matchAll(/url\(\s*["']?(\/fonts\/[^"')\s]+)["']?\s*\)/gi)) {
        let path = decodeURIComponent(new URL(href, SITE).pathname)
        assert.ok(emitted.has(path), `${file} references ${href} but no file was emitted at ${path}`)
      }
    }
  })

  it('ships the old Gatsby cleanup worker with its unregister call', async () => {
    let worker = await readFile(new URL('sw.js', DIST), 'utf8')
    assert.match(worker, /registration\.unregister\s*\(/)
  })
})

describe('static build sitemap', () => {
  it('lists only the canonical home and post URLs, once each, with a file for every URL', async () => {
    let sitemap = await readFile(new URL('sitemap.xml', DIST), 'utf8')
    let locations = [...sitemap.matchAll(/<loc\b[^>]*>([^<]*)<\/loc\s*>/g)].map(([, loc]) => loc.trim())
    let expected = ['/', '/pt/', ...allPosts().map((post) => post.url)].map((path) => `${SITE}${path}`)
    assert.deepEqual(locations.sort(), expected.sort())
    let emitted = await emittedFiles()
    for (let loc of locations) {
      let path = decodeURIComponent(new URL(loc).pathname)
      assert.ok(emitted.has(path.endsWith('/') ? `${path}index.html` : path), `No emitted file for ${loc}`)
    }
  })
})

describe('static build recovery URLs', () => {
  it('redirects legacy indexes directly with or without a trailing slash', async () => {
    let rules = await redirectRules()
    for (let [lang, home] of [['en', '/'], ['pt', '/pt/'], ['fr', '/']]) {
      for (let [page, section] of [['blog', '#posts'], ['tags', '#posts'], ['resume', '#career'], ['about', ''], ['contact', '#contact']]) {
        for (let slash of ['', '/']) {
          let path = `/${lang}/${page}${slash}`
          // In particular, the French index must match before the deep post redirect.
          let rule = rules.find(({ source }) => matchesSource(source, path))
          assert.equal(rule?.source, path, `Missing exact redirect for ${path}`)
          assert.equal(rule?.target, `${home}${section}`, path)
        }
      }
    }
  })

  it('uses 301s, leaves emitted pages unshadowed, and redirects to built pages or home sections', async () => {
    let pages = new Map<string, string>()
    for (let file of await emittedFiles()) {
      if (!file.endsWith('.html')) continue
      pages.set(file, file)
      // Cloudflare auto-trailing-slash serves directory indexes and extensionless flat pages.
      let path = file.endsWith('/index.html') ? file.slice(0, -'index.html'.length) : file.slice(0, -'.html'.length)
      pages.set(path, file)
      if (path !== '/' && path.endsWith('/')) pages.set(path.slice(0, -1), file)
    }

    let rules = await redirectRules()
    let homeIds = new Map<string, Set<string>>()
    async function checkTarget(source: string, target: string) {
      let url = new URL(target, SITE)
      let path = decodeURIComponent(url.pathname)
      let file = pages.get(path)
      let rule = `${source} → ${target}`
      assert.ok(url.origin === SITE && file, `No emitted page for ${rule}`)
      if (!url.hash) return
      assert.ok(path === '/' || path === '/pt/', `Expected a home section for ${rule}`)
      if (!homeIds.has(path)) {
        let html = await readFile(join(DIST_PATH, file), 'utf8')
        homeIds.set(path, new Set([...html.matchAll(/<[a-z][^<>]*\sid="([^"]+)"/gi)].map(([, id]) => id)))
      }
      assert.ok(homeIds.get(path)?.has(decodeURIComponent(url.hash.slice(1))), `No emitted anchor for ${rule}`)
    }

    let pagePaths = [...pages.keys()]
    let uncheckedSplats = new Set(rules.filter(({ target }) => target.includes(':splat')))
    for (let { source, target, status } of rules) {
      assert.equal(status, '301', source)
      let shadowed = pagePaths.find((path) => matchesSource(source, path))
      assert.equal(shadowed, undefined, `${source} shadows the emitted page ${shadowed}`)
      if (!target.includes(':splat')) await checkTarget(source, target)
    }

    // The old Gatsby site used the localized Markdown filenames as URLs. The final French posts
    // are archived here; the two older names are covered separately below.
    let legacy = await readdir(new URL('../legacy/src/pages/blog/', import.meta.url), { recursive: true })
    let frenchPosts = legacy.filter((file) => file.endsWith('.fr.md')).map((file) => `/fr/blog/${file.split(sep).join('/').slice(0, -'.fr.md'.length)}/`)
    assert.ok(frenchPosts.length > 0, 'No archived French posts found')
    for (let path of frenchPosts) {
      let rule = rules.find(({ source }) => matchesSource(source, path))
      assert.ok(rule, `No redirect for ${path}`)
      let target = rule.target.replaceAll(':splat', path.slice(rule.source.length - 1))
      assert.equal(target, path.replace(/^\/fr\//, '/en/'), path)
      await checkTarget(path, target)
      uncheckedSplats.delete(rule)
    }
    assert.deepEqual([...uncheckedSplats].map(({ source }) => source), [], 'Add legacy URLs to check these splat targets')
  })

  it('places every exact redirect before the first splat', async () => {
    let firstSplat: string | undefined
    for (let { source } of await redirectRules()) {
      if (source.endsWith('*')) firstSplat ??= source
      else assert.ok(firstSplat === undefined, `Exact redirect ${source} comes after ${firstSplat}`)
    }
  })

  // Both posts had draft: false before their filenames changed in 2017.
  for (let [oldSlug, newSlug] of [
    ['js/spred_operator', 'js/spred-operator'],
    ['linux/arch/install_arch_linux_README', 'linux/arch/install-arch-linux-wifi-xfce4'],
  ]) {
    it(`redirects the old ${oldSlug} URLs to the renamed post`, async () => {
      let rules = await redirectRules()
      let firstSplat = rules.findIndex(({ source }) => source.endsWith('*'))
      for (let [lang, targetLang] of [['fr', 'en'], ['en', 'en'], ['pt', 'pt']]) {
        for (let slash of ['/', '']) {
          let path = `/${lang}/blog/${oldSlug}${slash}`
          let index = rules.findIndex(({ source }) => source === path)
          assert.ok(index >= 0 && index < firstSplat, `Expected an exact redirect before the first splat for ${path}`)
          assert.equal(rules[index].target, `/${targetLang}/blog/${newSlug}/`, path)
        }
      }
    })
  }

  it('ships a Cloudflare 404 page with recovery links in both languages', async () => {
    let html = await readFile(new URL('404.html', DIST), 'utf8')
    let config = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
    assert.match(config, /"not_found_handling"\s*:\s*"404-page"/)
    assert.match(html, /<h1>Page not found<\/h1>/)
    assert.match(html, /<section lang="pt-BR">\s*<h2>Página não encontrada<\/h2>/)
    // Nested misses under the blog/tutorial wildcards receive their CSP, which blocks inline styles.
    assert.doesNotMatch(html, /<style\b|<[a-z][^>]*\sstyle\s*=/i)
    assert.match(html, /<link rel="stylesheet" href="\/404\.css">/)
    assert.match(await readFile(new URL('404.css', DIST), 'utf8'), /\.languages \{ display: grid;/)
    assert.deepEqual([...html.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href), ['/', '/#posts', '/pt/', '/pt/#posts'])
  })
})

describe('static build CSP', () => {
  it('enforces one scoped policy with exactly the executable inline script hashes from the emitted HTML', async () => {
    let headers = await readFile(new URL('_headers', DIST), 'utf8')
    assert.doesNotMatch(headers, /Content-Security-Policy-Report-Only:|\breport-(?:uri|to)\b/i)
    assert.ok(headers.split('\n').every((line) => Buffer.byteLength(line) <= 2000))
    let rules = headers.trimEnd().split(/\n(?=\S)/).flatMap((block) => {
      let [pattern, ...lines] = block.split('\n')
      return lines.flatMap((line) => {
        let policy = line.match(/^\s*Content-Security-Policy:\s*(.+)$/i)?.[1]
        return policy ? [{ pattern, policy }] : []
      })
    })
    let homes = ['/', '/pt/', '/offline-plugin-app-shell-fallback/']
    let posts = ['/en/blog/', '/pt/blog/', '/Tutoriais/']
    let deck = ['/redux-saga-presentation.html', '/redux-saga-presentation']
    assert.deepEqual(rules.map(({ pattern }) => pattern).sort(), [...homes, ...posts.map((prefix) => `${prefix}*`), ...deck].sort())

    let checked = new Set<string>()
    for (let file of await emittedFiles()) {
      let path = file.replace(/\/index\.html$/, '/')
      checked.add(path)
      let matches = rules.filter(({ pattern }) => pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern)
      let home = homes.includes(path)
      let post = file.endsWith('/index.html') && posts.some((prefix) => path.startsWith(prefix))
      assert.equal(matches.length, home || post || deck.includes(path) ? 1 : 0, path)
      if (!home && !post) continue

      let { policy } = matches[0]
      assert.doesNotMatch(policy, /'unsafe-|blob:|wasm/i, path)
      let directives = new Map(policy.split('; ').map((directive) => {
        let [name, ...values] = directive.split(' ')
        return [name, values]
      }))
      assert.deepEqual(directives.get('style-src'), ["'self'"], path)
      assert.deepEqual(directives.get('connect-src'), ["'self'", 'https://cloudflareinsights.com'], path)
      assert.deepEqual(directives.get('img-src'), ["'self'", 'data:', 'https://img.youtube.com', 'https://angeloocana.com/imgs/'], path)
      assert.deepEqual(directives.get('frame-src'), ['https://www.youtube-nocookie.com'], path)
      let html = await readFile(join(DIST_PATH, file), 'utf8')
      assert.doesNotMatch(html, /<style\b|<[a-z][^>]*\sstyle\s*=/i, path)
      let scripts = [...html.matchAll(/<script\b([^>]*)>([^]*?)<\/script\s*>/gi)]
      let inline = scripts.filter(([, attrs]) => !/\ssrc\s*=/i.test(attrs) && !/\stype="application\/json"/i.test(attrs))
      if (home) {
        assert.ok(inline.some(([, attrs]) => /\stype="importmap"/.test(attrs)), path)
        assert.ok(inline.some(([, attrs]) => attrs === '' || attrs === ' type="module"'), path)
      } else {
        assert.equal(inline.length, 0, path)
      }
      let hashes = new Set(inline.map(([, , body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`))
      assert.deepEqual(directives.get('script-src')?.slice().sort(), ["'self'", 'https://static.cloudflareinsights.com', ...hashes].sort(), path)
    }
    for (let path of [...homes, '/redux-saga-presentation.html', '/data/clips.json']) assert.ok(checked.has(path), path)
    for (let prefix of posts) assert.ok([...checked].some((path) => path.startsWith(prefix)), prefix)
  })

  it('gives the Redux Saga deck its own policy with the hashes of its emitted inline blocks', async () => {
    let headers = await readFile(new URL('_headers', DIST), 'utf8')
    let html = await readFile(new URL('redux-saga-presentation.html', DIST), 'utf8')
    let hash = (body: string) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`
    let script = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map(([, body]) => hash(body))
    let style = [...html.matchAll(/<style>([^]*?)<\/style>/g)].map(([, body]) => hash(body))
    assert.equal(script.length, 1)
    assert.equal(style.length, 1)
    assert.match(html, /\.remark-slide-number \{ color: #767676; opacity: 1; \}/)
    for (let path of ['/redux-saga-presentation.html', '/redux-saga-presentation']) {
      let lines = headers.split('\n')
      let line = lines[lines.indexOf(path) + 1]
      assert.ok(Buffer.byteLength(line) < 2000, path)
      let directives = new Map(line.replace(/^\s*Content-Security-Policy: /, '').split('; ').map((directive) => {
        let [name, ...values] = directive.split(' ')
        return [name, values]
      }))
      assert.deepEqual(directives.get('default-src'), ["'none'"], path)
      assert.deepEqual(directives.get('script-src'), ['https://remarkjs.com/downloads/remark-0.14.1.min.js', ...script], path)
      for (let value of style) assert.ok(directives.get('style-src-elem')?.includes(value), path)
      assert.ok(!directives.has('script-src-attr') && !directives.has('connect-src'), path)
    }
  })
})
