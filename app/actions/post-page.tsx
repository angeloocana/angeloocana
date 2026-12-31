import type { Handle } from 'remix/component'
import { unsafeHTML } from 'remix/component'

import { postVideoEntry } from '../assets.ts'
import { Document } from './document.tsx'
import { formatDate } from './home-page.tsx'
import type { Post } from '../content/posts.ts'
import { translationOf } from '../content/posts.ts'
import { COPY, HREF, type Lang } from '../copy.ts'
import { Cursor, SiteFoot, SiteNav } from '../ui/chrome.tsx'

const AUTHOR_CARD = { src: '/posts/angelo-ocana.png', width: 1200, height: 630, alt: 'Ângelo Ocanã' }

// One post, at the same URL it had on the old site. The body is the post's own Markdown, rendered
// as is (it is my own writing, so it is trusted HTML). Video tutorials embed YouTube without cookies.
export function PostPage(handle: Handle<{ post: Post }>) {
  return () => {
    let { post } = handle.props
    let lang = post.lang
    let other: Lang = lang === 'en' ? 'pt' : 'en'
    let t = COPY[lang]
    let translation = translationOf(post)
    let home = HREF[lang]
    let watchUrl = post.youtubeId && `https://www.youtube.com/watch?v=${post.youtubeId}`
    return (
      <Document
        lang={lang}
        title={`${post.title} · Ângelo Ocanã`}
        description={post.excerpt}
        locale={t.meta.locale}
        bodyClass="cin post-page"
        // the two fonts the post's first screen reads in
        fonts={['/fonts/inter.woff2', '/fonts/instrument-serif.woff2']}
        bundle="post"
        scripts="cursor"
        themeColor="#070707"
        url={post.url}
        ogType="article"
        shareImage={post.shareImage ?? AUTHOR_CARD}
        alternates={translation ? { [lang]: post.url, [other]: translation.url } : { [lang]: post.url }}
      >
        <Cursor />
        <SiteNav post lang={lang} t={t} langHref={{ [lang]: post.url, [other]: translation?.url ?? HREF[other] } as Record<Lang, string>} />
        <main id="main" class="post-main" tabIndex={-1}>
          <article class="post">
            <a class="post-back" href={`${home}#posts`}>
              <span aria-hidden="true">←</span> {t.posts.back}
            </a>
            <p class="post-meta">
              <time datetime={post.date}>{formatDate(post.date, lang)}</time>
              <span>{post.youtubeId ? t.posts.video : t.posts.read(post.minutes)}</span>
            </p>
            <h1>{post.title}</h1>
            {post.tags.length > 0 && (
              <ul class="post-tags">
                {post.tags.map((tag) => <li key={tag}>{tag}</li>)}
              </ul>
            )}
            {translation && (
              <a class="post-translation" href={translation.url} hrefLang={other} lang={other}>
                {t.posts.readIn} <span aria-hidden="true">→</span>
              </a>
            )}
            {watchUrl && (
              <figure class="post-video">
                <a class="post-play post-player" href={watchUrl} rel="noopener" target="_blank">
                  <span>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                    {t.posts.loadVideo}
                  </span>
                </a>
                <template>
                  <iframe
                    class="post-player"
                    src={`https://www.youtube-nocookie.com/embed/${post.youtubeId}?autoplay=1`}
                    title={post.title}
                    allow="autoplay; accelerometer; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin"
                  />
                </template>
                <figcaption>
                  <a href={watchUrl} rel="noopener" target="_blank">{t.posts.watch} ↗</a>
                </figcaption>
              </figure>
            )}
            <div class="post-body" innerHTML={unsafeHTML(post.html)} />
          </article>
        </main>
        <SiteFoot t={t} />
        {watchUrl && <script type="module" src={postVideoEntry.href} />}
      </Document>
    )
  }
}
