#!/usr/bin/env bash
# Builds pill-vm-darwin and signs it with the virtualization entitlement.
#
#   ./build.sh [--out <dir>]
#
# --out defaults to pill/target/release (next to pill-node).
# PILL_VM_SIGN_IDENTITY picks the signing identity; the default "-" signs ad hoc.
# PILL_VM_DARWIN_ARCH (arm64 / aarch64 or x86_64) builds for another Mac than
# this one.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "pill-vm-darwin builds only on macOS (it uses Virtualization.framework)." >&2
  exit 1
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="${here}/../../../../target/release"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out)
      if [[ $# -lt 2 ]]; then
        echo "--out needs a directory" >&2
        exit 2
      fi
      out="$2"
      shift 2
      ;;
    --out=*)
      out="${1#--out=}"
      shift
      ;;
    -h|--help)
      sed -n '2,7p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

mkdir -p "${out}"
out="$(cd "${out}" && pwd)"
binary="${out}/pill-vm-darwin"
arch="${PILL_VM_DARWIN_ARCH:-$(uname -m)}"
[ "$arch" = aarch64 ] && arch=arm64

swiftc -O -swift-version 5 \
  -target "${arch}-apple-macos12.0" \
  -framework Virtualization -framework Security \
  "${here}/main.swift" \
  -o "${binary}"

codesign --force \
  --sign "${PILL_VM_SIGN_IDENTITY:--}" \
  --entitlements "${here}/pill-vm-darwin.entitlements" \
  --options runtime \
  "${binary}"

echo "${binary}"
