import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

import type { AxeResults } from 'axe-core'
import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { serveDist } from './test-support/serve-dist.ts'

// One page per template: a post in each language, a tutorial and a covered 404. The Redux Saga deck is
// left out: it runs remark from its CDN, and the suite stays off the network.
const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

const pages = [
  '/en/blog/redux-saga/making-async-reasonable-with-redux-saga/',
  '/pt/blog/linux/arch/install-arch-linux-wifi-xfce4/',
  '/Tutoriais/DicaRapida_1_Melhorar_Performance_MVC/',
  '/en/blog/nope/',
]

it('finds no axe violations on posts, a tutorial or the 404 page', async (t) => {
  let page = await t.serve(await serveDist())
  let found: string[] = []
  for (let path of pages) {
    await page.goto(path)
    // Evaluated, not injected as a tag, so the page's CSP stays as shipped.
    await page.evaluate(axe)
    let { violations } = await page.evaluate((tags) => (window as any).axe.run({ runOnly: tags }) as Promise<AxeResults>, tags)
    found.push(...violations.map((v) => `${path} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`))
  }
  assert.deepEqual(found, [])
})
