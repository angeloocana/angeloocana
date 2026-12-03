import { readFileSync } from 'node:fs'
import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { heroClipUrl, homeOrder, mediaUrl, type Clip } from './clips.ts'

// Development URLs may use local files instead of the committed manifest.
assert.notEqual(process.env.NODE_ENV, 'development')
const versions: Record<string, string> = JSON.parse(readFileSync(new URL('./media.json', import.meta.url), 'utf8'))
const missingId = 'missing-clip-fixture'

function clip(id: string, star: number, score: number, rejected = false): Clip {
  return { id, cat: 'ice', label: { en: id, pt: id }, source: 'phone', star, score, rejected }
}

it('puts live starred clips first by star, then score, and includes each live clip once', () => {
  let clips = [
    clip('unstarred-a', 0, 5),
    clip('one-star', 1, 5),
    clip('three-star-lower-score', 3, 2),
    clip('rejected-starred', 3, 5, true),
    clip('unstarred-b', 0, 1),
    clip('three-star-higher-score', 3, 4),
    clip('rejected-unstarred', 0, 5, true),
  ]
  let ids = homeOrder(clips, 0).map(({ id }) => id)

  assert.deepEqual(ids.slice(0, 3), ['three-star-higher-score', 'three-star-lower-score', 'one-star'])
  assert.deepEqual(ids.slice(3).sort(), ['unstarred-a', 'unstarred-b'])
})

it('includes the manifest version in the media URL', () => {
  let key = 'joj/desktop.webp'
  assert.ok(versions[key], `${key} must be in media.json`)
  assert.equal(mediaUrl(key), `/media/${key}?v=${versions[key]}`)
})

it('names the upload command when the media key is missing', () => {
  assert.throws(() => mediaUrl(`clips/${missingId}.mp4`), /npm run media:push/)
})

it('returns a versioned hero URL only when the cut exists', () => {
  let key = 'hero/h-ice-phone.mp4'
  assert.ok(versions[key], `${key} must be in media.json`)
  assert.equal(heroClipUrl('h-ice', 'phone'), `/media/${key}?v=${versions[key]}`)
  assert.equal(heroClipUrl(missingId, 'phone'), undefined)
})
