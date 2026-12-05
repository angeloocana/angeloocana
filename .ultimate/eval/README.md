# Site instruction evaluation

`fixture.json` freezes the two historical tasks, model choices, point budget, rotation and prune rule. The opening text is the contestant brief. The baseline and fix commits, grading checks and frozen prose stay outside contestant projects. No scored batch is authorized by this fixture.

## Build and verify the snapshots

Use Node 26 and an `ultimate-eval` checkout at the commit pinned in `fixture.json`. Keep this adapter in the site repo so the hidden probes can use the site's historical builds without teaching the shared runner about either bug.

```sh
scratch=$(mktemp -d /tmp/site-eval.XXXXXX)
node .ultimate/eval/snapshots.ts "$scratch/fixture"
node --test .ultimate/eval/snapshots.test.ts
rm -rf "$scratch"
```

The first command defaults to `~/dev/ultimate-eval`; pass a different checkout as the second script argument. For the test, use `ULTIMATE_EVAL_DIR` to override the same default. These outputs contain provenance and other arms. Never use their parent directory as a contestant working directory.

Arm A uses the tagged blobs and checks their full hashes. B uses the domain-only material and C the common floor. The coordinator frontmatter is identical. All six snapshots have one commit, no remotes or alternates, and identical code and lockfiles within each task. The common fixture drops the private backlog and an unused legacy AppleDouble sidecar that macOS tar consumes as metadata. It disables release actions and local dispatch, omits host automations and has no push target.

## Calibrate

See [the probes and raw calibration results](probes/README.md). The historical fixes turn the bug assertions green and leave the preservation checks green. The scorer records both the raw and gated seven-point vectors. A preservation check earns a point only after the primary bug check passes. Use the gated score with the three blind judge points in the prune rule. Run typecheck and server tests on the installed acceptance checkout before passing their status to the calibration command. Use `npm run build` and the loopback `dist/` fixture, never the Wrangler preview or real media.

## Before a dry run

The pinned `ultimate-eval` run and prompt-preflight entry points expect the arm to contain Ultimate itself. They cannot start an arm that contains only the site. A site dry run needs the same pinned Ultimate server in all arms, the selected site snapshot installed as the scratch project, and a fake provider for both preflight and the single replica. Keep the common safety floor in the shared role setup regardless of which project instructions the arm supplies. Do not work around the missing mode by using the live Ultimate app.
