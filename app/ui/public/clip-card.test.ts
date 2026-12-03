import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { clipView, type ClipData, type ClipWords } from './clip-card.ts'

const clip: ClipData = {
  id: 'pool-turn',
  cat: 'swim',
  star: 3,
  score: 12.5,
  label: { en: 'A turn in the pool', pt: 'Uma virada na piscina' },
  poster: '/media/clips/pool-turn.jpg?v=123',
  video: '/media/clips/pool-turn.mp4?v=456',
}
const english: ClipWords = {
  names: { swim: 'Swimming', run: 'Running' },
  ig: 'Instagram',
  newTab: 'opens in a new tab',
}

it('gives an English clip its label, category name, poster and string data attributes', () => {
  let view = clipView(clip, 'en', english)

  assert.equal(view.alt, 'A turn in the pool')
  assert.equal(view.caption, 'A turn in the pool')
  assert.equal(view.cat, 'Swimming')
  assert.equal(view.poster, clip.poster)
  assert.equal(view.ig, undefined)
  assert.deepEqual(view.data, {
    clip: 'pool-turn',
    cat: 'swim',
    star: '3',
    score: '12.5',
    video: clip.video,
  })
})

it('uses the Portuguese label for the image, caption and Instagram link', () => {
  const ig = 'https://www.instagram.com/p/example/'
  let view = clipView({ ...clip, ig }, 'pt', {
    names: { swim: 'Natação' },
    ig: 'Ver no Instagram',
    newTab: 'abre em uma nova aba',
  })

  assert.equal(view.alt, 'Uma virada na piscina')
  assert.equal(view.caption, 'Uma virada na piscina')
  assert.equal(view.cat, 'Natação')
  assert.deepEqual(view.ig, {
    href: ig,
    label: 'Ver no Instagram: Uma virada na piscina (abre em uma nova aba)',
  })
})

it('hides a rejected caption without losing the image alt text', () => {
  let view = clipView({ ...clip, captionRejected: true }, 'en', english)

  assert.equal(view.caption, undefined)
  assert.equal(view.alt, 'A turn in the pool')
})
