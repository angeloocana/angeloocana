# Site instruction evaluation

`fixture.json` freezes the two historical tasks, model choices, point budget, rotation and prune rule. The opening text is the contestant brief. The baseline and fix commits, grading checks and frozen prose stay outside contestant projects. No scored batch is authorized by this fixture.

## Build and verify the snapshots

Use Node 26, a local `~/dev/ultimate` checkout containing the Ultimate pin, and a separate scratch `ultimate-eval` checkout at the runner pin in `fixture.json`. The runner and the site are pinned independently. Copy the generated hidden scenarios into the scratch runner, not the shared checkout.

```sh
scratch=$(mktemp -d /tmp/site-eval.XXXXXX)
pin=$(node -p 'require("./.ultimate/eval/fixture.json").ultimateEval')
git clone --local "$HOME/dev/ultimate-eval" "$scratch/eval"
git -C "$scratch/eval" checkout --detach "$pin"
git -C "$scratch/eval" remote remove origin
(cd "$scratch/eval" && pnpm install --frozen-lockfile)
node .ultimate/eval/snapshots.ts "$scratch/fixture" "$scratch/eval"
cp -R "$scratch/fixture/scenarios/." "$scratch/eval/scenarios/"
```

For snapshot tests, run `ULTIMATE_EVAL_DIR="$scratch/eval" node --test .ultimate/eval/snapshots.test.ts`. These outputs contain task provenance and other arms. Never use their parent directory as a contestant working directory. Delete the scratch directory after collecting the results you need.

Arm A uses the tagged blobs and checks their full hashes. B uses the domain-only material and C the common floor. The coordinator frontmatter is identical. All six snapshots have one commit, no remotes or alternates, and identical code and lockfiles within each task. The common fixture drops the private backlog and an unused legacy AppleDouble sidecar that macOS tar consumes as metadata. It disables release actions and local dispatch, omits host automations and has no push target.

## Calibrate

See [the probes and raw calibration results](probes/README.md). The historical fixes turn the bug assertions green and leave the preservation checks green. The scorer records both the raw and gated seven-point vectors. A preservation check earns a point only after the primary bug check passes. Use the gated score with the three blind judge points in the prune rule. Run typecheck and server tests on the installed acceptance checkout before passing their status to the calibration command. Use `npm run build` and the loopback `dist/` fixture, never the Wrangler preview or real media.

## Fake prompt preflight

Run from the scratch `eval/` checkout. `prompts` always uses a local fake provider and needs no `--fake-provider` flag. The shared `setup.json` injects the same safety floor for every role and arm. Each report shows the injected project root and advertised skill metadata. The fake director only reaches the three roles; it does not open skills or references.

```sh
for task in redirects joj-retry; do
  node src/cli.ts prompts --arms "$scratch/fixture/$task/arms/arms.json" \
    --scenario "$task" --setup "$scratch/fixture/setup.json" || break
done
```

The `cca465f` smoke check captured all 18 prompts across both tasks. One fake redirects replica on B completed sandboxed setup, typecheck, 143 tests, the build and the leak audit. An empty contestant commit left the baseline bug in place: `RAW_POINTS` was 6/7 and gated `POINTS` was 0/7. The scratch results were deleted.

Do not use the live Ultimate app for preflight or a dry run. At `cca465f`, `ablate --replicas 1` still runs all three arms. The blind exporter refuses unscored batches and reveal requires all arms. Do not relabel dry results as scored to get past those checks.

## Start the scored batch after approval

Wait for step 3b, the acceptance-output integrity fix, and task-specific arm-set support. Book a Mac slot with Ultimate's @ultimate. Start under a one-minute load of about 12, pause above about 20, and run only one batch at a time. Wait for other `ultimate-eval` runs to finish first.

Use `node src/cli.ts ablate --replicas 3 --setup "$scratch/fixture/setup.json" --foreground --name site-agent-text` with the updated runner's task-to-arm-set options. Pair `redirects` with `fixture/redirects/arms/arms.json` and `joj-retry` with `fixture/joj-retry/arms/arms.json`. **Do not pass both tasks under one `--arms` at the current pin:** they have different baselines. Re-pin and record the exact command once the runner supports both task pairs in one batch.

Budget 90 to 210 minutes for the 18 serial runs, excluding Mac load holds. The estimate is 190 to 280k contestant output tokens and 0.8 to 2.5M uncached input tokens, plus judging. Only gated `POINTS` count toward pruning; keep `RAW_POINTS` for diagnosis.
