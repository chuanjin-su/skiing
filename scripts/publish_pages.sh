#!/usr/bin/env bash
set -euo pipefail

site_dir=$(cd "$1" && pwd)
python3 scripts/check_public_site.py "$site_dir"

branch=gh_pages
remote_ref="refs/heads/$branch"
scratch=$(mktemp -d)
worktree="$scratch/site"
cleanup() {
  if [[ -f "$worktree/.git" ]]; then
    git worktree remove --force "$worktree"
  fi
  rmdir "$scratch"
}
trap cleanup EXIT

tip=$(git ls-remote --heads origin "$remote_ref")
if [[ -n "$tip" ]]; then
  git fetch --no-tags origin "$remote_ref"
  git worktree add --detach "$worktree" FETCH_HEAD
else
  git worktree add --detach --no-checkout "$worktree" HEAD
  git -C "$worktree" checkout --orphan "$branch"
fi

git -C "$worktree" rm -rf --ignore-unmatch .
cp -R "$site_dir/." "$worktree/"
git -C "$worktree" add --all
if git -C "$worktree" diff --cached --quiet; then
  echo "gh_pages already contains this build."
  exit 0
fi

source_commit=$(git rev-parse --short HEAD)
git -C "$worktree" \
  -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -m "Publish Ski Atlas from $source_commit"
site_commit=$(git -C "$worktree" rev-parse HEAD)
git push origin "$site_commit:$remote_ref"
