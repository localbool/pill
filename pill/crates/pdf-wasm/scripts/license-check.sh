#!/usr/bin/env bash
# The licenses of every crate pill-pdf-wasm links, for the host (native tests)
# and for wasm32-unknown-unknown (what ships). Fails on a crate with no
# permissive license choice. Light: metadata only, no build.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/.."
cargo metadata --format-version 1 --locked | python3 "$here/license_check.py" host
cargo metadata --format-version 1 --locked --filter-platform wasm32-unknown-unknown | python3 "$here/license_check.py" wasm32
