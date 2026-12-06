import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { afterAll, afterEach, beforeEach, it } from 'remix/test'

// loadMoments() asks clips.py to find a video's moments only when its json is missing or stale, once even when
// the cut editor asks twice, and forgets a failed attempt so the next request retries.
const base = mkdtempSync(join(tmpdir(), 'cut-moments-'))
const root = join(base, 'media-root')
const previousRoot = process.env.ANGELOOCANA_MEDIA
process.env.ANGELOOCANA_MEDIA = root
afterAll(() => {
  if (previousRoot === undefined) delete process.env.ANGELOOCANA_MEDIA
  else process.env.ANGELOOCANA_MEDIA = previousRoot
  rmSync(base, { recursive: true, force: true })
})
const { MEDIA_DIR } = await import('./media-dir.ts')
assert.equal(MEDIA_DIR, root)
const { MOMENTS_DIR, loadMoments } = await import('./cuts.ts')

const item = (id: string, privateFor?: string) => ({ id, src: `${id}.mp4`, path: `${id}.mp4`, source: 'Phone', ts: 0, dur: 4, w: 9, h: 16, privateFor })
mkdirSync(join(root, 'index'), { recursive: true })
writeFileSync(join(root, 'index', 'items.json'), JSON.stringify([item('v1'), item('v2'), item('v3', 'c11111111'), item('x1'), item('v1x')]))

// Stands in for `python3 clips.py moments <vid>`: counts its calls, then fails or writes the moments and sheet.
const calls = join(base, 'calls')
const failing = join(base, 'fail')
const stub = join(base, 'python')
writeFileSync(stub, `#!/bin/sh
echo "$3" >> "${calls}"
sleep 0.1
[ -e "${failing}" ] && exit 1
dir="$ANGELOOCANA_MEDIA/work/moments"
mkdir -p "$dir"
printf '{"version":1,"id":"%s","dur":4,"w":90,"h":160,"cols":2,"moments":[{"s":0,"e":2,"shot":true,"motion":1,"sharp":1}]}' "$3" > "$dir/$3.json"
: > "$dir/$3.jpg"
`)
chmodSync(stub, 0o755)

const stubCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [])
const writeMoments = (vid: string, version: number) => {
  mkdirSync(MOMENTS_DIR, { recursive: true })
  writeFileSync(join(MOMENTS_DIR, `${vid}.json`), JSON.stringify({ version, id: vid, dur: 4, w: 90, h: 160, cols: 2, moments: [] }))
  writeFileSync(join(MOMENTS_DIR, `${vid}.jpg`), '')
}

let previousPython: string | undefined
beforeEach(() => {
  previousPython = process.env.PYTHON
  process.env.PYTHON = stub
})
afterEach(() => {
  if (previousPython === undefined) delete process.env.PYTHON
  else process.env.PYTHON = previousPython
  rmSync(MOMENTS_DIR, { recursive: true, force: true })
  rmSync(calls, { force: true })
  rmSync(failing, { force: true })
})

it('reads fresh moments without running clips.py and versions the sheet by its mtime', async () => {
  writeMoments('v1', 1)
  let when = new Date('2026-01-02T03:04:05Z')
  utimesSync(join(MOMENTS_DIR, 'v1.jpg'), when, when)
  let data = await loadMoments('v1')
  let version = (when.getTime() / 1000).toString(36)
  assert.deepEqual(data, { version: 1, id: 'v1', dur: 4, w: 90, h: 160, cols: 2, moments: [], sheet: `/review/sheet/v1?v=${version}` })
  assert.deepEqual(stubCalls(), [])
})

it('finds missing moments once for two requests at the same time, then reads them', async () => {
  let [a, b] = await Promise.all([loadMoments('v1'), loadMoments('v1')])
  assert.deepEqual(stubCalls(), ['v1'])
  assert.equal(a?.moments.length, 1)
  assert.deepEqual(b, a)
  assert.deepEqual(await loadMoments('v1'), a)
  assert.deepEqual(stubCalls(), ['v1'])
})

it('finds stale moments again once', async () => {
  writeMoments('v2', 0)
  let [a, b] = await Promise.all([loadMoments('v2'), loadMoments('v2')])
  assert.deepEqual(stubCalls(), ['v2'])
  assert.equal(a?.moments.length, 1)
  assert.equal(b?.moments.length, 1)
})

it('returns nothing when clips.py fails and retries on the next request', async () => {
  writeFileSync(failing, '')
  assert.deepEqual(await Promise.all([loadMoments('v1'), loadMoments('v1')]), [undefined, undefined])
  assert.deepEqual(stubCalls(), ['v1'])
  rmSync(failing)
  assert.equal((await loadMoments('v1'))?.moments.length, 1)
  assert.deepEqual(stubCalls(), ['v1', 'v1'])
})

it('returns nothing when python cannot start and retries on the next request', async () => {
  process.env.PYTHON = join(base, 'missing-python')
  assert.equal(await loadMoments('v1'), undefined)
  process.env.PYTHON = stub
  assert.equal((await loadMoments('v1'))?.moments.length, 1)
  assert.deepEqual(stubCalls(), ['v1'])
})

it('adds the cut to the sheet URL only for a private source', async () => {
  writeMoments('v3', 1)
  writeMoments('v1', 1)
  assert.match((await loadMoments('v3', 'c11111111'))!.sheet, /^\/review\/sheet\/v3\?v=[0-9a-z]+&cut=c11111111$/)
  assert.match((await loadMoments('v1'))!.sheet, /^\/review\/sheet\/v1\?v=[0-9a-z]+$/)
})

it("refuses bad ids and another cut's private source without running clips.py", async () => {
  for (let vid of ['../v1', 'v1x', 'x1', 'v9']) assert.equal(await loadMoments(vid), undefined, vid)
  assert.equal(await loadMoments('v3'), undefined)
  assert.equal(await loadMoments('v3', 'c22222222'), undefined)
  assert.deepEqual(stubCalls(), [])
})
