#!/usr/bin/env bash
# The file panel resize perf run (file-panel-resize-perf.mjs) on a cloud sandbox: a Pill job, run from the repository's
# root, the folder sent a checkout of the commit. Builds the app (and, with PERF_BEFORE set to a git ref or a reverse
# patch file, a second "before" build of the app from it), the hub and the stand-in node (debug), installs Playwright's
# WebKit and Chromium, then runs the harness on each build.
#
#   PERF_BEFORE=<ref|patch> PERF_ARGS="--only base" bash pill/client/app/test/webkit-qa/file-panel-perf-boat.sh
#
# Its reports go to $ROOT/.webkit-qa-out/file-panel (gitignored, as boat.sh's), or $PERF_OUT.
#
# A patch (a file in the checkout) is applied in reverse to a copy of the app's src to make "before": the fix, undone.
set -uo pipefail

ROOT=${ROOT:-$PWD}
APP=$ROOT/pill/client/app
OUT=${PERF_OUT:-$ROOT/.webkit-qa-out/file-panel}
PW_VERSION=${PW_VERSION:-1.66.0}
PW_DIR=${PW_DIR:-/tmp/pw-perf}
TARGET=${CARGO_TARGET_DIR:-$ROOT/pill/target}
mkdir -p "$OUT/logs"
LOGS=$OUT/logs
fail() { echo "STEP_FAILED $1"; tail -40 "$2"; echo "PERF_EXIT 3"; exit 3; }
step() { echo "== $* ($(date -u +%T))"; }

# PERF_INCR=1 (a kept sandbox, run again): what is installed stays; the app is built again, cargo picks up where it was.
if [ "${PERF_INCR:-0}" != 1 ] || [ ! -d "$APP/node_modules" ]; then
  step "npm ci (sync, app)"
  (cd "$ROOT/pill/client/sync" && npm ci --no-audit --no-fund >"$LOGS/npm-ci-sync.log" 2>&1) || fail npm-ci-sync "$LOGS/npm-ci-sync.log"
  (cd "$APP" && npm ci --no-audit --no-fund >"$LOGS/npm-ci.log" 2>&1) || fail npm-ci "$LOGS/npm-ci.log"
fi

# The hub and the stand-in node build beside the app's builds.
step "hub + stand-in node (debug, background)"
(
  cd "$ROOT/pill" && bash scripts/boat-rust-tools.sh >"$LOGS/rust-tools.log" 2>&1
  . scripts/boat-rust-env.sh >>"$LOGS/rust-tools.log" 2>&1
  cargo build -j"$(nproc)" --quiet -p pill-hub --bin pill-hub -p pill-sync --example stand_in_node >"$LOGS/cargo.log" 2>&1
) &
CARGO_PID=$!

step "app build (after)"
(cd "$APP" && npm run build >"$LOGS/build.log" 2>&1) || fail app-build "$LOGS/build.log"
rm -rf "$OUT/dist-after" && cp -r "$APP/dist" "$OUT/dist-after"

BEFORE_DIST=""
if [ -n "${PERF_BEFORE:-}" ]; then
  step "app build (before: $PERF_BEFORE)"
  # The repository's layout kept (the app's build reads ../sync, ../../plugins and more): client/ copied, everything
  # beside it linked, node_modules linked rather than copied.
  BR=/tmp/perf-before
  B=$BR/pill/client
  rm -rf "$BR" && mkdir -p "$B"
  for e in "$ROOT"/pill/* "$ROOT"/pill/.[!.]*; do [ -e "$e" ] && [ "$(basename "$e")" != client ] && ln -s "$e" "$BR/pill/$(basename "$e")"; done
  (cd "$ROOT/pill/client" && tar --exclude=node_modules --exclude=dist -cf - .) | (cd "$B" && tar -xf -)
  ln -s "$APP/node_modules" "$B/app/node_modules"
  [ -d "$ROOT/pill/client/sync/node_modules" ] && ln -s "$ROOT/pill/client/sync/node_modules" "$B/sync/node_modules"
  if [ -f "$ROOT/$PERF_BEFORE" ]; then
    (cd "$B/app" && patch -R -p4 --batch <"$ROOT/$PERF_BEFORE" >"$LOGS/before-patch.log" 2>&1) || fail before-patch "$LOGS/before-patch.log"
  else
    X=$(mktemp -d)
    (cd "$ROOT" && git archive "$PERF_BEFORE" pill/client/app/src | tar -x -C "$X" && rm -rf "$B/app/src" && cp -r "$X/pill/client/app/src" "$B/app/src") >"$LOGS/before-ref.log" 2>&1 || fail before-ref "$LOGS/before-ref.log"
    rm -rf "$X"
  fi
  (cd "$B/app" && npm run build >"$LOGS/build-before.log" 2>&1) || fail app-build-before "$LOGS/build-before.log"
  rm -rf "$OUT/dist-before" && cp -r "$B/app/dist" "$OUT/dist-before"
  BEFORE_DIST="$OUT/dist-before"
fi

if [ ! -d "$PW_DIR/node_modules/playwright" ] || [ ! -f "$PW_DIR/.browsers-ok" ]; then
  step "playwright@$PW_VERSION webkit + chromium"
  mkdir -p "$PW_DIR"
  (cd "$PW_DIR" && { [ -f package.json ] || npm init -y >/dev/null; } && npm i --no-audit --no-fund "playwright@$PW_VERSION" >"$LOGS/pw-npm.log" 2>&1) || fail pw-npm "$LOGS/pw-npm.log"
  (cd "$PW_DIR" && sudo -n env "PATH=$PATH" npx playwright install-deps webkit chromium >"$LOGS/pw-deps.log" 2>&1) || fail pw-deps "$LOGS/pw-deps.log"
  (cd "$PW_DIR" && npx playwright install webkit chromium >"$LOGS/pw-install.log" 2>&1) || fail pw-install "$LOGS/pw-install.log"
  touch "$PW_DIR/.browsers-ok"
fi

step "waiting for cargo"
wait "$CARGO_PID" || fail cargo "$LOGS/cargo.log"
mkdir -p "$ROOT/pill/target/release/examples"
cp "$TARGET/debug/pill-hub" "$ROOT/pill/target/release/pill-hub" && cp "$TARGET/debug/examples/stand_in_node" "$ROOT/pill/target/release/examples/stand_in_node" || fail cp /dev/null

CODE=0
if [ -n "$BEFORE_DIST" ]; then
  step "perf (before)"
  # shellcheck disable=SC2086
  (cd "$APP" && PLAYWRIGHT_DIR="$PW_DIR" node test/webkit-qa/file-panel-resize-perf.mjs --label before --dist "$BEFORE_DIST" --out "$OUT/before.json" ${PERF_BEFORE_ARGS:-${PERF_ARGS:-}} 2>&1 | tee "$LOGS/perf-before.log")
  [ "${PIPESTATUS[0]}" = 0 ] || CODE=1
fi
step "perf (after)"
# shellcheck disable=SC2086
(cd "$APP" && PLAYWRIGHT_DIR="$PW_DIR" node test/webkit-qa/file-panel-resize-perf.mjs --label "${PERF_LABEL:-after}" --dist "$OUT/dist-after" --out "$OUT/${PERF_LABEL:-after}.json" ${PERF_ARGS:-} 2>&1 | tee "$LOGS/perf-after.log")
[ "${PIPESTATUS[0]}" = 0 ] || CODE=1
if [ -n "$BEFORE_DIST" ] && [ "${PERF_EQUIV:-1}" = 1 ]; then
  step "equivalence (before vs after) + screenshots"
  (cd "$APP" && PLAYWRIGHT_DIR="$PW_DIR" node test/webkit-qa/file-panel-equivalence.mjs --before "$BEFORE_DIST" --after "$OUT/dist-after" --out "$OUT/equivalence" 2>&1 | tee "$LOGS/equivalence.log")
  [ "${PIPESTATUS[0]}" = 0 ] || CODE=1
fi
[ "${PERF_KEEP_DIST:-0}" = 1 ] || rm -rf "$OUT/dist-before" "$OUT/dist-after"
echo "nproc=$(nproc) $(grep -m1 'model name' /proc/cpuinfo 2>/dev/null)"
echo "PERF_EXIT $CODE"
exit "$CODE"
