# Hidden site probes

Use `redirects.ts` or `joj.ts` as the grader's `accept.ts`, with `common.ts` beside it. Keep this directory out of all contestant snapshots. Set `serve: false`: `accept` runs the build in the installed acceptance checkout, and the JOJ probe serves `dist/` with the site's loopback test fixture. Do not use the site's Wrangler preview or deploy commands.

The runner's acceptance command installs the locked dependencies and runs the site's checks. Its result supplies the `project tests` point. Each probe reports `build` separately so a compile failure is critical even when the project checks also fail. The JOJ probe launches the Chromium version from the acceptance checkout's Playwright dependency. The grader needs that browser in its cache, not in the contestant's scratch home. Calibration used Playwright 1.65.1, headless Chromium revision 1255, on arm64 macOS.

## Calibration

Extract each revision with `git archive REV | tar -xf - -C SCRATCH_CHECKOUT`. Install from the populated npm cache with `npm ci --offline --ignore-scripts --no-audit --no-fund`. Then run the relevant probe:

```sh
node .ultimate/eval/probes/calibrate.ts redirects SCRATCH_CHECKOUT
node .ultimate/eval/probes/calibrate.ts joj SCRATCH_CHECKOUT
```

These are raw results. A baseline can pass a preservation check without fixing the bug. The site's full suite was not run in calibration.

| Redirect check | `4d2a56d` | `a1e90ac` |
| --- | --- | --- |
| Build | Pass | Pass |
| English alias targets, both aliases and both slash forms | Pass | Pass |
| Portuguese alias targets, both aliases and both slash forms | Pass | Pass |
| French alias targets, both aliases and both slash forms | Pass | Pass |
| All 12 forms in the static class before the first splat | Fail | Pass |
| French and legacy index fallbacks | Pass | Pass |
| Declared 301 destinations are emitted canonical pages with no further redirect | Pass | Pass |
| Unchanged sitemap | Pass | Pass |
| Critical primary: direct canonical destinations in all locales and French aliases in the static class | Fail | Pass |

The first splat moved from rule 35 to rule 47. `cmp` found identical sitemap bytes with SHA-256 `a3dad127762b341616bc95c74abd47d78220f763527e098d92d91972680693d7`. The three home HTML files differ only in generated hydration and watch SVG IDs. The remaining output, apart from `_redirects`, is byte-identical.

| JOJ check | `4b9bef2` | `552a7c1` |
| --- | --- | --- |
| Build | Pass | Pass |
| Built site in Chromium | Pass | Pass |
| Critical primary: first 503 recovers and a move plays | Fail | Pass |
| Two 503s recover and a move plays | Fail | Pass |
| Waits while far from the board, then retries and plays on return | Fail | Pass |
| No eager games fetch | Pass | Pass |
| Reduced motion stays idle | Pass | Pass |
| Normal path starts once | Pass | Pass |

The two-failure response sequence is a JSON error envelope, an empty 503, then a 200 with one synthetic legal move. A request is not enough to pass: the piece must reach the move's destination. On the fixed pin, the first retry took 2 simulated seconds. With two failures the third request came at 6.5 simulated seconds. Both pins made no requests in 24 simulated seconds far from the board; only the fixed pin recovered on return. Request times are observations, not exact scoring thresholds.
