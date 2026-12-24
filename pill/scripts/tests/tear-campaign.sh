#!/usr/bin/env bash
# Tests of pill/tear-hosts/campaign.sh, offline: a stand-in manifest (TEAR_HOSTS_MANIFEST_CMD) and a stand-in tear
# (TEAR_RUN_TEAR, with a stand-in Bun on PATH) that passes, fails on an assertion, or breaks as told, so nothing here
# needs cargo, tear or Bun. Checks: a failed hunt says why on its summary line (`failed=` tear's own "failed:"
# reason, `none` when tear gave none), a green one says nothing of it; tear's call timeout is raised to 30000 unless
# the caller set one; --help prints the whole header.
#
#   bash pill/scripts/tests/tear-campaign.sh
set -uo pipefail
unset TEAR_CALL_TIMEOUT_MS
here="$(cd "$(dirname "$0")/../.." && pwd)"
campaign="$here/tear-hosts/campaign.sh"
# Fails closed before the trap is set: a failed mktemp would leave tmp empty,
# and every "$tmp/..." path below would be one under /.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-tear-campaign-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi; }
says() { if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in: $(tail -n 6 "$2" | tr '\n' ' ')"; fi; }
lacks() { if grep -qF -- "$3" "$2"; then bad "$1: '$3' in output"; else ok "$1"; fi; }

mkdir -p "$tmp/bin"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/bun"
chmod +x "$tmp/bin/bun"
cat >"$tmp/tear" <<'EOF'
#!/usr/bin/env bash
case " $* " in *" --version "*) echo "tear 0.4.0"; exit 0 ;; esac
echo "call-timeout=${TEAR_CALL_TIMEOUT_MS:-unset}" >>"$FAKE_ENV"
case " $* " in
  *" --test bad "*) printf 'FAIL test bad\n  failed: assert:wait-wake-once (assert)\n  replay: tear test x --replay tpbt1_ABC\n'; exit 1 ;;
  *" --test broken "*) echo "the host died"; exit 3 ;;
esac
echo PASS
exit 0
EOF
chmod +x "$tmp/tear"

run() { # <out> <args...>: prints the exit code
  local out="$1"
  shift
  : >"$tmp/env"
  (cd "$here/.." && PATH="$tmp/bin:$PATH" FAKE_ENV="$tmp/env" TEAR_RUN_TEAR="$tmp/tear" TEAR_RUN_PROBE=0 \
    TEAR_HOSTS_MANIFEST_CMD="printf 'good\tx\nbad\ty\nbroken\tz\n'" bash "$campaign" "$@" >"$out" 2>&1)
  echo $?
}

is "hunt with failures: exit 1" "$(run "$tmp/out" hunt 5)" 1
says "hunt: a counterexample says its assertion" "$tmp/out" "bad: hunt runs=5 exit=1 token=tpbt1_ABC failed=assert:wait-wake-once (assert)"
says "hunt: a broken run with no reason says none" "$tmp/out" "broken: hunt runs=5 exit=3 token=none failed=none"
says "hunt: a green one as before" "$tmp/out" "good: hunt runs=5 exit=0 token=none"
lacks "hunt: a green one says no failure" "$tmp/out" "good: hunt runs=5 exit=0 token=none failed="
is "hunt: tear's call timeout raised for every run" "$(sort -u "$tmp/env")" "call-timeout=30000"
is "hunt --only good: exit 0" "$(run "$tmp/out" --only good hunt 5)" 0
is "hunt with the caller's timeout: exit 0" "$(TEAR_CALL_TIMEOUT_MS=45000 run "$tmp/out" --only good hunt 5)" 0
is "hunt: the caller's timeout wins" "$(sort -u "$tmp/env")" "call-timeout=45000"
is "--help: exit 0" "$(run "$tmp/out" --help)" 0
says "--help: the modes" "$tmp/out" "campaign.sh hunt [RUNS] [SEED]"
says "--help: the call timeout" "$tmp/out" "TEAR_CALL_TIMEOUT_MS=30000"
says "--help: to the header's end" "$tmp/out" '`--list-manifest` (a stand-in for tests of this script).'
lacks "--help: no code" "$tmp/out" "set -euo pipefail"

echo "tear-campaign tests: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
