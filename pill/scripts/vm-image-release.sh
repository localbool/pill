#!/usr/bin/env bash
# The Isolated VM's guest image for a Redpill release,
# built once per content and re-packed for every release after: what
# pill/scripts/pill-redpill-release runs. The image's own build is
# pill/crates/node/vm/image/build.sh (and kernel/build-kernel.sh); a stable
# release builds it in CI (.github/workflows/vm-image.yml).
#
#   vm-image-release.sh key <repo> <arch>
#       The content key of <arch>'s image (16 hex digits): a SHA-256 over
#       the SHA-256 of every file Git keeps (tracked, and untracked but not
#       ignored; in a copy with no Git, every file but vm/image/out/ and
#       target/) of what the image is made from: pill/crates/node/vm/image/
#       (the kernel's pin and config, the Debian locks, the init, build.sh),
#       the guest agent (pill/crates/node/vm/guest/), the wire it shares
#       with the node (pill/crates/node/vm/wire/) and the protocol it
#       speaks (what rustc compiles of pill/crates/proto: its Cargo.toml,
#       its src/ and the price book its usage.rs includes, never its
#       tests), the workspace's pill/Cargo.toml (what the protocol
#       inherits), pill/crates/node's Cargo.toml and Cargo.lock, and
#       rust-toolchain.toml. The same key with Git or
#       without, and the same key, the same image: a release whose key is
#       unchanged re-packs the image it has instead of building again.
#
#   vm-image-release.sh kernel-key <repo> <arch>
#       The content key of <arch>'s kernel alone, the same way: over
#       pill/crates/node/vm/image/kernel/ (its pin, fetch and config). A
#       release whose image key changed (the guest agent, the protocol, a
#       lock) and whose kernel key did not builds the root again and takes
#       the kernel it built before: minutes, not the kernel's quarter hour.
#
#   vm-image-release.sh key-paths
#       What key covers, one path a line, under the repository.
#
#   vm-image-release.sh build --arch <a> --version <v> --key <k> --kernel-key <kk> --out <file> [--cache <dir>] [--rebuild]
#       On Linux, in pill/: the image's parts (vmlinux, x86_64's bzImage,
#       rootfs.img, manifest.json, kernel-source.json, rootfs-source.json)
#       from <cache>/<a>-<k> when it has them; else built with build.sh,
#       its kernel from <cache>/kernel-<a>-<kk> when that has one (else
#       build-kernel.sh builds it there), and kept there. --rebuild builds
#       both anyway. Each arch's newest two images and newest two kernels
#       stay in <cache> (the ones used now among them), the rest go. The
#       parts are packed into <file> (a .tar.gz) with <file>.sha256 beside
#       it. <cache> is PILL_VM_IMAGE_CACHE, else ~/.cache/pill-vm-image.
#       (Tests: PILL_VM_BUILD_KERNEL and PILL_VM_BUILD_IMAGE stand in for
#       build-kernel.sh and build.sh.)
#
#   vm-image-release.sh repack --parts <dir> --version <v> --arch <a> --out <dir> [--epoch <s>] [--key <k>]
#       The release's two files from the parts: manifest.json naming <v>
#       (what `pill-node vm image install --release` checks against the
#       release), pill-vm-image-v<v>-linux-<a>.tar.gz and
#       pill-vm-source-v<v>-linux-<a>.json, as build.sh writes them; with
#       --key, the source file names the image's content key too (image_key),
#       so whoever is handed the two files knows which inputs they are of.
#       Seconds, not the build's minutes. GNU tar (tar, else gtar) packs the root
#       sparse, in its old format, which pill-node's unpacker reads; with
#       only macOS's bsdtar every entry is a plain file (pill-node unpacks
#       its zeros sparse all the same).
#
#   vm-image-release.sh parts-ok <dir> <arch>
#       Exit 0 when <dir> holds every part of an <arch> image, each the sum
#       its manifest names.
set -euo pipefail
export LC_ALL=C

die() { echo "vm-image-release.sh: $*" >&2; exit 2; }
fail() { echo "vm-image-release.sh: $*" >&2; exit 1; }

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }
sha256_stdin() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'; else shasum -a 256 | awk '{print $1}'; fi; }

check_arch() { case "$1" in aarch64 | x86_64) ;; *) die "--arch aarch64 or x86_64, not $1" ;; esac; }

# The paths an image is made from, under the repository, and the paths its
# kernel alone is made from (among them).
#
# Of pill-proto, what the guest agent is compiled from, and no less: build.sh
# runs `cargo build -p pill-vm-guest` in pill/crates/node's workspace;
# pill-vm-guest and pill-vm-wire each depend on pill-proto, a crate with no
# feature and no build script, whose lib.rs names every module without a cfg.
# So rustc reads the whole of src/, though the agent calls vm.rs alone, and
# one file outside it: usage.rs's include_str!("../../../providers/prices.json").
# No single module can be left out while that is one crate. tests/ and
# fixtures/ are its tests' alone, as is pill/Cargo.lock its own workspace's
# (the agent is locked by pill/crates/node/Cargo.lock).
# pill/scripts/tests/vm-image-key.sh holds this to the sources, and with
# --dep-info to what rustc says it read.
KEY_PATHS="pill/crates/node/vm/image pill/crates/node/vm/guest pill/crates/node/vm/wire pill/crates/proto/Cargo.toml pill/crates/proto/src pill/providers/prices.json pill/Cargo.toml pill/crates/node/Cargo.toml pill/crates/node/Cargo.lock rust-toolchain.toml"
KERNEL_KEY_PATHS="pill/crates/node/vm/image/kernel"
# Raised when what the keys cover, how they are worked out, or how the
# parts are laid out, changes.
KEY_FORMAT=4

# Each file's SHA-256, one line each in the order of the paths on stdin
# (one a line, under <repo>): one sha256sum (or shasum) for them all.
sums_of() { # repo
  local tool=(sha256sum)
  command -v sha256sum >/dev/null 2>&1 || tool=(shasum -a 256)
  # A name with a backslash or a newline is written with a leading
  # backslash; the sum is the line's first 64 characters after it.
  (cd "$1" && tr '\n' '\0' | xargs -0 "${tool[@]}") | sed 's/^\\//' | cut -c1-64
}

content_key() { # repo arch what paths
  local repo="$1" arch="$2" what="$3" paths="$4" path sum list sums
  check_arch "$arch"
  [ -d "$repo" ] || die "key: no such folder $repo"
  if (cd "$repo" && git rev-parse --is-inside-work-tree >/dev/null 2>&1); then
    # shellcheck disable=SC2086 # one path a word
    list="$(cd "$repo" && git ls-files -co --exclude-standard -- $paths | LC_ALL=C sort -u)" \
      || fail "key: git ls-files failed in $repo"
  else
    # A copy with no Git (a sandbox's): every file there, but a build's
    # output (vm/image/out/) and target/, which a checkout's .gitignore
    # leaves out.
    local p
    # shellcheck disable=SC2086 # one path a word
    list="$(cd "$repo" && for p in $paths; do if [ -e "$p" ]; then find "$p" -type f ! -path '*/vm/image/out/*' ! -path '*/target/*'; fi; done | LC_ALL=C sort -u)"
  fi
  # Each file's content as it is on disk now (a tree with changes too),
  # by its SHA-256 alone, Git or no Git: the same key either way.
  list="$(while IFS= read -r path; do if [ -f "$repo/$path" ]; then echo "$path"; fi; done <<<"$list")"
  [ -n "$list" ] || fail "key: none of $paths is in $repo"
  sums="$(sums_of "$repo" <<<"$list")" || fail "key: the files under $repo could not be read"
  [ "$(wc -l <<<"$sums")" -eq "$(wc -l <<<"$list")" ] || fail "key: a file under $repo could not be read"
  {
    echo "pill-vm-$what key $KEY_FORMAT"
    echo "arch $arch"
    # Line by line, the two lists side by side (no /dev/fd: a sandbox may
    # have none for <(...)).
    while IFS= read -r path <&3 && IFS= read -r sum <&4; do echo "$sum $path"; done 3<<<"$list" 4<<<"$sums"
  } | sha256_stdin | cut -c1-16
}

image_key() { content_key "$1" "$2" image "$KEY_PATHS"; }
kernel_key() { content_key "$1" "$2" kernel "$KERNEL_KEY_PATHS"; }

# The parts of an <arch> image, as build.sh writes them into its --out.
parts_of() { # arch
  if [ "$1" = x86_64 ]; then echo "manifest.json vmlinux bzImage rootfs.img kernel-source.json rootfs-source.json"
  else echo "manifest.json vmlinux rootfs.img kernel-source.json rootfs-source.json"; fi
}

parts_ok() { # dir arch
  local dir="$1" arch="$2" part want
  for part in $(parts_of "$arch"); do [ -f "$dir/$part" ] || return 1; done
  command -v jq >/dev/null 2>&1 || fail "jq is needed"
  [ "$(jq -r '.arch // empty' "$dir/manifest.json" 2>/dev/null)" = "$arch" ] || return 1
  for part in vmlinux:kernel_sha256 rootfs.img:rootfs_sha256 bzImage:bzimage_sha256; do
    [ -f "$dir/${part%%:*}" ] || continue
    want="$(jq -r --arg k "${part#*:}" '.[$k] // empty' "$dir/manifest.json")"
    [ -n "$want" ] && [ "$(sha256_of "$dir/${part%%:*}")" = "$want" ] || return 1
  done
}

# The files build-kernel.sh leaves in its --out, which build.sh --kernel
# takes; a kernel kept in the cache has their sums beside them too.
kernel_parts_of() { # arch
  if [ "$1" = x86_64 ]; then echo "vmlinux bzImage kernel.config kernel-source.json"
  else echo "vmlinux kernel.config kernel-source.json"; fi
}

kernel_ok() { # dir arch
  local dir="$1" arch="$2" part want
  [ -f "$dir/kernel.sha256" ] || return 1
  for part in $(kernel_parts_of "$arch"); do
    [ -f "$dir/$part" ] || return 1
    want="$(awk -v n="$part" '$2 == n { print $1 }' "$dir/kernel.sha256")"
    [ -n "$want" ] && [ "$(sha256_of "$dir/$part")" = "$want" ] || return 1
  done
}

# GNU tar where there is one (tar on Linux; gtar beside macOS's bsdtar),
# else tar. --version is read whole, then matched: no early-closed pipe
# under pipefail.
is_gnu_tar() { [[ "$("$1" --version 2>/dev/null)" == *'GNU tar'* ]]; }
tar_bin() {
  if is_gnu_tar tar; then echo tar
  elif is_gnu_tar gtar; then echo gtar
  else echo tar; fi
}
TAR="$(tar_bin)"
gnu_tar() { is_gnu_tar "$TAR"; }

# A copy that keeps a sparse file sparse where cp can (GNU cp).
copy_sparse() { cp --sparse=always "$1" "$2" 2>/dev/null || cp "$1" "$2"; }

# Keeps the newest two of <cache>/<prefix>* (the one named <keep> among
# them, whatever its age), and removes the rest; a .part is left alone.
prune() { # cache prefix keep
  local d
  # shellcheck disable=SC2012 # names this script made: no newlines
  { ls -1dt "$1/$2"* 2>/dev/null || true; } | { grep -v '\.part$' || true; } | { grep -vxF "$1/$2$3" || true; } | tail -n +2 \
    | while IFS= read -r d; do rm -rf "$d"; done
}

repack() {
  local parts="" version="" arch="" out="" key="" epoch="${SOURCE_DATE_EPOCH:-0}"
  while [ $# -gt 0 ]; do
    case "$1" in
      --parts) parts="$2"; shift 2 ;;
      --version) version="${2#v}"; shift 2 ;;
      --arch) arch="$2"; shift 2 ;;
      --out) out="$2"; shift 2 ;;
      --epoch) epoch="$2"; shift 2 ;;
      --key) key="$2"; shift 2 ;;
      *) die "repack: unknown argument $1" ;;
    esac
  done
  if [ -z "$parts" ] || [ -z "$version" ] || [ -z "$arch" ] || [ -z "$out" ]; then die "repack --parts <dir> --version <v> --arch <a> --out <dir>"; fi
  check_arch "$arch"
  [[ "$version" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]] || die "repack: --version $version is not a plain name"
  [[ "$epoch" =~ ^[0-9]+$ ]] || die "repack: --epoch is seconds, not $epoch"
  [ -z "$key" ] || [[ "$key" =~ ^[0-9a-f]{16}$ ]] || die "repack: --key is 16 hex digits, not $key"
  parts_ok "$parts" "$arch" || fail "repack: $parts does not hold a whole $arch image (each part as its manifest's sum)"
  mkdir -p "$out"
  local stage archive names part
  stage="$(mktemp -d "${TMPDIR:-/tmp}/pill-vm-repack.XXXXXX")"
  # shellcheck disable=SC2064 # the folder is fixed now
  trap "rm -rf '$stage'" EXIT
  for part in $(parts_of "$arch"); do
    [ "$part" = manifest.json ] && continue
    ln "$parts/$part" "$stage/$part" 2>/dev/null || cp "$parts/$part" "$stage/$part"
  done
  # The manifest names this release: pill-node refuses an image whose
  # version is not its release's. Everything else as built.
  jq --arg v "$version" '.version = $v' "$parts/manifest.json" >"$stage/manifest.json"
  archive="pill-vm-image-v$version-linux-$arch.tar.gz"
  names="$(parts_of "$arch" | tr ' ' '\n' | LC_ALL=C sort | tr '\n' ' ')"
  # shellcheck disable=SC2086 # one name a word
  if gnu_tar; then
    "$TAR" --sort=name --format=gnu --sparse --mtime="@$epoch" --owner=0 --group=0 --numeric-owner \
      -C "$stage" -cf - $names | gzip -n -9 >"$out/$archive"
  else
    # bsdtar: ustar holds no sparse map (and no AppleDouble files with
    # COPYFILE_DISABLE), so every entry is a plain file.
    COPYFILE_DISABLE=1 "$TAR" --format ustar --uid 0 --gid 0 --numeric-owner -C "$stage" -cf - $names | gzip -n -9 >"$out/$archive"
  fi
  jq -n --arg image "$archive" --arg key "$key" --arg sum "$(sha256_of "$out/$archive")" \
    --slurpfile kernel "$stage/kernel-source.json" --slurpfile rootfs "$stage/rootfs-source.json" \
    '{image: $image, image_sha256: $sum, kernel: $kernel[0], rootfs: $rootfs[0]} + (if $key == "" then {} else {image_key: $key} end)' \
    >"$out/pill-vm-source-v$version-linux-$arch.json"
  echo "$out/$archive"
}

build() {
  local arch="" version="" key="" kkey="" out="" cache="${PILL_VM_IMAGE_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/pill-vm-image}" rebuild=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --arch) arch="$2"; shift 2 ;;
      --version) version="${2#v}"; shift 2 ;;
      --key) key="$2"; shift 2 ;;
      --kernel-key) kkey="$2"; shift 2 ;;
      --out) out="$2"; shift 2 ;;
      --cache) cache="$2"; shift 2 ;;
      --rebuild) rebuild=1; shift ;;
      *) die "build: unknown argument $1" ;;
    esac
  done
  if [ -z "$arch" ] || [ -z "$version" ] || [ -z "$key" ] || [ -z "$kkey" ] || [ -z "$out" ]; then die "build --arch <a> --version <v> --key <k> --kernel-key <kk> --out <file>"; fi
  check_arch "$arch"
  [[ "$key" =~ ^[0-9a-f]{16}$ ]] || die "build: --key is 16 hex digits, not $key"
  [[ "$kkey" =~ ^[0-9a-f]{16}$ ]] || die "build: --kernel-key is 16 hex digits, not $kkey"
  local here image dir kdir build_kernel build_image part
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  image="$here/../crates/node/vm/image"
  build_kernel="${PILL_VM_BUILD_KERNEL:-$image/kernel/build-kernel.sh}"
  build_image="${PILL_VM_BUILD_IMAGE:-$image/build.sh}"
  mkdir -p "$cache"
  dir="$cache/$arch-$key"
  kdir="$cache/kernel-$arch-$kkey"
  if [ "$rebuild" = 0 ] && parts_ok "$dir" "$arch"; then
    echo "vm-image-release.sh: $arch image $key from the cache ($dir)" >&2
  else
    { [ -n "${PILL_VM_BUILD_IMAGE:-}" ] && [ -n "${PILL_VM_BUILD_KERNEL:-}" ]; } || [ "$(uname -s)" = Linux ] || fail "build: the image builds on Linux"
    if [ "$rebuild" = 0 ] && kernel_ok "$kdir" "$arch"; then
      echo "vm-image-release.sh: $arch kernel $kkey from the cache ($kdir); building the root alone" >&2
    else
      echo "vm-image-release.sh: building the $arch kernel ($kkey)" >&2
      rm -rf "$kdir.part"
      bash "$build_kernel" --arch "$arch" --out "$kdir.part"
      (cd "$kdir.part" && for part in $(kernel_parts_of "$arch"); do
        [ -f "$part" ] || { echo "vm-image-release.sh: build-kernel.sh left no $part" >&2; exit 1; }
        echo "$(sha256_of "$part") $part"
      done) >"$kdir.sha256.part" || fail "build: build-kernel.sh's $arch kernel is not whole"
      mv "$kdir.sha256.part" "$kdir.part/kernel.sha256"
      kernel_ok "$kdir.part" "$arch" || fail "build: build-kernel.sh's $arch kernel is not whole"
      rm -rf "$kdir"
      mv "$kdir.part" "$kdir"
    fi
    echo "vm-image-release.sh: building the $arch image ($key)" >&2
    local work
    work="$(mktemp -d "${TMPDIR:-/tmp}/pill-vm-build.XXXXXX")"
    # shellcheck disable=SC2064 # the folder is fixed now
    trap "rm -rf '$work'" EXIT
    bash "$build_image" --arch "$arch" --version "$version" --kernel "$kdir" --out "$work/out"
    rm -rf "$dir.part"
    mkdir -p "$dir.part"
    for part in $(parts_of "$arch"); do copy_sparse "$work/out/$part" "$dir.part/$part"; done
    parts_ok "$dir.part" "$arch" || fail "build: build.sh's $arch image does not hold what its manifest names"
    rm -rf "$dir"
    mv "$dir.part" "$dir"
  fi
  # Used now: the newest, whatever else is pruned.
  touch "$dir"
  [ ! -d "$kdir" ] || touch "$kdir"
  prune "$cache" "$arch-" "$key"
  prune "$cache" "kernel-$arch-" "$kkey"
  mkdir -p "$(dirname "$out")"
  # shellcheck disable=SC2046 # one part a word
  if gnu_tar; then "$TAR" --sparse -C "$dir" -czf "$out" $(parts_of "$arch")
  else "$TAR" -C "$dir" -czf "$out" $(parts_of "$arch"); fi
  echo "$(sha256_of "$out")  $(basename "$out")" >"$out.sha256"
}

case "${1:-}" in
  key) [ $# = 3 ] || die "key <repo> <arch>"; image_key "$2" "$3" ;;
  kernel-key) [ $# = 3 ] || die "kernel-key <repo> <arch>"; kernel_key "$2" "$3" ;;
  key-paths) [ $# = 1 ] || die "key-paths takes nothing"; tr ' ' '\n' <<<"$KEY_PATHS" ;;
  build) shift; build "$@" ;;
  repack) shift; repack "$@" ;;
  parts-ok) [ $# = 3 ] || die "parts-ok <dir> <arch>"; check_arch "$3"; parts_ok "$2" "$3" ;;
  -h | --help) sed -n '2,/^set -euo pipefail$/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//' ;;
  *) die "key, kernel-key, key-paths, build, repack or parts-ok (--help)" ;;
esac
