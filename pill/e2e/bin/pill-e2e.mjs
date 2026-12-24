#!/usr/bin/env node
// pill-e2e: the pill.dev end-to-end verification matrix. `pill-e2e --help`.

import { ArgError, USAGE, parseArgs } from "../lib/args.mjs";
import { runE2E } from "../lib/runner.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 4)) {
  console.error(`pill-e2e needs Node 22.4 or later (WebSocket built in); this is ${process.version}`);
  process.exit(2);
}

let plan;
try {
  plan = parseArgs(process.argv.slice(2), process.env);
} catch (e) {
  if (e instanceof ArgError) {
    console.error(`pill-e2e: ${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  throw e;
}
if (plan.help) {
  console.log(USAGE);
  process.exit(0);
}

const report = await runE2E(plan);
if (plan.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
else {
  const line = (l) => `  lane ${l.id} ${l.status.padEnd(28)} ${l.name}`;
  console.log(`\npill-e2e ${report.mode} ${report.runId}: ${report.overallPass ? "PASS" : "FAIL"}`);
  for (const l of report.lanes) console.log(line(l));
  if (report.selfTest) for (const c of report.selfTest) console.log(`  self-test ${c.status.padEnd(6)} ${c.name}`);
  console.log(`  isolation ${report.isolationProof?.pass ? "pass" : "FAIL"} (${report.isolationProof?.mode})`);
  console.log(`\n  ${report.files.json}\n  ${report.files.html}`);
}
// Children are stopped by the lanes; anything stuck must not keep the run alive.
process.exit(report.overallPass ? 0 : 1);
