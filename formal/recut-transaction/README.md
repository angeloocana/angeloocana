# Recut transaction model

A TLA+ model of how a recut reaches the clip's files: the review lock, the promotion journal
and its recovery in `scripts/clips/review_io.py`, and the lock-scoped commit of a rendered pair
by `rebuild()` in `scripts/clips/clips.py`. It checks every order in which two rebuild jobs, the
cut editor and a reader can interleave, with any process dying after any step.

**The promise:** old-or-new **to readers that take the review lock**. Such a reader sees the
clip's MP4, poster, recipe, pending draft and check as one whole edit or commit left them, never
a mix. The same journal covers the review queue when `REVIEW_AUTOPUBLISH=1`; otherwise the recut
leaves the queue untouched. A newer cut, once it has landed, is never replaced by an older one.
The filesystem does not replace several files atomically. A reader that skips the lock can still
see a half-finished commit. A lock holder recovers any interrupted commit before it reads.

**The harm when it breaks:** the review page or the publisher's snapshot pairs a new video with
an old poster or an old recipe, and the publisher pushes it live; or a slow render overwrites a
newer cut that Ângelo already approved.

```sh
formal/recut-transaction/check.sh                       # all six runs; CI runs the same
formal/recut-transaction/check.sh current               # with autopublish, full output
formal/recut-transaction/check.sh currentNoAutopublish   # without autopublish, full output
formal/recut-transaction/check.sh staleRenderWins        # one historical bug, with its trace
```

The TLC version and hash are pinned in `formal/tlc.sh`, shared with `formal/review-release/`.
Needs Java 11 or later (`JAVA=/opt/homebrew/opt/openjdk@21/bin/java` on Ângelo's Mac). A bug run
passes only when TLC exits with its violation status, 12, on the expected rule.

## Rules

| Rule | In plain words |
|---|---|
| `ReadersSeeOldOrNew` | A reader holding the review lock sees every file, the pending draft included, as the last whole edit or commit left it. |
| `NoStaleWin` | A commit never lands a cut generation older than one that already landed. |
| `TypeOK` | The lock is held only in a step that runs under it. |

## What the model holds

One clip with six files, each holding the generation that wrote it (0 is the cut before any
edit): `mp4`, `jpg`, `recipe` (`index/montages.json`), `drafts` (`index/cut-drafts.json`: the
generation of the pending draft, 0 for none), `checks` (`index/cut-checks.json`) and `queue`
(`work/review-queue.json`, written only with autopublish). Each write is its own rename, in
`finish_render()`'s order. A ghost variable, `want`, records every file as the last completed
edit or commit left it. The reader compares against it, so a recovery that drops only the
pending draft also breaks the rule. Two editor actions save distinct drafts and start rebuild
jobs. The web server serializes its own cut actions (`cut-page.tsx:91–93`), but jobs in independent
processes can overlap. Each job reads the cut under the lock, renders without it, takes the lock again,
re-checks the cut and commits. The model reader checks all six files under the lock; the review
page, cut page and publisher's snapshot read the files they need. Any process can die after any
step, up to two deaths; the kernel then drops its flock, and the files and journal stay. Each
step is one rename or one lock action.

| Action | Code |
|---|---|
| `Acquire` | `review_io.py:121–137` `review_lock()`: flock, then `_recover_promotion()` before the caller runs |
| `Recover` | `review_io.py:47–74` `_recover_journal()`: restore each backup, then clear the journal by one rename (`:74`) |
| `EditorStart`, `Edit` | `cut-page.tsx:118–145` `saveCut()`: `saveDraft` and `loadCutInputs` under `withReviewLock`, then `rebuildClip(id, expected)` (`cuts.ts:246–249`) calls `clips.py rebuild-expected` (`clips.py:296–304`) |
| `JobStart`, `Read` | `clips.py:449–454` `rebuild()`: `cut_inputs` and `require_cut(name, expected, cut)` under the lock |
| `Rendered` | `clips.py:461` `with render_clip(pieces) as staged, review_lock(MEDIA)` |
| `Check` | `clips.py:463` `require_cut(name, cut, cut_inputs(name, drafts))` |
| `Commit` | `clips.py:151–154,466–472` `finish_render()` passes the recipe, draft and check updates to `review_io.py:77–118` `promote_clip()` in both modes. With autopublish it adds the queue. `promote_clip()` publishes the journal (`:100`), replaces the pair (`:104–105`) and each update (`:106–107`), then resolves the journal (`:113`). |
| `ReaderStart`, `ReaderRead` | `controller.tsx:59,66` and `publish-snapshot.ts:54`: the review page, cut page and publisher snapshot each use `withReviewLock()` (`app/content/review-io.ts:9–33`), which runs `review_io.py`'s `review_lock` (`:239–241`) |
| `Die` | `os._exit`, SIGKILL or a crash after any step; `promote_clip`'s `except BaseException` rollback (`:114–116`) is not credited: the model assumes the worst, that the process just stops |

**Left out:** the bytes of a render, ffmpeg failures (they throw before `promote_clip`), fsync and
power loss (`_sync_path` is there for those; the model treats each rename as durable), the
intake preview and approval (`preview_intake`, `approve_intake`: same journal, the private one in
`work/`), `build`, `cut` and `montage` (the same journal, without a draft), and the intake check in
`rebuild()`. First-time manual `cut` still registers the new clip in the checkout's `clips.json`
after the media journal resolves. That separate write is not part of the guarantee.

**Bounds:** one clip, two draft generations, two process deaths. TLC covers 8,422 distinct states
with autopublish and 5,971 without it. Four probes on the autopublish run confirmed that TLC
reaches a reader running recovery after a death, a free lock with a half-promoted pair behind a
journal, job 1 refused as stale once generation 2 landed, and generation 2 landing at all.

## Counterexamples

`Bugs` puts one historical transition back. Each must break its rule. `check.sh` fails if one stops
breaking, because then the model could no longer see that bug. These are TLC's shortest traces.

**`noJournal` breaks `ReadersSeeOldOrNew` (11 states).** This is `promote_clip` before `1c52e14`
(`80d3be4:scripts/clips/clips.py`): it renamed the MP4, then the poster, with a backup only for
an `OSError` on the second rename.
1. The editor saves draft 1, and job 1 reads it, renders and re-checks.
2. Commit replaces the MP4.
3. Job 1 dies before the poster. The kernel drops its lock.
4. A reader takes the lock and reads the new MP4 with the old poster.

The fix publishes the journal before either rename (`review_io.py:100`) and recovers it before
any lock is granted (`:136`). Replayed in
`test_clips.ClipRenderTest.test_next_lock_recovers_pair_after_interrupted_promotion_and_recovery`.

**`pairOnlyJournal` breaks `ReadersSeeOldOrNew` (14 states).** This is `1c52e14` before `1f08df5`:
the journal covered the pair, and the recipe, draft, check and queue were written after it
resolved.
1. Draft 1 is saved, read, rendered and re-checked.
2. Commit: journal, MP4, poster, resolve.
3. Job 1 dies before the recipe is written.
4. A reader takes the lock: the new pair, the old recipe, draft 1 still pending, the old queue.

The fix passes the index files and, when enabled, the queue as `review_updates`, so the journal
backs them up and recovery restores them (`clips.py:151–154`, `review_io.py:89–97,106–107`).
Replayed in both modes in `test_clips.ClipRenderTest.test_rebuild_rolls_back_pair_and_metadata_together`.

**`staleRenderWins` breaks `NoStaleWin` (29 states).** This is `rebuild()` before `744ab48`: after
the render it re-checked only a recipe-based rebuild, never a draft.
1. The editor saves draft 1; job 1 reads it and starts rendering.
2. The editor saves draft 2; job 2 reads it, renders, re-checks and commits generation 2.
3. Job 1 finishes its render, takes the lock and commits generation 1 over it.

The fix is `require_cut(name, cut, cut_inputs(name, drafts))` after the render (`clips.py:463`).
Replayed in `test_clips.CutRebuildTest.test_slow_cli_rebuild_cannot_overwrite_newer_edit` and
`…test_web_rebuild_preserves_draft_when_only_recipe_changes_during_render`.

**`unlockedReader` breaks `ReadersSeeOldOrNew` (10 states).** This is the review page before
`18432e4`, which rendered without `withReviewLock()`.
1. Draft 1 is saved, read, rendered and re-checked.
2. Commit publishes the journal and replaces the MP4.
3. The review page reads without the lock: the new MP4 with the old poster.

It needs no death: recovery runs only for lock-takers, so a reader that skips the lock sees every
commit mid-flight. The fix is `withReviewLock(MEDIA_DIR, …)` around the page (`controller.tsx:59,66`).
Replayed in `app/actions/review-intake.test.ts`, where `/review` must find and recover an
interrupted approval's journal.

## Proof that the replay sees the bugs

Each historical transition was put back in the real code as a scratch change, run on a real
filesystem in a temporary media root, and dropped:

- `noJournal`, without `pending.rename(journal)` and its resolve and rollback in `promote_clip`:
  `test_next_lock_recovers_pair…` fails (`False is not true`: no journal to recover from).
- `pairOnlyJournal`, with `finish_render` promoting the pair alone and then writing the review
  files: `test_rebuild_rolls_back_pair_and_metadata_together` fails when it reads under the next lock.
  With autopublish, the child dies before replacing the queue, after writing the recipe, draft and
  check. Without autopublish, it dies before replacing the recipe, as in the model's shortest trace.
  In both cases the journal has already resolved, so the next lock holder sees `next-video` instead
  of `old-video`. With the fix, recovery restores all the old files and a manual retry creates no queue.
- `staleRenderWins`, without the `require_cut` after the render: `test_web_rebuild_preserves_draft…`
  fails (`StaleCut not raised`: the stale web job promoted over the newer recipe), and
  `test_slow_cli_rebuild…` errors with `KeyError: 'clip'`. The newer job had already cleared the
  draft, so the stale job, now past the check, fails at `del drafts[name]` before `finish_render`.
  The scratch change shows the missing check; the historical code (`744ab48^:scripts/clips/clips.py:237–243`)
  went further, promoting the stale pair and deleting the draft only if it still matched.
- `unlockedReader`, with `/review` rendered outside `withReviewLock`: `review-intake.test.ts`
  fails at `:96` (the page no longer recovers the journal, so the private cut is missing).

With the code restored, the Python replays and the route test pass. Run them with `npm test`.

## When the model and the code disagree

Run the failing configuration by name to print its shortest trace. Replay it on a real filesystem
in a temporary media root, as `test_clips.py` does: a child process with `os._exit` at the named
step, then a fresh `review_lock` to look. If the code survives, the model is wrong. Fix the model,
not the rule.
