#!/usr/bin/env bash
# Build pill-pdf-wasm for wasm32-unknown-unknown, generate the web and Node
# bindings, check the module is single-threaded (no shared memory, no atomics,
# nothing in the glue that needs SharedArrayBuffer or COOP/COEP), report its
# sizes, and run it in Node: inspect → apply → diff on a hand-written PDF, and
# a crash's trace read back by the names kept outside the module.
# Run from pill/crates/pdf-wasm (its own workspace). Heavy: run it on Boat.
#   CARGO_TARGET_DIR=<dir>      where cargo builds, and where wasm-bindgen-cli
#                               is kept (default: target)
#   WASM_OPT=/path/to/wasm-opt  also shrink with Binaryen (-Oz); off by
#                               default so the prebuilt files reproduce from
#                               cargo and wasm-bindgen alone.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/.."
# The faces first: each its publisher's own TTF, never a cut-down copy.
python3 -I "$here/pack-assets.py" --check
out="${OUT:-target/pdf-wasm}"
rm -rf "$out" && mkdir -p "$out"
# A relative one is read from here, as cargo reads it.
target_dir="${CARGO_TARGET_DIR:-target}"
case "$target_dir" in /*) ;; *) target_dir="$PWD/$target_dir" ;; esac

rustup target add wasm32-unknown-unknown >/dev/null
version="$(cargo metadata --format-version 1 --locked | python3 -c 'import json,sys; print(next(p["version"] for p in json.load(sys.stdin)["packages"] if p["name"]=="wasm-bindgen"))')"
tools="$target_dir/pdf-wasm-tools"
bindgen="$tools/bin/wasm-bindgen"
if ! "$bindgen" --version 2>/dev/null | grep -q " $version\$"; then
  cargo install wasm-bindgen-cli --version "$version" --locked --root "$tools"
fi
"$bindgen" --version

cargo build --locked --lib --target wasm32-unknown-unknown --release
raw="$target_dir/wasm32-unknown-unknown/release/pill_pdf_wasm.wasm"
"$bindgen" "$raw" --target web --out-dir "$out/web"
"$bindgen" "$raw" --target nodejs --out-dir "$out/node"
bg="$out/web/pill_pdf_wasm_bg.wasm"
if [ -n "${WASM_OPT:-}" ]; then
  flags=(--enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-reference-types --enable-exception-handling --enable-multivalue --enable-mutable-globals)
  # -g: the names stay, for the map below.
  "$WASM_OPT" -Oz -g "${flags[@]}" "$bg" -o "$bg.opt" && mv "$bg.opt" "$bg"
fi

# The functions' names go into a map kept beside the source, never downloaded:
# a fifth of the module, read only to follow a crash (CONTRACT.md, "Crash
# traces"). Taken out after wasm-bindgen, which renumbers the functions.
map="$out/pill_pdf_wasm.symbols.txt.xz"
python3 -I "$here/symbols.py" split "$bg" "$map"
python3 -I "$here/symbols.py" split "$out/node/pill_pdf_wasm_bg.wasm"

python3 "$here/../../office-wasm/scripts/check_wasm.py" "$bg"
if grep -E "SharedArrayBuffer|Atomics\.|crossOriginIsolated" "$out/web/pill_pdf_wasm.js" "$out/node/pill_pdf_wasm.js"; then
  echo "FAIL: the JS glue needs shared memory" >&2
  exit 1
fi
echo "glue: no SharedArrayBuffer, Atomics or crossOriginIsolated"
# What it must never link: Darkline's app, its UI toolkit, a GPU stack.
if cargo tree --locked --target wasm32-unknown-unknown -e normal --prefix none | grep -E "^(rune|wgpu|vello |vello_shaders|reader-render-gpu|reader-desktop) "; then
  echo "FAIL: a GPU or UI crate is linked" >&2
  exit 1
fi
echo "deps: no rune, wgpu, vello GPU or Darkline app crates"
# Every crate Darkline patches (its vendor/*.patch) that is linked here is its
# patched copy: [patch.crates-io] applies at a workspace's root alone, so one
# Darkline starts to patch has to be named in this Cargo.toml too.
cargo metadata --format-version 1 --locked --filter-platform wasm32-unknown-unknown | python3 -I "$here/patched_crates.py"

size() { wc -c <"$1" | tr -d ' '; }
gzip -9 -c "$bg" >"$bg.gz"
python3 -c "import brotli" 2>/dev/null || python3 -m pip install --quiet --disable-pip-version-check brotli 2>/dev/null \
  || python3 -m pip install --quiet --break-system-packages brotli
python3 -c "import brotli,sys; open(sys.argv[1]+'.br','wb').write(brotli.compress(open(sys.argv[1],'rb').read(), quality=11))" "$bg"
echo "SIZES raw_unbound=$(size "$raw") raw=$(size "$bg") gzip9=$(size "$bg.gz") brotli11=$(size "$bg.br")"

# The faces stamps are drawn in, fetched by the page beside the module: the
# publishers' own TTFs (checked above), under the names reader-ops asks for.
# Never reader-ops' copies: they are cut down, which the SIL OFL 1.1 doesn't
# allow under the fonts' reserved names (scripts/pack-assets.py).
mkdir -p "$out/web/fonts"
cp assets/stamp-fonts/*.ttf.z assets/stamp-fonts/LICENSE-*.txt "$out/web/fonts/"
echo "fonts: $(ls "$out/web/fonts" | grep -c '\.ttf\.z$') bundled faces"
node tests/node_smoke.mjs "$PWD/$out/node/pill_pdf_wasm.js" "$PWD/$out/web/fonts"
node tests/trace_smoke.mjs "$PWD/$out/web/pill_pdf_wasm.js" "$PWD/$bg" "$PWD/$map" inspect_pdf
