// The Cloudflare worker in front of the site (wrangler.jsonc). Pages, scripts and styles are static
// files in dist/ and never reach this code. Only /media/* does (run_worker_first): the videos and
// screenshots live in the angeloocana-media R2 bucket, filled by `npm run media:push`, so the site can
// be built and deployed from git alone. Videos need byte ranges: Safari on iPhone asks for a video in
// pieces and won't play one served whole.

import { isPublicMediaKey, versionedMediaKey } from './app/content/media-keys.ts'

/** The few R2 binding types this file uses (the full set lives in @cloudflare/workers-types). */
type R2Range = { offset: number; length?: number } | { offset?: number; length: number } | { suffix: number }
type R2Object = { size: number; httpEtag: string; uploaded: Date; range?: R2Range; writeHttpMetadata(headers: Headers): void }
type R2ObjectBody = R2Object & { body: ReadableStream }
type R2Bucket = {
  get(key: string, options: { range?: Headers; onlyIf?: Headers }): Promise<R2Object | R2ObjectBody | null>
  head(key: string): Promise<R2Object | null>
}
type Env = { MEDIA: R2Bucket; ASSETS: { fetch(request: Request): Promise<Response> } }

// URLs carry a ?v= of the file's content (app/content/media.json), so a week is safe: a re-cut gets a new URL.
const CACHE = 'public, max-age=604800'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let url = new URL(request.url)
    if (!url.pathname.startsWith('/media/')) return env.ASSETS.fetch(request)

    // _headers only applies to static assets; these are R2 responses, not site documents.
    let headers = new Headers({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    })
    if (url.protocol === 'https:' && (url.hostname === 'angeloocana.com' || url.hostname === 'www.angeloocana.com')) {
      headers.set('Strict-Transport-Security', 'max-age=31536000')
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      headers.set('Allow', 'GET, HEAD')
      return new Response(null, { status: 405, headers })
    }

    let key = mediaObjectKey(url)
    if (!key) return notFound(headers)

    let conditions = preconditions(request.headers)
    let object: R2Object | R2ObjectBody | null
    try {
      object = await env.MEDIA.get(key, { range: request.headers, onlyIf: conditions })
    } catch (error) {
      if (request.headers.has('Range') && isRangeError(error)) {
        // a range past the end of the file; the size costs a second R2 call, but only here
        let size = await env.MEDIA.head(key).then((head) => head?.size, () => undefined)
        if (size !== undefined) headers.set('Content-Range', `bytes */${size}`)
        return new Response(null, { status: 416, headers })
      }
      // R2 failed (an outage, a timeout): say so, uncached, rather than blame the request
      let reason = String(error instanceof Error ? error.message : error).replaceAll(key, '<key>').slice(0, 200)
      console.error(`media: R2 get failed: ${reason}`)
      return new Response(null, { status: 503, headers })
    }
    if (!object) return notFound(headers)

    // R2 sends no body when a condition failed: If-Match or If-Unmodified-Since is the request's (412);
    // otherwise If-None-Match or If-Modified-Since found the browser's copy current (304)
    if (!('body' in object) && preconditionFailed(conditions, object)) return new Response(null, { status: 412, headers })

    object.writeHttpMetadata(headers)
    headers.set('ETag', object.httpEtag)
    headers.set('Cache-Control', CACHE)
    headers.set('Accept-Ranges', 'bytes')
    if (!('body' in object)) return new Response(null, { status: 304, headers })

    let partial = request.headers.has('Range') && object.range
    if (partial) headers.set('Content-Range', contentRange(object.range!, object.size))
    if (request.method === 'HEAD') {
      if (!partial) headers.set('Content-Length', String(object.size))
      return new Response(null, { status: partial ? 206 : 200, headers })
    }
    return new Response(object.body, { status: partial ? 206 : 200, headers })
  },
}

function mediaObjectKey(url: URL): string | undefined {
  // Every public key has a canonical ASCII path. No decoding means encoded separators and
  // malformed escapes cannot become logical keys, or expose the private versions/ prefix.
  let key = url.pathname.slice('/media/'.length)
  let [version, extra] = url.searchParams.getAll('v')
  if (extra !== undefined) return

  if (version === undefined || version === '0' || /^[0-9a-f]{10}$/.test(version)) {
    return isPublicMediaKey(key) ? key : undefined
  }

  // A versioned URL names one immutable object, even when that object is missing.
  try {
    return versionedMediaKey(key, version)
  } catch {
    return undefined
  }
}

// Only well-formed validators reach R2 (RFC 9110 §13.1): it throws on a malformed entity tag and reads
// "1" as a date. If-Match outranks If-Unmodified-Since and If-None-Match outranks If-Modified-Since.
function preconditions(request: Headers) {
  let conditions = new Headers()
  for (let name of ['If-Match', 'If-None-Match']) {
    let value = request.get(name)
    if (value !== null && entityTags(value)) conditions.set(name, value)
  }
  for (let [name, outranked] of [['If-Unmodified-Since', 'If-Match'], ['If-Modified-Since', 'If-None-Match']]) {
    let value = request.get(name)
    if (value !== null && !request.has(outranked) && httpDate(value) !== undefined) conditions.set(name, value)
  }
  return conditions
}

// `*`, or a list of strong or weak entity tags; undefined when malformed
const ETAG = '(?:W/)?"[\\x21\\x23-\\x7e\\x80-\\xff]*"'
const ETAG_LIST = new RegExp(`^[ \\t,]*${ETAG}(?:[ \\t]*,[ \\t,]*${ETAG})*[ \\t,]*$`)

function entityTags(value: string): string[] | undefined {
  if (value.trim() === '*') return ['*']
  return ETAG_LIST.test(value) ? value.match(new RegExp(ETAG, 'g'))! : undefined
}

// The three HTTP-date forms (IMF-fixdate, RFC 850, asctime), each capturing its weekday, day and time
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY = `(${DAYS.join('|')})`
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
const TIME = '(\\d{2}:\\d{2}:\\d{2})'
const HTTP_DATES = [
  new RegExp(`^${DAY}, (\\d{2}) ${MONTH} \\d{4} ${TIME} GMT$`),
  new RegExp(`^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\\d{2})-${MONTH}-\\d{2} ${TIME} GMT$`),
  new RegExp(`^${DAY} ${MONTH} ([ \\d]\\d) ${TIME} \\d{4}$`),
]

// undefined unless a real moment: Date.parse would roll 31 Nov over to 1 Dec, and ignores the weekday
function httpDate(value: string) {
  let match = HTTP_DATES.map((form) => form.exec(value)).find(Boolean)
  let date = new Date(match ? Date.parse(value.endsWith('GMT') ? value : `${value} GMT`) : NaN)
  if (!match || Number.isNaN(date.getTime())) return
  let [, weekday, day, time] = match
  let real = weekday.startsWith(DAYS[date.getUTCDay()]) && date.getUTCDate() === Number(day)
  return real && date.toISOString().slice(11, 19) === time ? date.getTime() : undefined
}

// Whether If-Match (strong comparison) or If-Unmodified-Since (as R2 judges it) is what failed
function preconditionFailed(conditions: Headers, object: R2Object) {
  let ifMatch = conditions.get('If-Match')
  if (ifMatch !== null) return !entityTags(ifMatch)!.some((tag) => tag === '*' || tag === object.httpEtag)
  let since = conditions.get('If-Unmodified-Since')
  return since !== null && object.uploaded.getTime() >= httpDate(since)!
}

// The runtime turns R2's error codes into plain Errors whose message ends in the code: InvalidRange
// is 10039 ("get: The requested range is not satisfiable (10039)").
function isRangeError(error: unknown) {
  return error instanceof Error && error.message.endsWith('(10039)')
}

function notFound(headers: Headers) {
  headers.set('Cache-Control', 'no-store')
  return new Response('Not found', { status: 404, headers })
}

// R2 fills in all three keys of the range, the unused ones as undefined, so test the values, not the keys
function contentRange(range: R2Range, size: number) {
  let { offset, length, suffix } = range as { offset?: number; length?: number; suffix?: number }
  let start = suffix !== undefined ? Math.max(size - suffix, 0) : (offset ?? 0)
  let end = suffix !== undefined || length === undefined ? size - 1 : start + length - 1
  return `bytes ${start}-${Math.min(end, size - 1)}/${size}`
}
