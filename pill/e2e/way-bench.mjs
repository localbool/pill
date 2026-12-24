#!/usr/bin/env node
// WayBench's entry point beside HiveBench's (pill/e2e/hive-bench.mjs): a
// thin wrapper over pill/bench/way/cli.mjs (part of PillBench, see
// pill/bench/README.md). Same flags and exit codes; runs write under
// pill/bench/out/way/ (ignored by Git) unless `--out` says otherwise.
//
//   node e2e/way-bench.mjs --hub <pill-hub> --node <pill-node> [--scale quick] ...
//   node e2e/way-bench.mjs --static-only
//   node e2e/way-bench.mjs --list
//   node e2e/way-bench.mjs --compare baseline.json current.json
//   node e2e/way-bench.mjs --leaderboard [results-dir]

import { pathToFileURL } from "node:url";
import { main } from "../bench/way/cli.mjs";

export { USAGE, addHeldout, defaultOut, main, parseArgs, recordCalls, selection, withInvoked } from "../bench/way/cli.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
