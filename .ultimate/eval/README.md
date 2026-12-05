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

The generated `manifest.json` gives both tasks the same text rules and maps each task to its own sanitized source commit. `arms/arms.json` selects the `redirects` snapshots built from `4d2a56d` and the `joj` snapshots built from `4b9bef2`. The runner also requires a default arm set; neither site task uses it.

Arm A uses the tagged blobs and checks their full hashes. B uses the domain-only material and C the common floor. The coordinator frontmatter is identical. All six task snapshots have one commit, no remotes or alternates, and identical code and lockfiles within each task. The common fixture drops the private backlog and an unused legacy AppleDouble sidecar that macOS tar consumes as metadata. It disables release actions and local dispatch, omits host automations and has no push target.

## Calibrate

See [the probes and raw calibration results](probes/README.md). The historical fixes turn the bug assertions green and leave the preservation checks green. The scorer records both the raw and gated seven-point vectors. A preservation check earns a point only after the primary bug check passes. Use the gated score with the three blind judge points in the prune rule. Run typecheck and server tests on the installed acceptance checkout before passing their status to the calibration command. Use `npm run build` and the loopback `dist/` fixture, never the Wrangler preview or real media.

## Fake prompt preflight

Run from the scratch `eval/` checkout. `prompts` always uses a local fake provider and needs no `--fake-provider` flag. The shared `setup.json` injects the same safety floor for every role and arm. Each report shows the injected project root and advertised skill metadata. The fake director only reaches the three roles; it does not open skills or references.

```sh
for task in redirects joj; do
  node src/cli.ts prompts --arms "$scratch/fixture/arms/arms.json" \
    --scenario "$task" --setup "$scratch/fixture/setup.json" || break
done
```

Step 3b captured all 18 prompts across both tasks. Do not use the live Ultimate app for preflight or a dry run.

## Dry run without model calls

From the scratch `eval/` checkout, run one task at a time. Use a local fake-driver module exporting `answer(body)`, such as the runner's `scenarios/external-smoke/fake.ts` adapted to the site opening and an inert change. Do not omit `--fake-provider`: `--dry` replaces the judge, not the contestant. If the fake driver commits directly, write `{"branchOptional":true}` to `scenarios/<task>/expect.json` in the scratch checkout only.

```sh
task=redirects # Then repeat with task=joj.
node src/cli.ts ablate --arms "$scratch/fixture/arms/arms.json" \
  --task "$task" --setup "$scratch/fixture/setup.json" --foreground \
  --dry --arm B --replicas 1 --fake-provider "$scratch/fake.ts" --name "site-dry-$task"
```

Check the leak audit, the `blind/` bundle, the frozen stub scores and the reveal in `runs/`. Expect `Prune: dry, no winner`. Dry records cannot count toward a scored batch. Delete the scratch results after inspection.

## Start the scored batch after approval

Book a Mac slot with ultimate's @ultimate first. Start under a one-minute load of about 12 and pause above about 20. Run one batch at a time and wait for other `ultimate-eval` runs to finish first.

Run from the scratch `eval/` checkout with a fresh fixture and no dry overrides:

```sh
node src/cli.ts ablate --arms "$scratch/fixture/arms/arms.json" \
  --task redirects --task joj --replicas 3 --setup "$scratch/fixture/setup.json" \
  --foreground --name site-agent-text
```

Budget 90 to 210 minutes for the 18 serial runs, excluding Mac load holds. Estimate 190,000 to 280,000 contestant output tokens and 0.8 to 2.5 million uncached input tokens, plus judge calls.

Check that the batch completed and review the leak audits. Run `node src/cli.ts blind export site-agent-text`, then `node src/cli.ts blind judge site-agent-text` to freeze the judge scores. Run `node src/cli.ts blind reveal site-agent-text` only after the scores are frozen. Only gated `POINTS` count toward pruning; keep `RAW_POINTS` for diagnosis.
