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
