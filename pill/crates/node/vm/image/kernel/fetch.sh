#!/usr/bin/env bash
# Fetches the kernel named in kernel.lock into <dir>/linux-<version>, once its
# sum matches.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/kernel.lock"
dir="${1:?a folder}"
tarball="$dir/linux-$KERNEL_VERSION.tar.xz"
[ -f "$tarball" ] || curl -fsSL "$KERNEL_URL" -o "$tarball"
got="$(sha256sum "$tarball" | cut -d' ' -f1)"
[ "$got" = "$KERNEL_SHA256" ] || { echo "fetch.sh: $KERNEL_URL has sum $got, not the pinned $KERNEL_SHA256" >&2; exit 1; }
tar -xJf "$tarball" -C "$dir"
