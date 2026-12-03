import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { CAREER } from './content/career.ts'
import { bundleCss, bundleHref, isBundle } from './styles.ts'

it('recognizes only stylesheet bundle names', () => {
  for (let name of ['home', 'home-noscript', 'post', 'fonts']) {
    assert.equal(isBundle(name), true, name)
  }
  for (let name of ['__proto__', 'constructor', 'toString', 'unknown']) {
    assert.equal(isBundle(name), false, name)
  }
})

it('gives each stylesheet a stable URL with an eight-character base64url hash', () => {
  for (let name of ['home', 'home-noscript', 'post', 'fonts'] as const) {
    let href = bundleHref(name)
    assert.match(href, new RegExp(`^/css/${name}\\.[A-Za-z0-9_-]{8}\\.css$`))
    assert.equal(bundleHref(name), href)
  }
})

it('changes the stylesheet URL after a CSS edit', () => {
  let cwd = mkdtempSync(join(tmpdir(), 'stylesheet-'))
  try {
    let file = 'public/styles/fonts.css'
    mkdirSync(join(cwd, 'public/styles'), { recursive: true })
    writeFileSync(join(cwd, file), 'body { color: black; }\n')
    // Use the real bundle code against a fixture without changing the test runner's working directory.
    let output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { appendFileSync } from 'node:fs'
      import { bundleHref } from ${JSON.stringify(new URL('./styles.ts', import.meta.url).href)}
      console.log(bundleHref('fonts'))
      appendFileSync(${JSON.stringify(file)}, 'p { color: red; }\\n')
      console.log(bundleHref('fonts'))
    `], { cwd, encoding: 'utf8' })
    let [before, after] = output.trim().split('\n')
    assert.notEqual(after, before)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('ends the home stylesheet with one timeline rule per career start year', () => {
  let home = bundleCss('home')
  let years = [...new Set(CAREER.map((job) => job.start))].sort()
  let timelineRule = /\.tile-line\s+\[data-tl-year="(\d{4})"\]\s*\{[^}]*\}/g
  let rules = [...home.matchAll(timelineRule)]
  assert.deepEqual(rules.map(([, year]) => year).sort(), years)
  assert.equal(home.slice(rules[0].index).replace(timelineRule, '').trim(), '')
  let oldest = rules.find(([, year]) => year === years[0])!
  assert.match(oldest[0], /[{;]\s*left\s*:\s*0%\s*[;}]/)
})

it('includes the full fonts stylesheet in posts but not in the home bundle', () => {
  let fonts = readFileSync('public/styles/fonts.css', 'utf8')
  assert.ok(bundleCss('post').includes(fonts))
  assert.ok(!bundleCss('home').includes(fonts))
})
