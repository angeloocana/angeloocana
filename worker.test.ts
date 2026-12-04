import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import worker from './worker.ts'

const ETAG = '"clip-version"'
const MEDIA_URL = 'https://angeloocana.com/media/clips/c12345678.mp4?v=0123456789'

const env: Parameters<typeof worker.fetch>[1] = {
  ASSETS: { async fetch() { throw new Error('Media should not reach the static asset binding') } },
  MEDIA: {
    async get(key, { range, onlyIf }) {
      assert.equal(key, 'clips/c12345678.mp4')
      let bytes = 'abcd'
      let object = {
        size: bytes.length,
        httpEtag: ETAG,
        writeHttpMetadata(headers: Headers) { headers.set('Content-Type', 'video/mp4') },
      }
      if (onlyIf?.get('If-None-Match') === ETAG) return object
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
      if ((offset !== undefined && offset >= object.size) || suffix === 0) throw new RangeError(header)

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

it('returns 416 when a range starts past the end of the object', async () => {
  let response = await worker.fetch(new Request(MEDIA_URL, { headers: { Range: 'bytes=10-' } }), env)
  assert.equal(response.status, 416)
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
        return { size: bytes.length, httpEtag: '"fake"', writeHttpMetadata() {}, body: new Response(bytes).body! }
      },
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
