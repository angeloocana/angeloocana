import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import worker from './worker.ts'

const ETAG = '"clip-version"'
const MEDIA_URL = 'https://angeloocana.com/media/clips/c12345678.mp4?v=0123456789'

// What the Workers runtime throws for R2's InvalidRange (wrangler 4.151.1 dev, local R2)
const R2_RANGE_ERROR = 'get: The requested range is not satisfiable (10039)'

const UPLOADED = new Date('2026-12-01T12:00:00.250Z')
const BEFORE = 'Tue, 01 Dec 2026 11:00:00 GMT'
const AFTER = 'Tue, 01 Dec 2026 13:00:00 GMT'
const SAME_SECOND = 'Tue, 01 Dec 2026 12:00:00 GMT'

// R2's own evaluation of onlyIf headers (miniflare's _testR2Conditional, wrangler 4.151.1): it throws
// on a malformed entity tag, reads anything Date.parse accepts ("1" is 2001), and lets a passing
// If-None-Match or If-Match settle If-Modified-Since or If-Unmodified-Since
function r2Conditional(onlyIf: Headers) {
  let tags = (name: string) => {
    let value = onlyIf.get(name)
    if (value === null) return undefined
    return (value.match(/(?:[^,"]|"[^"]*")+/g) ?? []).map((tag) => tag.trim()).filter(Boolean).map((tag) => {
      if (tag === '*') return { type: 'wildcard', value: '' }
      let match = /^(W\/)?("[^"]*")$/.exec(tag)
      if (!match) throw new Error(`Invalid ETag in ${name.toLowerCase()} header`)
      return { type: match[1] ? 'weak' : 'strong', value: match[2] }
    })
  }
  let date = (name: string) => {
    let value = onlyIf.get(name)
    return value === null || Number.isNaN(Date.parse(value)) ? undefined : Date.parse(value)
  }
  let has = (list: { type: string; value: string }[], weak: boolean) =>
    list.some((tag) => tag.type === 'wildcard' || (tag.value === ETAG && (tag.type === 'strong' || weak)))
  let [matches, doesNotMatch] = [tags('If-Match'), tags('If-None-Match')]
  let [after, before] = [date('If-Modified-Since'), date('If-Unmodified-Since')]
  let uploaded = Math.floor(UPLOADED.getTime() / 1000) * 1000 // the runtime asks for secondsGranularity
  let ifMatch = !matches || has(matches, false)
  let ifNoneMatch = !doesNotMatch || !has(doesNotMatch, true)
  let ifModifiedSince = after === undefined || after < uploaded || (doesNotMatch !== undefined && ifNoneMatch)
  let ifUnmodifiedSince = before === undefined || uploaded < before || (matches !== undefined && ifMatch)
  return ifMatch && ifNoneMatch && ifModifiedSince && ifUnmodifiedSince
}

const env: Parameters<typeof worker.fetch>[1] = {
  ASSETS: { async fetch() { throw new Error('Media should not reach the static asset binding') } },
  MEDIA: {
    async head(key) {
      assert.equal(key, 'clips/c12345678.mp4')
      return { size: 4, httpEtag: ETAG, uploaded: UPLOADED, writeHttpMetadata() {} }
    },
    async get(key, { range, onlyIf }) {
      assert.equal(key, 'clips/c12345678.mp4')
      let bytes = 'abcd'
      let object = {
        size: bytes.length,
        httpEtag: ETAG,
        uploaded: UPLOADED,
        writeHttpMetadata(headers: Headers) { headers.set('Content-Type', 'video/mp4') },
      }
      if (onlyIf && !r2Conditional(onlyIf)) return object
      let header = range?.get('Range')
      if (!header) return { ...object, body: new Response(bytes).body! }

      let match = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/.exec(header)
      if (!match) throw new Error(`Unsupported test range: ${header}`)
      let [, first, last, count] = match
      let offset = first ? Number(first) : undefined
      let limit = last ? Number(last) + 1 : undefined
      let reportedRange = offset === undefined
        ? { offset, length: undefined, suffix: Number(count) }
        : { offset, length: limit === undefined ? undefined : limit - offset, suffix: undefined }
      let { suffix } = reportedRange
      if ((offset !== undefined && offset >= object.size) || suffix === 0) throw new Error(R2_RANGE_ERROR)

      let content = suffix !== undefined ? bytes.slice(-suffix) : bytes.slice(offset, limit)
      return { ...object, range: reportedRange, body: new Response(content).body! }
    },
  },
}

it('adds security headers without changing full, ranged or revalidated media responses', async () => {
  const cases: { status: number; requestHeaders: HeadersInit; content: string; contentRange: string | null }[] = [
    { status: 200, requestHeaders: {}, content: 'abcd', contentRange: null },
    { status: 206, requestHeaders: { Range: 'bytes=0-1' }, content: 'ab', contentRange: 'bytes 0-1/4' },
    { status: 206, requestHeaders: { Range: 'bytes=-2' }, content: 'cd', contentRange: 'bytes 2-3/4' },
    { status: 206, requestHeaders: { Range: 'bytes=2-' }, content: 'cd', contentRange: 'bytes 2-3/4' },
    { status: 206, requestHeaders: { Range: 'bytes=-10' }, content: 'abcd', contentRange: 'bytes 0-3/4' },
    { status: 304, requestHeaders: { 'If-None-Match': ETAG }, content: '', contentRange: null },
  ]

  for (let { status, requestHeaders, content, contentRange } of cases) {
    let request = new Request(MEDIA_URL, { headers: requestHeaders })
    let response = await worker.fetch(request, env)
    let range = request.headers.get('Range') ?? undefined
    assert.equal(response.status, status, range)
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin')
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY')
    assert.equal(response.headers.get('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()')
    assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000')
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=604800')
    assert.equal(response.headers.get('ETag'), ETAG)
    assert.equal(response.headers.get('Accept-Ranges'), 'bytes')
    assert.equal(response.headers.get('Content-Type'), 'video/mp4')
    assert.equal(response.headers.get('Content-Range'), contentRange, range)
    assert.equal(await response.text(), content, range)
  }

  for (let [origin, expected] of [
    ['https://www.angeloocana.com', 'max-age=31536000'],
    ['https://angeloocana.angeloocana.workers.dev', null],
    ['http://angeloocana.com', null],
  ] as const) {
    let url = new URL(MEDIA_URL)
    let response = await worker.fetch(new Request(new URL(url.pathname + url.search, origin)), env)
    assert.equal(response.headers.get('Strict-Transport-Security'), expected, origin)
  }
})

it('returns 416 with the object size when a range starts past the end of the object', async () => {
  let response = await worker.fetch(new Request(MEDIA_URL, { headers: { Range: 'bytes=10-' } }), env)
  assert.equal(response.status, 416)
  assert.equal(response.headers.get('Content-Range'), 'bytes */4')
  assert.equal(response.headers.get('Cache-Control'), null)

  let heads = 0
  let headFails = { ...env, MEDIA: { ...env.MEDIA, async head(): Promise<never> { heads++; throw new Error('Network connection lost.') } } }
  for (let range of ['bytes=0-1', undefined]) {
    let ok = await worker.fetch(new Request(MEDIA_URL, { headers: range ? { Range: range } : {} }), headFails)
    assert.equal(ok.status, range ? 206 : 200)
  }
  assert.equal(heads, 0, 'served requests never pay for head()')
  let unsized = await worker.fetch(new Request(MEDIA_URL, { headers: { Range: 'bytes=10-' } }), headFails)
  assert.equal(unsized.status, 416)
  assert.equal(unsized.headers.get('Content-Range'), null)
  assert.equal(heads, 1)
})

it('answers an R2 failure with an uncached 503, never a 416', async () => {
  let logged: unknown[][] = []
  let error = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    // a range error without a Range header is not the request's fault either
    for (let [message, headers] of [
      ['Network connection lost.', {}],
      ['get: clips/c12345678.mp4: Network connection lost.', { Range: 'bytes=0-1' }],
      [R2_RANGE_ERROR, {}],
    ] as [string, HeadersInit][]) {
      let failing = { ...env, MEDIA: { ...env.MEDIA, async get(): Promise<never> { throw new Error(message) } } }
      let response = await worker.fetch(new Request(MEDIA_URL, { headers }), failing)
      assert.equal(response.status, 503, message)
      assert.equal(response.headers.get('Cache-Control'), null)
      assert.equal(response.headers.get('ETag'), null)
      assert.equal(response.headers.get('Content-Range'), null)
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
      assert.equal(response.headers.get('X-Frame-Options'), 'DENY')
      assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000')
    }
  } finally {
    console.error = error
  }
  assert.equal(logged.length, 3)
  for (let line of logged.flat()) assert.ok(!String(line).includes('c12345678'), String(line))
})

it('answers conditional requests the way RFC 9110 orders them, ignoring malformed validators', async () => {
  const cases: [number, HeadersInit][] = [
    // seen live on 4 Dec 2026: 304, 304, 503 and 200
    [412, { 'If-Match': '"x"' }],
    [200, { 'If-Unmodified-Since': '1' }],
    [200, { 'If-None-Match': 'no-quotes' }],
    [200, { 'If-Modified-Since': 'garbage' }],
    [200, { 'If-Match': 'no-quotes' }],
    [304, { 'If-None-Match': '*' }],
    [304, { 'If-None-Match': `"x", W/${ETAG}` }],
    [200, { 'If-None-Match': '"x", "a,b"' }],
    [200, { 'If-Match': ETAG }],
    [200, { 'If-Match': '*' }],
    [412, { 'If-Match': `W/${ETAG}` }],
    [412, { 'If-Unmodified-Since': BEFORE }],
    [200, { 'If-Unmodified-Since': AFTER }],
    [304, { 'If-Modified-Since': AFTER }],
    [200, { 'If-Modified-Since': BEFORE }],
    [304, { 'If-Modified-Since': SAME_SECOND }],
    [412, { 'If-Unmodified-Since': SAME_SECOND }],
    [304, { 'If-Modified-Since': 'Tue Dec  1 13:00:00 2026' }],
    // impossible dates are ignored, not rolled over (31 Nov would be 1 Dec)
    [200, { 'If-Unmodified-Since': 'Tue, 31 Nov 2026 12:00:00 GMT' }],
    [200, { 'If-Unmodified-Since': 'Tue, 01 Dec 2026 24:00:00 GMT' }],
    [200, { 'If-Unmodified-Since': 'Wed, 01 Dec 2026 11:00:00 GMT' }],
    [412, { 'If-Unmodified-Since': 'Tuesday, 01-Dec-26 11:00:00 GMT' }],
    [200, { 'If-Unmodified-Since': 'Wednesday, 01-Dec-26 11:00:00 GMT' }],
    // the entity tag outranks the date beside it
    [200, { 'If-None-Match': '"x"', 'If-Modified-Since': AFTER }],
    [304, { 'If-None-Match': ETAG, 'If-Modified-Since': BEFORE }],
    [200, { 'If-Match': ETAG, 'If-Unmodified-Since': BEFORE }],
    [412, { 'If-Match': '"x"', 'If-None-Match': ETAG }],
    // a malformed entity tag still outranks the date beside it
    [200, { 'If-Match': 'no-quotes', 'If-Unmodified-Since': BEFORE }],
    [200, { 'If-None-Match': 'no-quotes', 'If-Modified-Since': AFTER }],
    [412, { 'If-Match': '"x"', Range: 'bytes=0-1' }],
  ]
  for (let [status, requestHeaders] of cases) {
    let label = JSON.stringify(requestHeaders)
    let response = await worker.fetch(new Request(MEDIA_URL, { headers: requestHeaders }), env)
    assert.equal(response.status, status, label)
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff', label)
    assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000', label)
    assert.equal(response.headers.get('ETag'), status === 412 ? null : ETAG, label)
    assert.equal(response.headers.get('Cache-Control'), status === 412 ? null : 'public, max-age=604800', label)
    assert.equal(response.headers.get('Content-Range'), null, label)
    assert.equal(await response.text(), status === 200 ? 'abcd' : '', label)
  }
})

it('returns only headers for full and ranged HEAD requests', async () => {
  let full = await worker.fetch(new Request(MEDIA_URL, { method: 'HEAD' }), env)
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('Content-Length'), '4')
  assert.equal(full.body, null)

  let partial = await worker.fetch(new Request(MEDIA_URL, { method: 'HEAD', headers: { Range: 'bytes=0-1' } }), env)
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('Content-Range'), 'bytes 0-1/4')
  assert.equal(partial.headers.get('Content-Length'), null)
  assert.equal(partial.body, null)
})

it('allows only GET and HEAD for media requests', async () => {
  let response = await worker.fetch(new Request(MEDIA_URL, { method: 'POST' }), env)
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('Allow'), 'GET, HEAD')
})

const KEY = 'clips/c12345678.mp4'
const VERSION = 'aBb1D-e2G3h4_IJ5'
const VERSIONED_KEY = `versions/${VERSION}/${KEY}`

function mediaWorker() {
  let lookups: string[] = []
  let objects = new Map([[KEY, 'original cut'], [VERSIONED_KEY, 'new cut']])
  let env = {
    ASSETS: { async fetch(): Promise<Response> { throw new Error('Unexpected asset request') } },
    MEDIA: {
      async get(key: string) {
        lookups.push(key)
        let bytes = objects.get(key)
        if (bytes === undefined) return null
        return { size: bytes.length, httpEtag: '"fake"', uploaded: UPLOADED, writeHttpMetadata() {}, body: new Response(bytes).body! }
      },
      async head(): Promise<null> { throw new Error('Unexpected head request') },
    },
  }
  return { lookups, fetch: (path: string) => worker.fetch(new Request(`https://example.test/media/${path}`), env) }
}

describe('media worker', () => {
  it('keeps legacy URLs on the original object and serves only exact versioned objects', async () => {
    let worker = mediaWorker()
    for (let suffix of ['', '?v=0123456789', '?v=0']) {
      let response = await worker.fetch(`${KEY}${suffix}`)
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'original cut')
    }
    let latest = await worker.fetch(`${KEY}?v=${VERSION}`)
    assert.equal(latest.status, 200)
    assert.equal(await latest.text(), 'new cut')

    let missingVersion = 'b'.repeat(16)
    let missing = await worker.fetch(`${KEY}?v=${missingVersion}`)
    assert.equal(missing.status, 404)
    assert.equal(missing.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(worker.lookups, [KEY, KEY, KEY, VERSIONED_KEY, `versions/${missingVersion}/${KEY}`])
  })

  it('rejects private or malformed media URLs without contacting R2', async () => {
    let worker = mediaWorker()
    for (let path of [
      VERSIONED_KEY,
      `versions%2F${VERSION}/${KEY}`,
      'clips/%ZZ.mp4',
      // URL parsing resolves %2e%2e segments; the allowlist must still refuse what they reach
      'clips/%2e%2e/index/items.json',
      'clips/..%2Findex%2Fitems.json',
      'joj/unlisted.webp',
      `${KEY}?v=`,
      `${KEY}?v=unexpected`,
      `${KEY}?v=0&v=${VERSION}`,
    ]) {
      let response = await worker.fetch(path)
      assert.equal(response.status, 404, path)
      assert.equal(response.headers.get('Cache-Control'), 'no-store', path)
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff', path)
    }
    assert.deepEqual(worker.lookups, [])
  })
})
