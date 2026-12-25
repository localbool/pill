#!/usr/bin/env bash
# Installs uv (Astral's Python package manager), the upstream release pinned
# by version and SHA-256, into /usr/local/bin, root's and open to every user:
# the Connect-Matrix gate runs as one of its own
# (pill/scripts/release-connect-gate.sh run-apart). Needs root, or sudo with no
# password. Safe to run again.
#
#   bash pill/scripts/ci/setup-uv.sh
set -euo pipefail

version=0.14.0
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) triple=x86_64-unknown-linux-gnu; sum=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9 ;;
  Linux-aarch64) triple=aarch64-unknown-linux-gnu; sum=8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef ;;
  *) echo "setup-uv.sh: Linux x86_64 or aarch64 only, not $(uname -sm)" >&2; exit 2 ;;
esac

bin=/usr/local/bin
as_root=()
[ "$(id -u)" = 0 ] || as_root=(sudo -n)
if [ "$("$bin/uv" --version 2>/dev/null | cut -d' ' -f2)" != "$version" ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl --proto '=https' --tlsv1.2 -fsSL --max-time 60 --retry 3 -o "$tmp/uv.tar.gz" \
    "https://github.com/astral-sh/uv/releases/download/$version/uv-$triple.tar.gz"
  echo "$sum  $tmp/uv.tar.gz" | sha256sum -c --quiet - || { echo "setup-uv.sh: SHA-256 mismatch for uv $version; nothing installed" >&2; exit 1; }
  tar -xzf "$tmp/uv.tar.gz" -C "$tmp" "uv-$triple/uv" "uv-$triple/uvx"
  ${as_root[@]+"${as_root[@]}"} install -m 0755 -o root -g root "$tmp/uv-$triple/uv" "$tmp/uv-$triple/uvx" "$bin/"
fi
"$bin/uv" --version
