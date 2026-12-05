import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { afterAll, afterEach, beforeEach, it } from 'remix/test'

import type { Clip } from './clips.ts'
import { queueReviewRevision } from './review-queue.ts'

const root = mkdtempSync(join(tmpdir(), 'review takedown-'))
const work = join(root, 'work')
const python = join(root, 'stub-python')
const argvFile = join(work, 'argv')
const rejected: Clip = {
  id: 'h-rejected', cat: 'ice', label: { en: 'Fixture', pt: 'Exemplo' },
  star: 0, rejected: true, score: 1, source: 'phone',
}
const kept: Clip = { ...rejected, id: 'h-kept', rejected: false }
let takeDownReviewClip: typeof import('./review-takedown.ts').takeDownReviewClip
let previousEnv: Record<string, string | undefined>

function stubCli(code = 0, stderr = '') {
  writeFileSync(python, `#!/bin/sh
printf '%s\\000' "$@" > "$ANGELOOCANA_MEDIA/work/argv"
${stderr ? `printf '%s\\n' '${stderr}' >&2\n` : ''}exit ${code}
`, { mode: 0o700 })
}

beforeEach(async () => {
  let env = { ANGELOOCANA_MEDIA: root, REVIEW_AUTOPUBLISH: '1', PYTHON: python }
  previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  mkdirSync(work)
  stubCli()
  queueReviewRevision(root, [kept, rejected])
  // The handler captures the media root on import. Refuse to run against any other root.
  assert.equal((await import('./media-dir.ts')).MEDIA_DIR, root)
  takeDownReviewClip = (await import('./review-takedown.ts')).takeDownReviewClip
})

afterEach(() => {
  for (let [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(work, { recursive: true, force: true })
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function takeDown(id = rejected.id, body = '{"confirm":true}') {
  return takeDownReviewClip(new Request(`http://localhost/review/takedown/${id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  }), id)
}

async function assertRefused(response: Response, status: number, reason: RegExp) {
  assert.equal(response.status, status)
  assert.match((await response.json()).error, reason)
  assert.equal(existsSync(argvFile), false, 'Refusing the request must not run the CLI')
}

it('requires recovery of a pending legacy publish before takedown', async () => {
  writeFileSync(join(work, 'publish-pending'), 'legacy marker\n')
  await assertRefused(await takeDown(), 409, /Recover/)
})

for (let [label, body] of [
  ['missing confirm', '{}'],
  ['string confirm', '{"confirm":"true"}'],
  ['a non-JSON body', 'not JSON'],
]) {
  it(`refuses takedown with ${label}`, async () => {
    await assertRefused(await takeDown(rejected.id, body), 400, /Confirm/)
  })
}

it('returns 404 for an unknown clip', async () => {
  await assertRefused(await takeDown('h-unknown'), 404, /Unknown clip/)
})

it('refuses to run the CLI for a clip that is not rejected', async () => {
  await assertRefused(await takeDown(kept.id), 409, /Reject the clip/)
})

it('returns a publishing-in-progress conflict when the CLI exits 75', async () => {
  stubCli(75)
  let response = await takeDown()
  assert.equal(response.status, 409)
  assert.match((await response.json()).error, /in progress/)
})

it('keeps CLI stderr out of the 502 response', async (t) => {
  let stderr = 'synthetic private CLI diagnostic'
  stubCli(1, stderr)
  let log = t.mock.method(console, 'error', () => {})
  let response = await takeDown()
  assert.equal(response.status, 502)
  assert.equal((await response.text()).includes(stderr), false, 'The response must not expose CLI stderr')
  assert.ok(log.mock.calls.some((call) => call.arguments.includes(stderr)), 'The CLI diagnostic should reach the server log')
})

it('removes media for a rejected clip through the publish lock', async () => {
  let response = await takeDown()
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { removed: true })
  assert.deepEqual(readFileSync(argvFile, 'utf8').split('\0'), [
    'scripts/clips/review_io.py', '--publish-lock', root, process.execPath,
    '--import', 'remix/node-tsx', 'scripts/publish-review.ts', '--takedown', rejected.id, '',
  ])
})
