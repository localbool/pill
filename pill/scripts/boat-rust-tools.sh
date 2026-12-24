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
# (home-rust cannot sync a source without it). zstd comes the same way, for
# the packaging and VM image steps that run after a build: without it the
# script warns and carries on. sccache and cargo-nextest already on PATH at
# their pins, wherever they are, are kept and nothing is downloaded.
#
# It checks before it works, so a job does not find out an hour in: under
# 5 GiB free on this disk it fails first thing, and under 20 GiB it warns; at
# the end it warns when cargo or rustc is missing (the toolchain may be the
# box's to add later), and fails when a program named in
# PILL_RUST_TOOLS_REQUIRE is (`PILL_RUST_TOOLS_REQUIRE="cargo zstd"`).
# PILL_PREFLIGHT=0 skips the look at the disk.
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

if [ "${PILL_PREFLIGHT:-1}" != 0 ]; then
  free="$(df -Pk . 2>/dev/null | awk 'NR == 2 { print $4 }' 2>/dev/null || true)"
  if [[ "$free" =~ ^[1-9][0-9]{0,17}$|^0$ ]]; then
    if [ "$free" -lt 5242880 ]; then
      echo "boat-rust-tools: $((free / 1048576)) GiB free on this disk, under the 5 GiB a build needs: stopping (PILL_PREFLIGHT=0 carries on)" >&2
      exit 1
    elif [ "$free" -lt 20971520 ]; then
      echo "boat-rust-tools: only $((free / 1048576)) GiB free on this disk: a full build or test run may fill it" >&2
    fi
  fi
fi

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
command -v zstd >/dev/null 2>&1 || apt_missing="$apt_missing zstd"
if [ -n "$apt_missing" ]; then
  no_mold=""
  case "$apt_missing" in *mold*) no_mold="; without mold, links stay on rustc's own linker" ;; esac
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
      || echo "boat-rust-tools:$apt_missing did not install$no_mold" >&2
  else
    echo "boat-rust-tools: not root and no passwordless sudo,$apt_missing not installed$no_mold" >&2
  fi
fi
# mold and zstd are optional; rsync is not: pill/scripts/home-rust puts every source
# after the first in place with it.
if ! command -v rsync >/dev/null 2>&1; then
  echo "boat-rust-tools: rsync is missing and did not install; pill/scripts/home-rust needs it (install rsync, then run this again)" >&2
  exit 1
fi

if [ "$(sccache --version 2>/dev/null)" != "sccache $SCCACHE_VERSION" ]; then
  name="sccache-v$SCCACHE_VERSION-$arch-unknown-linux-musl"
  tgz="$(fetch "https://github.com/mozilla/sccache/releases/download/v$SCCACHE_VERSION/$name.tar.gz" "$sccache_sum")"
  tar -xzf "$tgz" -C "$bin" --strip-components=1 "$name/sccache"
  rm -f "$tgz"
fi

if [ "$(cargo-nextest nextest --version 2>/dev/null | awk 'NR == 1 {print $2}')" != "$NEXTEST_VERSION" ]; then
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

# What later steps run. cargo may be where env.sh's `. ~/.cargo/env` finds it.
have() { command -v "$1" >/dev/null 2>&1 || [ -x "${CARGO_HOME:-$HOME/.cargo}/bin/$1" ]; }
for t in cargo rustc zstd; do
  have "$t" || echo "boat-rust-tools: $t is not installed; a step that runs it will fail" >&2
done
lacking=""
for t in ${PILL_RUST_TOOLS_REQUIRE:-}; do have "$t" || lacking="$lacking $t"; done
if [ -n "$lacking" ]; then
  echo "boat-rust-tools: required (PILL_RUST_TOOLS_REQUIRE) and not installed:$lacking" >&2
  exit 1
fi

echo "boat-rust-tools: $(mold --version 2>/dev/null | awk 'NR == 1' || true); $(rsync --version 2>/dev/null | awk 'NR == 1' || true); $(sccache --version); $(cargo-nextest nextest --version | awk 'NR == 1')"
