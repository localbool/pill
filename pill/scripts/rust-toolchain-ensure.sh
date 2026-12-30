#!/usr/bin/env bash
# Puts the toolchain rust-toolchain.toml pins in place, whole, before cargo
# first runs on a Linux build sandbox (a boat.dev sandbox of Pill's own
# job_start, a Home Sandbox VM of pill/scripts/home-rust, or any build box).
# boat-rust-tools.sh runs it last; it can run alone too:
#
#   bash pill/scripts/rust-toolchain-ensure.sh
#
# Why: a boat.dev sandbox can come up with the pinned toolchain half
# installed in its system rustup home (/usr/local/rustup). The first cargo
# run then has rustup "recover from a partially installed toolchain", which
# fails ("could not rename 'component' file ... Directory not empty (os
# error 39)", "failed to install component: 'rust-std-...', detected
# conflict"), and every cargo run fails before it compiles anything.
#
# A toolchain that is whole (rustc, cargo and each pinned component answer,
# and rustc can build on std: it builds a one-line static library) is left
# as it is, with no download. Otherwise it is installed (`rustup toolchain install`,
# --profile minimal, --no-self-update as pill/scripts/ci/setup-rust.sh says
# why, with the pinned components); when that fails or leaves it not whole,
# the toolchain is removed (`rustup toolchain uninstall`, then its folders
# and update hash directly, in case the uninstall fails on the same
# conflict), rustup's tmp folder and partial downloads are cleared, and it is
# installed again, up to three tries in all. A removal that fails (a rustup
# home this job cannot write) is said and the tries go on; rustup's tmp and
# downloads folders are cleared only in a rustup home (one with toolchains/),
# so a RUSTUP_HOME set to $HOME or / never has its tmp emptied.
#
# The toolchain is RUSTUP_TOOLCHAIN when set (as CI's workflows set it),
# else rust-toolchain.toml's channel. The file's components are pinned only
# when its channel is the toolchain: a RUSTUP_TOOLCHAIN overrides the whole
# file, as it does for rustup, so CI's toolchain (setup-rust.sh's, with no
# components) is whole as it is and nothing is installed over it. A path
# toolchain in RUSTUP_TOOLCHAIN (one with a '/') is left to rustup, untouched.
# Any other name that is not a plain toolchain name is refused (exit 2)
# before anything is removed. With no rustup it says so and does nothing
# (cargo, if any, is the box's own); with no rust-toolchain.toml and no
# RUSTUP_TOOLCHAIN, likewise. A toolchain that
# is still not whole after three tries fails it (exit 1), saying so: cargo
# would fail anyway, later and less clearly. Safe to run again. Bash 3.2 too.
# PILL_RUST_TOOLCHAIN_FILE names another rust-toolchain.toml, for tests.
set -euo pipefail

say() { echo "rust-toolchain-ensure: $*" >&2; }

if ! command -v rustup >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091 # rustup's own, on a box that installed it
  . "$HOME/.cargo/env"
fi
if ! command -v rustup >/dev/null 2>&1; then
  say "no rustup here; the toolchain is left to the box"
  exit 0
fi

here="${BASH_SOURCE[0]%/*}"
[ "$here" != "${BASH_SOURCE[0]}" ] || here=.
file="${PILL_RUST_TOOLCHAIN_FILE:-$here/../../rust-toolchain.toml}"

toolchain="${RUSTUP_TOOLCHAIN:-}"
components=""
if [ -z "$toolchain" ] && [ -f "$file" ]; then
  toolchain="$(sed -n "s/^[[:space:]]*channel[[:space:]]*=[[:space:]]*[\"']\([^\"']*\)[\"'].*/\1/p" "$file" | head -n 1)"
  # components = ["rustfmt", "clippy"], on one line; the file's channel's only.
  components="$(sed -n 's/^[[:space:]]*components[[:space:]]*=[[:space:]]*\[\([^]]*\)\].*/\1/p' "$file" | head -n 1 | tr -d "\"' " | tr ',' ' ')"
fi
if [ -z "$toolchain" ]; then
  say "no RUSTUP_TOOLCHAIN and no channel in $file; nothing to put in place"
  exit 0
fi
# A path toolchain (RUSTUP_TOOLCHAIN=/opt/rust/x): rustup's to resolve, not
# a folder under the rustup home to check or remove.
case "$toolchain" in
  */*) say "toolchain '$toolchain' is a path; left to rustup"; exit 0 ;;
esac
# Names only: they become folder names under the rustup home, removed below.
case "$toolchain" in
  [A-Za-z0-9]*) ;;
  *) say "refusing toolchain name '$toolchain'"; exit 2 ;;
esac
case "$toolchain" in *[!A-Za-z0-9._-]*) say "refusing toolchain name '$toolchain'"; exit 2 ;; esac
for c in $components; do
  case "$c" in *[!A-Za-z0-9._-]* | '') say "refusing component name '$c' in $file"; exit 2 ;; esac
done

home="$(RUSTUP_AUTO_INSTALL=0 rustup show home 2>/dev/null || true)"
[ -n "$home" ] || home="${RUSTUP_HOME:-$HOME/.rustup}"
host="$(RUSTUP_AUTO_INSTALL=0 rustup show 2>/dev/null | sed -n 's/^[Dd]efault host:[[:space:]]*//p' | head -n 1 || true)"
if [ -z "$host" ]; then
  case "$(uname -m 2>/dev/null)" in
    x86_64 | amd64) host=x86_64-unknown-linux-gnu ;;
    aarch64 | arm64) host=aarch64-unknown-linux-gnu ;;
  esac
fi
case "$host" in *[!A-Za-z0-9._-]*) host= ;; esac

probe="$(mktemp -d "${TMPDIR:-/tmp}/pill-toolchain-probe.XXXXXX")"
trap 'rm -rf "$probe"' EXIT
printf 'pub fn probe() -> usize { std::mem::size_of::<String>() }\n' >"$probe/probe.rs"

whole() { # the toolchain, its pinned components and std all answer
  RUSTUP_AUTO_INSTALL=0 rustup run "$toolchain" rustc --version >/dev/null 2>&1 || return 1
  RUSTUP_AUTO_INSTALL=0 rustup run "$toolchain" cargo --version >/dev/null 2>&1 || return 1
  # A static library takes in every std rlib and runs no linker: metadata
  # alone would be read from libstd's .so and pass with its rlibs gone.
  RUSTUP_AUTO_INSTALL=0 rustup run "$toolchain" rustc --edition 2021 --crate-type staticlib \
    -o "$probe/libprobe.a" "$probe/probe.rs" >/dev/null 2>&1 || return 1
  local installed c
  installed="$(RUSTUP_AUTO_INSTALL=0 rustup component list --toolchain "$toolchain" --installed 2>/dev/null)" || return 1
  for c in $components; do
    # A here-string: a pipe grep -q closes early reads as a component left
    # out under pipefail, and the whole toolchain would be removed.
    grep -Eq "^$c(-|\$| )" <<<"$installed" || return 1
  done
}

remove() { # the toolchain, however broken, and what rustup left mid-install
  rustup toolchain uninstall "$toolchain" >&2 2>&1 || say "rustup could not uninstall $toolchain; removing its folders"
  local name
  # A failed rm (a rustup home this job cannot write) must not end the
  # script under set -e: the check below says so and the tries go on.
  for name in "$toolchain" ${host:+"$toolchain-$host"}; do
    if [ -e "$home/toolchains/$name" ] || [ -L "$home/toolchains/$name" ]; then rm -rf "$home/toolchains/$name" || true; fi
    rm -f "$home/update-hashes/$name" || true
  done
  # tmp and downloads are cleared only in a real rustup home: a RUSTUP_HOME
  # set to $HOME or / must not empty $HOME/tmp or /tmp.
  if [ ! -d "$home/toolchains" ] || [ -L "$home/toolchains" ]; then
    say "$home has no toolchains folder; not a rustup home, its tmp is left alone"
  else
    if [ -d "$home/tmp" ] && [ ! -L "$home/tmp" ]; then
      find "$home/tmp" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
    fi
    if [ -d "$home/downloads" ] && [ ! -L "$home/downloads" ]; then
      find "$home/downloads" -mindepth 1 -maxdepth 1 -name '*.partial' -exec rm -f {} + 2>/dev/null || true
    fi
  fi
  if [ -e "$home/toolchains/$toolchain" ] || { [ -n "$host" ] && [ -e "$home/toolchains/$toolchain-$host" ]; }; then
    say "could not remove $home/toolchains/$toolchain${host:+-$host} (not this job's to write?)"
  fi
}

if whole; then
  say "$toolchain is whole ($(rustup run "$toolchain" rustc --version 2>/dev/null))"
  exit 0
fi

args=(--profile minimal --no-self-update)
for c in $components; do args+=(--component "$c"); done
try=1
while [ "$try" -le 3 ]; do
  if rustup toolchain install "$toolchain" "${args[@]}" >&2 && whole; then
    say "$toolchain installed whole on try $try ($(rustup run "$toolchain" rustc --version 2>/dev/null))"
    exit 0
  fi
  say "$toolchain is not whole after try $try; removing it to install it again"
  remove
  try=$((try + 1))
done
say "$toolchain is still not whole after 3 tries; cargo cannot build here (rustup home $home)"
exit 1
