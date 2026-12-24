#!/usr/bin/env node
// CheckInBench's entry point beside HiveBench's and WayBench's
// (pill/e2e/hive-bench.mjs, pill/e2e/way-bench.mjs): a thin wrapper over
// pill/bench/check-in/cli.mjs (part of PillBench, see
// pill/bench/check-in/README.md). Same flags and exit codes; runs write
// under pill/bench/out/check-in/ (ignored by Git) unless `--out` says
// otherwise.
//
//   node e2e/check-in-bench.mjs --hub <pill-hub> --node <pill-node> [--scale quick] ...
//   node e2e/check-in-bench.mjs --static-only
//   node e2e/check-in-bench.mjs --list
//   node e2e/check-in-bench.mjs --compare baseline.json candidate.json

import { pathToFileURL } from "node:url";
import { main } from "../bench/check-in/cli.mjs";

export { USAGE, defaultOut, listText, main, parseArgs } from "../bench/check-in/cli.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
