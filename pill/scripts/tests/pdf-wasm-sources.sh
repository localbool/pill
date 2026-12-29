#!/usr/bin/env bash
# Tests of pill/crates/pdf-wasm/scripts/client-wasm-sources.sh, offline: a copy
# of it in a temporary repository with a stand-in crate and prebuilt folder.
# Checks what the fingerprint follows (src/ and assets/, not only *.rs; a
# build.rs; the crate's Cargo.toml and Cargo.lock; the toolchain pin) and what
# it leaves alone (tests/, scripts/, docs, dot-files, *.rs.bk, pill/'s own
# manifest and lock), that --check fails on a changed source, a hand-edited
# prebuilt file, a missing or wrong SOURCES or SHA256SUMS and a SHA256SUMS that
# does not list exactly the prebuilt files, and passes once restamped, that it
# runs the same from any folder, usage errors (exit 2), and that a machine with
# no sha256sum (macOS: shasum -a 256) gets the same fingerprint. The merge
# train runs it when the script changes.
#
#   bash pill/scripts/tests/pdf-wasm-sources.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)" # pill/
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pdf-wasm-sources-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
same() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}

# sha256sum where it is (Linux), else shasum -a 256 (macOS): the same output.
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

crate=pill/crates/pdf-wasm
dest=pill/client/app/src/deliverables/pdf/wasm
script=crates/pdf-wasm/scripts/client-wasm-sources.sh
pristine="$tmp/pristine"
mkdir -p "$pristine/$crate/src/data" "$pristine/$crate/assets/stamp-fonts" "$pristine/$crate/tests" "$pristine/$crate/scripts" "$pristine/$crate/symbols" "$pristine/$dest/fonts"
cp "$here/$script" "$pristine/$crate/scripts/"
(
  cd "$pristine" || exit 1
  printf '[toolchain]\nchannel = "1.95.0"\n' >rust-toolchain.toml
  printf '[workspace]\nexclude = ["crates/pdf-wasm"]\n' >pill/Cargo.toml
  printf 'version = 4\n' >pill/Cargo.lock
  printf '[workspace]\n\n[package]\nname = "pill-pdf-wasm"\n\n[profile.release]\nopt-level = "s"\n' >"$crate/Cargo.toml"
  printf 'version = 4\n\n[[package]]\nname = "serde"\nversion = "1.0.228"\n' >"$crate/Cargo.lock"
  echo 'pub fn a() {}' >"$crate/src/lib.rs"
  echo 'table a' >"$crate/src/data/table.txt"
  echo 'font a' >"$crate/assets/Sans.ttf.z"
  echo 'font b' >"$crate/assets/stamp-fonts/Sans-Bold.ttf.z"
  echo '#[test] fn t() {}' >"$crate/tests/api.rs"
  echo '# verify' >"$crate/scripts/verify.sh"
  echo '# The boundary' >"$crate/CONTRACT.md"
  echo '/target' >"$crate/.gitignore"
  cd "$dest" || exit 1
  echo 'js' >pill_pdf_wasm.js
  echo 'dts' >pill_pdf_wasm.d.ts
  echo 'wasm' >pill_pdf_wasm_bg.wasm
  for f in fonts/{Caladea,Carlito,LiberationMono,LiberationSans,LiberationSerif}-{Bold,BoldItalic,Italic,Regular}.ttf.z fonts/LICENSE-{Caladea,Carlito,Liberation}.txt; do
    echo "$f" >"$f"
  done
  files="pill_pdf_wasm.js pill_pdf_wasm.d.ts pill_pdf_wasm_bg.wasm $(echo fonts/*)"
  # shellcheck disable=SC2086 # one word per file
  if command -v sha256sum >/dev/null 2>&1; then sha256sum $files; else shasum -a 256 $files; fi >SHA256SUMS
  cd "$pristine/$crate/symbols" || exit 1
  echo 'names' >pill_pdf_wasm.symbols.txt.xz
  files="pill_pdf_wasm.symbols.txt.xz ../../../client/app/src/deliverables/pdf/wasm/pill_pdf_wasm_bg.wasm"
  # shellcheck disable=SC2086 # one word per file
  if command -v sha256sum >/dev/null 2>&1; then sha256sum $files; else shasum -a 256 $files; fi >SHA256SUMS
) || exit 1

work="$tmp/work"
reset() { rm -rf "$work" && cp -R "$pristine" "$work"; }
run() { (cd "$work/pill" && bash "$script" "$@"); }
stamp() { run >"$work/$dest/SOURCES"; }
append() { echo 'changed' >>"$work/$1"; }
# passes <name> / fails <name> <words it says>: --check in the work tree.
passes() {
  local out
  if out="$(run --check 2>&1)"; then ok "$1: --check passes"; else bad "$1: --check fails: $out"; fi
}
fails() {
  local out
  if out="$(run --check 2>&1)"; then bad "$1: --check passes"; else
    case "$out" in *"$2"*) ok "$1: --check fails" ;; *) bad "$1: --check says $out" ;; esac
  fi
}

reset
base="$(run)"
same "the fingerprint is a sha256" "$(printf '%s' "$base" | grep -cE '^[0-9a-f]{64}$')" 1
same "the fingerprint is the same twice" "$(run)" "$base"
stamp
cp "$work/$dest/SOURCES" "$pristine/$dest/SOURCES"
reset
passes "a fresh stamp"
list="$(run --list)"
same "--list names the inputs, sorted, and nothing else" "$(printf '%s\n' "$list" | sed 's/^[0-9a-f]*  //')" "../rust-toolchain.toml
crates/pdf-wasm/Cargo.lock
crates/pdf-wasm/Cargo.toml
crates/pdf-wasm/assets/Sans.ttf.z
crates/pdf-wasm/assets/stamp-fonts/Sans-Bold.ttf.z
crates/pdf-wasm/src/data/table.txt
crates/pdf-wasm/src/lib.rs"

# changes <name> <file>: a changed file moves the fingerprint, and --check fails until it is stamped again.
changes() {
  reset
  append "$2"
  if [ "$(run)" != "$base" ]; then ok "$1 changes the fingerprint"; else bad "$1 leaves the fingerprint as it was"; fi
  fails "$1" "changed since"
  stamp
  passes "$1, restamped"
}
# keeps <name> <file>: a changed (or new) file leaves the fingerprint, and --check passes.
keeps() {
  reset
  append "$2"
  same "$1 leaves the fingerprint" "$(run)" "$base"
  passes "$1"
}
changes "a .rs source" "$crate/src/lib.rs"
changes "a non-.rs file under src/" "$crate/src/data/table.txt"
changes "a new source" "$crate/src/fields.rs"
changes "an asset" "$crate/assets/Sans.ttf.z"
changes "a stamp font" "$crate/assets/stamp-fonts/Sans-Bold.ttf.z"
changes "a new asset" "$crate/assets/cmaps.bin"
changes "the crate's manifest" "$crate/Cargo.toml"
changes "the crate's lock" "$crate/Cargo.lock"
changes "the toolchain pin" rust-toolchain.toml
changes "a new build.rs" "$crate/build.rs"
reset
append "$crate/build.rs"
before="$(run)"
append "$crate/build.rs"
if [ "$(run)" != "$before" ]; then ok "a changed build.rs changes the fingerprint"; else bad "a changed build.rs leaves the fingerprint"; fi
reset
rm "$work/$crate/assets/Sans.ttf.z"
fails "a deleted asset" "changed since"

keeps "a test" "$crate/tests/api.rs"
keeps "a script" "$crate/scripts/verify.sh"
keeps "CONTRACT.md" "$crate/CONTRACT.md"
keeps "the crate's .gitignore" "$crate/.gitignore"
keeps "a dot-file under src/" "$crate/src/.DS_Store"
keeps "a dot-file under assets/" "$crate/assets/.DS_Store"
keeps "a *.rs.bk under src/" "$crate/src/lib.rs.bk"
keeps "a *.rs.bk under assets/" "$crate/assets/gen.rs.bk"
keeps "pill/Cargo.toml" pill/Cargo.toml
keeps "pill/Cargo.lock" pill/Cargo.lock

# The prebuilt files: each fails by name, and so do a missing one and the two lists.
for f in pill_pdf_wasm_bg.wasm pill_pdf_wasm.js pill_pdf_wasm.d.ts fonts/Carlito-Regular.ttf.z fonts/LICENSE-Carlito.txt; do
  reset
  append "$dest/$f"
  fails "a hand-edited $f" "does not match its SHA256SUMS"
  fails "a hand-edited $f, by name" "$f"
done
reset
rm "$work/$dest/pill_pdf_wasm_bg.wasm"
fails "a missing prebuilt file" "does not match its SHA256SUMS"
reset
rm "$work/$dest/SHA256SUMS"
fails "a missing SHA256SUMS" "SHA256SUMS is missing or empty"
reset
: >"$work/$dest/SHA256SUMS"
fails "an empty SHA256SUMS" "SHA256SUMS is missing or empty"
reset
rm "$work/$dest/SOURCES"
fails "a missing SOURCES" "SOURCES missing"
reset
printf '%064d\n' 0 >"$work/$dest/SOURCES"
fails "a wrong SOURCES" "changed since"

# The map of function names: the one made with the module that is there.
map="$crate/symbols/pill_pdf_wasm.symbols.txt.xz"
reset
append "$map"
fails "a hand-edited map of names" "is not the map of"
reset
rm "$work/$map"
fails "a missing map of names" "is not the map of"
reset
rm "$work/$crate/symbols/SHA256SUMS"
fails "a map of names with no SHA256SUMS" "is not the map of"
for line in 1 2; do
  reset
  sed "${line}d" "$work/$crate/symbols/SHA256SUMS" >"$tmp/line"
  cp "$tmp/line" "$work/$crate/symbols/SHA256SUMS"
  fails "a map's SHA256SUMS without line $line" "is not the map of"
done
reset
append "$dest/pill_pdf_wasm_bg.wasm"
(cd "$work/$dest" && files="$(sed 's/^[0-9a-f]*  //' SHA256SUMS)" && if command -v sha256sum >/dev/null 2>&1; then sha256sum $files; else shasum -a 256 $files; fi >"$tmp/line" && cp "$tmp/line" SHA256SUMS)
fails "a new module beside the old map" "is not the map of"
# The module's hash one digit short is a line sha256sum -c skips, so a changed
# map with its own line restamped would pass.
reset
append "$map"
(cd "$work/$crate/symbols" && { sha pill_pdf_wasm.symbols.txt.xz && sed -n '2s/^.//p' SHA256SUMS; } >"$tmp/line" && cp "$tmp/line" SHA256SUMS)
fails "a changed map, the module's line malformed" "is not the map of"
reset
sed -n 2p "$work/$crate/symbols/SHA256SUMS" >"$tmp/line"
cat "$tmp/line" >>"$work/$crate/symbols/SHA256SUMS"
fails "a map's SHA256SUMS with a third line" "is not the map of"

# SHA256SUMS lists exactly the prebuilt files: a dropped line fails even when
# every line left is right, and so do a doubled one, a malformed one (which
# sha256sum -c skips) and a file of another name, listed or not.
sums="$work/$dest/SHA256SUMS"
drop() { grep -v "  $1\$" "$sums" >"$sums.new"; mv "$sums.new" "$sums"; }
for f in pill_pdf_wasm_bg.wasm pill_pdf_wasm.js pill_pdf_wasm.d.ts fonts/Carlito-Regular.ttf.z fonts/LICENSE-Liberation.txt; do
  reset
  drop "$f"
  fails "no SHA256SUMS line for $f" "SHA256SUMS does not list $f"
  append "$dest/$f"
  fails "no SHA256SUMS line for a hand-edited $f" "SHA256SUMS does not list $f"
  rm "$work/$dest/$f"
  fails "$f gone with its SHA256SUMS line" "SHA256SUMS does not list $f"
done
reset
grep '  pill_pdf_wasm_bg.wasm$' "$sums" >"$tmp/line"
cat "$tmp/line" >>"$sums"
fails "a SHA256SUMS line twice" "SHA256SUMS lists pill_pdf_wasm_bg.wasm twice"
reset
drop pill_pdf_wasm_bg.wasm
printf '%064d ?%s\n' 0 pill_pdf_wasm_bg.wasm >>"$sums"
fails "a malformed SHA256SUMS line" "SHA256SUMS has a malformed line"
reset
echo 'x' >"$work/$dest/extra.js"
fails "a file SHA256SUMS does not list" "extra.js is not a prebuilt file"
(cd "$work/$dest" && if command -v sha256sum >/dev/null 2>&1; then sha256sum extra.js; else shasum -a 256 extra.js; fi >>SHA256SUMS)
fails "a listed file that is not a prebuilt one" "SHA256SUMS lists extra.js, not a prebuilt file"
reset
touch "$work/$dest/.DS_Store"
passes "a dot-file beside the prebuilt files"

# A missing input is an error in every mode, never a quiet fingerprint.
for gone in rust-toolchain.toml "$crate/Cargo.lock" "$crate/assets"; do
  reset
  rm -r "${work:?}/$gone"
  for mode in "" --list --check; do
    # shellcheck disable=SC2086 # no mode is no argument
    if run $mode >/dev/null 2>&1; then bad "without $gone, '${mode:-print}' exits 0"; else ok "without $gone, '${mode:-print}' fails"; fi
  done
done

# From any folder: the same fingerprint, list and --check.
reset
for from in . pill "$crate" "$dest"; do
  at() { (cd "$work/$from" && bash "$work/pill/$script" "$@"); }
  same "from $from, the same fingerprint" "$(at)" "$base"
  same "from $from, the same --list" "$(at --list)" "$list"
  if out="$(at --check 2>&1)"; then ok "from $from, --check passes"; else bad "from $from, --check: $out"; fi
done
same "by a relative path, the same fingerprint" "$(cd "$work/$crate" && bash scripts/client-wasm-sources.sh)" "$base"

# Usage errors.
run --bogus >/dev/null 2>&1
same "an unknown flag exits 2" "$?" 2

# No sha256sum on PATH (macOS): shasum -a 256 gives the same fingerprint and --check.
reset
bin="$tmp/bin"
mkdir -p "$bin"
for t in bash dirname find sort cut cat grep sed; do
  real="$(command -v "$t")" || { bad "no $t on PATH"; continue; }
  ln -sf "$real" "$bin/$t"
done
if command -v shasum >/dev/null 2>&1 && shasum -a 256 /dev/null >/dev/null 2>&1; then
  # shasum is a Perl script: it finds perl through PATH (#!/usr/bin/env perl on some hosts).
  ln -sf "$(command -v perl)" "$bin/perl"
  ln -sf "$(command -v shasum)" "$bin/shasum"
else
  printf '#!%s\n[ "$1" = -a ] && [ "$2" = 256 ] && shift 2\nexec %s "$@"\n' "$(command -v bash)" "$(command -v sha256sum)" >"$bin/shasum"
  chmod +x "$bin/shasum"
fi
nosha() { (cd "$work/pill" && PATH="$bin" bash "$script" "$@"); }
if (PATH="$bin"; hash -r; command -v sha256sum) >/dev/null 2>&1; then bad "sha256sum still on the stripped PATH"; fi
same "with shasum alone, the same fingerprint" "$(nosha 2>&1)" "$base"
if out="$(nosha --check 2>&1)"; then ok "with shasum alone, --check passes"; else bad "with shasum alone, --check: $out"; fi
append "$dest/pill_pdf_wasm_bg.wasm"
if out="$(nosha --check 2>&1)"; then bad "with shasum alone, --check passes a hand-edited file"; else ok "with shasum alone, --check fails a hand-edited file"; fi

echo "pdf-wasm-sources: $passed passed, $failed failed"
[ "$failed" = 0 ]
