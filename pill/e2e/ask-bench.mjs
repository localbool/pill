#!/usr/bin/env node
// AskBench's entry point beside HiveBench's, WayBench's, WikiBench's and
// CheckInBench's (pill/e2e/hive-bench.mjs, way-bench.mjs, wiki-bench.mjs,
// check-in-bench.mjs): a thin wrapper over pill/bench/ask/cli.mjs (part of
// PillBench, see pill/bench/ask/README.md). Same flags and exit codes; runs
// write under pill/bench/out/ask/ (ignored by Git) unless `--out` says
// otherwise.
//
//   node e2e/ask-bench.mjs --hub <pill-hub> --node <pill-node> [--scale quick] ...
//   node e2e/ask-bench.mjs --static-only
//   node e2e/ask-bench.mjs --list
//   node e2e/ask-bench.mjs --compare baseline.json candidate.json

import { pathToFileURL } from "node:url";
import { main } from "../bench/ask/cli.mjs";

export { USAGE, defaultOut, listText, main, parseArgs } from "../bench/ask/cli.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
