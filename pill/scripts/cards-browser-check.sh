#!/usr/bin/env bash
# The hub's cards through real pill.link relays in real Chromium, WebKit and
# Firefox: builds the cards_browser_hub example (crates/hub/examples) and
# runs scripts/cards-browser-check.mjs (Playwright) against it, a relay of it
# behind a TLS proxy with a throwaway self-signed certificate (openssl). Then
# scripts/card-kit-frame-check.mjs: Pill's card kit in the app's own frame.
# Needs Node 22+. Installs Playwright (pinned: PLAYWRIGHT_VERSION, default
# 1.66.1, i.e. Chromium 161, WebKit 27.2 and its Firefox) and its browsers
# (PLAYWRIGHT_BROWSERS_PATH, default `<dir>/browsers`) into a Playwright
# directory, never into the repository or ~/.cache: PILL_CARDS_PLAYWRIGHT_DIR
# names one to keep and reuse across runs; left out, a scratch one removed
# on exit. INSTALL_DEPS=1 also installs the browsers' system libraries (as
# root, or with passwordless sudo). Heavy: run it on a cloud sandbox, never
# on a laptop.
set -euo pipefail
cd "$(dirname "$0")/.."

work="$(mktemp -d)"
pw="${PILL_CARDS_PLAYWRIGHT_DIR:-$work/pw}"
trap 'rm -rf "$work"' EXIT
mkdir -p "$pw"
pw="$(cd "$pw" && pwd)"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$pw/browsers}"

cargo build --locked --quiet -p pill-hub --example cards_browser_hub
binary="$(cargo metadata --format-version 1 --no-deps | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')/debug/examples/cards_browser_hub"
[ -x "$binary" ] || { echo "no cards_browser_hub at $binary" >&2; exit 1; }

(
  cd "$pw"
  [ -f package.json ] || npm init -y >/dev/null
  npm install --no-audit --no-fund --silent "playwright@${PLAYWRIGHT_VERSION:-1.66.1}"
  npx playwright --version
  npx playwright install chromium webkit firefox >/dev/null
  if [ "${INSTALL_DEPS:-0}" = 1 ]; then
    if [ "$(id -u)" = 0 ]; then
      npx playwright install-deps chromium webkit firefox >/dev/null
    else
      sudo -n env "PATH=$PATH" npx playwright install-deps chromium webkit firefox >/dev/null
    fi
  fi
)
# A throwaway self-signed pair for the TLS proxy in front of the third relay
# (the cards' unlock cookie is Secure; WebKit keeps it only over https).
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
cp scripts/cards-browser-check.mjs scripts/card-kit-frame-check.mjs "$pw/"
pill="$PWD"
cd "$pw"
checked=0
CARDS_TLS_CERT="$work/cert.pem" CARDS_TLS_KEY="$work/key.pem" node cards-browser-check.mjs "$binary" || checked=1
node card-kit-frame-check.mjs "$pill" || checked=1
exit "$checked"
