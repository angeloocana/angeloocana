#!/usr/bin/env bash
# `npm run deploy` runs this before building: deploying anything but a clean master at freshly fetched
# origin/master rolls the live site back. Workers Builds deploys master on its own and never runs it.
set -euo pipefail

fail() { printf 'Deploy refused: %s\n' "$1" >&2; exit 1; }

# Check the checkout npm is about to build, not one an inherited Git variable points at.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE GIT_CEILING_DIRECTORIES
branch=$(git symbolic-ref --quiet --short HEAD) || fail 'HEAD is detached; check out master.'
[ "$branch" = master ] || fail "on branch $branch; deploy only from master (or push to master and let Workers Builds deploy)."
changes=$(git status --porcelain --untracked-files=normal) || fail 'could not read the checkout status.'
[ -z "$changes" ] || fail 'the checkout has uncommitted or untracked changes; commit or remove them.'
GIT_TERMINAL_PROMPT=0 git fetch --quiet --no-tags origin refs/heads/master || fail 'could not fetch origin/master; check the connection and try again.'
head=$(git rev-parse HEAD)
remote=$(git rev-parse FETCH_HEAD)
[ "$head" = "$remote" ] || fail "local master ($head) is not origin/master ($remote); pull or push first."
