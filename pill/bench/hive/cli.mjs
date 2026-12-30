#!/usr/bin/env node
// HiveBench: a live, programmatically graded benchmark of Pill's hive mind,
// and of what it costs in tokens, context and prompt cache.
//
// One isolated, throwaway pill-hub with its bundled pill-node and gateway
// (../kit/world.mjs), its harness reaching pill-router through a
// transparent telemetry proxy (../kit/telemetry-proxy.mjs), runs thirteen
// hard scenarios (scenarios.mjs), each in a project of its own, and writes
// a report, a Markdown scorecard and the proxy's per-request telemetry
// (report.mjs). See README.md.
//
// pill/e2e/hive-bench.mjs is a thin shim over this module (same flags, exit
// codes and default output folder, pill/e2e/hive-bench-out/).
//
// The router defaults to PILL_HIVE_BENCH_ROUTER, else http://127.0.0.1:8317;
// nothing else leaves the machine.
//
//   node bench/hive/cli.mjs --hub <pill-hub> --node <pill-node> \
//     [--router http://127.0.0.1:8317 | --byo] [--harness codex=gpt-6-luna] \
//     [--scenarios S01,S05] [--scale quick|full] [--surface tiered|full] \
//     [--ab] [--host-confinement] [--out <dir>] [--keep] [--turn-ms 180000]
//   node bench/hive/cli.mjs --compare baseline.json current.json
//   node bench/hive/cli.mjs --list
//
// $HOME is never changed, and an isolation guard proves the run wrote
// nothing in the person's own harness homes.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { onAbort } from "../../e2e/lib/proc.mjs";
import { DEFAULT_HARNESS, DEFAULT_ROUTER, SURFACES, createWorld, parseMeteredHarness } from "../kit/world.mjs";
import { SCALES, SCENARIOS, paramsOf, runScenario, selectScenarios } from "./scenarios.mjs";
import { buildReport, compareReports, renderCompare, renderScorecard } from "./report.mjs";

const USAGE = `usage:
  hive-bench --hub <pill-hub> --node <pill-node> [--router <url> | --byo] [--harness <id=model>]
             [--scenarios S01,S05,...] [--scale quick|full] [--surface tiered|full] [--ab] [--host-confinement]
             [--out <dir>] [--keep] [--turn-ms <ms>]
  hive-bench --compare <baseline.json> <current.json>
  hive-bench --list`;

const FLAGS = new Set(["hub", "node", "router", "harness", "scenarios", "scale", "surface", "byo", "ab", "host-confinement", "out", "compare", "list", "keep", "turn-ms", "help"]);
const BOOLEAN = new Set(["ab", "byo", "host-confinement", "list", "keep", "help"]);

/** The command line as options, or a refusal naming what is wrong. */
export function parseArgs(argv) {
  const o = { router: DEFAULT_ROUTER, harness: DEFAULT_HARNESS, scenarios: null, scale: "full", surface: "tiered", byo: false, ab: false, hostConfinement: false, out: null, compare: null, list: false, keep: false, turnMs: 180_000, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    if (!FLAGS.has(name)) throw new Error(`unknown flag --${name}`);
    if (BOOLEAN.has(name)) {
      o[name === "host-confinement" ? "hostConfinement" : name] = true;
      continue;
    }
    if (name === "compare") {
      const [b, c] = [argv[i + 1], argv[i + 2]];
      if (!b || !c || b.startsWith("--") || c.startsWith("--")) throw new Error("--compare takes <baseline.json> <current.json>");
      o.compare = [b, c];
      i += 2;
      continue;
    }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
    i++;
    if (name === "turn-ms") {
      o.turnMs = Number(v);
      if (!Number.isFinite(o.turnMs) || o.turnMs <= 0) throw new Error(`--turn-ms wants a positive number: ${v}`);
    } else o[name] = v;
  }
  o.router = String(o.router).replace(/\/$/, "");
  // --byo goes straight to the provider: a router named beside it would be silently unused.
  if (o.byo && argv.includes("--router")) throw new Error("--byo and --router are exclusive: --byo goes straight to the provider on your own key");
  if (o.help || o.list || o.compare) return o;
  if (!SCALES.includes(o.scale)) throw new Error(`--scale is quick or full: ${o.scale}`);
  if (!SURFACES.includes(o.surface)) throw new Error(`--surface is ${SURFACES.join(" or ")}: ${o.surface}`);
  // HiveBench grades from the proxy's records: a harness outside it (Antigravity) is refused (exit 2).
  parseMeteredHarness(o.harness);
  selectScenarios(o.scenarios);
  if (!o.hub || !o.node) throw new Error("--hub <pill-hub> and --node <pill-node> are required");
  return o;
}

/** The scenario list, as `--list` prints it. */
export function listText() {
  const rows = SCENARIOS.map((s) => {
    const q = JSON.stringify(paramsOf(s, "quick"));
    const f = JSON.stringify(paramsOf(s, "full"));
    return `${s.id.padEnd(36)} expected=${s.expected_baseline.padEnd(6)} key=${s.key_metric}${f === "{}" ? "" : `  full=${f} quick=${q}`}\n    ${s.title}`;
  });
  return `${rows.join("\n")}\n${SCENARIOS.length} scenarios\n`;
}

/** The default output folder: a timestamped folder under `outRoot` (pill/bench/out/hive/ run directly). */
export function defaultOut(outRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "out", "hive")) {
  return join(outRoot, new Date().toISOString().replace(/[:.]/g, "-"));
}

/** Runs the CLI; answers its exit code (0 ok, 1 a failed run or isolation, 2 a bad command line). */
export async function main(argv, { outRoot } = {}) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    console.log(USAGE);
    return 0;
  }
  if (o.list) {
    process.stdout.write(listText());
    return 0;
  }
  if (o.compare) {
    const [b, c] = o.compare.map((p) => JSON.parse(readFileSync(p, "utf8")));
    process.stdout.write(renderCompare(compareReports(b, c)));
    return 0;
  }

  // By default under pill/bench/out/hive/ (pill/e2e/hive-bench-out/ through the shim; both ignored by Git), wherever it is run from.
  const out = resolve(o.out ?? defaultOut(outRoot));
  mkdirSync(out, { recursive: true });
  const meta = { harness: o.harness, record_model: parseMeteredHarness(o.harness).modelName, router: o.byo ? "byo" : o.router, byo: o.byo, surface: o.surface, telemetry: "proxy", scale: o.scale, ab: o.ab, host_confinement: o.hostConfinement, started: new Date().toISOString(), out };
  const scenarios = selectScenarios(o.scenarios);
  const results = [];
  const control = [];
  let isolation = null;
  let world = null;
  const write = () => {
    const report = buildReport({ meta: { ...meta, finished: new Date().toISOString(), root: world?.root ?? null }, scenarios: results, control, isolation, gaps: world?.gaps ?? [] });
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    writeFileSync(join(out, "scorecard.md"), renderScorecard(report));
    return report;
  };
  let failed = false;
  // Ctrl-C or SIGTERM: the report so far is written (the world's own handler, after it, stops and removes the run).
  const offAbort = onAbort(
    (sig) => {
      meta.aborted = sig;
      try {
        write();
      } catch {}
    },
    { order: 80, name: "hivebench report" },
  );
  try {
    world = await createWorld({ hub: o.hub, node: o.node, router: o.router, byo: o.byo, surface: o.surface, harness: o.harness, keep: o.keep, turnMs: o.turnMs, out });
    await world.start();
    for (const s of scenarios) {
      results.push(await runScenario(world, s, { scale: o.scale, memory: true, hostConfinement: o.hostConfinement, log: (l) => console.error(l) }));
      if (o.ab) control.push(await runScenario(world, s, { scale: o.scale, memory: false, hostConfinement: o.hostConfinement, log: (l) => console.error(`[off] ${l}`) }));
      write();
    }
  } catch (err) {
    failed = true;
    meta.error = String(err?.message ?? err).slice(0, 800);
    console.error(`hivebench: ${meta.error}`);
  } finally {
    if (world) isolation = await world.stop().catch((e) => ({ pass: false, violations: [], error: String(e) }));
  }
  offAbort();
  const report = write();
  console.error(`hivebench: ${report.summary.passed}/${report.summary.scenarios} passed, score ${report.summary.composite_score}, isolation ${isolation?.pass ? "PASS" : "FAIL"}; ${join(out, "scorecard.md")}`);
  return failed || !isolation?.pass ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
