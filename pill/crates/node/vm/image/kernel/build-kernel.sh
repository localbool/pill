#!/usr/bin/env bash
# Builds the guest kernel for one architecture from the pinned source
# (kernel.lock) and config (config-<arch>), the same bytes on every rebuild:
#
#   <out>/vmlinux         arm64: the uncompressed Image (libkrun "raw", VZ);
#                         x86_64: the ELF vmlinux (libkrun "elf", cloud-hypervisor PVH)
#   <out>/bzImage         x86_64 only: the same build, compressed with its boot
#                         header (Virtualization.framework on an Intel Mac)
#   <out>/kernel.config   the config it was built with
#   <out>/kernel-source.json   where its source is (GPL-2.0: published with every image)
#
#   ./build-kernel.sh --arch aarch64|x86_64 --out <dir>
#
# Runs on Linux: make, gcc (aarch64-linux-gnu-gcc to build arm64 elsewhere),
# flex, bison, bc, libelf-dev, libssl-dev.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
arch="" out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --arch) arch="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    *) echo "build-kernel.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
case "$arch" in aarch64) karch=arm64 cross=aarch64-linux-gnu- target=Image built=arch/arm64/boot/Image ;; x86_64) karch=x86 cross=x86_64-linux-gnu- target=bzImage built=vmlinux ;; *) echo "build-kernel.sh: --arch aarch64 or x86_64" >&2; exit 2 ;; esac
[ "$(uname -m)" = "$arch" ] && cross=
[ -n "$out" ] || { echo "build-kernel.sh: --out <dir>" >&2; exit 2; }
. "$here/kernel.lock"
mkdir -p "$out"; out="$(cd "$out" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
"$here/fetch.sh" "$work"
src="$work/linux-$KERNEL_VERSION"
cp "$here/config-$arch" "$src/.config"
make -C "$src" ARCH=$karch CROSS_COMPILE=$cross olddefconfig >/dev/null
# The pinned config is whole: olddefconfig changed nothing in it.
# What the toolchain says of itself (its version, what it supports) is left
# out: CI's compiler and a build box's may differ there and nowhere else.
settled() { grep -E '^(# )?CONFIG_' "$1" | grep -vE '^(# )?CONFIG_(CC|AS|LD|GCC|CLANG|RUSTC|PAHOLE|TOOLS|TOOLCHAIN|ARCH_SUPPORTS_|HAVE_)' | sort; }
if ! diff <(settled "$here/config-$arch") <(settled "$src/.config") >"$work/drift"; then
  echo "build-kernel.sh: config-$arch is not whole for this kernel (run make-config.sh):" >&2
  head -40 "$work/drift" >&2
  exit 1
fi
# Reproducible: the build's time, user, host and paths are fixed.
export KBUILD_BUILD_TIMESTAMP="${SOURCE_DATE_EPOCH:+@$SOURCE_DATE_EPOCH}"
export KBUILD_BUILD_TIMESTAMP="${KBUILD_BUILD_TIMESTAMP:-@0}"
export KBUILD_BUILD_USER=pill KBUILD_BUILD_HOST=pill KBUILD_BUILD_VERSION=1
make -C "$src" ARCH=$karch CROSS_COMPILE=$cross -j"$(nproc)" \
  KCFLAGS="-ffile-prefix-map=$src=linux-$KERNEL_VERSION" "$target" >"$work/build.log" 2>&1 || { tail -40 "$work/build.log" >&2; exit 1; }
install -m 0644 "$src/$built" "$out/vmlinux"
# On x86_64 the bzImage target makes vmlinux first and packs the bzImage from
# it: one kernel, two packings.
rm -f "$out/bzImage"
[ "$arch" = x86_64 ] && install -m 0644 "$src/arch/x86/boot/bzImage" "$out/bzImage"
install -m 0644 "$src/.config" "$out/kernel.config"
format=raw; [ "$arch" = x86_64 ] && format=elf
outputs='"vmlinux"'; [ "$arch" = x86_64 ] && outputs='"vmlinux", "bzImage"'
cat > "$out/kernel-source.json" <<JSON
{
  "name": "linux",
  "version": "$KERNEL_VERSION",
  "license": "GPL-2.0-only",
  "source": "$KERNEL_URL",
  "source_sha256": "$KERNEL_SHA256",
  "config_sha256": "$(sha256sum "$here/config-$arch" | cut -d' ' -f1)",
  "config_from": "libkrunfw $LIBKRUNFW_VERSION ($LIBKRUNFW_COMMIT) config-libkrunfw_$arch + pill.fragment",
  "patches": [],
  "arch": "$arch",
  "format": "$format",
  "outputs": [$outputs]
}
JSON
echo "build-kernel.sh: $out/vmlinux ($arch, $format)$([ "$arch" = x86_64 ] && echo " and $out/bzImage")"
