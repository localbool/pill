#!/usr/bin/env bash
# Builds what this folder measures and runs it: the harness's own tests, then e2e-bench.mjs and app-boot-bench.mjs. One
# command for a fresh Linux box with Rust, Node 24, npm and openssl; see README.md.
#
#   bench/pill-link/run.sh [e2e|boot|all] [arguments for the benchmark]
#
# The Cloudflare relay is pill-link's own cf/: PILL_LINK_DIR names a checkout, else PILL_LINK_REF (a commit; main's by
# default at the time of the last baseline) is cloned. BENCH_BUILT=1 runs the target/release/{pill-hub,pill-link} already
# there.
set -euo pipefail
what="${1:-all}"
[ $# -gt 0 ] && shift
case "$what" in e2e | boot | all) ;; *) echo "run.sh: e2e, boot or all, not $what" >&2; exit 2 ;; esac
here="$(cd "$(dirname "$0")" && pwd)"
pill="$(cd "$here/../.." && pwd)"
export WRANGLER_SEND_METRICS=false
# A checkout sent somewhere without its .git (a Pill sandbox job) says its commit here.
export BENCH_COMMIT="${BENCH_COMMIT:-${PILL_JOB_GIT_HEAD:-}}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
npmci() { npm ci --ignore-scripts --no-audit --no-fund --loglevel=error; }

cd "$pill"
link="${PILL_LINK_DIR:-}"
if [ -z "$link" ]; then
  link="$work/pill-link"
  git clone --quiet https://github.com/pill-tech/pill-link.git "$link"
  git -C "$link" checkout --quiet "${PILL_LINK_REF:-e4f3b34}"
  BENCH_PILL_LINK_COMMIT="$(git -C "$link" rev-parse HEAD)"
  export BENCH_PILL_LINK_COMMIT
fi
(cd "$link/cf" && npmci)
(cd client/sync && npmci && node node_modules/typescript/bin/tsc -p .)
(cd client/app && npm ci --no-audit --no-fund --loglevel=error)
node "$here/lib/compile-transfer.mjs"
node --test "$here"/test/*.test.mjs

# Last, being the longest: nothing above needs them.
if [ -z "${BENCH_BUILT:-}" ]; then
  # shellcheck disable=SC1091
  . scripts/boat-rust-env.sh
  cargo build --release --locked -p pill-hub --bin pill-hub
  cargo build --release --locked -p pill-link-server --bin pill-link
fi

if [ "$what" != boot ]; then node "$here/e2e-bench.mjs" --pill-link="$link" "$@"; fi
if [ "$what" != e2e ]; then
  (cd client/app && npm run build >"$work/app.log" 2>&1) || { tail -60 "$work/app.log"; exit 1; }
  CHROME="$(sh client/sync/bench/chrome.sh)"
  export CHROME
  node "$here/app-boot-bench.mjs" --pill-link="$link" "$@"
fi
