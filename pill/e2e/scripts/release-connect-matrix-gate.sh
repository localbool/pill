#!/usr/bin/env bash
# The release gate for built-in integrations: when a release's changes touch a
# built-in's manifest, the hub's or node's integration code, the integrations
# wire model, a hosted server's sign-in, the plugin installer, Pill's own
# helper programs, the record's integration rows, the way in, Settings →
# Integrations or the gate's own harness
# (lib/integration-matrix/gate-paths.mjs), it runs the connect matrix and fails
# on any breach that is not a known waiver:
#
#   Tier 1  e2e/integration-connect-matrix.mjs --gate     install → connect →
#           profile → synthetic secret → test on a real pill-hub + pill-node
#   Tier 2  e2e/integration-connect-ui-matrix.mjs --gate  every Connect sheet in
#           the real web client, Desktop/iPad/Phone × Dark/Light
#
# Both start their own ephemeral hub (throwaway data folders, release check
# off) and pair their own node. Before anything else (the build included) this
# script drops every setting that could point a run at a live hub (PILL_HUB_*,
# PILL_DEMO_HUB_*) and refuses to run while anything in the environment still
# names pill.tail; the tiers then run under a throwaway HOME. Run it on a build
# sandbox (job_start on boat.dev), never a member's machine.
#
# A job_start upload carries no .git, so resolve the changed files where .git
# is (the thread) first, then put them in the job's command (an inline
# $(git diff ...) in the job is --files "", a bad call: exit 2):
#
#   # in the thread, before the job: the changed files as one list
#   files="$(git diff --name-only origin/main...HEAD | paste -sd, -)"
#   # the job's command (job_start, sandbox: { size: "xlarge" }, folder: the
#   # repository's root), with "$files" written out
#   bash pill/e2e/scripts/release-connect-matrix-gate.sh --build \
#     --files "$files" \
#     --known-waivers pill/e2e/lib/integration-matrix/known-waivers.txt \
#     --out pill/e2e/out/gate
#
# Which changes:  --changed-paths BASE..HEAD (git diff --name-only, in --repo,
#                 default the repository holding this script; needs .git) ·
#                 --files a,b · --stdin (one path a line; `git diff
#                 --name-status` lines too) · --force (run whatever changed)
# What runs:      --tier1-only · --tier2-only · --only id,id (built-ins, both
#                 tiers) · --os linux|macos (Tier 1; default this machine's)
#                 --track redpill|stable: the release track the hubs are on
#                 (default redpill, where a release goes first; a Stable
#                 release's gate says stable, which may offer less)
# Waivers:        --known-waivers FILE (`id:kind` / `id:code` a line, `#`
#                 comments; none by default): breaches known before the
#                 release, subtracted from the verdict; gate.json lists the
#                 waived and the new ones. An id is never `*` (no glob):
#                 a line with `*` in its id is a bad call.
#                 The release baseline: lib/integration-matrix/known-waivers.txt.
#                 A crashed tier, a cell that could not run, or a breach that
#                 says a check did not run (harness_crash,
#                 profile_row_unreadable, harness, rows-unreadable) is never
#                 waived: a file naming one is a bad call.
# Where:          --out DIR (reports + gate.json; default a temp folder) ·
#                 --bin-dir DIR (Tier 1's pill-hub, pill-node and, beside
#                 it, Pill's own helpers; default pill/target/release, where
#                 Tier 2 also looks)
# Build:          --build compiles pill-hub, pill-node, Pill's own helpers
#                 the node runs from beside it (pill-quickbooks,
#                 pill-zoho-cliq) and stand_in_node (release, into
#                 pill/target) and the web app when its dist is missing,
#                 before the run
# Other:          --dry-run prints the decision and the commands, runs nothing
#
# Exits 0 on a skip or a pass, 1 on a new breach (or a tier that could not
# run), 2 on a bad call or an unsafe environment, 3 when what a tier needs is
# missing or --build failed.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
e2e="$(cd "$here/.." && pwd)"
pill="$(cd "$e2e/.." && pwd)"
repo="$(cd "$pill/.." && pwd)"
verdict_js="$e2e/lib/integration-matrix/gate-verdict.mjs"
# The node's BUILT_IN_HELPERS, run from beside it: without them their installs are refused, a P2 that gates nothing.
helpers=(pill-quickbooks pill-zoho-cliq)

die() { echo "[connect-gate] $*" >&2; exit 2; }
log() { echo "[connect-gate] $*" >&2; }

range="" files="" use_stdin=0 force=0 tier1=1 tier2=1 only="" track="" out="" bin_dir="" os="" build=0 dry=0 git_repo="$repo" waivers=""
while [ $# -gt 0 ]; do
  case "$1" in
    --changed-paths) [ $# -ge 2 ] || die "--changed-paths needs BASE..HEAD"; range="$2"; shift 2 ;;
    --changed-paths=*) range="${1#*=}"; shift ;;
    --repo) [ $# -ge 2 ] || die "--repo needs a folder"; git_repo="$2"; shift 2 ;;
    --files) [ $# -ge 2 ] || die "--files needs a list"; files="${files:+$files,}$2"; shift 2 ;;
    --files=*) files="${files:+$files,}${1#*=}"; shift ;;
    --stdin) use_stdin=1; shift ;;
    --force) force=1; shift ;;
    --tier1-only) tier2=0; shift ;;
    --tier2-only) tier1=0; shift ;;
    --only) [ $# -ge 2 ] || die "--only needs ids"; only="$2"; shift 2 ;;
    --only=*) only="${1#*=}"; shift ;;
    --track) [ $# -ge 2 ] || die "--track needs redpill or stable"; track="$2"; shift 2 ;;
    --track=*) track="${1#*=}"; shift ;;
    --known-waivers) [ $# -ge 2 ] || die "--known-waivers needs a file"; waivers="$2"; shift 2 ;;
    --known-waivers=*) waivers="${1#*=}"; shift ;;
    --out) [ $# -ge 2 ] || die "--out needs a folder"; out="$2"; shift 2 ;;
    --out=*) out="${1#*=}"; shift ;;
    --bin-dir) [ $# -ge 2 ] || die "--bin-dir needs a folder"; bin_dir="$2"; shift 2 ;;
    --os) [ $# -ge 2 ] || die "--os needs linux or macos"; os="$2"; shift 2 ;;
    --build) build=1; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown flag $1 (see --help)" ;;
  esac
done
[ "$tier1$tier2" != "00" ] || die "--tier1-only and --tier2-only leave nothing to run"
case "$os" in ""|linux|macos) ;; *) die "--os is linux or macos" ;; esac
case "$track" in ""|redpill|stable) ;; *) die "--track is redpill or stable" ;; esac
[ -n "$range" ] || [ -n "$files" ] || [ "$use_stdin" = 1 ] || [ "$force" = 1 ] \
  || die "give --changed-paths BASE..HEAD, --files a,b, --stdin or --force"
if [ -n "$waivers" ]; then
  [ -f "$waivers" ] || die "no waiver file $waivers"
  waivers="$(cd "$(dirname "$waivers")" && pwd)/$(basename "$waivers")"
  node "$verdict_js" --check-waivers "$waivers" >/dev/null || die "bad waiver file $waivers"
fi

# ---------------------------------------------------------------- decide
args=()
[ -n "$range" ] && args+=(--changed-paths "$range" --repo "$git_repo")
[ -n "$files" ] && args+=(--files "$files")
[ "$use_stdin" = 1 ] && args+=(--stdin)
[ "$force" = 1 ] && args+=(--force)
decision="$(node "$e2e/lib/integration-matrix/gate-paths.mjs" "${args[@]}")" || die "could not read the changed paths"
run="$(printf '%s' "$decision" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).run)))')"

# gate.json, always through gate-verdict.mjs (JSON escaping, waivers): verdict [--tier1 N] [--tier2 N] [--error why]
verdict() { node "$verdict_js" --out "$out" --decision "$decision" ${waivers:+--known-waivers "$waivers"} "$@"; }

if [ "$run" != true ]; then
  echo "skip: no integration/auth/setup-sheet/node-runner changes"
  if [ -n "$out" ] && [ "$dry" = 0 ]; then verdict >/dev/null; fi
  exit 0
fi
log "run: $(printf '%s' "$decision" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(j.reason+(j.matched.length?": "+j.matched.slice(0,8).map(m=>m.path).join(", ")+(j.matched.length>8?", …":""):""))})')"

# ---------------------------------------------------------------- plan
[ -n "$out" ] || out="$(mktemp -d "${TMPDIR:-/tmp}/connect-gate.XXXXXX")"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
bin_dir="${bin_dir:-$pill/target/release}"
t1=(node "$e2e/integration-connect-matrix.mjs" --gate --tier 1 --bin-dir "$bin_dir" --json "$out/tier1.json" --markdown "$out/tier1.md")
[ -n "$os" ] && t1+=(--os "$os")
[ -n "$only" ] && t1+=(--only "$only")
[ -n "$track" ] && t1+=(--track "$track")
t2=(node "$e2e/integration-connect-ui-matrix.mjs" --gate --json "$out/tier2.json" --markdown "$out/tier2.md" --shots "$out/tier2-shots" --parts "$out/tier2-parts")
[ -n "$only" ] && t2+=(--only "$only")
[ -n "$track" ] && t2+=(--track "$track")

if [ "$dry" = 1 ]; then
  echo "decision: $decision"
  echo "waivers: ${waivers:-none}"
  [ "$tier1" = 1 ] && echo "tier1: ${t1[*]}"
  [ "$tier2" = 1 ] && echo "tier2: ${t2[*]}"
  exit 0
fi
# An earlier run's reports in the same folder are never this run's verdict.
rm -rf "$out/gate.json" "$out/tier1.json" "$out/tier1.md" "$out/tier1.log" "$out/tier2.json" "$out/tier2.md" "$out/tier2.log" "$out/tier2-parts"

# ---------------------------------------------------------------- isolate (before any build)
# Nothing that could reach a live hub: the harnesses make their own.
for v in $(env | sed -n 's/^\(PILL_HUB_[A-Za-z0-9_]*\)=.*/\1/p; s/^\(PILL_DEMO_HUB_[A-Za-z0-9_]*\)=.*/\1/p'); do
  log "dropping $v from the run's environment"
  unset "$v"
done
export PILL_HUB_RELEASE_CHECK_MS=0
if env | grep -qi 'pill\.tail'; then
  bad="$(env | grep -i 'pill\.tail' | cut -d= -f1 | tr '\n' ' ')"
  verdict --error "refused: the environment names pill.tail ($bad)" >/dev/null || true
  die "refusing: the environment still names pill.tail ($bad)"
fi

# ---------------------------------------------------------------- build / preflight
if [ "$build" = 1 ]; then
  # Everything into pill/target: Tier 2 (and the demo it drives) only looks there.
  set +e
  (
    set -euo pipefail
    cd "$pill"
    unset CARGO_TARGET_DIR
    if [ -f scripts/boat-rust-tools.sh ]; then bash scripts/boat-rust-tools.sh >&2; . scripts/boat-rust-env.sh; fi
    # The hub and the helpers in one call: a second one builds what they share again, with the features it alone asks.
    cargo build --release --locked -p pill-hub --bin pill-hub -p pill-plugin "${helpers[@]/#/--bin=}" >&2
    # pill-node is a workspace of its own (crates/node/Cargo.toml).
    cargo build --release --locked --manifest-path crates/node/Cargo.toml --bin pill-node --target-dir "$pill/target" >&2
    if [ "$tier2" = 1 ]; then
      cargo build --release --locked -p pill-sync --example stand_in_node >&2
      if [ ! -f client/app/dist/index.html ]; then
        # The app compiles client/sync's sources too (fflate): its packages first, as pill-redpill-release does.
        npm --prefix client/sync ci --ignore-scripts --no-audit --no-fund >&2
        npm --prefix client/app ci --ignore-scripts --no-audit --no-fund >&2
        npm --prefix client/app run build >&2
      fi
    fi
  )
  built=$?
  set -e
  if [ "$built" != 0 ]; then
    verdict --error "build failed (exit $built)" >/dev/null || true
    log "build failed (exit $built)"
    exit 3
  fi
fi

missing=()
if [ "$tier1" = 1 ]; then
  for b in pill-hub pill-node; do [ -x "$bin_dir/$b" ] || missing+=("tier1: $bin_dir/$b"); done
  # Beside the pill-node that runs, a link followed, as the node looks for them.
  beside="$(dirname "$(readlink -f "$bin_dir/pill-node" 2>/dev/null || echo "$bin_dir/pill-node")")"
  for b in "${helpers[@]}"; do { [ -f "$beside/$b" ] && [ -x "$beside/$b" ]; } || missing+=("tier1: $beside/$b"); done
fi
if [ "$tier2" = 1 ]; then
  for b in pill-hub pill-node examples/stand_in_node; do [ -x "$pill/target/release/$b" ] || missing+=("tier2: pill/target/release/$b"); done
  [ -f "$pill/client/app/dist/index.html" ] || missing+=("tier2: pill/client/app/dist (npm --prefix pill/client/app run build)")
  if [ -z "${CHROME:-}" ]; then
    for c in google-chrome-stable google-chrome chromium chromium-browser; do
      if command -v "$c" >/dev/null 2>&1; then CHROME="$(command -v "$c")"; export CHROME; break; fi
    done
  fi
  [ -n "${CHROME:-}" ] || missing+=("tier2: a Chrome (set CHROME)")
fi
if [ ${#missing[@]} -gt 0 ]; then
  printf '[connect-gate] missing (give --build, or build first):\n' >&2
  printf '  %s\n' "${missing[@]}" >&2
  verdict --error "missing build outputs: ${missing[*]}" >/dev/null || true
  exit 3
fi

# ---------------------------------------------------------------- throwaway HOME
real_home="${HOME:-/root}"
# Toolchains stay where they are; everything a run writes under HOME is thrown away.
export CARGO_HOME="${CARGO_HOME:-$real_home/.cargo}"
export RUSTUP_HOME="${RUSTUP_HOME:-$real_home/.rustup}"
export PATH="$real_home/.local/bin:$CARGO_HOME/bin:$PATH"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/connect-gate-home.XXXXXX")"
trap 'rm -rf "$scratch" 2>/dev/null || true' EXIT
export HOME="$scratch/home" XDG_CONFIG_HOME="$scratch/home/.config" XDG_DATA_HOME="$scratch/home/.local/share" XDG_STATE_HOME="$scratch/home/.local/state" XDG_CACHE_HOME="$scratch/cache"
export npm_config_cache="$scratch/cache/npm"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"

# ---------------------------------------------------------------- run
codes=()
if [ "$tier1" = 1 ]; then
  log "tier 1: ${t1[*]}"
  set +e; "${t1[@]}" >"$out/tier1.log" 2>&1; c=$?; set -e
  codes+=(--tier1 "$c")
  log "tier 1 exit $c (log $out/tier1.log)"; tail -n 5 "$out/tier1.log" >&2 || true
fi
if [ "$tier2" = 1 ]; then
  log "tier 2: ${t2[*]}"
  set +e; "${t2[@]}" >"$out/tier2.log" 2>&1; c=$?; set -e
  codes+=(--tier2 "$c")
  log "tier 2 exit $c (log $out/tier2.log)"; tail -n 3 "$out/tier2.log" >&2 || true
fi

set +e; verdict "${codes[@]}"; v=$?; set -e
[ "$v" = 0 ] && exit 0
[ "$v" = 1 ] && exit 1
log "could not write the verdict (exit $v)"
exit 1
