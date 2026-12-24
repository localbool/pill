#!/usr/bin/env bash
# The whole PO-0 qualification in one boat.dev job (never run locally):
#   job_start(command: "bash boat-bench.sh [--bootstrap] [run-bench args]", sandbox: { folder: <this dir> })
# Installs the locked deps + Playwright Chromium/WebKit, verifies the corpus against corpus/manifest.json (a missing
# or drifted manifest stops the job; --bootstrap writes a new one instead), runs the targeted tests, runs the bench,
# prints the report, then prints artifacts between ==ARTIFACT <name>== markers (base64). Any failing step fails the
# job, so its exit code is the receipt.
set -euo pipefail
cd "$(dirname "$0")"
BOOTSTRAP=""
if [ "${1:-}" = "--bootstrap" ]; then BOOTSTRAP="--bootstrap"; shift; fi
npm ci --no-audit --no-fund --loglevel=error
npx playwright install --with-deps chromium webkit > /tmp/pw-install.log 2>&1 || { tail -20 /tmp/pw-install.log; exit 1; }
if [ -n "$BOOTSTRAP" ]; then
  node generate-corpus.mjs --bootstrap > /dev/null
  echo "corpus: manifest bootstrapped (commit corpus/manifest.json)"
else
  node generate-corpus.mjs > /dev/null
  echo "corpus: generator reproduces every record in corpus/manifest.json"
fi
set +e
npm test 2>&1 | grep -E "^(✔|✖|ℹ (tests|pass|fail))"
status=("${PIPESTATUS[@]}")
set -e
[ "${status[0]}" -eq 0 ] || { echo "tests failed"; exit 1; }
node run-bench.mjs "$@"
node report.mjs out/results.json > out/report.md
cat out/report.md
emit() { echo "==ARTIFACT $1=="; base64 -w0 "$2"; echo; echo "==END=="; }
if [ -n "${EMIT_LOCK:-}" ]; then emit package-lock.json package-lock.json; fi
emit manifest.json corpus/manifest.json
gzip -9 -c out/results.json > /tmp/results.json.gz
emit results.json.gz /tmp/results.json.gz
