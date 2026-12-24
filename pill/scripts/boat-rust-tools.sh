#!/usr/bin/env bash
# Installs the Rust build tools a Linux build sandbox uses (a Home Sandbox
# VM of pill/scripts/home-rust, which runs this on a cold VM, a boat.dev
# sandbox of Pill's own job_start, or any Linux build box): mold (the linker
# pill/scripts/fast-link picks up), rsync (pill/scripts/home-rust puts a
# source in place with it), sccache and cargo-nextest. The name is
# historical: nothing here calls the boat CLI.
# Safe to run again: whatever is already installed at the pinned version is
# kept. Last it puts the pinned Rust toolchain in place whole
# (rust-toolchain-ensure.sh), so cargo never starts on a half-installed one.
# Run on the sandbox, never on a developer's Mac:
#
#   bash pill/scripts/boat-rust-tools.sh
#
# sccache and cargo-nextest are the upstream release binaries, pinned by
# version and SHA-256, into ~/.local/bin; a download that does not match its
# pin is deleted and the script fails, installing nothing. mold and rsync come
# from the distribution's packages (apt), as root (a Home Sandbox Heavy VM's
# job, which has no sudo) or when sudo works without a password; without mold,
# links stay on rustc's own linker, and without rsync the script fails
# (home-rust cannot sync a source without it).
set -euo pipefail

SCCACHE_VERSION=0.21.0
NEXTEST_VERSION=0.9.152
bin="$HOME/.local/bin"
mkdir -p "$bin"
export PATH="$bin:$PATH"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    arch=x86_64
    sccache_sum=178e37c0b0d48f8f95f72b6ea9e1f2c1327be93822dc98de36d25c851dc65c80
    nextest_sum=d039b43c3e0958441b6ad0a39c8884d018b3d2e8fb9928f209074b1100b5e17a
    ;;
  Linux-aarch64)
    arch=aarch64
    sccache_sum=3665b29aa28a6bf40eb13cbc559a0597822d3cf6c868015de1dacd8372266918
    nextest_sum=ca1f81a5b86533eb45ab97e0064aa88e925e53aab9a698ca6331a7cad1f85f07
    ;;
  *)
    echo "boat-rust-tools: Linux x86_64 or aarch64 only, not $(uname -sm)" >&2
    exit 2
    ;;
esac

# Runs inside $(...), where bash does not stop on a failed command: every
# step says so itself, and the caller's `x="$(fetch ...)"` then fails too.
fetch() { # url sha256 -> path of the checked download
  local f
  f="$(mktemp)" || return 1
  curl --proto '=https' --tlsv1.2 -fsSL -o "$f" "$1" || { rm -f "$f"; echo "boat-rust-tools: download failed: $1" >&2; return 1; }
  echo "$2  $f" | sha256sum -c --quiet - >&2 || { rm -f "$f"; echo "boat-rust-tools: SHA-256 mismatch, nothing installed: $1" >&2; return 1; }
  printf '%s' "$f"
}

apt_missing=""
command -v mold >/dev/null 2>&1 || apt_missing="$apt_missing mold"
command -v rsync >/dev/null 2>&1 || apt_missing="$apt_missing rsync"
if [ -n "$apt_missing" ]; then
  as_root=()
  can_apt=1
  if [ "$(id -u)" != 0 ]; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then as_root=(sudo -n); else can_apt=0; fi
  fi
  if [ "$can_apt" = 1 ]; then
    apt=(${as_root[@]+"${as_root[@]}"} env DEBIAN_FRONTEND=noninteractive apt-get)
    # shellcheck disable=SC2086 # one word per package
    "${apt[@]}" install -y -qq $apt_missing >/dev/null 2>&1 \
      || { "${apt[@]}" update -qq >/dev/null 2>&1 && "${apt[@]}" install -y -qq $apt_missing >/dev/null 2>&1; } \
      || echo "boat-rust-tools:$apt_missing did not install; without mold, links stay on rustc's own linker" >&2
  else
    echo "boat-rust-tools: not root and no passwordless sudo,$apt_missing not installed; without mold, links stay on rustc's own linker" >&2
  fi
fi
# mold is optional; rsync is not: pill/scripts/home-rust puts every source
# after the first in place with it.
if ! command -v rsync >/dev/null 2>&1; then
  echo "boat-rust-tools: rsync is missing and did not install; pill/scripts/home-rust needs it (install rsync, then run this again)" >&2
  exit 1
fi

if [ "$("$bin/sccache" --version 2>/dev/null)" != "sccache $SCCACHE_VERSION" ]; then
  name="sccache-v$SCCACHE_VERSION-$arch-unknown-linux-musl"
  tgz="$(fetch "https://github.com/mozilla/sccache/releases/download/v$SCCACHE_VERSION/$name.tar.gz" "$sccache_sum")"
  tar -xzf "$tgz" -C "$bin" --strip-components=1 "$name/sccache"
  rm -f "$tgz"
fi

if [ "$("$bin/cargo-nextest" nextest --version 2>/dev/null | awk 'NR == 1 {print $2}')" != "$NEXTEST_VERSION" ]; then
  tgz="$(fetch "https://github.com/nextest-rs/nextest/releases/download/cargo-nextest-$NEXTEST_VERSION/cargo-nextest-$NEXTEST_VERSION-$arch-unknown-linux-gnu.tar.gz" "$nextest_sum")"
  tar -xzf "$tgz" -C "$bin" cargo-nextest
  rm -f "$tgz"
fi

# Last, the toolchain rust-toolchain.toml pins, checked whole and repaired
# when a sandbox came up with it half installed (rust-toolchain-ensure.sh
# says how); with no rustup here it does nothing. Found by this script's own
# path, with no dirname: PATH may hold nothing else.
tools_dir="${BASH_SOURCE[0]%/*}"
[ "$tools_dir" != "${BASH_SOURCE[0]}" ] || tools_dir=.
"${BASH:-bash}" "$tools_dir/rust-toolchain-ensure.sh"

echo "boat-rust-tools: $(mold --version 2>/dev/null | awk 'NR == 1' || true); $(rsync --version 2>/dev/null | awk 'NR == 1' || true); $(sccache --version); $(cargo-nextest nextest --version | awk 'NR == 1')"
