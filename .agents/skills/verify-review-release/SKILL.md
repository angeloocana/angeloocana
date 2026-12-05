---
name: verify-review-release
description: Model-check the review publisher's release boundary (scripts/review-release.ts, the media ledger in scripts/review-publish-media.ts) with TLA+. Use before changing how the publisher pushes, confirms a deployment, cleans rejected media or runs an urgent takedown, or when a review finds an ordering bug there.
---

# Verify the review release

The review release model checks every interleaving of the publisher, Git, Workers Builds, R2, a
peer machine and a process death within the bounds in the [release README](../../../formal/review-release/README.md).
Read it first for the rules, the action-to-line map, the historical counterexamples and the known
peer-upload gap. A push receipt is not a deployment, and a deletion receipt is not proof that an
object is still gone.

## Does my change touch it?

Yes, if it changes `reconcileReviewRelease` or `urgentlyRemoveClip` in `scripts/review-release.ts`,
or `rememberManifest`, `upload` or `removeRejected` in `scripts/review-publish-media.ts`. It also
does if it changes what `scripts/publish-review.ts` passes as `deploy` or how often it runs a turn,
or the `PublishState` shape in `app/content/publish.ts`.

## Run

From the repo root, with Java 11 or later on `PATH` or `JAVA` set to its executable:

```sh
formal/review-release/check.sh
NODE_ENV=test npx remix test --type server scripts/review-release.test.ts  # the replays on real code
```

The checker uses the pinned TLC in `formal/tlc.sh`. Trust the script's exit status, not the number
of `PASS` lines. Exit zero means the current model satisfies the README's listed rules within its
bounds and each historical bug run still violates its expected rule. To see the full output or
trace for one run, use `formal/review-release/check.sh current` or
`formal/review-release/check.sh <bug>`. Use `/statechart` to explain a violation's shortest trace.

For deep TLC runs on Ultimate, call `bash` with `background: true` and wait for the completion
input with the exit status and log tail. Don't set a short timeout or poll the log.

If a change also touches the recut lock, promotion journal or rebuild commit, read the
[recut README](../../../formal/recut-transaction/README.md) and run `formal/recut-transaction/check.sh`.
It checks the recut rules with autopublish on and off, and checks the historical counterexamples.

## A rule breaks on `current`

Tell the trace as steps in the code's words, using the README's action map. Then replay it in
`scripts/review-release.test.ts`, one step per action: bare Git remote from `fixture()`, a fake
`ObjectStore`, a fake `deploy`, and a fresh `reconcileReviewRelease` call per turn, with state only
from what was saved. If the real code breaks, it is a finding. Report it, and don't weaken the rule.
If the real code survives, the model is wrong. Fix the action that disagrees with the code.

## An intended change

Update the matching action and its line references in the README. When you remove a historical
guard on purpose, its `Bugs` run must still break its rule, or you lost a check. Add a new
`Bugs` entry, its expected rule in `check.sh`, and a replay for any new bug class you fix.

## Coverage and sync

Covered: `scripts/review-release.ts` (`reconcileReviewRelease` with `fetchTip`, `urgentlyRemoveClip`) and
`scripts/review-publish-media.ts` (`rememberManifest`, `removeRejected`; `upload` only as
"puts nothing for a rejected clip"). Not covered: snapshot bytes, legacy migration, manual
`media:push`, several clips, and Cloudflare caches.

Last confirmed against the code at `f635ba1`. Move this commit forward only after you have
checked that every action still matches the lines it names.
