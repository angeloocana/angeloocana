import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { plain, postAt, postsFor, translationOf } from './posts.ts'

const tutorial = '/Tutoriais/DicaRapida_1_Melhorar_Performance_MVC/'
const gitEn = '/en/blog/git/git-setup/'
const gitPt = '/pt/blog/git/git-setup/'
const reduxEn = '/en/blog/redux-saga/making-async-reasonable-with-redux-saga/'

it('drops fenced and four-space-indented code from excerpts', () => {
  let markdown = 'Before\n\n```js\nfirst()\nsecond()\n```\n\n    third()\n\nAfter'
  assert.equal(plain(markdown), 'Before After')
})

it('drops comments, script and style blocks, and tags while keeping visible text', () => {
  let markdown = 'Before <!-- hidden\nnote --> <script>doSomething()</script> <style>p { color: red }</style> <em>visible</em> after'
  assert.equal(plain(markdown), 'Before visible after')
})

it('drops images, keeps link text without its URL, and collapses whitespace', () => {
  let markdown = '  See\t  ![the diagram](diagram.png)\n[the guide](https://example.com/guide)\n\n next.  '
  assert.equal(plain(markdown), 'See the guide next.')
})

it('finds legacy tutorials and English posts with or without a trailing slash and regardless of case', () => {
  for (let url of [tutorial, gitEn]) {
    for (let path of [url, url.slice(0, -1), url.toUpperCase(), url.toUpperCase().slice(0, -1)]) {
      assert.equal(postAt(path)?.url, url, path)
    }
  }
  assert.equal(postAt('/en/blog/not-a-post/'), undefined)
})

it('lists one version per post, preferring Portuguese and falling back to English', () => {
  let posts = postsFor('pt')
  assert.equal(posts.find((post) => post.key === 'blog/git/git-setup')?.url, gitPt)
  assert.equal(posts.find((post) => post.url === reduxEn)?.lang, 'en')
  assert.equal(new Set(posts.map((post) => post.key)).size, posts.length)
})

it('finds the other language only for posts that have a translation', () => {
  let en = postAt(gitEn)
  let pt = postAt(gitPt)
  assert.ok(en && pt)
  assert.equal(translationOf(en)?.url, gitPt)
  assert.equal(translationOf(pt)?.url, gitEn)

  for (let url of [tutorial, reduxEn]) {
    let post = postAt(url)
    assert.ok(post, url)
    assert.equal(translationOf(post), undefined, url)
  }
})
