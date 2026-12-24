#!/usr/bin/env bash
# Checks that codesign takes every entitlements plist in the repo: each is
# used to sign a scratch copy of /usr/bin/true ad hoc, with the hardened
# runtime (`codesign --force --sign - --options runtime --entitlements`), and
# every key in it must read back from the signature. codesign's own XML
# parser (AMFI) is stricter than plutil: a comment holding `--` passes
# `plutil -lint` and fails here, and only a signed (Developer ID) release
# build would otherwise ever pass these files to codesign.
#
#   pill/scripts/check-macos-entitlements.sh [--require] [<file.entitlements>...]
#
# With no files: every *.entitlements git tracks. Without codesign (not
# macOS) it says so and passes, unless --require (the release workflow's
# macOS job). Exits 1 when a file does not sign or loses a key.
set -euo pipefail
export LC_ALL=C

require=0
if [ "${1:-}" = --require ]; then require=1; shift; fi
if ! command -v codesign >/dev/null 2>&1; then
  if [ "$require" = 1 ]; then echo "check-macos-entitlements: codesign is macOS's, and --require" >&2; exit 1; fi
  echo "skip check-macos-entitlements: no codesign (not macOS)"
  exit 0
fi
files=("$@")
if [ "${#files[@]}" = 0 ]; then
  repo="$(cd "$(dirname "$0")/../.." && pwd)"
  while IFS= read -r f; do files+=("$repo/$f"); done < <(git -C "$repo" ls-files '*.entitlements')
fi
[ "${#files[@]}" -gt 0 ] || { echo "check-macos-entitlements: no entitlements files" >&2; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/check-entitlements.XXXXXX")"
trap 'rm -rf "$work"' EXIT
failed=0
for f in "${files[@]}"; do
  name="$(basename "$f")"
  [ -f "$f" ] || { echo "FAIL $name: no such file ($f)"; failed=1; continue; }
  prog="$work/$name.bin"
  cp /usr/bin/true "$prog"
  if ! codesign --force --sign - --options runtime --entitlements "$f" "$prog" >"$work/sign.log" 2>&1; then
    echo "FAIL $name: codesign refuses it: $(grep -v '^Executable=' "$work/sign.log" | tr '\n' ' ')"
    failed=1
    continue
  fi
  embedded="$(codesign -d --entitlements - --xml "$prog" 2>/dev/null || codesign -d --entitlements :- "$prog" 2>/dev/null || true)"
  n=0 lost=""
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    n=$((n + 1))
    grep -qF "<key>$key</key>" <<<"$embedded" || lost="$lost $key"
  done < <({ grep -o '<key>[^<]*</key>' "$f" || true; } | sed 's:</*key>::g')
  if [ -n "$lost" ]; then
    echo "FAIL $name: signed, but lost:$lost"
    failed=1
  elif [ "$n" = 0 ]; then
    echo "FAIL $name: no keys"
    failed=1
  else
    echo "ok   $name: codesign takes it, $n keys read back"
  fi
done
[ "$failed" = 0 ]
