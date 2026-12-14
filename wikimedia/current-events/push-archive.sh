#!/usr/bin/env bash
set -euo pipefail

# Use a separate index and a parentless first commit. Never stage application
# files or switch the caller's checkout to the data branch.
branch=library/wikimedia/current-events
git_dir=$(git rev-parse --absolute-git-dir)
store=${WIKIMEDIA_STORE_DIR:-.archive}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GIT_INDEX_FILE="$tmp/index"
export GIT_DIR="$git_dir"
cd "$store"
export GIT_WORK_TREE="$PWD"
test -s .publish
git update-index --add --stdin < .publish
tree=$(git write-tree)
args=("$tree" -m "Save Current Events source revisions")
if parent=$(git rev-parse --verify --quiet "refs/remotes/origin/$branch"); then
  if [[ "$tree" == "$(git rev-parse "$parent^{tree}")" ]]; then
    echo "Wikipedia inventory unchanged"
    exit 0
  fi
  args+=(-p "$parent")
fi
commit=$(git commit-tree "${args[@]}")
git push origin "$commit:refs/heads/$branch"
