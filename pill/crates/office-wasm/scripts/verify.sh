#!/usr/bin/env bash
# Build pill-office-wasm for wasm32-unknown-unknown, generate the web and
# Node bindings, check the module is single-threaded (no shared memory, no
# atomics, nothing in the glue that needs SharedArrayBuffer or COOP/COEP),
# report its sizes, and run it: blank → inspect → apply → diff in Node, a
# crash's trace read back by the names kept outside the module, then open what
# it wrote with independent readers (openpyxl, python-docx, python-pptx). Run
# from pill/. Heavy: run it on Boat, not on a laptop.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${OUT:-target/office-wasm}"
profile="${PROFILE:-wasm-release}"
rm -rf "$out" && mkdir -p "$out"

rustup target add wasm32-unknown-unknown >/dev/null
version="$(cargo metadata --format-version 1 --locked | python3 -c 'import json,sys; print(next(p["version"] for p in json.load(sys.stdin)["packages"] if p["name"]=="wasm-bindgen"))')"
tools="$PWD/target/office-wasm-tools"
bindgen="$tools/bin/wasm-bindgen"
if ! "$bindgen" --version 2>/dev/null | grep -q " $version\$"; then
  cargo install wasm-bindgen-cli --version "$version" --locked --root "$tools"
fi
"$bindgen" --version

cargo build --locked -p pill-office-wasm --target wasm32-unknown-unknown --profile "$profile"
raw="target/wasm32-unknown-unknown/$profile/pill_office_wasm.wasm"
"$bindgen" "$raw" --target web --out-dir "$out/web"
"$bindgen" "$raw" --target nodejs --out-dir "$out/node"
bg="$out/web/pill_office_wasm_bg.wasm"

# The functions' names go into a map kept beside the source, never downloaded,
# as the PDF engine's do (crates/pdf-wasm/CONTRACT.md, "Crash traces"). Taken
# out after wasm-bindgen, which renumbers the functions.
pdf="$here/../../pdf-wasm"
map="$out/pill_office_wasm.symbols.txt.xz"
python3 -I "$pdf/scripts/symbols.py" split "$bg" "$map"
python3 -I "$pdf/scripts/symbols.py" split "$out/node/pill_office_wasm_bg.wasm"

python3 "$here/check_wasm.py" "$bg"
if grep -E "SharedArrayBuffer|Atomics\.|crossOriginIsolated" "$out/web/pill_office_wasm.js" "$out/node/pill_office_wasm.js"; then
  echo "FAIL: the JS glue needs shared memory" >&2
  exit 1
fi
echo "glue: no SharedArrayBuffer, Atomics or crossOriginIsolated"

size() { wc -c <"$1" | tr -d ' '; }
gzip -9 -c "$bg" >"$bg.gz"
python3 -m pip install --quiet --disable-pip-version-check brotli openpyxl python-docx python-pptx 2>/dev/null \
  || python3 -m pip install --quiet --break-system-packages brotli openpyxl python-docx python-pptx
python3 -c "import brotli,sys; open(sys.argv[1]+'.br','wb').write(brotli.compress(open(sys.argv[1],'rb').read(), quality=11))" "$bg"
echo "SIZES profile=$profile raw_unbound=$(size "$raw") raw=$(size "$bg") gzip9=$(size "$bg.gz") brotli11=$(size "$bg.br")"

node "$here/../tests/node_smoke.mjs" "$PWD/$out/node/pill_office_wasm.js" "$out/docs"
node "$pdf/tests/trace_smoke.mjs" "$PWD/$out/web/pill_office_wasm.js" "$PWD/$bg" "$PWD/$map" inspect_document
python3 "$here/open_with_third_party.py" "$out/docs"
