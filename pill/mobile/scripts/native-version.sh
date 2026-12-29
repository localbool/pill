#!/usr/bin/env bash
# For build-ios-ipa.sh and build-android.sh, sourced: the app versions of ota-compat.json. An app below min_native_version
# is offered no in-app UI update, ever: its floor is signed into every release's manifest
# (pill/scripts/check-mobile-ota-compat.mjs), and an app's version is only what its build gave it.

# compat_version KEY: min_native_version or current_native_version, or nothing (status 1).
compat_version() {
  local file found
  file="$(dirname "${BASH_SOURCE[0]}")/../ota-compat.json"
  found="$(sed -n 's/^.*"'"$1"'"[[:space:]]*:[[:space:]]*"\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*$/\1/p' "$file" 2>/dev/null)"
  [[ "$found" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  printf '%s' "$found"
}

# not_current VERSION CURRENT VARIABLE: in words, that an app that ships is of no version but the one the apps are at.
not_current() {
  echo "version $1 is not $2, the version an app that ships is of (current_native_version in ota-compat.json): leave $3 unset for it, or raise it there first and add the new version's bridge to native-shells.json"
}

# bridge_written_down VERSION: whether native-shells.json has the app VERSION with the bridge this checkout builds, and
# VERSION is current_native_version; what is wrong goes to stderr. Needs node and the whole repository.
bridge_written_down() {
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)" || return 1
  node "$root/pill/scripts/check-mobile-ota-compat.mjs" --root "$root" --ships "$1"
}

# no_bridge VERSION: in words, that bridge_written_down failed.
no_bridge() {
  echo "native-shells.json does not have app $1 as this checkout builds it (above): once $1 is on phones, nothing else says what its bridge has. Add it, or put it right, first"
}

# version_below A B: whether an app of version A is older than B, as the apps compare them (OtaVersion.meets): one to three
# numbers, a missing one 0, a pre-release or build part left out.
version_below() {
  local a="${1%%[-+]*}" b="${2%%[-+]*}" i
  local -a x y
  IFS=. read -r -a x <<<"$a"
  IFS=. read -r -a y <<<"$b"
  for i in 0 1 2; do
    ((10#${x[i]:-0} == 10#${y[i]:-0})) || { ((10#${x[i]:-0} < 10#${y[i]:-0})); return; }
  done
  return 1
}
