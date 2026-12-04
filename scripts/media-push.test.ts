import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as assert from 'remix/assert'
import { it, type TestContext } from 'remix/test'

import { versionedMediaKey } from '../app/content/media-keys.ts'
import { pushMedia } from './media-push.ts'
import type { ObjectStore } from './review-publish-media.ts'

const clip = { id: 'h-fixture', rejected: false, cat: 'ice', label: { en: 'Test cut', pt: 'Teste' }, star: 0, score: 3, source: 'montage' }
const clips = [clip, { ...clip, id: 'h-previous', rejected: true }]
const video = `clips/${clip.id}.mp4`
const poster = `clips/${clip.id}.jpg`
const clipsJson = JSON.stringify(clips) + '\n'
const manifestJson = JSON.stringify({ 'clips/h-previous.mp4': '0011223344' }) + '\n'
const read = (file: string) => readFileSync(file, 'utf8')

function tempMediaRoot(t: TestContext) {
  let root = mkdtempSync(join(tmpdir(), 'media-push-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function fixture(t: TestContext, duringPut?: () => void) {
  let mediaRoot = tempMediaRoot(t)
  let clipsFile = join(mediaRoot, 'clips.json')
  let manifestFile = join(mediaRoot, 'media.json')
  writeFileSync(clipsFile, clipsJson)
  writeFileSync(manifestFile, manifestJson)
  mkdirSync(join(mediaRoot, 'media', 'clips'), { recursive: true })
  writeFileSync(join(mediaRoot, 'media', video), 'fixture video')
  writeFileSync(join(mediaRoot, 'media', poster), 'fixture poster')
  let puts = new Map<string, string>()
  let store: ObjectStore = {
    async put(object, file) {
      puts.set(object, read(file))
      if (object.endsWith(`/${video}`)) duringPut?.()
    },
    async remove(object) { assert.fail(`Manual upload tried to remove ${object}`) },
  }
  return { options: { mediaRoot, clipsFile, manifestFile, store, dryRun: false }, puts }
}

function expectRefusal(t: TestContext, args: string[], message: RegExp, { autopublish = '0', pending = false } = {}) {
  let root = tempMediaRoot(t)
  let work = join(root, 'work')
  mkdirSync(work)
  // If a guard breaks, stop before touching the checkout JSON or calling the real store.
  writeFileSync(join(work, 'review-publish-media.json'), 'null')
  if (pending) writeFileSync(join(work, 'publish-pending'), '')
  let entry = fileURLToPath(new URL('./media-push.ts', import.meta.url))
  let result = spawnSync(process.execPath, ['--import', 'remix/node-tsx', entry, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ANGELOOCANA_MEDIA: root, REVIEW_AUTOPUBLISH: autopublish, REVIEW_PUBLISH_LOCKED: '0' },
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, message)
}

it('refuses unknown arguments and repeated --dry-run', (t) => {
  for (let args of [['--unknown'], ['--dry-run', '--dry-run']]) {
    expectRefusal(t, args, /^Error: Usage: npm run media:push -- \[--dry-run\]$/m)
  }
})

it('refuses the old automatic publisher invocation', (t) => {
  expectRefusal(t, [], /^Error: Restart the idle review server to use the new publisher\.$/m, { autopublish: '1' })
})

it('refuses when a legacy publish is pending', (t) => {
  expectRefusal(t, [], /^Error: Recover the previous review publish before uploading manually\.$/m, { pending: true })
})

it('does not upload or rewrite either JSON file in dry-run mode', async (t) => {
  let { options, puts } = fixture(t)
  await pushMedia({ ...options, dryRun: true })
  assert.equal(puts.size, 0)
  assert.equal(read(options.clipsFile), clipsJson)
  assert.equal(read(options.manifestFile), manifestJson)
})

for (let [name, which, edited] of [
  ['clips.json', 'clipsFile', JSON.stringify([{ ...clip, star: 1 }, clips[1]]) + '\n'],
  ['media.json', 'manifestFile', JSON.stringify({ [video]: '0011223344' }) + '\n'],
] as const) {
  it(`leaves both files alone when ${name} changes during the upload`, async (t) => {
    let { options } = fixture(t, () => writeFileSync(options[which], edited))
    await assert.rejects(() => pushMedia(options), /Clip data changed during the upload\. Retry before committing\./)
    assert.equal(read(options.clipsFile), which === 'clipsFile' ? edited : clipsJson)
    assert.equal(read(options.manifestFile), which === 'manifestFile' ? edited : manifestJson)
  })
}

it('writes both JSON files without removing any objects', async (t) => {
  let { options, puts } = fixture(t)
  await pushMedia(options)
  assert.equal(read(options.clipsFile), JSON.stringify(clips, null, 1) + '\n')
  let manifest = JSON.parse(read(options.manifestFile))
  assert.deepEqual(Object.keys(manifest).sort(), [poster, video])
  assert.equal(puts.size, 2)
  assert.equal(puts.get(versionedMediaKey(video, manifest[video])), 'fixture video')
  assert.equal(puts.get(versionedMediaKey(poster, manifest[poster])), 'fixture poster')
})
