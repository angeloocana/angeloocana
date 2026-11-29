import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseProbe } from '../checks.ts'

const past = '2b8eee52a366805210dec0e875adb54280c0af83'
const fake = 'a'.repeat(40)
const signal = new AbortController().signal
const check = (
  id: number,
  conclusion: string,
  name = 'Workers Builds: angeloocana',
  appId = 85455,
) => ({
  id,
  name,
  status: 'completed',
  conclusion,
  app: { id: appId },
})
const checkRuns = (...checks: unknown[]) => JSON.stringify({ check_runs: checks })
const home = (sha: string) =>
  `<html><head><meta name="build-commit" content="${sha}"></head></html>`

test('a past master landing becomes live only when both pages serve its exact commit', async () => {
  const fetched = new Set<string>()
  const nonces = new Set<string | null>()
  let pt = fake
  const probe = releaseProbe(
    async (input, init) => {
      const url = new URL(String(input))
      if (url.host === 'api.github.com') {
        assert.equal(url.pathname, `/repos/angeloocana/angeloocana/compare/${past}...master`)
        return Response.json({ status: 'ahead' })
      }
      assert.equal(url.host, 'angeloocana.com')
      assert.equal(init?.redirect, 'manual')
      assert.equal(new Headers(init?.headers).get('Cache-Control'), 'no-cache')
      assert.ok(url.searchParams.get('release'))
      nonces.add(url.searchParams.get('release'))
      fetched.add(url.pathname)
      if (url.pathname === '/pt/' && pt === '') return new Response(null, { status: 301 })
      return new Response(home(url.pathname === '/pt/' ? pt : past))
    },
    async (endpoint) => {
      assert.match(
        endpoint,
        new RegExp(`^repos/angeloocana/angeloocana/commits/${past}/check-runs\\?`),
      )
      return checkRuns(check(1, 'success'))
    },
  )
  const pushed = await probe(past, 'push', signal)
  assert.equal(pushed.receipt.state, 'waiting')
  assert.equal(pushed.next, 'build')
  const built = await probe(past, pushed.next, signal)
  assert.equal(built.receipt.state, 'build passed')
  assert.equal(built.next, 'site')
  assert.deepEqual([...fetched], [])

  assert.match(
    (await probe(past, built.next, signal)).receipt.detail,
    /\/pt\/ does not show this commit/,
  )
  pt = ''
  assert.match((await probe(past, built.next, signal)).receipt.detail, /\/pt\/ returned 301/)
  pt = past
  const live = await probe(past, built.next, signal)
  assert.equal(live.receipt.state, 'live')
  assert.equal(live.next, undefined)
  assert.deepEqual([...fetched].sort(), ['/', '/pt/'])
  assert.equal(nonces.size, 3)
})

test('an unpushed or failed commit cannot reach the production check', async () => {
  let pushed = false
  let builds = 0
  let deployedCheckPresent = false
  const probe = releaseProbe(
    async (input) => {
      assert.equal(new URL(String(input)).host, 'api.github.com')
      return pushed ? Response.json({ status: 'identical' }) : new Response(null, { status: 404 })
    },
    async () => {
      builds++
      return checkRuns(
        check(4, 'success', 'Workers Builds: angeloocana', 1),
        check(3, 'success', 'Workers Builds: another-site'),
        ...(deployedCheckPresent ? [check(1, 'success'), check(2, 'failure')] : []),
      )
    },
  )
  const unpushed = await probe(fake, 'push', signal)
  assert.equal(unpushed.receipt.state, 'not pushed')
  assert.equal(unpushed.next, undefined)
  assert.equal(builds, 0)
  pushed = true
  const found = await probe(fake, 'push', signal)
  assert.equal(found.next, 'build')
  const waiting = await probe(fake, found.next, signal)
  assert.equal(waiting.receipt.state, 'waiting')
  assert.equal(waiting.next, 'build')
  deployedCheckPresent = true
  const failed = await probe(fake, waiting.next, signal)
  assert.equal(failed.receipt.state, 'build failed')
  assert.equal(failed.next, undefined)
  assert.equal(builds, 2)
})
