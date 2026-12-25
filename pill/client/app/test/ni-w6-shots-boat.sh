#!/usr/bin/env bash
# NI-W6's real-app contact sheet on a boat.dev build sandbox, in one command from the repository's root (the folder
# job_start uploads): the release hub and stand-in node built from this tree, the app built, a pinned headless Chrome
# fetched, then test/ni-w6-preflight-shots.mjs run into pill/client/app/test/out/ni-w6 (PNGs + audit.json), which a
# job's `pull` brings back. Exits with the sheet's own code (1 when any shot has a finding or an error); with
# NI_W6_SOFT=1 it exits 0 after the sheet ran (its code said as `SHEET_EXIT=` and kept in exit.txt), so `pull` still
# brings back the shots of a sheet with findings to look at.
#
#   job_start(sandbox: { size: "xlarge", pull: { paths: ["pill/client/app/test/out/ni-w6"] } },
#             command: "bash pill/client/app/test/ni-w6-shots-boat.sh [--frames …] [--modes …] [--only …]")
set -euo pipefail
root=$(pwd)
bash pill/scripts/boat-rust-tools.sh >&2
. pill/scripts/boat-rust-env.sh
cd "$root/pill"
cargo build --locked --release -p pill-hub --bin pill-hub
cargo build --locked --release -p pill-sync --example stand_in_node
cd "$root/pill/client"
npm --prefix sync ci --ignore-scripts --no-audit --no-fund >/dev/null
npm --prefix sync run build >/dev/null
npm --prefix app ci --ignore-scripts --no-audit --no-fund >/dev/null
npm --prefix app run build 2>&1 | tail -3
# Chrome's own libraries, where the image lacks them (best effort: a base that has them needs nothing).
if command -v apt-get >/dev/null 2>&1; then
  (apt-get update -qq && apt-get install -y -qq libnss3 libatk-bridge2.0-0 libgbm1 libxkbcommon0 libasound2t64 fonts-dejavu-core fonts-noto-core >/dev/null 2>&1) || (apt-get install -y -qq libasound2 >/dev/null 2>&1 || true)
fi
CHROME=$(sh sync/bench/chrome.sh)
export CHROME
cd app
mkdir -p test/out/ni-w6
set +e
node test/ni-w6-preflight-shots.mjs --out test/out/ni-w6 "$@"
code=$?
set -e
echo "SHEET_EXIT=$code" | tee test/out/ni-w6/exit.txt
if [ "${NI_W6_SOFT:-0}" = 1 ]; then exit 0; fi
exit "$code"
