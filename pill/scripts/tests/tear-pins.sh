#!/usr/bin/env bash
# Tests of pill/scripts/tear-pins.mjs, offline: a stand-in tear-run.sh that logs its arguments and working directory
# and exits as told (FAKE_TEAR_EXIT, or FAKE_TEAR_FAIL_TOKEN for one pin), so nothing here needs tear, Bun or a
# package's node_modules. Checks: each pin replayed `test <file> --fixed [--test <t>] --replay <token> --twice` in
# the pins file's folder, --twice dropped by --no-twice; --dry-run printing the commands and running nothing; a
# failing pin making the run fail (exit 1) after every pin ran, with PASS/FAIL lines; the file checked before
# anything runs (exit 2, nothing run): not JSON, wrong version, no pins array, no pins (unless --allow-empty), an
# absolute path, a `..` path, a symlink resolving outside the folder, a missing file, a bad or missing token, an
# empty `test`, an empty or repeated id; an unknown option exit 2; --help exit 0.
#
#   bash pill/scripts/tests/tear-pins.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/tear-pins.mjs"
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-tear-pins-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
is() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}
says() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in output: $(tail -n 5 "$2" | tr '\n' ' ')"; fi
}

# The stand-in tear-run.sh: one line per call in $FAKE_LOG (cwd, then every argument), exit as told.
fake="$tmp/fake-tear-run.sh"
cat >"$fake" <<'EOF'
#!/usr/bin/env bash
printf '%s|%s\n' "$PWD" "$*" >>"$FAKE_LOG"
case " $* " in *" ${FAKE_TEAR_FAIL_TOKEN:-none} "*) echo "  replay: ${FAKE_TEAR_FAIL_TOKEN}"; exit 1 ;; esac
exit "${FAKE_TEAR_EXIT:-0}"
EOF
chmod +x "$fake"

# A package folder with two model files.
pkg="$tmp/pkg"
mkdir -p "$pkg/test"
: >"$pkg/test/a.tear.ts"
: >"$pkg/test/b.tear.ts"
T1=tpbt1_AAAA-bb_1
T2=tpbt2_CCCC_dd-2
cat >"$pkg/tear.pins.json" <<EOF
{
  "version": 1,
  "runner": "vitest",
  "pins": [
    { "id": "one", "kind": "bug", "file": "test/a.tear.ts", "token": "$T1", "test": "alpha", "title": "first" },
    { "id": "two", "kind": "bug", "file": "./test/b.tear.ts", "token": "$T2" }
  ]
}
EOF

run() { # <log> <args...>: runs the script from $pkg with the fake; output (both streams) in <log>; prints the exit code
  local log="$1"
  shift
  : >"$tmp/calls"
  (cd "$pkg" && FAKE_LOG="$tmp/calls" node "$script" --tear-run "$fake" "$@" >"$log" 2>&1)
  echo $?
}
calls() { wc -l <"$tmp/calls" | tr -d ' '; }

# --- valid pins, both with and without `test` --------------------------------
is "valid: exit 0" "$(run "$tmp/out" )" 0
is "valid: one call per pin" "$(calls)" 2
is "valid: pin with test" "$(sed -n 1p "$tmp/calls")" "$pkg|test test/a.tear.ts --fixed --test alpha --replay $T1 --twice"
is "valid: pin without test" "$(sed -n 2p "$tmp/calls")" "$pkg|test ./test/b.tear.ts --fixed --replay $T2 --twice"
says "valid: PASS line for one" "$tmp/out" "PASS  one  test/a.tear.ts#alpha  $T1"
says "valid: PASS line for two" "$tmp/out" "PASS  two  ./test/b.tear.ts  $T2"
says "valid: counts" "$tmp/out" "tear-pins: 2 passed, 0 failed"

# --pins from elsewhere: the replay runs in the pins file's folder, not the caller's.
: >"$tmp/calls"
code="$(cd "$tmp" && FAKE_LOG="$tmp/calls" node "$script" --tear-run "$fake" --pins pkg/tear.pins.json >"$tmp/out" 2>&1; echo $?)"
is "--pins elsewhere: exit 0" "$code" 0
is "--pins elsewhere: cwd is the pins folder" "$(cut -d'|' -f1 "$tmp/calls" | sort -u)" "$pkg"

# --- --no-twice ----------------------------------------------------------------
is "--no-twice: exit 0" "$(run "$tmp/out" --no-twice)" 0
is "--no-twice: no --twice" "$(grep -c -- '--twice' "$tmp/calls")" 0
says "--no-twice: says once" "$tmp/out" "summary (once)"

# --- --dry-run -------------------------------------------------------------------
is "--dry-run: exit 0" "$(run "$tmp/out" --dry-run)" 0
is "--dry-run: nothing run" "$(calls)" 0
says "--dry-run: prints the command" "$tmp/out" "test test/a.tear.ts --fixed --test alpha --replay $T1 --twice"
says "--dry-run: says so" "$tmp/out" "2 pin(s) checked; dry run"

# --- a failing pin: non-zero, every pin still run ------------------------------------
: >"$tmp/calls"
code="$(cd "$pkg" && FAKE_LOG="$tmp/calls" FAKE_TEAR_FAIL_TOKEN="$T1" node "$script" --tear-run "$fake" >"$tmp/out" 2>&1; echo $?)"
is "failing pin: exit 1" "$code" 1
is "failing pin: the other still runs" "$(calls)" 2
says "failing pin: FAIL line" "$tmp/out" "FAIL  one  test/a.tear.ts#alpha  $T1"
says "failing pin: exit code shown" "$tmp/out" "(exit 1)"
says "failing pin: PASS for the other" "$tmp/out" "PASS  two"
says "failing pin: counts" "$tmp/out" "tear-pins: 1 passed, 1 failed"
: >"$tmp/calls"
code="$(cd "$pkg" && FAKE_LOG="$tmp/calls" FAKE_TEAR_EXIT=3 node "$script" --tear-run "$fake" >"$tmp/out" 2>&1; echo $?)"
is "tear-run infrastructure error: exit 1" "$code" 1
says "tear-run infrastructure error: shown" "$tmp/out" "(exit 3)"

# --- the file checked before anything runs ---------------------------------------------
bad_pins() { # <name> <json> <expected text> [args...]: exit 2, nothing run, the fault said
  local name="$1" json="$2" text="$3"
  shift 3
  printf '%s\n' "$json" >"$pkg/bad.pins.json"
  is "$name: exit 2" "$(run "$tmp/out" --pins bad.pins.json "$@")" 2
  is "$name: nothing run" "$(calls)" 0
  says "$name: says why" "$tmp/out" "$text"
}
bad_pins "bad JSON" '{ "version": 1, "pins": [' "is not JSON"
bad_pins "not an object" '[1]' "not an object"
bad_pins "wrong version" '{ "version": 2, "pins": [] }' "version 2, not 1"
bad_pins "no version" '{ "pins": [] }' "version undefined, not 1"
bad_pins "pins not an array" '{ "version": 1, "pins": {} }' '"pins" is not an array'
bad_pins "empty pins" '{ "version": 1, "pins": [] }' "no pins (pass --allow-empty"
bad_pins "absolute file" '{ "version": 1, "pins": [ { "id": "x", "file": "/etc/passwd", "token": "tpbt1_a" } ] }' "is absolute"
bad_pins "traversal" '{ "version": 1, "pins": [ { "id": "x", "file": "../pkg/test/a.tear.ts", "token": "tpbt1_a" } ] }' "climbs out with .."
bad_pins "inner traversal" '{ "version": 1, "pins": [ { "id": "x", "file": "test/../../x.ts", "token": "tpbt1_a" } ] }' "climbs out with .."
# A symlink inside the folder pointing out of it (a file, or a folder on the way) is refused; one pointing to a file
# inside it is fine.
mkdir -p "$tmp/outside"
: >"$tmp/outside/evil.tear.ts"
ln -s "$tmp/outside/evil.tear.ts" "$pkg/test/link-out.tear.ts"
ln -s "$tmp/outside" "$pkg/test/dir-out"
ln -s a.tear.ts "$pkg/test/link-in.tear.ts"
bad_pins "symlink out" '{ "version": 1, "pins": [ { "id": "x", "file": "test/link-out.tear.ts", "token": "tpbt1_a" } ] }' "resolves (through a symlink) outside"
bad_pins "symlinked folder out" '{ "version": 1, "pins": [ { "id": "x", "file": "test/dir-out/evil.tear.ts", "token": "tpbt1_a" } ] }' "resolves (through a symlink) outside"
printf '%s\n' '{ "version": 1, "pins": [ { "id": "x", "file": "test/link-in.tear.ts", "token": "tpbt1_a" } ] }' >"$pkg/in.pins.json"
is "symlink inside: exit 0" "$(run "$tmp/out" --pins in.pins.json)" 0
is "symlink inside: run" "$(calls)" 1
bad_pins "missing file" '{ "version": 1, "pins": [ { "id": "x", "file": "test/gone.tear.ts", "token": "tpbt1_a" } ] }' "does not exist"
bad_pins "bad token prefix" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts", "token": "tpbt3_a" } ] }' '"token" must match'
bad_pins "bad token chars" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts", "token": "tpbt1_a b;rm" } ] }' '"token" must match'
bad_pins "missing token" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts" } ] }' '"token" must match'
bad_pins "empty test" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts", "token": "tpbt1_a", "test": "" } ] }' '"test", when given'
bad_pins "empty id" '{ "version": 1, "pins": [ { "id": "", "file": "test/a.tear.ts", "token": "tpbt1_a" } ] }' '"id" must be a non-empty string'
bad_pins "repeated id" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts", "token": "tpbt1_a" }, { "id": "x", "file": "test/b.tear.ts", "token": "tpbt1_b" } ] }' '"id" used twice'
# One bad pin among good ones: still nothing run.
bad_pins "one bad among good" '{ "version": 1, "pins": [ { "id": "x", "file": "test/a.tear.ts", "token": "tpbt1_a" }, { "id": "y", "file": "test/b.tear.ts", "token": "nope" } ] }' "pins[1] (y)"
bad_pins "--dry-run still checks" '{ "version": 1, "pins": [ { "id": "x", "file": "/abs.ts", "token": "tpbt1_a" } ] }' "is absolute" --dry-run

printf '%s\n' '{ "version": 1, "pins": [] }' >"$pkg/empty.pins.json"
is "--allow-empty: exit 0" "$(run "$tmp/out" --pins empty.pins.json --allow-empty)" 0
is "--allow-empty: nothing run" "$(calls)" 0
says "--allow-empty: says so" "$tmp/out" "no pins in empty.pins.json; nothing to do"

is "missing pins file: exit 2" "$(run "$tmp/out" --pins nowhere.json)" 2
says "missing pins file: says so" "$tmp/out" "cannot read nowhere.json"

# --- usage -------------------------------------------------------------------
is "unknown option: exit 2" "$(run "$tmp/out" --bogus)" 2
says "unknown option: names it" "$tmp/out" 'unknown argument "--bogus"'
is "--pins without a value: exit 2" "$(run "$tmp/out" --pins)" 2
is "--help: exit 0" "$(run "$tmp/out" --help)" 0
says "--help: usage" "$tmp/out" "usage: tear-pins.mjs"
is "--help: nothing run" "$(calls)" 0
code="$(cd "$pkg" && FAKE_LOG="$tmp/calls" node "$script" --tear-run "$tmp/nope.sh" >"$tmp/out" 2>&1; echo $?)"
is "missing tear-run: exit 2" "$code" 2
says "missing tear-run: says so" "$tmp/out" "no tear-run script at"

echo "tear-pins tests: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
