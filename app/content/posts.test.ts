import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { allPosts, frontMatter, plain, postAt, postFrom, postsFor, renderBody, translationOf } from './posts.ts'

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

it('reads quoted and unquoted fields, a cut ISO date and quoted or unquoted tags', () => {
  let file = "---\ntitle: 'Git setup'\ndate: 2017-07-30T12:00:00Z\ntags:\n  - git\n  - \"dev tools\"\n---\nBody\n"
  assert.deepEqual(frontMatter(file), { title: 'Git setup', date: '2017-07-30', youtubeId: undefined, shareImage: undefined, tags: ['git', 'dev tools'], body: 'Body\n' })
  let video = frontMatter('---\ntitle: Parte 1\ndate: 2016-01-02\nyoutubeId: abcdefghijk\n---\n')
  assert.deepEqual([video.title, video.date, video.youtubeId, video.tags], ['Parte 1', '2016-01-02', 'abcdefghijk', []])
})

it('treats a file without front matter as all body', () => {
  assert.deepEqual(frontMatter('# Just text\n'), { title: '', date: '', youtubeId: undefined, shareImage: undefined, tags: [], body: '# Just text\n' })
})

it('parses a CRLF file the same as LF', () => {
  let lf = '---\ntitle: A post\ndate: 2018-03-04\ntags:\n  - js\n---\n# Heading\n\nSome words here.\n'
  assert.deepEqual(postFrom('blog/a.en.md', lf.replace(/\n/g, '\r\n')), postFrom('blog/a.en.md', lf))
})

it('shifts headings below the page H1 and keeps their relative depth', () => {
  let tags = (markdown: string) => [...renderBody(markdown).matchAll(/<(h\d)>/g)].map((m) => m[1])
  assert.deepEqual(tags('# A\n\n## B\n\n# C\n'), ['h2', 'h3', 'h2'])
  assert.deepEqual(tags('### A\n\n#### B\n\n### C\n'), ['h2', 'h3', 'h2'])
  assert.deepEqual(tags('# A\n\n### B\n\n# C\n'), ['h2', 'h3', 'h2'])
  assert.deepEqual(tags('# 1\n\n## 2\n\n### 3\n\n#### 4\n\n##### 5\n\n###### 6\n'), ['h2', 'h3', 'h4', 'h5', 'h6', 'h6'])
})

it('sizes and lazy-loads only YouTube thumbnails', () => {
  let html = renderBody('![video](https://img.youtube.com/vi/abc_DEF-123/0.jpg) ![other](https://example.com/0.jpg)')
  assert.match(html, /<img loading="lazy" width="480" height="360" src="https:\/\/img\.youtube\.com\/vi\/abc_DEF-123\/0\.jpg"/)
  assert.match(html, /<img src="https:\/\/example\.com\/0\.jpg" alt="other">/)
})

it('maps post paths to their language and old URL', () => {
  let at = (rel: string) => {
    let { key, lang, url } = postFrom(rel, '')
    return { key, lang, url }
  }
  assert.deepEqual(at('blog/x/y.en.md'), { key: 'blog/x/y', lang: 'en', url: '/en/blog/x/y/' })
  assert.deepEqual(at('blog/x/y.pt.md'), { key: 'blog/x/y', lang: 'pt', url: '/pt/blog/x/y/' })
  assert.deepEqual(at('Tutoriais/X.md'), { key: 'Tutoriais/X', lang: 'pt', url: '/Tutoriais/X/' })
})

it('cuts long excerpts at a word within 170 characters and keeps short ones whole', () => {
  let long = postFrom('a.en.md', 'seven77 '.repeat(30)).excerpt
  assert.equal(long, `${'seven77 '.repeat(20)}seven77…`)
  assert.equal(postFrom('a.en.md', 'Short and whole.').excerpt, 'Short and whole.')
})

it('reads at 220 words a minute and at least one minute', () => {
  assert.equal(postFrom('a.en.md', 'one').minutes, 1)
  assert.equal(postFrom('a.en.md', 'w '.repeat(660)).minutes, 3)
})

it('gives every real post a title, a YYYY-MM-DD date and no H1 in its body', () => {
  for (let post of allPosts()) {
    assert.ok(post.title.trim(), post.url)
    assert.match(post.date, /^\d{4}-\d{2}-\d{2}$/, post.url)
    assert.ok(!post.html.includes('<h1'), post.url)
  }
})
