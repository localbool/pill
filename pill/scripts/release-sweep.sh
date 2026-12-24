#!/usr/bin/env bash
# The bundled `github_release` sweep: every built-in integration that
# installs from a GitHub release, on every platform it pins, downloaded,
# checked against its pinned SHA-256, unpacked and its program found, by the
# plugin's extractor (`pill-plugin`, tests/release_sweep.rs) and as the
# node stages an install (`pill-node`, integrations::tests::release_sweep).
# It downloads a few GB of releases and builds the node: run it on Boat.
#
#   pill/scripts/release-sweep.sh [<cache-dir>]
#
# <cache-dir> (default $TMPDIR/pill-release-sweep) keeps the releases, by
# SHA-256, between runs. Exits non-zero when any release fails either half.
set -uo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-${TMPDIR:-/tmp}/pill-release-sweep}"
mkdir -p "$dir"
export PILL_RELEASE_SWEEP_DIR="$dir"
cd "$here"

echo "== plan"
cargo test -p pill-plugin --test release_sweep -- --ignored --exact sweep_plan --nocapture || exit 1

echo "== download"
fetched=0
failed=0
while IFS=$'\t' read -r sha url most; do
    [ -s "$dir/$sha" ] && continue
    if curl -fsSL --retry 3 --retry-delay 2 -o "$dir/$sha.part" "$url" 2>"$dir/curl.err"; then
        mv "$dir/$sha.part" "$dir/$sha"
        fetched=$((fetched + 1))
        # A node downloads at most 512 MiB of a release (`DOWNLOAD_MOST`),
        # or an audited built-in's own `install.max_download_bytes` (at
        # most 2 GiB); both halves below fail a release past it.
        size=$(wc -c <"$dir/$sha")
        [ "$size" -gt "$most" ] && echo "OVERSIZE $url: $size bytes, past the $most-byte download cap"
    else
        echo "FAIL download $url: $(tr '\n' ' ' <"$dir/curl.err")"
        rm -f "$dir/$sha.part"
        failed=$((failed + 1))
    fi
done < <(python3 -I -c 'import json, sys
seen = set()
for row in json.load(open(sys.argv[1])):
    if row["sha256"] not in seen:
        seen.add(row["sha256"])
        most = min(row.get("max_download_bytes") or 512 * 1024 * 1024, 2 * 1024 * 1024 * 1024)
        print(row["sha256"] + "\t" + row["url"] + "\t" + str(most))' "$dir/plan.json")
echo "downloaded $fetched, $failed failed"

status=0
echo "== plugin extractor"
cargo test -p pill-plugin --test release_sweep -- --ignored --exact sweep_unpack --nocapture || status=1
echo "== node install staging"
cargo test --manifest-path crates/node/Cargo.toml --lib -- --ignored --exact integrations::tests::release_sweep --nocapture || status=1
exit "$status"
