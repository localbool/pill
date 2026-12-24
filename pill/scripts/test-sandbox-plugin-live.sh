#!/usr/bin/env bash
# Tests a Pill sandbox provider plugin end to end against an isolated,
# ephemeral Pill test hub (a fresh temp folder, a fresh record and keys.db,
# 127.0.0.1 only): 8 categories, a JSON + Markdown scorecard, and an orphan
# sweep that always runs (failure and Ctrl-C included).
#
#   pill/scripts/test-sandbox-plugin-live.sh --self-test        # the bundled mock, $0
#   E2B_TEST_KEY=... pill/scripts/test-sandbox-plugin-live.sh --live \
#     --plugin ./target/release/pill-sandbox-e2b --provider-id e2b.dev --credential-env E2B_TEST_KEY
#
# The key is read from the environment variable --credential-env names: never
# put it on the command line. Heavy runs belong on a build box (boat.dev), not
# a laptop. `--help` lists every option.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
suite="$here/../e2e/sandbox-provider-suite/bin/sandbox-provider-suite.mjs"

node_bin="${NODE:-node}"
if ! command -v "$node_bin" >/dev/null 2>&1; then
  echo "test-sandbox-plugin-live: node 22.4+ is needed (set NODE to its path)" >&2
  exit 2
fi
# 22.4 or newer: the suite runs on node's built-ins alone (node:test, fetch, AbortSignal.timeout).
if ! "$node_bin" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 4) ? 0 : 1)'; then
  echo "test-sandbox-plugin-live: node $("$node_bin" --version) is too old; 22.4+ is needed" >&2
  exit 2
fi

# No argument at all: the zero-cost mock self-test.
if [ "$#" -eq 0 ]; then
  set -- --self-test
fi

exec "$node_bin" "$suite" "$@"
