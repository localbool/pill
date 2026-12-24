#!/usr/bin/env bash
# Runs real-DOM tear component tests (`*.tear.tsx`, @anomaly/tear-browser) with a Chromium found on the machine,
# downloading nothing unless told to. Every argument goes to pill/scripts/tear-run.sh as given.
#
#   bash pill/scripts/tear-browser.sh test test/*.tear.tsx --runs 40 --allow-empty
#   TEAR_BROWSER_INSTALL=1 bash pill/scripts/tear-browser.sh test test/composer-ime-selection.tear.tsx
#   bash pill/scripts/tear-browser.sh --which      # print the browser it would use, run nothing
#
# @anomaly/tear-browser launches Playwright's `chromium-headless-shell` of the revision its own playwright-core pins
# (browsers.json), from $PLAYWRIGHT_BROWSERS_PATH or ~/.cache/ms-playwright: it takes no executable path. Found in
# order:
#   1. That headless shell, already installed where Playwright looks.
#   2. $TEAR_BROWSER_CHROME, then $CHROME, then `chrome-headless-shell` on PATH, then a Chrome for Testing headless
#      shell in ~/.local/share/pill-chrome (pill/client/sync/bench/chrome.sh), then in its older home
#      ~/.cache/pill-chrome: linked under a scratch PLAYWRIGHT_BROWSERS_PATH at the place Playwright looks, so nothing
#      is downloaded. A full Chrome or Chromium (`chromium`, `google-chrome`) is only taken when named in
#      $TEAR_BROWSER_CHROME or $CHROME: tear's Ring-2 determinism drives `HeadlessExperimental.beginFrame`, which only the headless shell answers on Linux.
#   3. Nothing found: with TEAR_BROWSER_INSTALL=1, the pinned headless shell is installed with the cli.js of the
#      playwright-core resolved from @anomaly/tear-browser (the one download, never during `npm ci --ignore-scripts`);
#      otherwise the run is skipped with a note and exit 0, so a browser-free CI job stays green, unless
#      TEAR_BROWSER_REQUIRED=1 (then exit 3, tear's code for an infrastructure error).
#
# Run from the package whose node_modules has @anomaly/tear-browser (pill/client/app), as `npm run test:tear:browser`
# does. Notes go to stderr, so `--json` on stdout stays tear's alone. Stand-ins, for this script's own tests:
# TEAR_RUN_BIN (instead of `bash pill/scripts/tear-run.sh`), TEAR_BROWSER_PW_DIR (the playwright-core folder),
# TEAR_BROWSER_PLATFORM (`linux64`, `mac-arm64`, `mac-x64`: the headless shell's folder suffix).
#
# Never runs itself: a TEAR_RUN_BIN that leads back here (left set by a caller that took this script as its own
# TEAR_RUN_BIN) stops at once with exit 3 instead of nesting without end. tear-cover-calibrate.mjs clears it.
set -euo pipefail

note() { printf 'tear-browser: %s\n' "$*" >&2; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
which_only=0
if [ "${1:-}" = "--which" ]; then
  which_only=1
  shift
fi
if [ "$which_only" = 0 ] && [ -n "${TEAR_BROWSER_ACTIVE:-}" ]; then
  note "runs inside tear-browser.sh already (pid $TEAR_BROWSER_ACTIVE): TEAR_RUN_BIN (${TEAR_RUN_BIN:-unset}) leads back here; point it at tear-run.sh or a tear stand-in, or unset it"
  exit 3
fi

# The playwright-core @anomaly/tear-browser itself resolves (a project may hoist another revision).
pw_dir="${TEAR_BROWSER_PW_DIR:-}"
if [ -z "$pw_dir" ]; then
  pw_dir="$(node -e '
    const { createRequire } = require("node:module");
    const { dirname } = require("node:path");
    try {
      const fromTear = createRequire(require.resolve("@anomaly/tear-browser/package.json", { paths: [process.cwd()] }));
      process.stdout.write(dirname(fromTear.resolve("playwright-core/package.json")));
    } catch {}
  ' 2>/dev/null || true)"
fi
if [ -z "$pw_dir" ] || [ ! -f "$pw_dir/browsers.json" ]; then
  if [ "$which_only" = 1 ]; then
    echo "none"
    exit 0
  fi
  if [ "${TEAR_BROWSER_REQUIRED:-0}" = 1 ]; then
    note "@anomaly/tear-browser (and its playwright-core) is not installed here: run npm ci in pill/client/app"
    exit 3
  fi
  note "SKIP: @anomaly/tear-browser is not installed here (npm ci in pill/client/app): no browser tests run"
  exit 0
fi

rev="$(node -e '
  const b = require(process.argv[1]).browsers.find((x) => x.name === "chromium-headless-shell");
  process.stdout.write(b ? String(b.revision) : "");
' "$pw_dir/browsers.json")"
[ -n "$rev" ] || { note "no chromium-headless-shell revision in $pw_dir/browsers.json"; exit 3; }

platform="${TEAR_BROWSER_PLATFORM:-}"
if [ -z "$platform" ]; then
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) platform=linux64 ;;
    Linux/aarch64 | Linux/arm64) platform=linux-arm64 ;;
    Darwin/arm64) platform=mac-arm64 ;;
    Darwin/*) platform=mac-x64 ;;
    *) note "no chrome-headless-shell for $(uname -s)/$(uname -m)"; exit 3 ;;
  esac
fi
rel="chromium_headless_shell-$rev/chrome-headless-shell-$platform/chrome-headless-shell"
browsers="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"

pick=""
how=""
if [ -x "$browsers/$rel" ]; then
  pick="$browsers/$rel"
  how="playwright"
else
  candidates=()
  [ -z "${TEAR_BROWSER_CHROME:-}" ] || candidates+=("$TEAR_BROWSER_CHROME")
  [ -z "${CHROME:-}" ] || candidates+=("$CHROME")
  if command -v chrome-headless-shell >/dev/null 2>&1; then candidates+=("$(command -v chrome-headless-shell)"); fi
  # bench/chrome.sh's cache: ~/.local/share/pill-chrome first, then its older home ~/.cache/pill-chrome.
  for c in "$HOME"/.local/share/pill-chrome/*/chrome-headless-shell-"$platform"/chrome-headless-shell \
    "$HOME"/.cache/pill-chrome/*/chrome-headless-shell-"$platform"/chrome-headless-shell; do
    [ -x "$c" ] && candidates+=("$c")
  done
  for c in ${candidates[@]+"${candidates[@]}"}; do
    if [ -x "$c" ]; then
      pick="$c"
      how="linked"
      break
    fi
  done
fi

if [ -z "$pick" ] && [ "${TEAR_BROWSER_INSTALL:-0}" = 1 ]; then
  note "installing chromium-headless-shell r$rev with $pw_dir/cli.js (TEAR_BROWSER_INSTALL=1)"
  if [ "$which_only" = 0 ]; then
    node "$pw_dir/cli.js" install chromium-headless-shell >&2
    [ -x "$browsers/$rel" ] && pick="$browsers/$rel" && how="installed"
  fi
fi

if [ -z "$pick" ]; then
  if [ "$which_only" = 1 ]; then
    echo "none"
    exit 0
  fi
  if [ "${TEAR_BROWSER_REQUIRED:-0}" = 1 ]; then
    note "no chromium-headless-shell r$rev at $browsers/$rel, and none named (TEAR_BROWSER_CHROME, CHROME) or on PATH"
    note "install it: TEAR_BROWSER_INSTALL=1, or node \"$pw_dir/cli.js\" install chromium-headless-shell"
    exit 3
  fi
  note "SKIP: no headless Chromium here (r$rev at $browsers/$rel, TEAR_BROWSER_CHROME, CHROME, PATH): no browser tests run"
  exit 0
fi

if [ "$how" = linked ]; then
  # Linked by its absolute path: a relative one (CHROME=./shell) would dangle from the scratch folder.
  case "$pick" in /*) ;; *) pick="$(cd "$(dirname "$pick")" && pwd -P)/$(basename "$pick")" ;; esac
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/tear-browser.XXXXXX")"
  trap 'rm -rf "$scratch"' EXIT
  mkdir -p "$scratch/$(dirname "$rel")"
  ln -s "$pick" "$scratch/$rel"
  export PLAYWRIGHT_BROWSERS_PATH="$scratch"
fi

if [ "$which_only" = 1 ]; then
  printf '%s %s\n' "$how" "$pick"
  exit 0
fi
note "chromium: $pick ($how, playwright-core r$rev)"

if [ -n "${TEAR_RUN_BIN:-}" ]; then run_cmd=("$TEAR_RUN_BIN"); else run_cmd=(bash "$here/tear-run.sh"); fi
# Not exec: the scratch folder is removed when tear is done.
export TEAR_BROWSER_ACTIVE="$$"
set +e
"${run_cmd[@]}" "$@"
code=$?
set -e
exit "$code"
