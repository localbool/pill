#!/usr/bin/env bash
# rust-toolchain.toml pins the toolchain every workflow builds with: its
# channel is a version (not `stable`, which a Boat sandbox or a developer's
# machine resolves to whatever rustup last fetched), and each workflow that
# sets RUSTUP_TOOLCHAIN sets that same version. A compiler apart from CI's
# lints and sizes futures apart from it (way_in::future_sizes). Offline;
# runs under macOS's /bin/bash 3.2 too.
#
#   bash pill/scripts/tests/rust-toolchain.sh
set -uo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }

channel="$(sed -n "s/^[[:space:]]*channel[[:space:]]*=[[:space:]]*[\"']\([^\"']*\)[\"'].*/\1/p" "$root/rust-toolchain.toml" | head -n 1)"
if printf '%s\n' "$channel" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  ok "rust-toolchain.toml pins a version ($channel)"
else
  bad "rust-toolchain.toml's channel is '${channel}', not a version like 1.100.1"
fi

seen=0
for wf in "$root"/.github/workflows/*.yml; do
  name="${wf#"$root"/}"
  # Reads `RUSTUP_TOOLCHAIN:` YAML keys (bare, "double" or 'single'
  # quoted), not a `run:` step's inline override or `cargo +<toolchain>`.
  pins="$(sed -n "s/^[[:space:]]*RUSTUP_TOOLCHAIN:[[:space:]]*[\"']\{0,1\}\([^\"'#[:space:]]*\)[\"']\{0,1\}.*/\1/p" "$wf")"
  [ -n "$pins" ] || continue
  for pin in $pins; do
    seen=$((seen + 1))
    if [ "$pin" = "$channel" ]; then ok "$name: RUSTUP_TOOLCHAIN $pin"; else bad "$name: RUSTUP_TOOLCHAIN $pin, but rust-toolchain.toml pins $channel"; fi
  done
done
if [ "$seen" -gt 0 ]; then ok "$seen workflow pins read"; else bad "no workflow sets RUSTUP_TOOLCHAIN"; fi

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
