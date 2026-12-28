#!/usr/bin/env bash
# The prebuilt client WASM (client/app/src/deliverables/pdf/wasm) is built from
# crates/pdf-wasm on Boat and committed, so the app builds with no Rust
# toolchain. This keeps the copies honest without a build, on any machine:
#
#   bash crates/pdf-wasm/scripts/client-wasm-sources.sh          # print the
#                                                                 # fingerprint
#   bash crates/pdf-wasm/scripts/client-wasm-sources.sh --check  # fail when the
#       sources changed since the last sync (SOURCES no longer matches), a
#       prebuilt file is not the one SHA256SUMS names, SHA256SUMS does not
#       list exactly the prebuilt files (prebuilt_files below), or the map of
#       function names in symbols/ is not the one made with the module
#   bash crates/pdf-wasm/scripts/client-wasm-sources.sh --list   # the lines the
#       fingerprint is the hash of, to see what moved
#
# The fingerprint covers what the prebuilt files are made from: every file under
# src/ and assets/ (dot-files and *.rs.bk aside; assets/stamp-fonts/, which the
# build copies to fonts/, too), Cargo.toml, the whole Cargo.lock
# (the crate is a workspace of its own, so pill/'s manifest and lock are no
# part of it), a build.rs if there is one, and the repository's toolchain pin
# (../rust-toolchain.toml). Tests, scripts and docs are left out, and so are the
# flags verify.sh passes to cargo and wasm-bindgen: after a change to those run
# sync-client-wasm.sh (on Boat) and commit its output. pill/.cargo/config.toml
# is left out on purpose too: cargo reads it from here (it looks upward), but
# nothing in it reaches a wasm32 build today (SQLite's flags, which no crate
# here uses, and the Linux targets' linker). Add it to listing() if it ever
# sets something that does. sync-client-wasm.sh writes the fingerprint as
# SOURCES beside SHA256SUMS. Run from anywhere. Light: no build, no cargo, fine
# on a laptop (macOS: shasum when sha256sum is missing).
set -euo pipefail
pill_dir="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$pill_dir"
crate="crates/pdf-wasm"
dest="client/app/src/deliverables/pdf/wasm"
symbols="$crate/symbols"

# sha256sum where it is (Linux), else shasum -a 256 (macOS): the same output.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"
  else shasum -a 256 "$@"; fi
}

# Checks a SHA256SUMS list in the current folder; prints only what fails.
sha256_check() { # list
  local out rc=0
  if command -v sha256sum >/dev/null 2>&1; then out="$(sha256sum -c "$1" 2>&1)" || rc=$?
  else out="$(shasum -a 256 -c "$1" 2>&1)" || rc=$?; fi
  printf '%s\n' "$out" | grep -v ': OK$' >&2 || true
  return "$rc"
}

# The files sync-client-wasm.sh writes beside SHA256SUMS and SOURCES. A list of
# its own, not read off SHA256SUMS or the folder, so neither can drop one
# quietly: a file the build adds or drops is added or dropped here too.
prebuilt_files() {
  printf '%s\n' pill_pdf_wasm.js pill_pdf_wasm.d.ts pill_pdf_wasm_bg.wasm \
    fonts/{Caladea,Carlito,LiberationMono,LiberationSans,LiberationSerif}-{Bold,BoldItalic,Italic,Regular}.ttf.z \
    fonts/LICENSE-{Caladea,Carlito,Liberation}.txt
}

# Fails unless SHA256SUMS in the current folder lists each prebuilt file
# exactly once and nothing else, and the folder holds no other file (dot-files
# aside). `sha256sum -c` checks only the lines there are, and skips a malformed
# one. Names what is wrong.
file_set_check() {
  local want listed line f rc=0 nl=$'\n' entry='^[0-9a-f]{64}  ([^ ].*)$'
  want="$nl$(prebuilt_files)$nl"
  listed="$nl"
  while IFS= read -r line || [ -n "$line" ]; do
    if ! [[ "$line" =~ $entry ]]; then echo "SHA256SUMS has a malformed line: $line" >&2; rc=1; continue; fi
    f="${BASH_REMATCH[1]}"
    case "$want" in *"$nl$f$nl"*) ;; *) echo "SHA256SUMS lists $f, not a prebuilt file" >&2; rc=1 ;; esac
    case "$listed" in *"$nl$f$nl"*) echo "SHA256SUMS lists $f twice" >&2; rc=1 ;; esac
    listed="$listed$f$nl"
  done <SHA256SUMS
  while IFS= read -r f; do
    case "$listed" in *"$nl$f$nl"*) ;; *) echo "SHA256SUMS does not list $f" >&2; rc=1 ;; esac
  done < <(prebuilt_files)
  while IFS= read -r f; do
    case "$want" in *"$nl${f#./}$nl"*) ;; *) echo "${f#./} is not a prebuilt file" >&2; rc=1 ;; esac
  done < <(find . ! -type d ! -name '.*' ! -path ./SHA256SUMS ! -path ./SOURCES -print)
  return "$rc"
}

# Fails unless SHA256SUMS in symbols/ is two well-formed lines, the map and the
# module it is the map of, and both files are the ones it names. A malformed line
# keeps its hash here, so it is never the line wanted: `sha256sum -c` skips one.
map_check() {
  [ "$(sed -E 's/^[0-9a-f]{64}  //' "$symbols/SHA256SUMS")" = "pill_pdf_wasm.symbols.txt.xz
../../../$dest/pill_pdf_wasm_bg.wasm" ] && (cd "$symbols" && sha256_check SHA256SUMS)
}

# `<sha256>  <path from pill/>` of every input, sorted by path. A missing one
# (the toolchain pin, a manifest, a folder) is an error, never left out.
listing() {
  {
    find "$crate/src" "$crate/assets" -type f ! -name '.*' ! -name '*.rs.bk' -print || exit 1
    printf '%s\n' "$crate/Cargo.toml" "$crate/Cargo.lock" ../rust-toolchain.toml
    if [ -f "$crate/build.rs" ]; then printf '%s\n' "$crate/build.rs"; fi
  } | LC_ALL=C sort | while IFS= read -r f; do sha256 "$f" || exit 1; done
}

# The hash of those lines: the same on every machine.
fingerprint() {
  local lines
  lines="$(listing)" || return 1
  printf '%s\n' "$lines" | sha256 | cut -d' ' -f1
}

case "${1:-}" in
  "") fingerprint; exit 0 ;;
  --list) listing; exit 0 ;;
  --check) ;;
  *) echo "usage: client-wasm-sources.sh [--check | --list]" >&2; exit 2 ;;
esac

fail=0
if ! [ -s "$dest/SHA256SUMS" ]; then
  echo "FAIL: $dest/SHA256SUMS is missing or empty: run crates/pdf-wasm/scripts/sync-client-wasm.sh (on Boat)" >&2
  fail=1
else
  if ! (cd "$dest" && sha256_check SHA256SUMS); then
    echo "FAIL: $dest does not match its SHA256SUMS: run crates/pdf-wasm/scripts/sync-client-wasm.sh (on Boat)" >&2
    fail=1
  fi
  if ! (cd "$dest" && file_set_check); then
    echo "FAIL: $dest/SHA256SUMS does not list exactly the prebuilt files: run crates/pdf-wasm/scripts/sync-client-wasm.sh (on Boat), and update prebuilt_files in client-wasm-sources.sh if the build's files changed" >&2
    fail=1
  fi
fi
if ! map_check; then
  echo "FAIL: $symbols is not the map of $dest/pill_pdf_wasm_bg.wasm: run crates/pdf-wasm/scripts/sync-client-wasm.sh (on Boat)" >&2
  fail=1
fi
want="$(cat "$dest/SOURCES" 2>/dev/null || true)"
have="$(fingerprint)"
if [ "$want" != "$have" ]; then
  echo "FAIL: crates/pdf-wasm or the toolchain pin changed since $dest was synced (SOURCES ${want:-missing}, sources now $have): run crates/pdf-wasm/scripts/sync-client-wasm.sh on Boat and commit its output (--list shows what the fingerprint covers)" >&2
  fail=1
fi
[ "$fail" = 0 ] && echo "prebuilt client wasm: SHA256SUMS ok, synced from these sources ($have)"
exit "$fail"
