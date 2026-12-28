#!/usr/bin/env bash
# Build pill-pdf-wasm, run every check of verify.sh, hold the brotli-11 size
# to the budget, and copy the web build into the client as prebuilt files:
# `pill_pdf_wasm.js`, `pill_pdf_wasm.d.ts`, `pill_pdf_wasm_bg.wasm`, the fonts
# and their licenses, their SHA256SUMS, and SOURCES (the fingerprint of the
# sources they were built from, client-wasm-sources.sh). The app then builds
# with no Rust toolchain. The functions' names, taken out of the module, go to
# symbols/ here (symbols.py), with a SHA256SUMS of the map and of the module it
# is the map of.
#
#   bash crates/pdf-wasm/scripts/sync-client-wasm.sh          # write them
#   bash crates/pdf-wasm/scripts/sync-client-wasm.sh --check  # fail if the
#                                                             # copies differ
#
# --check compares bytes, and the module holds the paths of the cargo home it
# was built in: it is for Boat, where the copies are made (scripts/ci.sh
# --check). Anywhere else it can fail with nothing wrong. The merge train runs
# client-wasm-sources.sh --check instead (SHA256SUMS plus SOURCES, no build).
# Run from anywhere. Heavy: run it on Boat.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
crate="$(cd "$here/.." && pwd)"
check=0
[ "${1:-}" = "--check" ] && check=1
out="${OUT:-target/pdf-wasm}"
dest="$crate/../../client/app/src/deliverables/pdf/wasm"
symbols="$crate/symbols"
budget="${BROTLI_BUDGET:-4194304}" # 4 MB: loaded only for editing and Compare

OUT="$out" bash "$here/verify.sh"

web="$crate/$out/web"
br="$(wc -c <"$web/pill_pdf_wasm_bg.wasm.br" | tr -d ' ')"
if [ "$br" -gt "$budget" ]; then
  echo "FAIL: brotli-11 size $br > budget $budget" >&2
  exit 1
fi
echo "brotli-11 $br <= $budget"

files=(pill_pdf_wasm.js pill_pdf_wasm.d.ts pill_pdf_wasm_bg.wasm)
if [ "$check" = 1 ]; then
  for f in "${files[@]}"; do
    if ! cmp -s "$web/$f" "$dest/$f"; then
      echo "FAIL: $dest/$f differs from a fresh build: run sync-client-wasm.sh" >&2
      exit 1
    fi
  done
  if ! diff -rq "$web/fonts" "$dest/fonts" >/dev/null; then
    echo "FAIL: $dest/fonts differs from a fresh build: run sync-client-wasm.sh" >&2
    exit 1
  fi
  python3 -I "$here/symbols.py" same "$crate/$out/pill_pdf_wasm.symbols.txt.xz" "$symbols/pill_pdf_wasm.symbols.txt.xz"
  if ! (cd "$dest" && sha256sum --quiet -c SHA256SUMS); then
    echo "FAIL: $dest/SHA256SUMS doesn't match the prebuilt files" >&2
    exit 1
  fi
  bash "$here/client-wasm-sources.sh" --check
  echo "prebuilt client wasm matches a fresh build"
  exit 0
fi
mkdir -p "$dest"
for f in "${files[@]}"; do
  cp "$web/$f" "$dest/$f"
done
rm -rf "$dest/fonts" && cp -R "$web/fonts" "$dest/fonts"
# In byte order, whatever the locale: the list then changes only with the files.
(cd "$dest" && LC_ALL=C && sha256sum "${files[@]}" fonts/*.ttf.z fonts/LICENSE-*.txt >SHA256SUMS)
mkdir -p "$symbols"
cp "$crate/$out/pill_pdf_wasm.symbols.txt.xz" "$symbols/"
(cd "$symbols" && sha256sum pill_pdf_wasm.symbols.txt.xz ../../../client/app/src/deliverables/pdf/wasm/pill_pdf_wasm_bg.wasm >SHA256SUMS)
bash "$here/client-wasm-sources.sh" >"$dest/SOURCES"
# What was just written is what the light check expects (its list of files too).
bash "$here/client-wasm-sources.sh" --check
echo "synced into $dest:"
cat "$dest/SHA256SUMS"
echo "sources $(cat "$dest/SOURCES")"
