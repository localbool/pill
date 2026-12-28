#!/usr/bin/env bash
# Build pill-office-wasm, run every check of verify.sh (single-threaded module,
# no SharedArrayBuffer / Atomics / crossOriginIsolated in the glue, Node smoke
# incl. the R4 re-open, third-party openpyxl / python-docx / python-pptx open),
# hold the brotli-11 size to the budget, and copy the web build into the client
# as prebuilt files: `pill_office_wasm.js`, `pill_office_wasm.d.ts`,
# `pill_office_wasm_bg.wasm`, their `SHA256SUMS`, and `SOURCES` (the
# fingerprint of the sources they were built from, client-wasm-sources.sh,
# which CI checks with no build). The app then builds with no Rust toolchain.
# The functions' names, taken out of the module, go to symbols/ here, with a
# SHA256SUMS of the map and of the module it is the map of. To read a crash the
# worker logged ("The Office engine stopped"), at the commit the app was built
# from, from pill/ ("Crash traces" in crates/pdf-wasm/CONTRACT.md):
#
#   python3 -I crates/pdf-wasm/scripts/symbols.py trace \
#     --map crates/office-wasm/symbols/pill_office_wasm.symbols.txt.xz trace.txt
#
#   bash crates/office-wasm/scripts/sync-client-wasm.sh          # write them
#
# There is no byte-for-byte `--check` against a fresh build: two builds of the
# same sources on different hosts do not give the same bytes (see
# job_01MA7MKKQD6PG6QY05RETQCZXP), so such a check failed with nothing wrong.
# What keeps the copies honest is client-wasm-sources.sh --check (SHA256SUMS
# plus the SOURCES fingerprint, no build), which CI and the merge train run.
# Run from pill/ (the workspace with Cargo.toml). Heavy: run it on Boat.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ "$#" -gt 0 ]; then
  if [ "$1" = "--check" ]; then
    echo "sync-client-wasm.sh --check is gone (builds are not byte-reproducible): run crates/office-wasm/scripts/client-wasm-sources.sh --check" >&2
  else
    echo "usage: sync-client-wasm.sh (no arguments; OUT and BROTLI_BUDGET from the environment)" >&2
  fi
  exit 2
fi
out="${OUT:-target/office-wasm}"
dest="client/app/src/deliverables/office/wasm"
symbols="crates/office-wasm/symbols"
budget="${BROTLI_BUDGET:-614400}" # 600 KB

OUT="$out" bash "$here/verify.sh"

web="$out/web"
br="$(wc -c <"$web/pill_office_wasm_bg.wasm.br" | tr -d ' ')"
if [ "$br" -gt "$budget" ]; then
  echo "FAIL: brotli-11 size $br > budget $budget" >&2
  exit 1
fi
echo "brotli-11 $br <= $budget"

files=(pill_office_wasm.js pill_office_wasm.d.ts pill_office_wasm_bg.wasm)
mkdir -p "$dest"
for f in "${files[@]}"; do
  cp "$web/$f" "$dest/$f"
done
(cd "$dest" && sha256sum "${files[@]}" >SHA256SUMS)
mkdir -p "$symbols"
cp "$out/pill_office_wasm.symbols.txt.xz" "$symbols/"
(cd "$symbols" && sha256sum pill_office_wasm.symbols.txt.xz "../../../$dest/pill_office_wasm_bg.wasm" >SHA256SUMS)
bash "$here/client-wasm-sources.sh" >"$dest/SOURCES"
# What was just written is what the light check expects (its list of files too).
bash "$here/client-wasm-sources.sh" --check
echo "synced into $dest:"
cat "$dest/SHA256SUMS"
echo "sources $(cat "$dest/SOURCES")"
