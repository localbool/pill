#!/usr/bin/env bash
# Builds pill-vm-krun and the libkrun it links into <out>:
#
#   <out>/pill-vm-krun
#   <out>/lib/libkrun.so.1 | libkrun.1.dylib   (found through the helper's rpath)
#   <out>/lib/LICENSE-libkrun, <out>/lib/NOTICE-libkrun
#
#   ./build.sh [--out <dir>] [--libkrun <dir libkrun.sh built>] [--target <triple>]
#
# --out defaults to pill/target/release (next to pill-node). Without
# --libkrun, libkrun.sh builds libkrun first.
#
# macOS: the helper is signed with the hardened runtime and the
# com.apple.security.hypervisor entitlement, and libkrun with the same
# identity (the hardened runtime loads only libraries of the helper's team).
# PILL_VM_SIGN_IDENTITY picks the identity, e.g.
#   PILL_VM_SIGN_IDENTITY="Developer ID Application: Example Name (TEAMID1234)"
# The default "-" signs ad hoc, enough on the Mac that built it. A Developer
# ID keeps the identity, and so what macOS has granted it, the same across
# updates.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$here/../../../../target/release"
libkrun=""
target=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out="$2"; shift 2 ;;
    --out=*) out="${1#--out=}"; shift ;;
    --libkrun) libkrun="$2"; shift 2 ;;
    --libkrun=*) libkrun="${1#--libkrun=}"; shift ;;
    --target) target="$2"; shift 2 ;;
    --target=*) target="${1#--target=}"; shift ;;
    -h|--help) sed -n '2,22p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "build.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$out"
out="$(cd "$out" && pwd)"
if [ -z "$libkrun" ]; then
  libkrun="$out/libkrun-build"
  "$here/libkrun.sh" --out "$libkrun"
fi
libkrun="$(cd "$libkrun" && pwd)"

target_args=()
release_dir="$here/target/release"
if [ -n "$target" ]; then
  target_args=(--target "$target")
  release_dir="$here/target/$target/release"
fi
LIBKRUN_LIB_DIR="$libkrun/lib" cargo build --manifest-path "$here/Cargo.toml" --release --locked ${target_args[@]+"${target_args[@]}"}

mkdir -p "$out/lib"
install -m 0755 "$release_dir/pill-vm-krun" "$out/pill-vm-krun"
case "$(uname -s)" in
  Linux) cp -P "$libkrun/lib/libkrun.so.1" "$out/lib/libkrun.so.1" ;;
  Darwin) cp -P "$libkrun/lib/libkrun.1.dylib" "$out/lib/libkrun.1.dylib" ;;
esac
install -m 0644 "$libkrun/LICENSE-libkrun" "$out/lib/LICENSE-libkrun"
install -m 0644 "$libkrun/NOTICE-libkrun" "$out/lib/NOTICE-libkrun"

if [ "$(uname -s)" = Darwin ]; then
  identity="${PILL_VM_SIGN_IDENTITY:--}"
  if [ "$identity" = "-" ]; then
    # Ad hoc: no team, so no hardened runtime (it would refuse to load a
    # library of no team). Enough on the Mac that built it.
    flags=()
  else
    # The hardened runtime, and a secure timestamp (notarisation needs one;
    # PILL_VM_SIGN_TIMESTAMP=none skips it offline).
    flags=(--options runtime)
    if [ "${PILL_VM_SIGN_TIMESTAMP:-}" = none ]; then flags+=(--timestamp=none); else flags+=(--timestamp); fi
  fi
  codesign --force --sign "$identity" ${flags[@]+"${flags[@]}"} "$out/lib/libkrun.1.dylib"
  codesign --force --sign "$identity" ${flags[@]+"${flags[@]}"} \
    --entitlements "$here/pill-vm-krun.entitlements" "$out/pill-vm-krun"
  codesign --verify --strict "$out/pill-vm-krun"
fi
echo "$out/pill-vm-krun"
