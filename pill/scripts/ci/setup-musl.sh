#!/usr/bin/env bash
# Puts the C and C++ compiler a Linux release build uses in place: the
# node's Linux programs (pill-node, pill-shim) are static musl binaries
# (x86_64-unknown-linux-musl, aarch64-unknown-linux-musl;
# wiki ops/distribution/*), and some of their crates compile C (ring,
# libsqlite3-sys, libgit2-sys, libz-sys, blake3) and C++ (luau0-src, under
# mlua), which a static musl build needs a musl C library and a static C++
# library for. Ubuntu's musl-tools (musl-gcc) has no C++ library at all.
#
#   bash pill/scripts/ci/setup-musl.sh                  install (or find) it; print its folder
#   bash pill/scripts/ci/setup-musl.sh --env <target>   the same, then print <target>'s settings
#   bash pill/scripts/ci/setup-musl.sh --dir            print its folder; install nothing
#   bash pill/scripts/ci/setup-musl.sh --env-only <target>   <target>'s settings; install nothing
#
# The compiler is Zig (ziglang.org's release tarball for this host, x86_64 or
# aarch64, pinned below by version and SHA-256): `zig cc` and `zig c++`
# compile C and C++ for x86_64-linux-musl and aarch64-linux-musl from either
# host, against Zig's own musl and libc++, and link Rust's musl targets
# statically. Its folder holds four wrappers per target, in bin/:
# <arch>-linux-musl-cc (C, and the link), <arch>-linux-musl-c++,
# <arch>-linux-musl-ar and <arch>-linux-musl-ranlib.
#
# --env <target> prints, one KEY=VALUE a line, what cargo and cc-rs take for
# that target (build-release.sh exports each):
#   CC_<t> CXX_<t> AR_<t> RANLIB_<t>   the wrappers (t: the target, _ for -)
#   CXXSTDLIB_<t>=c++                  C++ crates link Zig's libc++
#   CARGO_TARGET_<T>_LINKER            the cc wrapper (T: t in capitals)
#   PILL_MUSL_TOOLCHAIN                the folder (remapped out of the C)
#
# Installed once under ${PILL_MUSL_CACHE_DIR:-$HOME/.cache/pill-musl-toolchain},
# in a folder named by the version, the host's arch and the pin: the tarball
# is checked against its SHA-256 before it is unpacked (a mismatch installs
# nothing and fails), unpacked and given its wrappers in a scratch folder
# beside it, and moved into place in one step, so a folder that is there is
# whole. Run again, an installed folder is used as it is (no network). The
# folder is named by its physical path (symlinks resolved, as Zig finds its
# own lib/ through /proc/self/exe, so build-release.sh's /musl map matches
# what the compiler writes), and one whose path holds anything but letters,
# digits and . _ / + @ - is refused: it goes into the wrappers and into
# CC_<t>, which cc-rs splits on whitespace. Works
# as root in a bare container (release.yml's ubuntu:22.04) and as any user on
# a runner, a Home Sandbox VM or a boat.dev sandbox; needs curl (or a warm
# cache), tar and xz.
#
# PILL_MUSL_ZIG_URL fetches the tarball from elsewhere (a mirror): it is still
# checked against the pin. Under GitHub Actions the folder is also handed to
# later steps (PILL_MUSL_TOOLCHAIN in GITHUB_ENV).
set -euo pipefail

ZIG_VERSION=0.17.1
# --dir and --env-only say where this arch's would be on any host (a plan
# on a Mac); only Linux installs it.
case "$(uname -m)" in
  x86_64) host=x86_64 zig_sum=3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a ;;
  aarch64 | arm64) host=aarch64 zig_sum=a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795 ;;
  *) echo "setup-musl.sh: Linux x86_64 or aarch64 only, not $(uname -sm)" >&2; exit 2 ;;
esac
name="zig-$host-linux-$ZIG_VERSION"
url="${PILL_MUSL_ZIG_URL:-https://ziglang.org/download/$ZIG_VERSION/$name.tar.xz}"

mode=install target=""
case "${1:-}" in
  '') ;;
  --dir) [ "$#" -eq 1 ] || { echo "usage: setup-musl.sh [--dir | --env <target> | --env-only <target>]" >&2; exit 2; }; mode=dir ;;
  --env | --env-only)
    [ "$#" -eq 2 ] || { echo "usage: setup-musl.sh [--dir | --env <target> | --env-only <target>]" >&2; exit 2; }
    mode="${1#--}" target="$2"
    case "$target" in
      x86_64-unknown-linux-musl | aarch64-unknown-linux-musl) ;;
      *) echo "setup-musl.sh: $1 takes x86_64-unknown-linux-musl or aarch64-unknown-linux-musl, not $target" >&2; exit 2 ;;
    esac
    ;;
  *) echo "usage: setup-musl.sh [--dir | --env <target> | --env-only <target>]" >&2; exit 2 ;;
esac

cache="${PILL_MUSL_CACHE_DIR:-${HOME:?setup-musl.sh: HOME is not set}/.cache/pill-musl-toolchain}"
# A path's trailing / would be kept in every path printed (and remapped).
while [ "${#cache}" -gt 1 ] && [ "${cache%/}" != "$cache" ]; do cache="${cache%/}"; done
case "$cache" in /*) ;; *) cache="$(pwd)/$cache" ;; esac
# The physical path: the nearest folder above it that is there, its links
# resolved (cd -P), and the rest (not made yet) as given.
physical() { # absolute path
  local p="$1" rest=""
  while [ ! -d "${p:-/}" ]; do rest="/${p##*/}$rest"; p="${p%/*}"; done
  p="$(cd -P "${p:-/}" && pwd -P)" || return 1
  [ "$p" != / ] || p=""
  printf '%s%s' "$p" "$rest"
}
cache="$(physical "$cache")"
dir="$cache/$name-${zig_sum:0:16}"
case "$dir" in
  *[!A-Za-z0-9._/+@-]*)
    echo "setup-musl.sh: the toolchain's folder '$dir' holds a space or another character a compiler setting cannot carry; set PILL_MUSL_CACHE_DIR to a plain path (letters, digits and . _ / + @ -)" >&2
    exit 2
    ;;
esac

if [ "$mode" = dir ]; then
  printf '%s\n' "$dir"
  exit 0
fi

# One wrapper: `zig <tool>` for <arch>-linux-musl, with what Zig refuses of
# what cc-rs and rustc give it taken out: cc-rs, taking zig cc for clang,
# adds --target=<rust triple>, which Zig does not know (-target is set
# here); rustc gives aarch64 links -Wl,--fix-cortex-a53-843419, which Zig's
# linker refuses, and every link -Wl,-O1, which it warns of and ignores;
# and x86_64's -static-pie, which Zig takes as -static (no ASLR), is said as
# Zig hears it: -static -pie, a static-pie binary as rustc meant.
# Accepted, and said in wiki ops/distribution/*: aarch64's programs go
# without the Cortex-A53 erratum 843419 workaround (every Cortex-A53,
# r0p0-r0p4, unless the part sets REVIDR bit 8; never a cloud server's —
# Graviton, Ampere, Cobalt and Axion cores are Neoverse), and rustc links
# aarch64 musl -static -no-pie (no ASLR for the program itself), as it
# asks for that target.
# The C library and start files are Zig's musl: rustc's musl targets are
# linked with -C link-self-contained=no (build-release.sh), or its own
# crt1.o and Zig's would both define _start. Zig's caches live in the
# toolchain's folder unless ZIG_GLOBAL_CACHE_DIR or ZIG_LOCAL_CACHE_DIR is
# set already (a read-only, prebuilt toolchain), never the user's own.
write_wrapper() { # path tool zig-target
  local f="$1" tool="$2" zt="$3"
  {
    printf '#!/bin/sh\n'
    printf '# %s: zig %s for %s (pill/scripts/ci/setup-musl.sh, Zig %s).\n' "${f##*/}" "$tool" "$zt" "$ZIG_VERSION"
    printf ': "${ZIG_GLOBAL_CACHE_DIR:=%s/cache}"\n' "$dir"
    printf ': "${ZIG_LOCAL_CACHE_DIR:=%s/cache}"\n' "$dir"
    printf 'export ZIG_GLOBAL_CACHE_DIR ZIG_LOCAL_CACHE_DIR\n'
    if [ "$tool" = ar ] || [ "$tool" = ranlib ]; then
      printf 'exec "%s/zig/zig" %s "$@"\n' "$dir" "$tool"
    else
      cat <<'FILTER'
for a do
  shift
  case "$a" in
    --target=* | -target=* | -Wl,--fix-cortex-a53-843419 | -Wl,-O1) ;;
    -static-pie) set -- "$@" -static -pie ;;
    *) set -- "$@" "$a" ;;
  esac
done
FILTER
      printf 'exec "%s/zig/zig" %s -target %s "$@"\n' "$dir" "$tool" "$zt"
    fi
  } >"$f"
  chmod 755 "$f"
}

# --env <target>'s lines (--env-only prints them alone, for a plan).
print_env() {
  local a="${target%%-*}" t="${target//-/_}" T
  T="$(printf '%s' "$t" | tr '[:lower:]' '[:upper:]')"
  printf 'CC_%s=%s\n' "$t" "$dir/bin/$a-linux-musl-cc"
  printf 'CXX_%s=%s\n' "$t" "$dir/bin/$a-linux-musl-c++"
  printf 'AR_%s=%s\n' "$t" "$dir/bin/$a-linux-musl-ar"
  printf 'RANLIB_%s=%s\n' "$t" "$dir/bin/$a-linux-musl-ranlib"
  printf 'CXXSTDLIB_%s=c++\n' "$t"
  printf 'CARGO_TARGET_%s_LINKER=%s\n' "$T" "$dir/bin/$a-linux-musl-cc"
  printf 'PILL_MUSL_TOOLCHAIN=%s\n' "$dir"
}
if [ "$mode" = env-only ]; then
  print_env
  exit 0
fi

[ "$(uname -s)" = Linux ] || { echo "setup-musl.sh: Linux x86_64 or aarch64 only, not $(uname -sm)" >&2; exit 2; }
if [ ! -f "$dir/.pill-musl-ok" ]; then
  for tool in curl tar xz sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || { echo "setup-musl.sh: $tool is not here to install Zig $ZIG_VERSION" >&2; exit 1; }
  done
  mkdir -p "$cache"
  scratch="$(mktemp -d "$cache/.install.XXXXXX")" || exit 1
  [ -n "$scratch" ] || exit 1
  trap 'rm -rf "$scratch"' EXIT
  echo "setup-musl.sh: fetching Zig $ZIG_VERSION ($host) from $url" >&2
  curl --proto '=https,file' --tlsv1.2 -fsSL --retry 3 -o "$scratch/$name.tar.xz" "$url" \
    || { echo "setup-musl.sh: download failed: $url; nothing installed" >&2; exit 1; }
  got="$(sha256sum "$scratch/$name.tar.xz" | awk '{print $1}')"
  if [ "$got" != "$zig_sum" ]; then
    echo "setup-musl.sh: SHA-256 mismatch for $url: got $got, pinned $zig_sum; nothing installed" >&2
    exit 1
  fi
  mkdir "$scratch/root" "$scratch/root/zig" "$scratch/root/bin" "$scratch/root/cache"
  tar -xJf "$scratch/$name.tar.xz" -C "$scratch/root/zig" --strip-components=1 --no-same-owner
  [ -x "$scratch/root/zig/zig" ] || { echo "setup-musl.sh: $name.tar.xz holds no zig; nothing installed" >&2; exit 1; }
  # The wrappers name the folder's final path, not the scratch one.
  for a in x86_64 aarch64; do
    write_wrapper "$scratch/root/bin/$a-linux-musl-cc" cc "$a-linux-musl"
    write_wrapper "$scratch/root/bin/$a-linux-musl-c++" c++ "$a-linux-musl"
    write_wrapper "$scratch/root/bin/$a-linux-musl-ar" ar "$a-linux-musl"
    write_wrapper "$scratch/root/bin/$a-linux-musl-ranlib" ranlib "$a-linux-musl"
  done
  printf 'zig %s %s %s\n' "$ZIG_VERSION" "$host" "$zig_sum" >"$scratch/root/.pill-musl-ok"
  # In one step; one that lost a race to another install keeps the other's.
  if ! mv -T "$scratch/root" "$dir" 2>/dev/null; then
    [ -f "$dir/.pill-musl-ok" ] || { echo "setup-musl.sh: could not put Zig in $dir" >&2; exit 1; }
  fi
  rm -rf "$scratch"
  trap - EXIT
fi
[ "$(cat "$dir/.pill-musl-ok")" = "zig $ZIG_VERSION $host $zig_sum" ] \
  || { echo "setup-musl.sh: $dir is not Zig $ZIG_VERSION ($host, $zig_sum); remove it and run again" >&2; exit 1; }
[ -z "${GITHUB_ENV:-}" ] || printf 'PILL_MUSL_TOOLCHAIN=%s\n' "$dir" >>"$GITHUB_ENV"

if [ "$mode" = install ]; then
  echo "setup-musl.sh: Zig $("$dir/zig/zig" version) in $dir" >&2
  printf '%s\n' "$dir"
  exit 0
fi
print_env
