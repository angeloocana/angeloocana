import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { clipMediaId, isPublicMediaKey, PROJECT_MEDIA_KEYS, versionedMediaKey } from './media-keys.ts'

const VERSION = 'aBb1D-e2G3h4_IJ5'

describe('isPublicMediaKey', () => {
  it('accepts clip, hero and listed project keys', () => {
    for (let key of [
      'clips/c0123abcd.mp4',
      'clips/c0123abcd.jpg',
      'clips/h-ice.mp4',
      'hero/h-ice-phone.mp4',
      'hero/h-ice-tile.mp4',
      ...PROJECT_MEDIA_KEYS,
    ]) {
      assert.equal(isPublicMediaKey(key), true, key)
    }
  })

  it('rejects private, traversing and malformed keys', () => {
    for (let key of [
      '',
      'clips/../index/items.json',
      'clips/c0123abcd.mp4/../../index/items.json',
      'hero/../work/review-queue.json',
      'clips/h-..mp4',
      'clips/%2e%2e/index/items.json',
      'clips/%2E%2E%2Findex%2Fitems.json',
      'index/items.json',
      'work/review-queue.json',
      'sources/uploads/u0001.mov',
      `versions/${VERSION}/clips/c0123abcd.mp4`,
      '/clips/c0123abcd.mp4',
      't2f/secret.webp',
      'joj/../index/items.json',
      'clips/C0123ABCD.mp4',
      'clips/c0123abc.mp4',
      'clips/c0123abcde.mp4',
      'clips/c0123abcg.mp4',
      'clips/h-Ice.mp4',
      'clips/h-ice/x.mp4',
      'clips/c0123abcd.mov',
      'clips/c0123abcd.mp4.json',
      'hero/h-ice-desktop.mp4',
      'hero/h-ice.mp4',
      'hero/h-ice-phone.jpg',
      'clips/c0123abcd.mp4\n',
    ]) {
      assert.equal(isPublicMediaKey(key), false, JSON.stringify(key))
    }
  })
})

it('clipMediaId names the clip behind clip and hero keys only', () => {
  assert.equal(clipMediaId('clips/c0123abcd.mp4'), 'c0123abcd')
  assert.equal(clipMediaId('clips/h-ice.jpg'), 'h-ice')
  assert.equal(clipMediaId('hero/h-ice-phone.mp4'), 'h-ice')
  assert.equal(clipMediaId('hero/c0123abcd-tile.mp4'), 'c0123abcd')
  for (let key of ['joj/phone.webp', 'index/items.json', 'clips/c0123abcd.mov', '']) {
    assert.equal(clipMediaId(key), undefined, key)
  }
})

describe('versionedMediaKey', () => {
  it('puts a public key under its 16-character base64url version', () => {
    assert.equal(versionedMediaKey('clips/c0123abcd.mp4', VERSION), `versions/${VERSION}/clips/c0123abcd.mp4`)
    assert.equal(versionedMediaKey('t2f/wear.mp4', VERSION), `versions/${VERSION}/t2f/wear.mp4`)
  })

  it('refuses a private key or a malformed version', () => {
    for (let key of ['index/items.json', 'clips/../index/items.json', '']) {
      assert.throws(() => versionedMediaKey(key, VERSION), /Invalid public media key/, key)
    }
    for (let version of [VERSION.slice(1), `${VERSION}a`, 'aBb1D+e2G3h4_IJ5', 'aBb1D/e2G3h4_IJ5', 'aBb1D-e2G3h4_IJ=', '']) {
      assert.throws(() => versionedMediaKey('clips/c0123abcd.mp4', version), /Invalid media version/, version)
    }
  })
})
