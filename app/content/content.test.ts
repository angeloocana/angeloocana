import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { COPY } from '../copy.ts'
import { CAREER, careerFor } from './career.ts'
import { learningFor } from './learning.ts'
import { projectsFor } from './projects.ts'

function assertHttps(url: string | undefined, path: string) {
  if (url !== undefined) assert.ok(url.startsWith('https://'), `${path} must start with https://: ${url}`)
}

it('has unique career ids, newest-first years, and HTTPS links', () => {
  let ids = new Set<string>()
  for (let [index, job] of CAREER.entries()) {
    assert.ok(job.id.trim(), `career[${index}].id must not be blank`)
    assert.ok(!ids.has(job.id), `Duplicate career id: ${job.id}`)
    ids.add(job.id)
    assert.match(job.start, /^\d{4}$/, `${job.id}.start must be a four-digit year`)
    assert.match(job.end, /^(?:\d{4}|Now)$/, `${job.id}.end must be a four-digit year or Now`)
    let previous = CAREER[index - 1]
    if (previous) assert.ok(previous.start >= job.start, `${job.id} (${job.start}) should come before ${previous.id} (${previous.start})`)

    assertHttps(job.url, `${job.id}.url`)
    job.highlights?.forEach(({ url }, i) => assertHttps(url, `${job.id}.highlights[${i}].url`))
    job.pt?.highlights?.forEach(({ url }, i) => assertHttps(url, `${job.id}.pt.highlights[${i}].url`))
  }
})

it('keeps the same career ids in the same order in Portuguese', () => {
  assert.deepEqual(careerFor('pt').map((job) => job.id), CAREER.map((job) => job.id))
})

for (let [row, cardsFor] of [['projects', projectsFor], ['learning', learningFor]] as const) {
  it(`uses HTTPS links and keeps Portuguese item links aligned in ${row}`, () => {
    for (let card of cardsFor('en')) {
      let path = `${row}.${card.id}`
      assertHttps(card.url, `${path}.url`)
      card.items?.forEach(({ url }, i) => assertHttps(url, `${path}.items[${i}].url`))

      let pt = card.pt?.items
      if (!pt) continue
      assert.equal(pt.length, card.items?.length ?? 0, `${path}.pt.items must match the English item count`)
      pt.forEach(({ url }, i) => assert.equal(url, card.items?.[i]?.url, `${path}.pt.items[${i}].url must match English`))
    }
  })
}

function assertNonblankStrings(value: unknown, path: string): void {
  if (typeof value === 'string') {
    assert.ok(value.trim(), `${path} must not be blank`)
  } else if (value && typeof value === 'object') {
    for (let [key, child] of Object.entries(value)) assertNonblankStrings(child, `${path}.${key}`)
  }
}

for (let [lang, copy] of Object.entries(COPY)) {
  it(`has no blank strings in COPY.${lang}`, () => {
    assertNonblankStrings(copy, `COPY.${lang}`)
  })
}
