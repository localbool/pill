#!/usr/bin/env node
// WikiBench's entry point beside HiveBench's and WayBench's: a thin wrapper
// over pill/bench/wiki/cli.mjs (part of PillBench, see pill/bench/README.md).
// Same flags and exit codes; runs write under pill/bench/out/wiki/ (ignored
// by Git) unless `--out` says otherwise.
//
//   node e2e/wiki-bench.mjs --hub <pill-hub> --node <pill-node> [--scale quick] ...
//   node e2e/wiki-bench.mjs --static-only
//   node e2e/wiki-bench.mjs --list
//   node e2e/wiki-bench.mjs --compare baseline.json current.json

import { pathToFileURL } from "node:url";
import { main } from "../bench/wiki/cli.mjs";

export { USAGE, defaultOut, listText, main, parseArgs, staticChecks } from "../bench/wiki/cli.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
