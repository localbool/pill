#!/usr/bin/env bash
# Puts the workflow's pinned toolchain (RUSTUP_TOOLCHAIN) in place for a CI
# job, with the components and targets it asks for, on any runner the
# workflows use:
#
#   bash pill/scripts/ci/setup-rust.sh [--component <name>]... [--target <triple>]...
#
# - GitHub's hosted runners (macos-15, ubuntu-*-arm): rustup in the runner
#   user's home; only the toolchain is installed.
# - A Boat CI VM (runs-on: boat*): a system rustup in /usr/local/cargo whose
#   home (/usr/local/rustup, RUSTUP_HOME in /etc/environment) belongs to the
#   image's own user. When the job cannot write it, the toolchain goes into a
#   rustup home of the job's own ($HOME/.rustup), run by the same rustup.
# - A bare container (release.yml's ubuntu:22.04): no rustup at all; rustup
#   is installed into $HOME (needs curl).
# - A boat.dev job_start sandbox (job_start(sandbox: {})): a system rustup in
#   /usr/local/cargo/bin and RUSTUP_HOME=/usr/local/rustup, both the job
#   user's, with CARGO_HOME unset; the toolchain goes into /usr/local/rustup
#   and `cargo install` into $HOME/.cargo/bin.
#
# rustup is never updated here (--no-self-update): a rustup outside the
# CARGO_HOME used (the sandbox's and a Boat CI VM's, in /usr/local/cargo)
# cannot update itself there and fails the install with "rustup is not
# installed at '$HOME/.cargo'", and CI wants the same rustup each run anyway.
#
# RUSTUP_HOME and CARGO_HOME are always handed to the later steps
# (GITHUB_ENV), so build-release.sh remaps exactly the homes the build used,
# and any directory a tool lands in goes on their PATH (GITHUB_PATH). Safe
# to run again.
set -euo pipefail

toolchain="${RUSTUP_TOOLCHAIN:?setup-rust.sh: RUSTUP_TOOLCHAIN (the pinned toolchain) is not set}"
components=()
targets=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --component) [ "$#" -ge 2 ] || { echo "setup-rust.sh: --component needs a value" >&2; exit 2; }; components+=("$2"); shift 2 ;;
    --target) [ "$#" -ge 2 ] || { echo "setup-rust.sh: --target needs a value" >&2; exit 2; }; targets+=("$2"); shift 2 ;;
    *) echo "usage: setup-rust.sh [--component <name>]... [--target <triple>]..." >&2; exit 2 ;;
  esac
done

set_env() { # NAME VALUE: for this script and the job's later steps
  export "$1=$2"
  [ -z "${GITHUB_ENV:-}" ] || printf '%s=%s\n' "$1" "$2" >>"$GITHUB_ENV"
}
add_path() { # DIR: first on PATH, here and in the job's later steps
  export PATH="$1:$PATH"
  [ -z "${GITHUB_PATH:-}" ] || printf '%s\n' "$1" >>"$GITHUB_PATH"
}
writable() { # DIR: it, or the nearest folder above it that exists, can be written
  local d="$1"
  while [ ! -e "$d" ]; do d="$(dirname "$d")"; done
  [ -w "$d" ]
}

rustup_home="${RUSTUP_HOME:-$HOME/.rustup}"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
if ! writable "$rustup_home"; then
  echo "setup-rust.sh: $rustup_home is not this job's to write; using $HOME/.rustup"
  rustup_home="$HOME/.rustup"
fi
if ! writable "$cargo_home"; then
  echo "setup-rust.sh: $cargo_home is not this job's to write; using $HOME/.cargo"
  cargo_home="$HOME/.cargo"
fi
mkdir -p "$rustup_home" "$cargo_home/bin"
set_env RUSTUP_HOME "$rustup_home"
set_env CARGO_HOME "$cargo_home"
# `cargo install` puts its programs here (tauri-cli in release.yml).
add_path "$cargo_home/bin"

if ! command -v rustup >/dev/null 2>&1; then
  command -v curl >/dev/null 2>&1 || { echo "setup-rust.sh: rustup is not installed and curl is not here to fetch it" >&2; exit 1; }
  init="$(mktemp)"
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 https://sh.rustup.rs -o "$init"
  sh "$init" -y --profile minimal --default-toolchain none --no-modify-path
  rm -f "$init"
fi

args=(--profile minimal --no-self-update)
for c in ${components[@]+"${components[@]}"}; do args+=(--component "$c"); done
for t in ${targets[@]+"${targets[@]}"}; do args+=(--target "$t"); done
rustup toolchain install "$toolchain" "${args[@]}"
rustc --version
cargo --version
