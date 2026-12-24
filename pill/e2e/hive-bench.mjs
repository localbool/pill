#!/usr/bin/env node
// HiveBench's original entry point, kept as a thin shim: HiveBench now lives
// in pill/bench/hive/ (part of PillBench, see pill/bench/README.md). Same
// flags, same exit codes, same `listText` and `parseArgs`, and the same
// default output folder, pill/e2e/hive-bench-out/ (ignored by Git).
//
//   node e2e/hive-bench.mjs --hub <pill-hub> --node <pill-node> [--scale quick] ...
//   node e2e/hive-bench.mjs --compare baseline.json current.json
//   node e2e/hive-bench.mjs --list

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../bench/hive/cli.mjs";

export { defaultOut, listText, main, parseArgs } from "../bench/hive/cli.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2), { outRoot: join(dirname(fileURLToPath(import.meta.url)), "hive-bench-out") }).then((code) => process.exit(code));
}
