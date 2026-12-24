#!/usr/bin/env bash
# Every check of pill-pdf-wasm in one run, as Boat runs it: format, native
# tests, clippy, the license audit, then the wasm build, its checks and the
# Node smoke test, synced into the client. Every step runs; the exit status is
# a failure if any failed. Heavy: run it on Boat.
#
#   bash scripts/ci.sh          # sync the fresh build into the client
#   bash scripts/ci.sh --check  # fail if the committed prebuilt files differ
#                               # from a fresh build (review receipts)
set -uo pipefail
cd "$(dirname "$0")/.."
failed=()
step() {
  local name="$1"
  shift
  echo "== $name"
  if ! "$@"; then
    failed+=("$name")
    echo "!! $name failed"
  fi
}
cargo --version
node --version
step fmt cargo fmt --check
step test bash -c 'set -o pipefail; cargo test --locked --no-fail-fast 2>&1 | grep -vE "^\s+(Compiling|Downloaded|Downloading) " | tail -150'
step clippy bash -c 'set -o pipefail; cargo clippy --locked --all-targets -- -D warnings 2>&1 | grep -vE "^\s+(Compiling|Checking|Downloaded|Downloading) " | tail -100'
step license bash -c 'set -o pipefail; bash scripts/license-check.sh | grep -E "^(==|OK|FAIL)|GPL|IJG"'
step wasm bash -c "set -o pipefail; bash scripts/sync-client-wasm.sh $* 2>&1 | grep -vE '^\s+(Compiling|Downloaded|Downloading|Installing|Installed|Replacing) ' | tail -80"
if [ ${#failed[@]} -gt 0 ]; then
  echo "FAILED: ${failed[*]}"
  exit 1
fi
echo "ALL GREEN"
