#!/usr/bin/env bash
# One shard of the scripts' offline tests (pill/scripts/tests/*.sh), for
# ci.yml's scripts-offline-tests, whose matrix runs every shard at once:
#
#   bash pill/scripts/ci/offline-tests.sh <index> <total>          run it
#   bash pill/scripts/ci/offline-tests.sh --list <index> <total>   name its tests
#
# <index> counts from 0 (strategy.job-index), <total> is how many shards there
# are (strategy.job-total). Every shard works out the same split of the folder
# as it is, so each test, a new one too, runs in exactly one: the slowest go
# first, each to the shard with the least to do. A red test does not stop the
# ones after it; the shard is red at the end and names each.
# PILL_OFFLINE_TESTS_DIR is another folder of tests, for this script's own test.
set -euo pipefail
die() { echo "offline-tests.sh: $1" >&2; exit 2; }

# What the slow ones take on a hosted runner (ubuntu-24.04), in seconds, as
# ci.yml's run 52664182108 printed them: it only evens the shards out. One not
# named here counts as DEFAULT, about what the rest take; one that has become
# slow is worth a line.
DEFAULT=2
SECONDS_OF="
pill-redpill-release.sh 141
installers.sh 115
sign-macos-tarballs.sh 70
sign-windows-release.sh 62
build-release-macos-parts.sh 56
deploy-app-pages.sh 19
sync-cua-driver.sh 14
tear-browser.sh 12
build-windows-desktop.sh 8
client-wasm-sources.sh 6
"

list=0
if [ "${1:-}" = --list ]; then list=1; shift; fi
[ $# -eq 2 ] || die "usage: offline-tests.sh [--list] <index> <total>"
[[ "$1" =~ ^(0|[1-9][0-9]?)$ ]] || die "the shard's index is '$1', not a number from 0"
[[ "$2" =~ ^[1-9][0-9]?$ ]] || die "the number of shards is '$2', not one from 1"
[ "$1" -lt "$2" ] || die "there is no shard $1 of $2: they count from 0"
index="$1" total="$2"
dir="${PILL_OFFLINE_TESTS_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../tests" && pwd)}"

shopt -s nullglob
tests=("$dir"/*.sh)
shopt -u nullglob
[ "${#tests[@]}" -gt 0 ] || die "no tests in $dir"

split="$(printf '%s\n' "${tests[@]##*/}" \
  | awk -v table="${SECONDS_OF//$'\n'/ }" -v other="$DEFAULT" '
      BEGIN { n = split(table, w, / +/); for (i = 1; i < n; i++) if (w[i] ~ /[.]sh$/) took[w[i]] = w[i + 1] }
      { print (($0 in took) ? took[$0] : other) "\t" $0 }' \
  | LC_ALL=C sort -t $'\t' -k1,1nr -k2,2 \
  | awk -F '\t' -v total="$total" '
      { least = 0; for (s = 1; s < total; s++) if (load[s] + 0 < load[least] + 0) least = s; load[least] += $1; print least "\t" $2 }')"
mine=()
while IFS=$'\t' read -r shard name; do
  if [ "$shard" = "$index" ]; then mine+=("$name"); fi
done <<<"$split"
[ "${#mine[@]}" -gt 0 ] || die "shard $index of $total has no test: ${#tests[@]} tests need no more shards than that"

if [ "$list" = 1 ]; then printf '%s\n' "${mine[@]}"; exit 0; fi

echo "shard $index of $total: ${#mine[@]} of ${#tests[@]} tests"
red=()
for name in "${mine[@]}"; do
  echo "::group::$name"
  began=$SECONDS
  bash "$dir/$name" || red+=("$name")
  echo "::endgroup::"
  echo "$name: $((SECONDS - began)) s"
done
[ "${#red[@]}" -eq 0 ] || { echo "::error::red: ${red[*]}"; exit 1; }
