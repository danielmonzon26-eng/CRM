#!/usr/bin/env bash
# Puts the current branch live in one step: build here, push, open the PR, merge, wait for
# the deploy. The build runs on this computer, so steve/* branches skip Vercel's preview
# build (see vercel.json) and each change uses one Vercel deploy instead of two or more.
#
#   npm run ship -- "PR title" path/to/description.md
#
# Commit first. It stops, before anything goes live, if the build fails.
set -euo pipefail

REPO="danielmonzon26-eng/CRM"
BASE="claude/calgary-business-leads-qgm9oy"
TITLE="${1:-}"
BODY="${2:-}"
started=$SECONDS

say() { printf '[%ss] %s\n' "$((SECONDS - started))" "$*"; }
die() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
branch=$(git branch --show-current)
[[ "$branch" == steve/* ]] || die "Work on a steve/ branch. This is ${branch:-no branch}."
[[ -n "$TITLE" && -f "$BODY" ]] || die 'Usage: npm run ship -- "PR title" description.md'
[[ -z "$(git status --porcelain)" ]] || die "Commit or remove these changes first: $(git status --short)"
# Temporary pages used to look at a change must never go live.
if compgen -G "app/login/*-check" > /dev/null; then die "Remove the temporary page: $(compgen -G 'app/login/*-check')"; fi

git fetch -q origin "$BASE"
git merge -q --no-edit "origin/$BASE" || { git merge --abort; die "This clashes with newer work on the live branch."; }
base_sha=$(git rev-parse "origin/$BASE")
[[ "$(git rev-parse HEAD)" != "$base_sha" ]] || die "Nothing new to ship."
has_migrations=$(git diff --name-only "$base_sha" HEAD -- supabase/migrations)

say "Building"
log=$(mktemp)
npm run build > "$log" 2>&1 || { grep -v "Dynamic server usage" "$log" | tail -40; die "The build failed. Nothing was pushed."; }

git fetch -q origin "$BASE"
[[ "$(git rev-parse "origin/$BASE")" == "$base_sha" ]] || die "The live branch changed during the build. Run it again."

say "Pushing and merging"
head=$(git rev-parse HEAD)
git push -q -u origin "$branch"
pr=$(gh pr list --repo "$REPO" --head "$branch" --base "$BASE" --state open --json number -q '.[0].number // empty')
if [[ -n "$pr" ]]; then
  gh pr edit "$pr" --repo "$REPO" --title "$TITLE" --body-file "$BODY" > /dev/null
else
  pr=$(gh pr create --repo "$REPO" --base "$BASE" --head "$branch" --title "$TITLE" --body-file "$BODY" | grep -oE '[0-9]+$')
fi
merged=
for _ in 1 2 3 4 5 6; do
  # GitHub needs a moment to work out that a new PR can be merged.
  if gh pr merge "$pr" --repo "$REPO" --merge --match-head-commit "$head" 2> "$log"; then merged=1; break; fi
  sleep 3
done
[[ -n "$merged" ]] || die "PR $pr didn't merge: $(cat "$log")"
sha=$(gh pr view "$pr" --repo "$REPO" --json mergeCommit -q .mergeCommit.oid)
say "Merged https://github.com/$REPO/pull/$pr"

if [[ -n "$has_migrations" ]]; then
  run=
  for _ in $(seq 1 12); do
    run=$(gh run list --repo "$REPO" --workflow supabase-migrate.yml --commit "$sha" --json databaseId -q '.[0].databaseId // empty')
    [[ -n "$run" ]] && break
    sleep 5
  done
  [[ -n "$run" ]] || die "Merged, but the database update didn't start."
  gh run watch "$run" --repo "$REPO" --exit-status --interval 5 > /dev/null || die "Merged, but the database update failed: gh run view $run --log-failed"
  say "Database updated"
fi

state=pending
for _ in $(seq 1 72); do
  status=$(gh api "repos/$REPO/commits/$sha/status" -q '[.statuses[] | select(.context == "Vercel")][0] | "\(.state // "pending") \(.description // "")"' 2> /dev/null || echo pending)
  state=${status%% *}
  [[ "$state" == pending || "$state" == null ]] || break
  sleep 5
done
[[ "$state" == success ]] || die "Merged, but not live yet. Vercel says: $status"

# Bring the copy that has the live branch checked out up to date, unless it has edits.
main=$(git worktree list --porcelain | awk -v b="branch refs/heads/$BASE" '/^worktree /{w=substr($0,10)} $0==b{print w}')
if [[ -n "$main" ]]; then
  if [[ -n "$(git -C "$main" status --porcelain)" ]]; then say "Left $main alone: it has unsaved changes"
  else git -C "$main" pull -q --ff-only && say "Updated $main"; fi
fi
say "LIVE: $TITLE"
