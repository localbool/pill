#!/usr/bin/env bash
# Makes config-<arch> again: libkrunfw's config for that architecture (the
# version in kernel.lock), pill.fragment over it, then `make olddefconfig` in
# the pinned kernel. Run when the kernel or libkrunfw version moves, review
# the diff, commit it. build-kernel.sh then builds exactly that config.
#
#   ./make-config.sh aarch64|x86_64
#
# Runs on Linux with the kernel's build tools (make, gcc, flex, bison, bc).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
arch="${1:?aarch64 or x86_64}"
case "$arch" in aarch64) karch=arm64 cross=aarch64-linux-gnu- ;; x86_64) karch=x86 cross= ;; *) echo "make-config.sh: aarch64 or x86_64" >&2; exit 2 ;; esac
[ "$(uname -m)" = "$arch" ] && cross=
. "$here/kernel.lock"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
"$here/fetch.sh" "$work"
curl -fsSL "$LIBKRUNFW_URL" -o "$work/libkrunfw.tar.gz"
[ "$(sha256sum "$work/libkrunfw.tar.gz" | cut -d' ' -f1)" = "$LIBKRUNFW_SHA256" ] || { echo "make-config.sh: libkrunfw's sum does not match" >&2; exit 1; }
mkdir "$work/fw" && tar -xzf "$work/libkrunfw.tar.gz" -C "$work/fw" --strip-components=1
src="$work/linux-$KERNEL_VERSION"
cp "$work/fw/config-libkrunfw_$arch" "$src/.config"
# pill.fragment, and pill.fragment.<arch> where there is one.
fragments=("$here/pill.fragment")
[ -f "$here/pill.fragment.$arch" ] && fragments+=("$here/pill.fragment.$arch")
(cd "$src" && ARCH=$karch CROSS_COMPILE=$cross scripts/kconfig/merge_config.sh -m .config "${fragments[@]}" >/dev/null)
make -C "$src" ARCH=$karch CROSS_COMPILE=$cross olddefconfig >/dev/null
# Every line of the fragment holds in the result.
missing=0
while IFS= read -r line; do
  case "$line" in "CONFIG_"*|"# CONFIG_"*" is not set") ;; *) continue ;; esac
  grep -qxF "$line" "$src/.config" || { echo "make-config.sh: not in the result: $line" >&2; missing=1; }
done < <(cat "${fragments[@]}")
[ "$missing" = 0 ] || exit 1
grep -v '^CONFIG_CC_VERSION_TEXT=\|^CONFIG_GCC_VERSION=\|^CONFIG_LD_VERSION=\|^CONFIG_AS_VERSION=' "$src/.config" > "$here/config-$arch"
echo "make-config.sh: $here/config-$arch"
