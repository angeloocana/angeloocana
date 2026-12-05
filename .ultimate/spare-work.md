# Spare work

What @ultimate starts when automation A22 (`~/.ultimate/bin/spare-dispatch.mjs`) sends "Spare capacity dispatch": a
subscription is on pace to end its week under 98 %. Each message is one fire. A local `.ultimate/spare-dispatch-off`
file pauses dispatches here.

## On each fire

1. Start one coordinator branch on the family the message names (`lead` or `sol`; never Codex for security or auth) for the first unchecked item
   below, and mark it `[~] #<branch>`. Never put Codex (`sol`) on security or auth work.
2. Follow the machine-wide load rule (`uptime` before starting).
3. Each item is one branch, sized small or assess-first as written. Landing follows AGENTS.md: every landing deploys
   angeloocana.com. Anything that changes what visitors see ends as an assessment or a phone preview for Ângelo, not a
   landing. Never touch port 44144 (the review server) or `~/dev/angeloocana-media` unless the item says so.
4. When the item lands or is dropped, mark it `[x]` with the sha or the reason.

## Backlog

- [x] #59920 Agent-text audit step 3a: site snapshots, calibrated probes and pre-registered scoring rule.
- [~] #61192 Agent-text audit step 3b (partial): 18 fake prompt captures and one redirects dry replica through acceptance and leak audit. The runner still needs a single-arm unscored route through blind export and stub judging, and a separate arm set per task for the scored batch.
- [ ] Agent-text audit scored batch: finish step 3b, wait for the acceptance-output integrity fix and task-specific arm sets, then book a Mac slot. See `.ultimate/eval/README.md`.
- [x] #59355 Agent-text audit step 2b: froze arm A at `eval/agent-text-arm-a`, recorded the eval arms and pruned the project guides.
- [x] #58972 Agent-text audit step 2a: `npm run deploy` refuses anything but a clean master at freshly fetched origin/master; a synthetic render proves clips drop location, comment, audio and chapters; formal CI also triggers on the publisher runner/state and recut route/lock adapter files.
- [x] checked 2026-11-29 (#44215): no fix yet; remix 3.3.0 and @remix-run/test 1.2.0 still pin esbuild ^0.27.1. Recheck after a new @remix-run/test release. Dependency advisory: check whether a Remix / `@remix-run/test` release now clears GHSA-g7r4-m6w7-qqqr (needs esbuild 0.28.1+; #29302 found 3.3.0 did not). If one does, update within the declared range and run typecheck, both test suites and build; if not, record the date checked here. No overrides outside Remix's range. Small; `sol` is fine.
- [x] 4f2ddec (#44317, posts/tutorial/404 clean; deck landmark fixed; axe check in test:browser) Posts accessibility pass: run axe in Chromium and WebKit on the built `dist/` for five posts, a tutorial, the 404 pages and the Redux Saga deck. Fix only what changes nothing visitors see (labels, landmarks, heading order in markup); anything visible goes back as an assessment for Ângelo. Small.
- [x] #44752 (assessed in #44576; deck-only policy hashed at build time, slide number #767676) Redux Saga deck CSP: the deck is the one page without a policy. #29302 found a deck-only policy that worked (exact Remark URL with its integrity pin, its CSS and font hosts, hashes for its inline boot script and styles). Assess first whether to enforce it, with the browser proof it still advances slides. Security: run on `lead`, never `sol`.
- [x] f2f63c4 (#42064, browser suite 57 s → 38 s) Leaner tests: measure `npm test` and `npm run test:browser` (14 s and 72 s today), then cut setup waste in the
  three slowest files without dropping any behaviour, security, privacy or past-bug check. Small; measure before and
  after.
- [x] a2a8d18 (#42673, 5/5 WebKit + Chromium) Flaky browser test: the WebKit wheel case "leaves the row where a sideways wheel took it while a #clip-… waits
  for the clips" fails on macOS wheel inertia (#37403's report). Make it deterministic (scroll by a set amount, or
  wait for the row to settle), or drop it from the WebKit pass if it proves nothing there. Small.
- [x] a4491c2 (#42933, 14 copy keys, unused exports, 1 CSS rule) Dead code sweep: unused exports, CSS rules no page uses, copy keys nothing reads (`app/copy.ts`), helpers left
  after the hardening series. Delete only what nothing imports; keep the build, budget and media checks green. Small.
- [x] a66d6ed (#43799, model passes in both modes) Build the re-cut fix assessed in #43525 (decided 1a): one `promote_clip` call journals recipe, draft and check in both modes (queue only with `REVIEW_AUTOPUBLISH`); tests get a real `index/` layout via a fresh `clips` module; the recut model passes in both modes and CI runs both. Small; `sol` is fine.
- [x] assessed in #43525: Re-cut gap from #35555: without `REVIEW_AUTOPUBLISH=1`, `finish_render` journals only the MP4/poster pair. The
  obvious fix broke `test_slow_cli_rebuild_cannot_overwrite_newer_edit`, whose fixtures point the index files at
  other paths. Assess first: what a real fix costs, and the cleanest way to make those fixtures use real paths. Run on
  `lead`.

- [x] f6ea595 (#48311, retry after a doubling pause; near.test.ts) Lazy games die on one failed import: `app/ui/public/near.ts:9-12` disconnects the observer before `load()` resolves, then `.catch(() => {})` swallows a failed chunk download (a flaky phone network), so Tic Tac Toe, the pool designer and the JOJ demo stay inert for the whole visit with no retry. Re-observe (or retry on the next approach) after a failed load, never start twice, keep the abort rule. Add the first unit test for `whenNear` (fake IntersectionObserver): load rejects once then resolves; aborted during load never starts. Small.
- [x] 30900c1 (#48529, ice retries a failed import like whenNear; JOJ flight, cut-editor decode/play and review-board storage are safe, commented) Swallowed failures audit: the other bare catches in `app/ui/public/` (`cut-editor.tsx:251,271,279`, `joj-demo-game.ts:191`, `ice.tsx:52`, `review-board.tsx:139,157`) look intentional (autoplay refusals, decode, storage, WebGL fallback), but none has a test proving the feature degrades instead of dying. Assess which ones can leave a feature dead, fix only those, one test each. Small.

- [x] 552a7c1 (#48825, games fetch goes through whenNear: 2 s doubling retry on the next approach; browser test fails the first fetch) JOJ demo dies on one failed fetch: `app/ui/public/joj-demo-game.ts:63-72` fetches `/data/joj-games.json` once and `catch { return }` ends the demo for the whole visit; the near-observer above it (`:52-60`) has already disconnected, so nothing retries. Same class as #48311 (`near.ts`) and #48529 (`ice.tsx`). Retry with the same doubling backoff on the next approach; never run twice; never after abort. Add a browser test next to the existing JOJ case in `app/home.test.e2e.ts:439` that fails the first JSON fetch and expects the demo to start after a retry. Small.
- [x] 23dd21f (#49057, movesFor exported; 6 cases in joj-moves.test.ts, each broken rule fails one) Unit tests for the JOJ move rules: `movesFor()` in `app/ui/public/joj-demo-game.ts:24-46` (steps in 8 directions, chained jumps, no revisits, board edges) has no test; a regression would replay illegal moves. Export it (or move it to a tiny `joj-moves.ts`) and cover: open board steps, a single jump, a two-jump chain, a blocked landing, the edge. No behaviour change. Small.

- [x] f62f2b8 (#49273, 5 cases in take-turns.test.ts; wait rule broken → 2 fail) Clip order has no test: `takeTurns()` in `app/ui/public/take-turns.ts:4-17` orders the home clips row on the server (`app/content/clips.ts:141` `homeOrder`) and in the browser shuffle (`app/ui/public/rails/clips.ts:73-84`). Nothing tests it, so a regression could put three of one hobby in a row or drop the starred clips from the front. Add `app/ui/public/take-turns.test.ts`: strongest first; a category waits until two others have had a turn (unless only one category is left); `after` (starred) counts as the last turns; every item appears exactly once; empty input. Prove it catches a broken rule as a throwaway change. No behaviour change. Small.
- [x] 3783fa3 (#49437) Cut draft rules: four tests in `app/content/cuts.test.ts` cover saving, reverting and discarding a draft, recording and clearing a kept check, and review state precedence. Ignoring the recipe match made the revert test fail. No behaviour change.

- [x] 26e5109 (#49703) Home clip rules: four tests in `app/content/clips.test.ts` cover rejected clips, starred ordering, live clip coverage, and manifest-backed media and hero URLs. Removing the rejection filter made the ordering test fail. No behaviour change.
- [x] 2519148 (#49929) Clip card contract: three tests cover localized labels and category names, rejected captions, optional Instagram links, string data attributes and poster URLs. Ignoring caption rejection made its test fail. No behaviour change.

- [x] e516cfa (#50206) Post helpers: six tests in `app/content/posts.test.ts` cover excerpt text, legacy URL lookup, Portuguese selection with English fallback, and translation lookup. Making `postAt()` case-sensitive failed the legacy URL test. No behaviour change.
- [x] 8f03d98 (#51110, no hole found; 2 mutations caught, encoded traversal 404s in worker.test.ts) Media allowlist has no direct test (security: run on `lead`): `isPublicMediaKey()` / `versionedMediaKey()` in `app/content/media-keys.ts:27-40` decide what the worker (`worker.ts:78-83`) serves from the private R2 bucket. Only reached through publisher tests. Add `app/content/media-keys.test.ts`: clip and hero keys pass; `clips/../index/items.json`, `work/…`, `sources/…`, an unknown project key, a bad clip id, a `.mov` all fail; `versionedMediaKey` rejects a non-16-char or non-base64url version and a non-public key. Prove a loosened regex fails. No behaviour change. Small.

- [x] eea23fa (#50402) Stylesheet bundles: tests cover bundle names, stable URLs and CSS edits, career timeline rules, and font placement. The router serves the current URL and rejects stale hashes and unknown bundles. A fixed hash failed the CSS edit test. No behaviour change.

- [x] 545be87 (#50634) Content tables: six tests cover career IDs, years and order, HTTPS links, Portuguese item link alignment, and nonblank copy. Swapping two Portuguese project links failed the alignment test. No content changes.

- [x] 415ca5d (#50848) Built sitemap and redirect tests: canonical URLs match the home pages and posts; 301 targets and anchors exist; rules leave built pages unshadowed. All 18 archived French post URLs resolve. Two older French URLs have missing targets and are named skips. A missing `/concepts/*` target failed the redirect test.

- [x] 944b70f (#51302) Two renamed posts had broken old links (#50848). The build now emits exact 301s for `blog/js/spred_operator` and `blog/linux/arch/install_arch_linux_README` in EN, PT and FR, with and without a trailing slash. Both former skips now test these redirects.

- [x] 66d9f7a (#51844) Media worker tests cover suffix, open-ended, oversized suffix and unsatisfiable ranges, full and ranged HEAD, and POST rejection. The fake R2 returns all three range keys. Ignoring the suffix made `bytes=-2` fail. No bug found; no production code changed.

- [x] 7591ff0 (#52067) Manual media push tests cover invalid arguments, automatic and pending legacy publish refusals, dry-run, edits to either JSON file during upload, and a successful upload without removals. Removing the edit check failed both conflict tests. The empty-root CLI dry-run went through the Python publish lock. No CLI or site behaviour changed.

- [x] aade25e (#52297) Review deploy confirmation tests use a fake `gh` runner to cover validation errors, all four deployment states, the checks URL, three GitHub origin forms, and unrelated checks. Removing the sort made the newest-run test fail. No publisher behaviour changed.

- [~] #52550 Review authority edge cases (security: run on `lead`): `reviewDenied()` in `app/actions/review-page.tsx:22-33` is the only thing keeping /review and its writes to this Mac. `controller.test.ts:265-299` covers localhost vs example.com, a forwarded Host and bad Origins. Untested: `[::1]` (IPv6 loopback) in the URL and in Host is allowed; a Host parsed through `URL.parse('http://' + host)` cannot be tricked into a loopback hostname (e.g. `example.com@localhost`, `localhost.example.com`, `127.0.0.1.nip.io`, a Host with a path or a backslash); an empty or malformed Host; `NODE_ENV` unset or `production` always 404s. `reviewMediaDenied()` (`:35-43`): `Sec-Fetch-Site: none` and `same-origin` pass, `cross-site` fails, an `Origin` on another loopback port fails. Add the cases; if one is accepted that shouldn't be, fix minimally and say so. Small.

- [x] ad03df6 (#52787) Built cache tests cover the four `_headers` rules, fingerprinted scripts, current CSS bundle URLs, emitted fonts and the Gatsby cleanup worker's unregister call. A direct reference to an unfingerprinted script failed the test. No production changes.

- [x] 4a3f4cd (#53015) Browser tests cover matching pause button labels and state, pause persistence on same-tab reload, clip playback after resuming, and buttons and animation returning when reduced motion is turned off. Removing the `ao-paused` write failed the reload test. No production changes.

- [~] #53248 Add-video upload guards partly untested (security: run on `lead`): `stagePrivateVideo()` / `writeUpload()` in `app/content/review-intake.ts:84-224` take an untrusted body into the media folder. `app/content/review-intake.test.ts:70-95` covers an oversized declared length, non-video bytes and a stalled body. Untested: an undeclared body (no Content-Length) that streams past 256 MiB is cut off with 413 and leaves no scratch (`:89`); a body longer than its Content-Length gives 400 (`:90`) and shorter gives 400 (`:107`); a non-numeric or negative Content-Length gives 400 (`:204`); an `x-video-extension` other than mp4/mov (e.g. `../mp4`, `MP4`, missing) gives 415 (`:202`); an already-used or locked body gives 400 (`:207`); in every failure `work/` holds no `.intake-*` dir and `sources/uploads/` and `index/items.json` are unchanged. Stream synthetic chunks; never allocate 256 MiB at once. If one is accepted that shouldn't be, fix minimally and say so. Small.

- [x] df3ccd3 (#53418) Publish progress tests cover a missing file, malformed JSON without echoed contents, four unsupported formats, legacy recovery, and a version 2 round-trip. Including the parser's message made the no-echo assertion fail. No production code changed.

- [x] 2258307 (#53638) Tic Tac Toe browser tests run on Playwright's clock. They cover the AI's opening once the board is seen, your mark taking an empty square (aria-disabled) and the AI's answer, presses on a taken square or during the AI's turn changing nothing, and New game dropping the old game's pending reply before the AI opens fresh. Dropping the `r === round` guard in `later()` failed the new-game test. No production code changed.

- [x] 577e9d2 (#53843) Pool tile designer browser tests: one desktop load covers swatches (only one `aria-pressed`), a tap naming the tile in the chosen colour (from `data-words`), a single fast mouse move painting all 16 tiles it crosses and none beyond, arrow keys moving the one Tab stop, the steppers resizing (output and tile count) and turning `aria-disabled` at `LIMITS`, and Clear; a phone load covers Paint bigger opening the dialog, with Done and Escape each putting the board back and focusing the button. Dropping the `tilesBetween` fill failed the drag case. No production code changed.

- [x] 5b41dd8 (#54063) Pointer ring browser tests: on the home page the first move shows the ring and it reaches the pointer within a second; over a clip's Instagram link it shows that label, over a menu link mode `link` with no label, over a `.cin-btn` mode `none`; reduced motion turned on live hides it and moves keep it still, and turned off it comes back starting at the pointer; a touch context (`hasTouch`) never shows it. On a post, at ten frames a second, it still catches up within a second, and moving off the page hides it (Chromium sends `pointerleave`). Going back to per-frame easing (`k = 0.18`) failed the post case. No production code changed.

- [x] ca74f31 (#54366) Cycling screens and hero video browser tests on Playwright's clock: the hero phone's stack steps one screen per 2.6 s tick through a full round and wraps to the first, with the screen after the shown one already given its `src` at every step (and after load); the pause button, scrolling the stack off screen and reduced motion each hold it, and playing again or scrolling back steps it. With one image held so the page stays loading, the hero's idle video makes no `.mp4` request while scripts run and the browser goes idle, and asks for its source only after `load`. Dropping `motion.paused` from the interval failed the cycling test ("still while paused"); starting the idle video without waiting for `load` failed the hero test. No production code changed.

- [x] 8888461 (#54624) `npm test` discovers all 11 Python clip tests with `$PYTHON` or `python3`. The tests use temporary media roots and pass with networking denied. Two new tests cover `joined()` and `full()`. Reducing the join tolerance to 0.01 s failed `npm test` on a 0.04 s gap. No production code changed.

- [x] 7ef20b8 (#54912) Posts rail browser tests check the counter and rendered progress bar at the start, middle and end in English and Portuguese. Both forms of the screen-reader position use `main[data-at]` after 250 ms without a scroll event. Focus outside the row leaves the announcement unchanged, and a `MutationObserver` confirms that settling twice at the same position does not rewrite it. Removing the focus guard failed the outside-focus assertion. No production code changed.

- [x] 21fd77e (#55159) Clip row browser tests cover both languages: starred clips stay first in order, every live clip appears once, hobbies take turns when a category outside the last two is available, and loaded cards use localized captions and category names and omit missing captions and Instagram links. Removing the duplicate guard failed the ID check. Bypassing the browser deal failed the turn-taking check. No production code changed.

- [x] 4108c68 (#55412) Hero browser tests cover take-off after 2.5 s, route and tab visibility, pause and reduced motion, click replay, and pointer tilt and reset. A first wheel, key or pointer press skips the title and brings take-off forward to 1.2 s. Removing `still()` from `fly()` failed both the pause and reduced-motion tests. No production code changed.

- [x] 602a048 (#55641) Home menu browser tests cover no current link at the top, one current link as each section crosses the middle, and Contact at the bottom even when the footer cannot reach the middle. At 390×844, More is marked in Learning and clears in Career. Both language flags carry the Learning section and follow the Career row from Shopify to Kinaxis. Removing the bottom rule failed the Contact case. No production code changed.

- [x] bbb3c6b (#55872) Desktop browser tests cover the row's drag distance and drag class, cancellation of the click after a drag onto an Instagram link, and the next plain click opening that link. Four pixels still count as a click. Right-button moves and presses on links, buttons and selectable text do not drag the row. Removing the click listener failed the cancellation check. No production code changed.

- [x] b15602d (#56151) Career browser tests check that Tab aligns the partly shown next job within 3 px, while clicking the same link or tabbing into a fully shown job leaves the row in place. Tabbing into a partly shown clip leaves its row in place, and the arrow keys still move focus. Dropping the focus-visible guard failed the mouse case. At 390×844 all eight Career cards were 304 px in a 390 px row, so there is no oversized-card case. No production code changed.

- [x] 929486c (#56436) Review board browser tests cover source and cut filters, Hide rejected, pressed state, reload and stale storage, and counts after a confirmed rejection. Failed saves stay visible for retry. Removing the retry exception hid a rejected clip after a failed restore and failed the test. No production code changed.

- [x] 6b07f96 (#56686) Cut editor piece rules moved into `cut-editor-pieces.ts` with 11 tests for moment overlap, merging, insertion, framing, removal, trim limits and focus. Lowering the 0.4 s remainder minimum failed the 0.39 s test. In Chromium, picking and unpicking a synthetic moment merged the cut to 4 s and returned it to 2 s. No behaviour change.

- [x] 000b000 (#56924) Instagram link tests cover the strict one-hour cutoff, closest pairing, single-video reels, multi-video posts, story exclusion, existing links on unmatched clips, link paths, and private queue versus checkout writes. Dropping the reel reuse rule linked a second video and failed the test. The tests also caught an unclosed `ig-posts.json` file; `links()` now closes it without changing matching rules.

- [x] c215ce5 (#57144) Media worker 416s: R2 throws a plain `Error` for an unsatisfiable range, `get: The requested range is not satisfiable (10039)` (wrangler 4.151.1, local R2). Malformed, multi and reversed ranges are ignored and the whole object comes back. `worker.ts` now answers 416 only for a `Range` plus code 10039, with `Content-Range: bytes */<size>` from a `head()` made only on that path. Any other R2 error gets a logged 503 with the security headers and nothing cacheable. Restoring the catch-all 416 failed both new tests. Residual (review P2): a malformed conditional header (`If-None-Match: abc`) and a key over 1,024 bytes also get a 503 instead of 400/404.

- [x] b691427 (#57556) Media worker conditionals: only well-formed entity tags and real HTTP dates (weekday, day and time checked) reach R2 as `onlyIf`, and a date is dropped when its entity tag is present, even a malformed one. A body-less R2 answer is 412 when If-Match (strong) or If-Unmodified-Since failed, otherwise 304; the 412 has no ETag or cache headers. The fake R2 mirrors miniflare's `_testR2Conditional`. Live 4 Dec: `If-Match: "x"` 304 → 412, `If-Unmodified-Since: 1` 304 → 200, `If-None-Match: no-quotes` 503 → 200. Removing the 412 branch, the precedence check or the date check each fails its own test. Residual: a media key over 1,024 bytes still gets a 503.

- [x] 2f25718 (#58072) Publish lock flake: the supervisor exited 1 instead of 124 when macOS returned `EPERM` from `killpg(group, 0)` while reaping the killed group. `review_io.py` now keeps the flock until `ESRCH` confirms the group is gone. The regression fails on the old code, and the timeout and Node-death test passed 20 consecutive runs with six CPU burners.

- [x] d6461df (#58531) Urgent takedown tests cover legacy recovery, missing or invalid confirmation, unknown and unrejected clips, a busy publish lock, CLI failure and success. The stub records the exact locked command and verifies that refusals never run it. Putting stderr in the 502 response failed the leak test. No production code changed.

## Needs Ângelo

- Two short Shopify engineering stories for the site: only Ângelo has the facts.
- 2017 TLS keys in public git history: did he reuse them anywhere, and does he want #19813's purge plan run (force push)?
- Second-Mac publish gap from #34719: worth a protocol change only if he ever publishes from two machines.

- [x] b61aa1f (#52550, hole found and fixed) Review access tests (security, `lead`): `reviewDenied()` read the Host through `URL.parse`, so `localhost:44100/evil/..` and `localhost\@example.com/..` counted as localhost; through Node's HTTP server the request URL also normalised to localhost and `/review` answered 200. The whole Host must now equal the parsed loopback authority. `app/actions/review-page.test.ts` covers `[::1]`, eleven look-alike Hosts, NODE_ENV unset/production/test, and media `Sec-Fetch-Site` none/same-origin/cross-site plus another loopback port. Dropping the Host check fails two tests.

- [x] a93ff8c (#53248, no hole found) Review intake tests (security, `lead`): `app/content/review-intake.test.ts` covers an undeclared body streamed past 256 MiB (413, stream cancelled), bodies longer and shorter than Content-Length, malformed Content-Length (`abc`, `-1`, `1e3`, empty, `0x10`), missing or unexpected extensions (`MP4`, `mkv`, `../mp4`, `mp4/../../x`, `.mp4`), and read, locked or missing bodies. After every failure there is no `.intake-*` scratch dir, no `sources/`, and `index/items.json` is unchanged. Dropping the running `MAX_BYTES` check fails the oversize test in 0.5 s. No production code changed.
