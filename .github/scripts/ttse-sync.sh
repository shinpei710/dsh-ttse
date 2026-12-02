#!/usr/bin/env bash
set -euo pipefail

readonly revision_file=upstream-ttse.rev
readonly upstream_url=https://github.com/openJiuwen-ai/agent-core.git
readonly upstream_branch=develop

validate_revision() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]] || {
    echo "Expected a full upstream Git commit SHA." >&2
    exit 1
  }
}

check_files() {
  local scope=$1
  local path
  if [[ -n "$(git ls-files --others --exclude-standard)" ]]; then
    echo "The update contains untracked files." >&2
    exit 1
  fi
  if [[ -n "$(git diff HEAD --no-renames --summary)" ]]; then
    echo "The update changes file types, modes, or tracked file membership." >&2
    exit 1
  fi
  while IFS= read -r -d '' path; do
    case "$path" in
      bank.js|evolution.js|index.js|test/ttse.test.js) ;;
      upstream-ttse.rev)
        if [[ "$scope" != patch ]]; then
          echo "The upstream revision is managed by the workflow." >&2
          exit 1
        fi
        ;;
      *)
        printf 'Unexpected file in update: %s\n' "$path" >&2
        exit 1
        ;;
    esac
  done < <(git diff HEAD --no-renames --name-only -z)
  git diff HEAD --check
}

case "${1:-}" in
  detect)
    input_dir=$2
    base=$(<"$revision_file")
    validate_revision "$base"
    mkdir -p "$input_dir"
    # Bare fetch only. The upstream project and its configuration are never run.
    upstream=$(mktemp -d)
    trap 'rm -rf "$upstream"' EXIT
    git init --bare --quiet "$upstream"
    git -C "$upstream" fetch --quiet --no-tags --depth=1 "$upstream_url" "refs/heads/$upstream_branch"
    head=$(git -C "$upstream" rev-parse FETCH_HEAD)
    validate_revision "$head"
    changed=false
    if [[ "$base" != "$head" ]]; then
      if ! git -C "$upstream" cat-file -e "$base^{commit}" 2>/dev/null; then
        git -C "$upstream" fetch --quiet --no-tags --depth=1 "$upstream_url" "$base"
      fi
      git -C "$upstream" diff --no-color --no-ext-diff --no-textconv --no-renames \
        "$base" "$head" -- \
        openjiuwen/agent_evolving/ttse \
        openjiuwen/harness/rails/evolution/ttse_rail.py > "$input_dir/upstream.diff"
      if [[ -s "$input_dir/upstream.diff" ]]; then
        changed=true
      fi
    fi
    printf 'base=%s\nhead=%s\nchanged=%s\n' "$base" "$head" "$changed" >> "$GITHUB_OUTPUT"
    printf 'TTSE %s → %s (source changed: %s)\n' "$base" "$head" "$changed"
    ;;
  record)
    head=$2
    decision=$3
    patch_path=$4
    validate_revision "$head"
    check_files port
    case "$decision" in
      UPDATED)
        if git diff HEAD --quiet -- bank.js evolution.js index.js; then
          echo "Copilot reported a port without changing plugin code." >&2
          exit 1
        fi
        ;;
      NO_PORT_NEEDED)
        if ! git diff HEAD --quiet; then
          echo "Copilot reported no port needed but changed files." >&2
          exit 1
        fi
        ;;
      *)
        echo "Copilot did not finish with a recognized decision." >&2
        exit 1
        ;;
    esac
    printf '%s\n' "$head" > "$revision_file"
    git diff HEAD --binary --no-ext-diff --no-textconv --no-renames > "$patch_path"
    ;;
  apply)
    head=$2
    patch_path=$3
    validate_revision "$head"
    git apply --index "$patch_path"
    check_files patch
    if [[ "$(cat "$revision_file")" != "$head" ]] || git diff HEAD --quiet -- "$revision_file"; then
      echo "The patch does not advance the baseline to the expected upstream revision." >&2
      exit 1
    fi
    ;;
  *)
    echo "Usage: $0 {detect input-dir|record revision decision patch|apply revision patch}" >&2
    exit 2
    ;;
esac
