# Angelo Ocana Agent Guide

Ângelo Ocanã's personal site, live at https://angeloocana.com. Remix 3, prerendered to static files and
served by Cloudflare. English at `/`, Portuguese at `/pt`. Read this before changing or deploying anything.

## Rules

- **The repo is public.** Never commit secrets, `.env` files, media (videos, photos, screenshots), the
  clip catalogue in the media folder, review notes or other personal data. The Instagram export holds
  location data and other people's names; only finished, metadata-free loops go on the site, and
  @mentions are never shown. `.githooks/pre-commit` checks for some of this.
- **Footage of other people:** prefer clips where Ângelo is the subject; no kids or strangers as the focus.
- **Ship through master.** Branch, open a PR, merge: every push to master deploys itself (Workers Builds,
  see Hosting). A hand deploy (`npm run deploy`) must also come from up-to-date master; deploying an old
  branch rolls the live site back. One exception: the review server (below) publishes its own isolated
  commit of `app/content/clips.json` and `media.json` to origin/master, so changes from /review go live.
- **Leave `~/dev/angeloocana` (the main checkout) on master, with nothing uncommitted**: the always-on review
  server runs from it and publishes from it. Work in a worktree or branch elsewhere.
- Ask before anything hard to undo outside the repo (DNS, Cloudflare or Netlify settings, deleting media).

## Commands

```sh
npm i
npm run dev        # http://localhost:44100, restarts on change (npm run hmr for live reload)
npm test           # router, logic and clip tests (Python 3.11+ via $PYTHON or python3, FFmpeg); no browser
npm run test:browser # builds, then drives the built dist/ in Chromium (app/*.test.e2e.ts; Playwright,
                   # once per machine: npx playwright install chromium)
npm run typecheck
formal/review-release/check.sh # TLA+ model of the review publisher (Java 11+); see .agents/skills/verify-review-release
formal/recut-transaction/check.sh # TLA+ model of the recut lock and journal (scripts/clips/review_io.py); see its README
npm run build      # prerender to dist/ (from git alone; media comes from R2, see below)
npm run preview    # build, then serve dist/ the way Cloudflare will (media from the real bucket)
npm run deploy     # build and publish to Cloudflare by hand (pushes to master already do this)
npm run media:push # manual branch workflow: upload a snapshot and update its clip/media JSON (--dry-run to look)
scripts/review-server.sh install|restart|status|logs|uninstall   # the always-on review tool, see below
```

Node 24 (`~/.nvm/versions/node/v24.21.0/bin`). Wrangler is pinned in `package.json` and already signed in
on Ângelo's Mac.

## Media

Videos and screenshots are **not in git**. They live in one folder on Ângelo's Mac that every checkout
and session shares: `~/dev/angeloocana-media` (override with `$ANGELOOCANA_MEDIA`, see
`app/content/media-dir.ts`). Its `media/` folder is served at `/media` by the dev server (`app/router.ts`).
The live site serves `/media` from the private R2 bucket `angeloocana-media`, through the small worker in
`worker.ts` (byte ranges included: iPhone Safari needs them for video). Outside the always-on review tool, run `npm run media:push` on a branch after cutting or re-cutting clips.
It uploads an immutable snapshot of approved clips and allowlisted project assets, then writes that snapshot's
`clips.json` and `media.json` (the content versions the page uses as `?v=`). Commit them together. It does
not remove objects. The build stops if a live clip isn't in the manifest. Never move or delete the local
folder: it is still the source for every upload.

Clip tools (cut, montage, contact sheets, Instagram links) are in `scripts/clips/`; read its README.

## Where things live

- `app/copy.ts`: every word on the page, English and Portuguese side by side.
- `app/content/career.ts`: jobs (Shopify, Kinaxis, …), each with an optional `pt` block.
- `app/content/learning.ts`: the Education row's cards. `app/content/projects.ts`: the More projects row
  (open source and smaller builds; public repos only), after the three projects that have rows of their own.
  Its playable card, the 2017 pool tile designer, is `app/ui/public/pool-tiles.tsx` (logic in `pool-tiles-domain.ts`).
- `app/content.ts`: email and social links.
- `content/posts/`: blog posts in Markdown, kept as first published, at their old URLs
  (`blog/x/y.en.md` → `/en/blog/x/y/`, `.pt.md` → `/pt/blog/x/y/`, `Tutoriais/X.md` → `/Tutoriais/X/`).
  The original Redux Saga slides are at `/redux-saga-presentation.html`; the deck and article share only
  the five tracked graphics allowlisted by `app/content/legacy-blog-assets.ts`.
- `app/content/clips.json`: the home row's clips (category, EN/PT caption, star, rejected, source,
  Instagram link). Ângelo curates them at http://localhost:44144/review: reject, star (★★★ opens the
  row), edit or reject captions, filter by source, leave notes. Dev only; never built.
  **Edit cut** on a card opens `/review/cut/<id>`: every short moment of the clip's source videos, the ones
  it uses now, and a new selection to rebuild it from (`clips.py rebuild` applies saved drafts). Clips
  rebuilt there, or marked "Keep this cut", get a mark on /review and drop out of its "To check" filter.
  **Add video** stages one MP4/MOV (up to 256 MiB and 180 seconds) with a generated local source name.
  Use the cut editor to render a private preview, then choose a category and write or hide both captions.
  Only **Add to site** on the always-on server promotes the verified MP4/poster pair and queues the clip.
  Unfinished cuts can be resumed from /review. Originals stay in `sources/uploads/` on the Mac; previews
  are under `work/intake/`. Neither is served by the public site or eligible for upload.
  Port 44144 is the **always-on review server**: a launchd agent (`scripts/review-server.sh`) runs the dev
  server from the main checkout, at login and again whenever it stops; don't stop it or take its port.
  Approved changes are queued privately in `work/review-queue.json`, leaving the checkout clean. Two minutes
  after the last change, `scripts/publish-review.ts` uploads the snapshot and pushes its isolated content
  commit on top of freshly fetched origin/master. The review pages show queued, pushed, confirmed live or
  failed. Only after confirmation does it remove public objects for excluded clips. Use **Remove public files
  now…** on a rejected card only for urgent removal; cached copies can remain. The log is `work/publish.log`.
  `npm run dev` in another checkout also serves /review but never auto-publishes.
- `app/actions/home-page.tsx`: the page. Every section is a sideways row (`Row`), driven by
  `app/ui/public/rails.tsx` (arrows, drag, shuffle, autoplay). The Jump Over Jump demo is
  `app/ui/public/joj-demo.tsx`; devices are `app/ui/devices.tsx`.
- `app/actions/post-page.tsx`: one blog post. `app/actions/review-page.tsx`: the review page.
  `app/actions/cut-page.tsx` + `app/ui/public/cut-editor.tsx` + `app/content/cuts.ts`: the cut editor.
- `public/styles/`: the CSS, in parts; `app/styles.ts` puts each kind of page's parts into one stylesheet
  (`/css/home.<hash>.css`). `scripts/build.ts`: prerender, redirects (`_redirects`), sitemap, cache headers.

## Things that look odd but are on purpose

- **Clips render as images**; `rails.tsx` adds a `<video>` only while a clip is near view and removes it
  after. A `<video>` per clip (114) made iPhone browsers close the page. Keep it that way.
- **Clip URLs carry `?v=`** (the file's hash from `media.json`) because media is cached for a week; a
  re-cut gets a new URL once it's pushed.
- **Script URLs carry a hash** (`rails.%40a1b2c3.tsx.js`, `fingerprint` in `app/assets.ts`) because
  `/assets/` is cached for a year without asking again. With plain names, phones that had visited kept
  running old scripts against new pages (the clips stayed still).
- **The home page's scripts and most of its fonts wait for its first paint** (`app/actions/document.tsx`):
  the Remix client, the islands and every font but Instrument Serif load after it, under the title card on a
  first visit. Loaded with the page, they held the first paint back by about a second on phones. Posts load
  no Remix client at all: just the pointer ring (`app/ui/public/cursor.ts`) and, for video tutorials,
  the small Play control. Tutorials do not load YouTube until Play; the direct watch link works without JS.
- **`public/sw.js`** removes the old Gatsby site's offline service worker from returning visitors, and
  `/offline-plugin-app-shell-fallback/` serves the home page for the same reason. Keep both until 2027.
- **Old URLs** (`/en/…`, `/fr/…`, tags, resume, about, contact) redirect in `scripts/build.ts`.
- **`legacy/resumes/`** holds Ângelo's old resumes (2015–2021), phone numbers and all. He chose to keep them
  in git until he writes new ones. They are not built into the site; don't delete them.

## Hosting

- Cloudflare Workers static assets, worker `angeloocana` (`wrangler.jsonc`), custom domains
  `angeloocana.com` and `www.angeloocana.com`. Preview copy: https://angeloocana.angeloocana.workers.dev.
  Only `/media/*` runs `worker.ts` (from the R2 bucket `angeloocana-media`); everything else is a static file.
- Deploys: Cloudflare Workers Builds, like jumpoverjump and track2.fit. Every push to master runs
  `npm run build` and `npx wrangler@4.151.1 deploy` on Cloudflare (Node from `.node-version`); the result
  shows as a "Workers Builds" check on the commit. Builds for other branches are off, so a PR never
  deploys. Settings: Cloudflare dashboard → Workers & Pages → angeloocana → Settings → Builds.
  New master landings get a live release card in @ultimate. It checks GitHub first, then verifies the commit
  stamped by Workers Builds on `/` and `/pt/`. A green build alone does not mark the release live.
- Domain registered at GoDaddy; DNS on Cloudflare (nameservers `brit`/`duke.ns.cloudflare.com`), with
  "Always Use HTTPS" on.
- The old Gatsby site is still on Netlify (project `angeloocana.com`, builds skipped by `netlify.toml`). Its
  Netlify DNS zone points at Cloudflare (A 172.64.80.1) for resolvers that still remember it. Once
  that has settled (after 2026-10-30), Ângelo can delete the Netlify project and DNS zone, and
  `netlify.toml` can go.

## Remix

Refer to ./.agents/skills/remix/SKILL.md for the Remix mental model and how to find guides and API
READMEs through `node_modules/remix/INDEX.md`.

- `app/routes.ts` defines the route contract; `app/router.ts` wires routes to controllers and middleware
- Route actions are in `app/actions/controller.tsx`; `app/actions/controller.test.ts` is the router smoke test
- `app/ui/public/` holds the client components (`clientEntry`); `app/assets.ts` owns the asset pipeline
