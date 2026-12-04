import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { reviewDenied, reviewMediaDenied } from './review-page.tsx'

// controller.test.ts covers localhost vs example.com, a forwarded Host and bad write Origins through the
// router; review-intake.test.ts covers Sec-Fetch-Site: same-site and a foreign Origin on private media.
function withNodeEnv(value: string | undefined, run: () => void) {
  let previous = process.env.NODE_ENV
  if (value === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = value
  try {
    run()
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  }
}

let local = 'http://localhost:44100/review'
let status = (request: Request) => reviewDenied(request)?.status

describe('reviewDenied', () => {
  it('serves IPv6 loopback in the URL and the Host', () => withNodeEnv('development', () => {
    assert.equal(status(new Request('http://[::1]:44100/review', { headers: { Host: '[::1]:44100' } })), undefined)
  }))

  it('never counts a Host that only parses to loopback as local', () => withNodeEnv('development', () => {
    // URL.parse reads several of these as localhost. Through Node's HTTP server, the `/..` forms reached
    // reviewDenied with a localhost URL and were served before the whole Host had to match (the `@` forms
    // with credentials die in `new Request`).
    for (let host of ['example.com@localhost', 'localhost.example.com', '127.0.0.1.nip.io', 'localhost:44100/evil',
      'localhost:44100/evil/..', 'localhost\\@example.com', 'localhost\\@example.com/..', '127.0.0.1:44100@example.com',
      '', '[::1', 'localhost:99999']) {
      assert.equal(status(new Request(local, { headers: { Host: host } })), 404, JSON.stringify(host))
    }
  }))

  it('stays off from localhost unless NODE_ENV is development', () => {
    for (let env of [undefined, 'production', 'test']) {
      withNodeEnv(env, () => assert.equal(status(new Request(local, { headers: { Host: 'localhost:44100' } })), 404, String(env)))
    }
  })
})

describe('reviewMediaDenied', () => {
  let media = (headers: Record<string, string>) => reviewMediaDenied(new Request(local, { headers }))?.status

  it('serves same-origin and direct loads, and refuses cross-site or another loopback port', () => withNodeEnv('development', () => {
    assert.equal(media({ 'Sec-Fetch-Site': 'none' }), undefined)
    assert.equal(media({ 'Sec-Fetch-Site': 'same-origin', Origin: 'http://localhost:44100' }), undefined)
    assert.equal(media({ 'Sec-Fetch-Site': 'cross-site' }), 403)
    assert.equal(media({ Origin: 'http://localhost:44101' }), 403)
  }))
})
