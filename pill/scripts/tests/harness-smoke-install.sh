#!/usr/bin/env bash
# Tests of pill/scripts/harness-smoke-install.sh's --harnesses, offline: a name
# the pins file has is known, though it be the first of more names than a pipe
# holds; one it has not is refused (exit 2) before anything is fetched. Needs
# jq. Runs under macOS's /bin/bash 3.2 too.
#
#   bash pill/scripts/tests/harness-smoke-install.sh
set -uo pipefail
bash_bin="$(command -v "${BASH:-bash}")"
script="$(cd "$(dirname "$0")/.." && pwd)/harness-smoke-install.sh"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-harness-smoke-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }

# No request leaves here: a curl that says it was asked.
mkdir "$tmp/bin"
printf '#!/bin/sh\necho "curl $*" >>"%s/calls"\nexit 1\n' "$tmp" >"$tmp/bin/curl"
chmod +x "$tmp/bin/curl"
jq -n '{harnesses: ([range(20000) | {key: "harness-with-a-long-name-\(.)", value: {}}] + [{key: "a-first", value: {}}] | from_entries)}' >"$tmp/pins.json" || exit 1

refuses() { # <name> <the harness it does not know> <list>
  local got=0
  PATH="$tmp/bin:$PATH" "$bash_bin" "$script" --mode pinned --prefix "$tmp/prefix" --pins "$tmp/pins.json" --harnesses "$3" >"$tmp/out" 2>"$tmp/err" || got=$?
  if [ "$got" = 2 ] && [ "$(cat "$tmp/err")" = "harness-smoke-install: unknown harness: $2" ] && [ ! -e "$tmp/calls" ]; then ok "$1"; else bad "$1: exit $got: $(cat "$tmp/err")"; fi
}
refuses "a name the pins have not is refused" nope nope
refuses "the first name of many is known; the next is refused" nope "a-first, nope"
refuses "part of a name is not one" a-fir "a-first,a-fir"

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
