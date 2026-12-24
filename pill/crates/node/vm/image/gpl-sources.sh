#!/usr/bin/env bash
# Mirrors the sources of what the guest image is made of, for a release to
# publish beside the image (the GPL's corresponding source, and every other
# package's too):
#
#   <out>/pill-vm-gpl-sources-v<version>-linux-<arch>.tar
#     linux-<version>.tar.xz          the kernel, as kernel.lock pins it (the
#                                     config and build are in kernel/)
#     debian/<source>_<version>/      each locked package's source package as
#                                     Debian publishes it (the .dsc, the
#                                     upstream source, Debian's changes and
#                                     build), at the version the locked
#                                     package was built from, and those it
#                                     holds parts of (Built-Using)
#     node-v<version>.tar.xz          Node.js, as debian.lock pins it
#     SOURCES.txt                     <source>=<version>: the locked packages
#                                     built from it
#
#   ./gpl-sources.sh --arch x86_64|aarch64 --version <v> --out <dir>
#   ./gpl-sources.sh --arch x86_64|aarch64 --plan --out <dir>
#
# --plan only says which source, at which version, each locked package comes
# from, and stops, with no network: <dir>/SOURCES.txt and <dir>/origins.json
# (what build.sh puts in rootfs-source.json). --lock <file> reads another
# lock than packages.lock.<arch> (tests, and checking a refreshed lock).
#
# Every file is checked against Debian's signed index of its sources at
# debian.lock's snapshot (debian.py), Node.js and the kernel against their
# pinned sums. It stops, naming the package, when a source is not in that
# index, and when a file is not the one the index names. snapshot.debian.org
# keeps every version, so an old lock's sources stay there to mirror.
#
# Runs on Linux with curl, python3 and GNU tar; --plan needs only python3
# and bash (3.2 too).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
arch="" version="" out="" plan=0 lock=""
while [ $# -gt 0 ]; do
  case "$1" in
    --arch) arch="$2"; shift 2 ;;
    --version) version="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --plan) plan=1; shift ;;
    --lock) lock="$2"; shift 2 ;;
    *) echo "gpl-sources.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
case "$arch" in x86_64|aarch64) ;; *) echo "gpl-sources.sh: --arch x86_64 or aarch64" >&2; exit 2 ;; esac
if [ "$plan" = 1 ]; then
  [ -n "$out" ] || { echo "gpl-sources.sh --arch <a> --plan --out <dir> [--lock <file>]" >&2; exit 2; }
else
  [ -n "$version" ] && [ -n "$out" ] || { echo "gpl-sources.sh --arch <a> --version <v> --out <dir>" >&2; exit 2; }
fi
[ -n "$lock" ] || lock="$here/packages.lock.$arch"
[ -f "$lock" ] || { echo "gpl-sources.sh: no lock $lock" >&2; exit 1; }
debian() { python3 -I -B "$here/debian.py" "$@"; }
if [ "$plan" = 1 ]; then
  debian plan --lock "$lock" --out "$out"
  exit 0
fi

# shellcheck source=debian.lock
. "$here/debian.lock"
# shellcheck source=kernel/kernel.lock
. "$here/kernel/kernel.lock"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/pill-gpl-sources.XXXXXX")"
trap 'rm -rf "$work"' EXIT
sum() { sha256sum "$1" | cut -d' ' -f1; }
# A connect timeout, retries of transient failures (refused connections too)
# and a stall limit; to a file, so a retry starts it again.
get() { # <url> <file> <sha256>
  curl -fsSL --connect-timeout 30 --retry 3 --retry-delay 5 --retry-connrefused \
    --speed-limit 1024 --speed-time 60 "$1" -o "$2"
  [ "$(sum "$2")" = "$3" ] || { echo "gpl-sources.sh: $1 does not match its pinned sum" >&2; exit 1; }
}
mkdir -p "$work/src/debian"
get "$KERNEL_URL" "$work/src/linux-$KERNEL_VERSION.tar.xz" "$KERNEL_SHA256"
get "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION.tar.xz" "$work/src/node-v$NODE_VERSION.tar.xz" "$NODE_SOURCE_SHA256"
debian plan --lock "$lock" --out "$work/plan"
debian sources --lock "$lock" --config "$here/debian.lock" --out "$work/src/debian"
cp "$work/plan/SOURCES.txt" "$work/src/SOURCES.txt"
# Every planned source is there: its folder, with a .dsc in it.
while IFS= read -r line; do
  source="${line%%: *}"
  folder="${source%%=*}_${source#*=}"
  ls "$work/src/debian/${folder//:/%3a}/"*.dsc >/dev/null 2>&1 || { echo "gpl-sources.sh: $source was not fetched" >&2; exit 1; }
done < "$work/src/SOURCES.txt"

# One tar, the same bytes for the same sources.
name="pill-vm-gpl-sources-v${version#v}-linux-$arch.tar"
tar --sort=name --format=pax --mtime="@${SOURCE_DATE_EPOCH:-0}" --owner=0 --group=0 --numeric-owner --mode=u=rwX,go=rX \
  --pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime \
  -C "$work/src" -cf "$out/$name" .
echo "gpl-sources.sh: $out/$name ($(du -h "$out/$name" | cut -f1), $(wc -l < "$work/src/SOURCES.txt" | tr -d ' ') sources)"
