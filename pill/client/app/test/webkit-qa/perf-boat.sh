#!/usr/bin/env bash
# A WebKit-vs-Chromium perf run on a cloud sandbox (a Pill job, the folder sent a checkout of the repository): builds
# the app, the hub and the stand-in node as boat.sh does (skipped when PERF_SKIP_BUILD=1 and they are there), installs
# Playwright's WebKit and Chromium, then runs `node <PERF_SCRIPT> $PERF_ARGS` from the app's folder (default
# test/webkit-qa/sidebar-resize-ablation.mjs), its report in $ROOT/.webkit-qa-out.
#
#   PERF_ARGS="--out ../../../.webkit-qa-out/ablation.json" bash pill/client/app/test/webkit-qa/perf-boat.sh
set -uo pipefail

ROOT=${ROOT:-$PWD}
APP=$ROOT/pill/client/app
OUT=$ROOT/.webkit-qa-out
PW_VERSION=${PW_VERSION:-1.66.0}
PW_DIR=${PW_DIR:-/tmp/pw-webkit}
PERF_SCRIPT=${PERF_SCRIPT:-test/webkit-qa/sidebar-resize-ablation.mjs}
TARGET=${CARGO_TARGET_DIR:-$ROOT/pill/target}
mkdir -p "$OUT/logs"
LOGS=$OUT/logs
fail() { echo "STEP_FAILED $1"; tail -40 "$2"; echo "PERF_EXIT 3"; exit 3; }
step() { echo "== $* ($(date -u +%T))"; }

if [ "${PERF_SKIP_BUILD:-0}" != 1 ] || [ ! -d "$APP/node_modules" ]; then
  step "npm ci (sync, app)"
  (cd "$ROOT/pill/client/sync" && npm ci --no-audit --no-fund >"$LOGS/npm-ci-sync.log" 2>&1) || fail npm-ci-sync "$LOGS/npm-ci-sync.log"
  (cd "$APP" && npm ci --no-audit --no-fund >"$LOGS/npm-ci.log" 2>&1) || fail npm-ci "$LOGS/npm-ci.log"
fi
step "app build"
(cd "$APP" && npm run build >"$LOGS/build.log" 2>&1) || fail app-build "$LOGS/build.log"
if [ "${PERF_SKIP_BUILD:-0}" != 1 ] || [ ! -x "$ROOT/pill/target/release/pill-hub" ]; then
  step "hub + stand-in node (debug)"
  (cd "$ROOT/pill" && cargo build -j"$(nproc)" --quiet -p pill-hub --bin pill-hub -p pill-sync --example stand_in_node >"$LOGS/cargo.log" 2>&1) || fail cargo "$LOGS/cargo.log"
  mkdir -p "$ROOT/pill/target/release/examples"
  cp "$TARGET/debug/pill-hub" "$ROOT/pill/target/release/pill-hub" && cp "$TARGET/debug/examples/stand_in_node" "$ROOT/pill/target/release/examples/stand_in_node" || fail cp /dev/null
fi
if [ ! -d "$PW_DIR/node_modules/playwright" ] || [ ! -f "$PW_DIR/.browsers-ok" ]; then
  step "playwright@$PW_VERSION webkit + chromium"
  mkdir -p "$PW_DIR"
  (cd "$PW_DIR" && { [ -f package.json ] || npm init -y >/dev/null; } && npm i --no-audit --no-fund "playwright@$PW_VERSION" >"$LOGS/pw-npm.log" 2>&1) || fail pw-npm "$LOGS/pw-npm.log"
  (cd "$PW_DIR" && sudo -n env "PATH=$PATH" npx playwright install-deps webkit chromium >"$LOGS/pw-deps.log" 2>&1) || fail pw-deps "$LOGS/pw-deps.log"
  (cd "$PW_DIR" && npx playwright install webkit chromium >"$LOGS/pw-install.log" 2>&1) || fail pw-install "$LOGS/pw-install.log"
  touch "$PW_DIR/.browsers-ok"
fi
step "perf: $PERF_SCRIPT ${PERF_ARGS:-}"
# shellcheck disable=SC2086
(cd "$APP" && PLAYWRIGHT_DIR="$PW_DIR" node "$PERF_SCRIPT" ${PERF_ARGS:-} 2>&1 | tee "$LOGS/perf.log")
CODE=${PIPESTATUS[0]}
echo "nproc=$(nproc) $(grep -m1 'model name' /proc/cpuinfo 2>/dev/null)"
echo "PERF_EXIT $CODE"
exit "$CODE"
