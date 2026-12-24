#!/usr/bin/env bash
# Checks that no release, install or workflow path names the old GitHub repo.
# Releases are built, attested and published in pill-tech/pill; a stale repo
# would send installs, updates and attestation checks to the wrong place.
#
#   pill/scripts/check-release-urls.sh            check the release paths
#   pill/scripts/check-release-urls.sh <path>...  check these paths instead
#
# Exits 0 when clean, 1 when a line names the old repo, 2 when a path is
# missing or unreadable or grep fails.
set -euo pipefail

# Split so this script does not name the old repo itself.
old_org="pill""-dev"
# Any link to the old org (https or ssh, with or without a trailing slash),
# and the bare owner/repo slug `gh --repo` takes. Matched case-insensitively.
stale="(github\.com[/:]${old_org}([^-A-Za-z0-9_]|$)|${old_org}/pill([^-A-Za-z0-9_]|$))"

paths=("$@")
# The default paths are the repo's; paths given are the caller's, as given.
[ "${#paths[@]}" -gt 0 ] || { cd "$(dirname "$0")/../.."; paths=(
  .github/workflows
  pill/scripts
  pill/crates/release/src
  pill/crates/release/tests
  pill/crates/release/Cargo.toml
  pill/crates/release-sign
  pill/crates/hub/src/release.rs
  pill/docs/reproducible-builds.md
  pill/packaging
  crates/update/src
  crates/cli/tests/fixtures/install.sh
); }

for p in "${paths[@]}"; do
  if [ ! -e "$p" ] || [ ! -r "$p" ]; then
    echo "check-release-urls: $p does not exist or cannot be read" >&2
    exit 2
  fi
done

# grep: 0 found, 1 none found, 2 an error (an unreadable file, a bad pattern).
rc=0
hits="$(grep -rnIiHE "$stale" -- "${paths[@]}")" || rc=$?
if [ "$rc" -gt 1 ]; then
  echo "check-release-urls: grep failed (exit $rc)" >&2
  exit 2
fi
if [ -n "$hits" ]; then
  printf '%s\n' "$hits" >&2
  echo "check-release-urls: the lines above name ${old_org}/pill; releases live in pill-tech/pill" >&2
  exit 1
fi
echo "check-release-urls: ok (${#paths[@]} paths)"
