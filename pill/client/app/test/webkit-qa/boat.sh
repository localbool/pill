#!/usr/bin/env bash
# The WebKit QA matrix (matrix.mjs) on a cloud sandbox, end to end, its screenshots brought back by the job itself.
# Run from the repository's root as a Pill job (job_start, sandbox: {...}), the folder sent being a checkout of the
# commit, with `pull: {paths: [".webkit-qa-out"]}`:
#
#   QA_COMMIT=<sha> bash pill/client/app/test/webkit-qa/boat.sh
#
# It builds the app (npm ci, npm run build), the hub and the stand-in node, installs Playwright's WebKit and its system
# libraries in a scratch folder, runs every cell, and bundles what it shot:
#
#   $QA_ROOT/<sha12>/                 screenshots (<cell>/NN-label.png), manifest.json, report.md
#   $QA_ROOT/webkit-qa-<sha12>.tar.gz that folder, packed; its sha256 beside it (.sha256)
#   $QA_ROOT/READY                    `bundle=<path> sha256=<hex> exit=<code> boat=<sandbox id>`
#
# ($QA_ROOT: default $ROOT/.webkit-qa-out, inside the job's work folder, where the job's `pull` reaches it.
# $PW_VERSION: the Playwright release, default 1.66.0, pinned so a verdict names the engine it ran on. QA_COMMIT must be
# 7 to 40 lowercase hex digits, else exit 2 before anything is written; with a .git in the checkout it must also be
# HEAD's, else the READY line says head=unverified.) The exit code is the matrix's: 0 every check passed in every cell;
# 1 a check failed or a cell never ran; 2 the harness could not start; 3 a build or install step failed. A bundle is
# made whatever the result, so a failure's screenshots are kept too: the job pulls them on exit 0, and on any other
# exit they wait in the kept sandbox for a second, one-line job that pulls them. $QA_HOLD (default 0)
# keeps the command alive that many seconds after the bundle, for a look at the sandbox while the job still runs. The
# hub and stand-in node are debug builds (`hub_build=debug` in READY and in the bundle's build.txt).
set -uo pipefail

ROOT=${ROOT:-$PWD}
APP=$ROOT/pill/client/app
QA_ROOT=${QA_ROOT:-$ROOT/.webkit-qa-out}
QA_HOLD=${QA_HOLD:-0}
PW_VERSION=${PW_VERSION:-1.66.0}
PW_DIR=${PW_DIR:-/tmp/pw-webkit}
HUB_BUILD=debug
HEAD_SHA=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)
SHA=${QA_COMMIT:-$HEAD_SHA}
# The commit names the output folder, so it is checked before anything is written or removed.
if ! printf '%s' "$SHA" | LC_ALL=C grep -Eq '^[0-9a-f]{7,40}$'; then
  echo "boat.sh: QA_COMMIT '$SHA' is not a commit sha (7 to 40 lowercase hex digits)" >&2
  echo "WEBKIT_QA_EXIT 2"
  exit 2
fi
HEAD_CHECK=unverified
if [ -n "$HEAD_SHA" ]; then
  case "$HEAD_SHA" in
    "$SHA"*) HEAD_CHECK=ok ;;
    *) echo "boat.sh: QA_COMMIT $SHA is not the checkout's HEAD ($HEAD_SHA)" >&2; echo "WEBKIT_QA_EXIT 2"; exit 2 ;;
  esac
fi
SHORT=${SHA:0:12}
TARGET=${CARGO_TARGET_DIR:-$ROOT/pill/target}
case "$TARGET" in /*) ;; *) TARGET=$ROOT/pill/$TARGET ;; esac
OUT=$QA_ROOT/$SHORT
LOGS=$QA_ROOT/logs
mkdir -p "$QA_ROOT" "$LOGS"
rm -f "$QA_ROOT/READY"

step() { echo "== $*"; }
fail_build() { echo "BUILD_STEP_FAILED $1 (log tail follows)"; tail -40 "$2"; CODE=3; }
CODE=0

step "commit $SHA (head $HEAD_CHECK) on ${BOAT_ID:-$(hostname)}; playwright@$PW_VERSION; hub build $HUB_BUILD"
step "sync + app: npm ci, then the app's build"
# The app builds @pill/sync from its source (vite alias, tsconfig paths): its own dependencies (fflate) resolve from
# pill/client/sync/node_modules, so they are installed first.
(cd "$ROOT/pill/client/sync" && npm ci --no-audit --no-fund >"$LOGS/npm-ci-sync.log" 2>&1) || fail_build npm-ci-sync "$LOGS/npm-ci-sync.log"
[ $CODE -eq 0 ] && { (cd "$APP" && npm ci --no-audit --no-fund >"$LOGS/npm-ci.log" 2>&1) || fail_build npm-ci "$LOGS/npm-ci.log"; }
[ $CODE -eq 0 ] && { (cd "$APP" && npm run build >"$LOGS/build.log" 2>&1) || fail_build app-build "$LOGS/build.log"; }

if [ $CODE -eq 0 ]; then
  step "hub + stand-in node"
  (cd "$ROOT/pill" && cargo build -j"$(nproc)" --quiet -p pill-hub --bin pill-hub -p pill-sync --example stand_in_node >"$LOGS/cargo.log" 2>&1) || fail_build cargo "$LOGS/cargo.log"
  if [ $CODE -eq 0 ]; then
    # matrix.mjs and demo/run.mjs read pill/target/release; the debug builds go there (hub_build=debug in READY).
    mkdir -p "$ROOT/pill/target/release/examples" 2>"$LOGS/cp.log" \
      && cp "$TARGET/debug/pill-hub" "$ROOT/pill/target/release/pill-hub" 2>>"$LOGS/cp.log" \
      && cp "$TARGET/debug/examples/stand_in_node" "$ROOT/pill/target/release/examples/stand_in_node" 2>>"$LOGS/cp.log" \
      || fail_build cp "$LOGS/cp.log"
  fi
fi

if [ $CODE -eq 0 ]; then
  step "playwright@$PW_VERSION webkit"
  mkdir -p "$PW_DIR"
  (cd "$PW_DIR" && { [ -f package.json ] || npm init -y >/dev/null; } && npm i --no-audit --no-fund "playwright@$PW_VERSION" >"$LOGS/pw-npm.log" 2>&1) || fail_build playwright-npm "$LOGS/pw-npm.log"
  if [ $CODE -eq 0 ]; then
    (cd "$PW_DIR" && sudo -n env "PATH=$PATH" npx playwright install-deps webkit >"$LOGS/pw-deps.log" 2>&1) || fail_build playwright-deps "$LOGS/pw-deps.log"
    [ $CODE -eq 0 ] && { (cd "$PW_DIR" && npx playwright install webkit >"$LOGS/pw-install.log" 2>&1) || fail_build playwright-webkit "$LOGS/pw-install.log"; }
    echo "playwright $(cd "$PW_DIR" && node -p 'require("playwright/package.json").version' 2>/dev/null)"
  fi
fi

if [ $CODE -eq 0 ]; then
  step "matrix"
  (cd "$APP" && QA_COMMIT="$SHA" QA_HEAD="$HEAD_CHECK" QA_HUB_BUILD="$HUB_BUILD" PLAYWRIGHT_DIR="$PW_DIR" node test/webkit-qa/matrix.mjs --out "$OUT" ${QA_ONLY:+--only "$QA_ONLY"} 2>&1 | tee "$LOGS/matrix.log")
  CODE=${PIPESTATUS[0]}
  [ -f "$OUT/report.md" ] && { step "report"; cat "$OUT/report.md"; }
else
  mkdir -p "$OUT"
fi

step "bundle"
cp "$LOGS"/*.log "$OUT/" 2>/dev/null
PW_GOT=$(cd "$PW_DIR" 2>/dev/null && node -p 'require("playwright/package.json").version' 2>/dev/null || echo none)
printf 'commit=%s\nhead=%s\nhub_build=%s\nplaywright_wanted=%s\nplaywright=%s\n' "$SHA" "$HEAD_CHECK" "$HUB_BUILD" "$PW_VERSION" "$PW_GOT" >"$OUT/build.txt"
BUNDLE=$QA_ROOT/webkit-qa-$SHORT.tar.gz
tar -czf "$BUNDLE" -C "$QA_ROOT" "$SHORT"
SUM=$(sha256sum "$BUNDLE" | cut -d' ' -f1)
echo "$SUM  $(basename "$BUNDLE")" >"$BUNDLE.sha256"
echo "bundle=$BUNDLE sha256=$SUM exit=$CODE boat=${BOAT_ID:-unknown} commit=$SHA head=$HEAD_CHECK hub_build=$HUB_BUILD playwright=$PW_GOT" >"$QA_ROOT/READY"
echo "WEBKIT_QA_BUNDLE $(cat "$QA_ROOT/READY") bytes=$(stat -c %s "$BUNDLE") pngs=$(find "$OUT" -name '*.png' | wc -l)"

case "$QA_HOLD" in '' | *[!0-9]*) echo "boat.sh: QA_HOLD '$QA_HOLD' is not a whole number of seconds; not holding" >&2 ;; *)
  if [ "$QA_HOLD" -gt 0 ]; then step "holding ${QA_HOLD}s (QA_HOLD)"; sleep "$QA_HOLD"; fi ;;
esac
echo "WEBKIT_QA_EXIT $CODE"
exit "$CODE"
