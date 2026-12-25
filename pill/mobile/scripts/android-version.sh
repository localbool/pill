#!/usr/bin/env bash
# The Android version a release tag stands for, the same on every machine:
#
#   scripts/android-version.sh mobile-v1.2.0     a mobile-v1.2.0 or v1.2.0 tag, by name (it need not exist)
#   scripts/android-version.sh HEAD              the tag on the commit checked out; a mobile-v tag wins over a v one
#
# Prints PILL_ANDROID_VERSION_NAME=1.2.0 and PILL_ANDROID_VERSION_CODE=10200900, one per line.
#
#   code = major * 10000000 + minor * 100000 + patch * 1000 + stage
#   stage = 100 + N for -alpha.N, 300 + N for -beta.N, 500 + N for -rc.N (N 1 to 99), 900 for the release itself
#
# So a later version always has a higher code, up to 209.99.99 (Google Play takes no code above 2100000000), and
# 901 to 999 are free for an explicit PILL_ANDROID_VERSION_CODE. A store never takes a lower code again: once one build
# has gone out with a tag's code, every later one needs it too (a build made with no tag has code 1).
set -euo pipefail

fail() {
  echo "android-version: $*" >&2
  exit 1
}

[[ $# -eq 1 && -n "$1" ]] || fail "usage: android-version.sh <mobile-vX.Y.Z | vX.Y.Z | HEAD>"
tag="$1"
num='(0|[1-9][0-9]?)'
pattern="^(mobile-)?v(0|[1-9][0-9]{0,2})\\.$num\\.$num(-(alpha|beta|rc)\\.([1-9][0-9]?))?\$"

if [[ "$tag" == HEAD ]]; then
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  tags="$(git -C "$here" tag --points-at HEAD)" || fail "HEAD needs a Git checkout with its tags"
  found=()
  for prefix in mobile-v v; do
    while IFS= read -r t; do
      [[ "$t" == "$prefix"* && "$t" =~ $pattern ]] && found+=("$t")
    done <<<"$tags"
    [[ ${#found[@]} -eq 0 ]] || break
  done
  [[ ${#found[@]} -gt 0 ]] || fail "no mobile-vX.Y.Z or vX.Y.Z tag on this commit"
  [[ ${#found[@]} -eq 1 ]] || fail "more than one release tag on this commit (${found[*]}): name one"
  tag="${found[0]}"
fi

[[ "$tag" =~ $pattern ]] || fail "not a release tag: $tag (use mobile-v1.2.0 or v1.2.0, with -alpha.N, -beta.N or -rc.N; minor, patch and N at most 99)"
major="${BASH_REMATCH[2]}" minor="${BASH_REMATCH[3]}" patch="${BASH_REMATCH[4]}" pre="${BASH_REMATCH[5]}" n="${BASH_REMATCH[7]}"
[[ "$major" -le 209 ]] || fail "$tag is past 209.99.99, the last version whose code Google Play takes"
case "${BASH_REMATCH[6]}" in
  alpha) stage=$((100 + n)) ;;
  beta) stage=$((300 + n)) ;;
  rc) stage=$((500 + n)) ;;
  *) stage=900 ;;
esac
echo "PILL_ANDROID_VERSION_NAME=$major.$minor.$patch$pre"
echo "PILL_ANDROID_VERSION_CODE=$((major * 10000000 + minor * 100000 + patch * 1000 + stage))"
