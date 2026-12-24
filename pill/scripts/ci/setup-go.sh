#!/usr/bin/env bash
# Gives a CI job the Go that builds pill-vm-net (pill/crates/node/vm/net):
# exactly the toolchain its go.mod names. GOTOOLCHAIN is set to it for the
# job's later steps (GITHUB_ENV): Go on its own only switches up to go.mod's
# toolchain, never down, so a newer Go on a runner would build pill-vm-net
# itself, and the bytes would differ by runner. A Go of 1.21 or later already
# on PATH is kept, since with GOTOOLCHAIN set it fetches that toolchain itself
# (checked against Go's checksum database). Otherwise (release.yml's
# ubuntu:22.04 container has no Go; Ubuntu's own is too old) the official
# release is installed into $HOME/.local/go, pinned by SHA-256 below, and put
# on the job's PATH (GITHUB_PATH).
#
#   bash pill/scripts/ci/setup-go.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
gomod="$here/../../crates/node/vm/net/go.mod"
want="$(sed -n 's/^toolchain \(go[0-9.]*\)$/\1/p' "$gomod")"
[ -n "$want" ] || { echo "setup-go.sh: $gomod names no toolchain" >&2; exit 1; }
export GOTOOLCHAIN="$want"
[ -z "${GITHUB_ENV:-}" ] || echo "GOTOOLCHAIN=$want" >>"$GITHUB_ENV"

if command -v go >/dev/null 2>&1; then
  # The Go on PATH itself, not the one GOTOOLCHAIN would switch to.
  have="$(GOTOOLCHAIN=local go env GOVERSION 2>/dev/null || true)"
  minor="$(printf '%s' "$have" | sed -n 's/^go1\.\([0-9]*\).*/\1/p')"
  if [ -n "$minor" ] && [ "$minor" -ge 21 ]; then
    echo "setup-go.sh: $have is here; GOTOOLCHAIN=$want: it fetches $want for pill-vm-net"
    # Fetched now, so a fetch that fails fails this step, not the build.
    go version
    exit 0
  fi
fi

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "setup-go.sh: no Go for $(uname -m)" >&2; exit 1 ;;
esac
# https://go.dev/dl/?mode=json&include=all
case "$want-$arch" in
  go1.27.4-amd64) sum=7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840 ;;
  go1.27.4-arm64) sum=3392582988a273a87ab5043ee1b2c9c17a2c3c00580bf9326c47a2e0aaaeac92 ;;
  *) echo "setup-go.sh: no pinned SHA-256 for $want on linux-$arch: add it here" >&2; exit 1 ;;
esac

dest="$HOME/.local/go"
if [ "$(GOTOOLCHAIN=local "$dest/bin/go" env GOVERSION 2>/dev/null || true)" != "$want" ]; then
  tgz="$(mktemp)"
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$tgz" "https://go.dev/dl/$want.linux-$arch.tar.gz"
  echo "$sum  $tgz" | sha256sum -c --quiet - || { rm -f "$tgz"; echo "setup-go.sh: SHA-256 mismatch for $want.linux-$arch.tar.gz" >&2; exit 1; }
  rm -rf "$dest"
  mkdir -p "$dest"
  tar -xzf "$tgz" -C "$dest" --strip-components=1
  rm -f "$tgz"
fi
export PATH="$dest/bin:$PATH"
[ -z "${GITHUB_PATH:-}" ] || echo "$dest/bin" >>"$GITHUB_PATH"
go version
