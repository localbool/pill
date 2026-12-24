#!/usr/bin/env bash
# Tests of pill/scripts/pill-deploy's --version, offline (dry runs and the
# script's own functions; no sandbox, host or build): its checks, what a dry
# run says of it for hub, web and node, the environment it puts before the
# sandbox's build (PILL_BUILD_VERSION, and PILL_APP_VERSION as the hub will
# say it: <version>+<sha12>, or <version> with no commit), /healthz's commit
# check still passing for a stamped hub, and a dry run without --version
# byte for byte what it was before (pill-deploy at the branch's base on
# main), but for its targets: and build: lines, which a new target changes.
# Runs under macOS's /bin/bash 3.2 too.
#
#   bash pill/scripts/tests/pill-deploy-version.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$here/../.." && pwd)"
deploy="$here/pill-deploy"
# Fails closed before the trap is set: a failed mktemp would leave tmp empty,
# and every "$tmp/..." path below would be one under /.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-deploy-version-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
check() { # <name> <command...>: passes when the command succeeds
  local name="$1"; shift
  if "$@" >"$tmp/out" 2>"$tmp/err"; then ok "$name"; else bad "$name: $(cat "$tmp/err" "$tmp/out" | tail -n 5)"; fi
}
exits() { # <name> <code> <command...>: passes when the command exits with code
  local name="$1" want="$2"; shift 2
  "$@" >"$tmp/out" 2>"$tmp/err"
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want ($(tail -n 5 "$tmp/err"))"; fi
}
says() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(tail -n 8 "$2")"; fi
}
says_not() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then bad "$1: '$3' is in $(basename "$2")"; else ok "$1"; fi
}

mkdir -p "$tmp/home"
# A copy with no git history (a build VM's, put there by home-rust new):
# a one-commit stand-in checkout, so --ref HEAD names a commit. The
# comparison with the committed pill-deploy below needs the real history
# and is skipped.
if ! git -C "$repo" rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
  repo="$tmp/repo"
  git init -q "$repo"
  mkdir -p "$repo/pill"
  git -C "$repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m stand-in
  echo "note: $(cd "$here/../.." && pwd) is no git checkout; a stand-in one is used"
fi
# Dry runs only: no Home Sandbox, no keychain (an ad hoc identity said outright).
pd() { HOME="$tmp/home" PILL_DEPLOY_REPO="$repo" PILL_MACOS_SIGN_IDENTITY=- PILL_HOME_RUST=/nonexistent/home-rust bash "$deploy" "$@"; }
sha12="$(git -C "$repo" rev-parse HEAD | cut -c1-12)"

check "bash -n pill-deploy" bash -n "$deploy"

# ------------------------------------------------------ --version's checks
for v in "" abc 1.2 1.2.3.4 0.1.1+abc 0.1.1-redpill.1+abc 0.1.1- "0.1.1-a..b" "0.1.1-a_b" "0.1.1 " -1.2.3; do
  exits "hub --version '$v' is refused" 2 pd hub --host u@h --ref HEAD --version "$v" --dry-run
done
exits "hub --version with no value" 2 pd hub --host u@h --ref HEAD --dry-run --version
exits "node --version '0.1.1+x' is refused" 2 pd node --ref HEAD --stage-only --version 0.1.1+x --dry-run
exits "node --version with --artifact" 2 pd node --artifact "$deploy" --stage-only --version 0.1.1-redpill.1 --dry-run
says "  ... says it builds nothing" "$tmp/err" "not with --artifact"
exits "node --version with --use-staged" 2 pd node --swap --use-staged --version 0.1.1-redpill.1 --dry-run

# ------------------------------------------------------------- dry runs
exits "hub --version, a dry run" 0 pd hub --host u@h --ref HEAD --version v0.1.1-redpill.1 --dry-run
says "  ... the build stamped (v dropped)" "$tmp/out" "PILL_BUILD_VERSION=0.1.1-redpill.1 for cargo"
says "  ... the hub says <version>+<sha12>" "$tmp/out" "the hub says 0.1.1-redpill.1+$sha12"
says "  ... the web app built as the same" "$tmp/out" "PILL_APP_VERSION=0.1.1-redpill.1+$sha12 for the web build"
says_not "  ... no mismatch note with hub and web" "$tmp/out" "matches a hub built"
exits "hub --targets web --version" 0 pd hub --host u@h --ref HEAD --targets web --version 0.1.1-redpill.1 --dry-run
says "  ... notes the web app goes with a hub alike" "$tmp/out" "matches a hub built from the same commit and --version alone"
exits "web --version" 0 pd web --host u@h --ref HEAD --version 0.1.1-redpill.1 --dry-run
says "  ... stamped" "$tmp/out" "PILL_APP_VERSION=0.1.1-redpill.1+$sha12"
exits "hub --dir --version" 0 pd hub --host u@h --dir "$repo" --allow-dirty --version 0.1.1-redpill.1 --dry-run
says "  ... no commit on the VM" "$tmp/out" "the hub says 0.1.1-redpill.1 (no commit on the VM with --dir)"
exits "hub --version 1.2.3 (a plain one)" 0 pd hub --host u@h --ref HEAD --version 1.2.3 --dry-run
says "  ... +<sha12> too" "$tmp/out" "the hub says 1.2.3+$sha12"
exits "node --version, a dry run" 0 pd node --ref HEAD --stage-only --version 0.1.1-redpill.1 --dry-run
says "  ... the build stamped and checked" "$tmp/out" "pill-node --version must say pill-node 0.1.1-redpill.1"
exits "hub, no --version" 0 pd hub --host u@h --ref HEAD --dry-run
says_not "  ... says nothing of a version" "$tmp/out" "version:"

# ------------------------ without --version: as the base's pill-deploy
# The base is where this branch left main (git merge-base HEAD origin/main),
# else the commit before HEAD: never HEAD itself, which would compare the
# script with itself. The lines that say where it builds (source:,
# sandbox:, fetch:) are left out of the comparison: they name the builder,
# which moved from the boat CLI to the Home Sandbox (home-rust).
base="$(git -C "$repo" merge-base HEAD origin/main 2>/dev/null || true)"
[ -n "$base" ] || base="$(git -C "$repo" rev-parse --verify --quiet 'HEAD~1' 2>/dev/null || true)"
if [ -n "$base" ] && git -C "$repo" cat-file -e "$base:pill/scripts/pill-deploy" 2>/dev/null; then
  echo "note: comparing with pill-deploy at ${base:0:12}"
  git -C "$repo" show "$base:pill/scripts/pill-deploy" >"$tmp/pill-deploy.before"
  # The targets: and build: lines name the targets and warm's packages,
  # which a branch may add to; every other line is compared as it is.
  same() { # <name> <args...>: the same dry run, before and after
    local name="$1"; shift
    HOME="$tmp/home" PILL_DEPLOY_REPO="$repo" PILL_MACOS_SIGN_IDENTITY=- BOAT=/nonexistent/boat PILL_HOME_RUST=/nonexistent/home-rust bash "$tmp/pill-deploy.before" "$@" 2>&1 \
      | grep -Ev '^  (source|sandbox|fetch|targets|build): ' >"$tmp/before" || true
    pd "$@" 2>&1 | grep -Ev '^  (source|sandbox|fetch|targets|build): ' >"$tmp/after" || true
    if cmp -s "$tmp/before" "$tmp/after"; then ok "$name"; else bad "$name: $(diff "$tmp/before" "$tmp/after" | head -n 10)"; fi
  }
  same "hub dry run unchanged without --version" hub --host u@h --ref HEAD --dry-run
  same "hub --targets hub,web unchanged" hub --host u@h --ref HEAD --targets hub,web --reload restart --dry-run
  same "web dry run unchanged" web --host u@h --ref HEAD --dry-run
  same "node dry run unchanged" node --ref HEAD --stage-only --dry-run
  same "node swap dry run unchanged" node --ref HEAD --dry-run
else
  echo "note: no base commit with pill/scripts/pill-deploy; the comparison with it is skipped"
fi

# ------------------------------------ the VM's environment (build_env)
# The VM has no .git: with --ref the commit is said to the build from here
# (PILL_GIT_SHA, PILL_BUILD_COMMIT, PILL_BUILD_DIRTY=false); with --dir none.
fn="$tmp/build_env.sh"
sed -n '/^build_env() {/,/^}/p' "$deploy" >"$fn"
check "build_env is in pill-deploy" test -s "$fn"
full=0123456789abcdef0123456789abcdef01234567
env_of() { # dir sha build_version: what the VM would have
  bash -c ". '$fn'; dir='$1'; sha='$2'; build_version='$3'; eval \"\$(build_env)\" 2>/dev/null; echo \"\${PILL_GIT_SHA-unset} \${PILL_BUILD_COMMIT-unset} \${PILL_BUILD_DIRTY-unset} \${PILL_BUILD_VERSION:-unset} \${PILL_APP_VERSION:-unset}\""
}
check "--ref with --version: the commit and <version>+<sha12>" test "$(env_of "" "$full" 0.1.1-redpill.1)" = "0123456789ab $full false 0.1.1-redpill.1 0.1.1-redpill.1+0123456789ab"
check "--ref without --version: the commit alone" test "$(env_of "" "$full" "")" = "0123456789ab $full false unset unset"
check "--dir with --version: <version>, no commit" test "$(env_of "$tmp" "" 0.1.1-redpill.1)" = "unset unset unset 0.1.1-redpill.1 0.1.1-redpill.1"
check "--dir without --version: no text at all" test -z "$(bash -c ". '$fn'; dir='$tmp'; sha=''; build_version=''; build_env")"

# ----------------------- /healthz: a stamped hub's version names the commit
fn="$tmp/healthy.sh"
sed -n '/^healthy() {/,/^}/p' "$deploy" >"$fn"
check "healthy is in pill-deploy" test -s "$fn"
mkdir -p "$tmp/bin"
cat >"$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '{"ok":true,"phase":"healthy","version":"%s"}' "$FAKE_VERSION"
EOF
chmod +x "$tmp/bin/curl"
healthy_with() { # version sha12
  FAKE_VERSION="$1" PATH="$tmp/bin:$PATH" bash -c ". '$fn'; healthy http://127.0.0.1:7420/healthz '$2'"
}
check "healthy: a stamped hub, <version>+<sha12>" healthy_with "0.1.1-redpill.1+abcdef012345" abcdef012345
check "healthy: an unstamped hub, <version>-<sha12>" healthy_with "0.1.0-abcdef012345" abcdef012345
exits "unhealthy: another commit" 1 healthy_with "0.1.1-redpill.1+000000000000" abcdef012345
exits "unhealthy: no commit" 1 healthy_with "0.1.1-redpill.1" abcdef012345

# --------------- smoke: pill-hub --version, today's hub and one from before
fn="$tmp/smoke.sh"
sed -n '/^smoke() {/,/^}/p' "$deploy" >"$fn"
check "smoke is in pill-deploy" test -s "$fn"
mkdir -p "$tmp/smokebin"
# macOS has no timeout(1): one that runs the command, as GNU's would here.
if ! command -v timeout >/dev/null 2>&1; then
  printf '#!/usr/bin/env bash\nshift\nexec "$@"\n' >"$tmp/smokebin/timeout"
  chmod +x "$tmp/smokebin/timeout"
fi
smoke_with() { # <name> <exit> <output>: smoke over a folder holding a fake <name> alone
  local d="$tmp/stage-$((passed + failed))"
  mkdir -p "$d"
  # Answers --version only: any other argument is exit 9. Its words go to
  # stdout on exit 0 and to stderr otherwise, as a hub's do.
  printf '#!/usr/bin/env bash\n[ "${1:-}" = --version ] || exit 9\nif [ %s = 0 ]; then printf "%%s\\n" %q; else printf "%%s\\n" %q >&2; fi\nexit %s\n' "$2" "$3" "$3" "$2" >"$d/$1"
  chmod +x "$d/$1"
  # Under the host script's own set -euo pipefail.
  PATH="$tmp/smokebin:$PATH" bash -c "set -euo pipefail; say() { echo \"pill-deploy@test: \$*\" >&2; }; fail() { say \"\$*\"; exit 1; }; . '$fn'; smoke '$d'"
}
exits "smoke: pill-hub --version, exit 0, pill-hub <version>" 0 smoke_with pill-hub 0 "pill-hub 0.1.1-redpill.1+abcdef012345"
says "  ... every program runs" "$tmp/err" "every program runs here"
# A hub from before f8155570a: --version is an unknown switch, so its
# usage on stderr and exit 2 (USAGE's first lines, as that hub has them).
exits "smoke: a hub from before --version, exit 2, its usage" 0 smoke_with pill-hub 2 "$(printf 'pill-hub init --workspace <name> --owner <name>\npill-hub run\npill-hub pair <name>')"
says "  ... every program runs" "$tmp/err" "every program runs here"
exits "smoke: exit 2 with a pill-hub: error fails" 1 smoke_with pill-hub 2 'pill-hub: `--=x` names no option'
says "  ... says what it said" "$tmp/err" "pill-hub --version said something else (exit 2): pill-hub: "
exits "smoke: pill-hub exit 1 fails" 1 smoke_with pill-hub 1 "pill-hub: boom"
says "  ... says the exits it takes" "$tmp/err" "pill-hub does not run here (exit 1, not 0 or 2)"
says "  ... and nothing changed" "$tmp/err" "nothing changed"
exits "smoke: pill-hub exit 127 (cannot start) fails" 1 smoke_with pill-hub 127 "error while loading shared libraries: libssl.so.3"
says "  ... exit 127" "$tmp/err" "exit 127, not 0 or 2"
exits "smoke: pill-hub exit 0 but no version line fails" 1 smoke_with pill-hub 0 "usage: something"
says "  ... says what it said" "$tmp/err" "pill-hub --version said something else (exit 0): usage: something"
exits "smoke: pill-hub exit 0, pill-hub: (a refusal's words) fails" 1 smoke_with pill-hub 0 "pill-hub: odd"
exits "smoke: pill-hub exit 0, no version after pill-hub fails" 1 smoke_with pill-hub 0 "pill-hub unknown"
exits "smoke: pill-hub exit 0, its usage (not a version) fails" 1 smoke_with pill-hub 0 "pill-hub init --workspace <name> --owner <name>"
exits "smoke: exit 2 not from pill-hub fails" 1 smoke_with pill-hub 2 "bash: bad interpreter"
says "  ... says what it said" "$tmp/err" "pill-hub --version said something else (exit 2)"
exits "smoke: pill --version still wants 0" 0 smoke_with pill 0 "pill 0.1.1"
exits "smoke: pill exit 2 fails (0 alone)" 1 smoke_with pill 2 "pill: usage"
says "  ... exit 2, not 0" "$tmp/err" "pill does not run here (exit 2, not 0)"

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
