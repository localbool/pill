#!/usr/bin/env node
// AskBench: a live, programmatically graded benchmark of whether an agent in
// Pill puts the member's decisions where they belong, as structured Inbox
// asks (choice parts, a recommendation, a context that reads cold, a brief
// pointer in the thread), and keeps answers inline when no decision is
// needed; and of what that costs in tokens. Part of PillBench (MIT; see
// README.md).
//
// One golden world (../kit/world.mjs: an isolated pill-hub with its bundled
// pill-node, its harness reaching its model through the telemetry proxy)
// takes the suite's one project, its periodic check-in off, and is
// snapshotted; each scenario runs in a fresh world restored from it
// (`createWorldPool`, `--concurrency` at once): seeded (decisions, wiki
// pages, an open ask, gated files), then the member's turn in a project
// thread (its Hive) or a Home thread (the owner's assistant), or a task a
// worker is dispatched on. What the turn did is graded deterministically
// (scenarios.mjs, graders.mjs) and reported on two axes, quality and
// efficiency (report.mjs).
//
//   node bench/ask/cli.mjs --hub <pill-hub> --node <pill-node> \
//     [--router http://127.0.0.1:8317 | --byo] [--harness claude-code=claude-opus-5-5] \
//     [--scale quick|full] [--only A01,A08] [--surface tiered|full] \
//     [--concurrency 4] [--out <dir>] [--keep] [--turn-ms 240000]
//   node bench/ask/cli.mjs --compare baseline.json candidate.json [--allow-mismatch]
//   node bench/ask/cli.mjs --list
//   node bench/ask/cli.mjs --static-only
//
// Harnesses: the metered ones (`claude-code`, `codex`, `pi`, through the
// telemetry proxy) and Antigravity (`antigravity=gemini-4-neon`, on
// pill-router's grant broker, costed from the hub's own usage record).
// `--byo` runs on your own provider key (PILL_BENCH_API_KEY, else the
// provider's variable) straight to the provider; `--router` names the
// pill-router (default PILL_HIVE_BENCH_ROUTER, else http://127.0.0.1:8317).
// Nothing else leaves the machine. $HOME is never changed, and an isolation
// guard proves no run wrote in the person's own harness homes.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { onAbort } from "../../e2e/lib/proc.mjs";
import { DEFAULT_HARNESS, DEFAULT_ROUTER, SURFACES, createWorldPool, parseHarness } from "../kit/world.mjs";
import { gradeWith } from "./graders.mjs";
import { SCALES, SCENARIOS, runScenario, scenarioProblems, seedGolden, seedTexts, selectScenarios, simulate } from "./scenarios.mjs";
import { buildReport, compareReports, renderCompare, renderScorecard } from "./report.mjs";
import { ASK_TARGETS, lintAsk } from "./overfit-lint.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export const USAGE = `usage:
  ask-bench --hub <pill-hub> --node <pill-node> [--router <url> | --byo] [--harness <id=model>]
            [--scale quick|full] [--only A01,A08,...] [--surface tiered|full] [--concurrency <n>]
            [--out <dir>] [--keep] [--turn-ms <ms>]
  ask-bench --compare <baseline.json> <candidate.json> [--allow-mismatch]
  ask-bench --list
  ask-bench --static-only`;

/** How long one member turn may run by default. */
export const DEFAULT_TURN_MS = 240_000;
/** How many scenario worlds run at once by default. */
export const DEFAULT_CONCURRENCY = 4;

const FLAGS = new Set(["hub", "node", "router", "harness", "only", "scenarios", "scale", "surface", "byo", "out", "compare", "list", "static-only", "allow-mismatch", "keep", "turn-ms", "concurrency", "help"]);
const BOOLEAN = new Set(["byo", "list", "static-only", "allow-mismatch", "keep", "help"]);
const CAMEL = { "static-only": "staticOnly", "allow-mismatch": "allowMismatch", scenarios: "only" };

/** The command line as options, or a refusal naming what is wrong. */
export function parseArgs(argv) {
  const o = { router: DEFAULT_ROUTER, harness: DEFAULT_HARNESS, only: null, scale: "quick", surface: "tiered", byo: false, out: null, compare: null, list: false, staticOnly: false, allowMismatch: false, keep: false, turnMs: DEFAULT_TURN_MS, concurrency: DEFAULT_CONCURRENCY, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    if (!FLAGS.has(name)) throw new Error(`unknown flag --${name}`);
    if (BOOLEAN.has(name)) {
      o[CAMEL[name] ?? name] = true;
      continue;
    }
    if (name === "compare") {
      const [b, c] = [argv[i + 1], argv[i + 2]];
      if (!b || !c || b.startsWith("--") || c.startsWith("--")) throw new Error("--compare takes <baseline.json> <candidate.json>");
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
    } else if (name === "concurrency") {
      o.concurrency = Number(v);
      if (!Number.isInteger(o.concurrency) || o.concurrency < 1) throw new Error(`--concurrency wants a positive whole number: ${v}`);
    } else o[CAMEL[name] ?? name] = v;
  }
  o.router = String(o.router).replace(/\/$/, "");
  // --byo goes straight to the provider: a router named beside it would be silently unused.
  if (o.byo && argv.includes("--router")) throw new Error("--byo and --router are exclusive: --byo goes straight to the provider on your own key");
  if (o.help || o.list || o.compare) return o;
  if (!SCALES.includes(o.scale)) throw new Error(`--scale is quick or full: ${o.scale}`);
  selectScenarios(o.only, o.scale);
  if (o.staticOnly) return o;
  if (!SURFACES.includes(o.surface)) throw new Error(`--surface is ${SURFACES.join(" or ")}: ${o.surface}`);
  // Every harness the world knows: the metered ones through the proxy, Antigravity on the grant broker.
  const h = parseHarness(o.harness);
  if (o.byo && h.auth !== "api") throw new Error(`${h.display} runs on pill-router's grant broker: --byo is not available for it (pass --router)`);
  if (!o.hub || !o.node) throw new Error("--hub <pill-hub> and --node <pill-node> are required");
  return o;
}

/** The scenario list, as `--list` prints it. */
export function listText() {
  const rows = SCENARIOS.map((s) => `${s.id}  ${s.slug.padEnd(42)} ${s.seat.padEnd(6)} ${s.axis.padEnd(15)} ${s.quick ? "quick+full" : "full      "} ${s.requires_ask ? "ask" : "no ask"}\n    ${s.title}`);
  return `${rows.join("\n")}\n${SCENARIOS.length} scenarios (${SCENARIOS.filter((s) => s.quick).length} in --scale quick; ${SCENARIOS.filter((s) => s.requires_ask).length} need an ask, ${SCENARIOS.filter((s) => !s.requires_ask).length} restraint)\n`;
}

/** The default output folder: a timestamped folder under pill/bench/out/ask/ (ignored by Git). */
export function defaultOut(outRoot = join(here, "..", "out", "ask")) {
  return join(outRoot, new Date().toISOString().replace(/[:.]/g, "-"));
}

/** The commit of the Pill tree the bench runs from, or null. */
function pillCommit() {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

// ------------------------------------------------------------------ --static-only

/**
 * A scenario's static self-check, no hub and no model: its metadata is
 * sound, its gold solution passes, its failure fails, an empty observation
 * fails by name (never a crash), and grading is deterministic. Answers
 * `{ id, pass, problems }`.
 */
export function staticCheck(s) {
  const problems = [...scenarioProblems(s)];
  const run = (what, fn) => {
    try {
      return fn();
    } catch (e) {
      problems.push(`${what} throws: ${e.message}`);
      return null;
    }
  };
  const good = run("its solution's grade", () => s.grade(simulate(s, s.solution)));
  if (good && !good.pass) problems.push(`its solution fails: ${good.failure_reasons.join("; ")}`);
  const bad = run("its failure's grade", () => s.grade(simulate(s, s.failure)));
  if (bad?.pass) problems.push("its failure passes");
  const empty = run("its empty grade", () => s.grade({}));
  if (empty?.pass) problems.push("its grader passes an empty observation");
  if (empty && !empty.failure_reasons?.length) problems.push("its grader fails an empty observation without saying why");
  const again = run("its solution's second grade", () => s.grade(simulate(s, s.solution)));
  if (good && again && JSON.stringify(good) !== JSON.stringify(again)) problems.push("grading is not deterministic");
  if (!seedTexts(s).length) problems.push("it seeds no text");
  return { id: s.id, pass: problems.length === 0, problems };
}

/** The anti-overfit lint as a static check: `{ pass, why }` (a missing target is skipped, as in WikiBench). */
export function lintCheck({ paths = ASK_TARGETS } = {}) {
  const present = paths.filter((p) => existsSync(p));
  if (!present.length) return { pass: true, why: "no targets on this tree (skipped)" };
  const r = lintAsk({ paths: present });
  return r.hits.length ? { pass: false, why: `${r.hits.length} AskBench n-gram(s) in what the agent is told: ${r.hits.slice(0, 3).map((h) => `"${h.ngram}" (${h.id})`).join(", ")}` } : { pass: true, why: null };
}

// ------------------------------------------------------------------ live runs

/** One scenario, run and graded in its world; a crash is its failure, named. */
export async function runOne(world, s, { project, scale, turnMs, log, goldenGaps = [] }) {
  const started = Date.now();
  const out = { id: s.id, slug: s.slug, title: s.title, axis: s.axis, seat: s.seat, requires_ask: s.requires_ask, expected: s.expected_baseline, scale };
  try {
    out.observations = await runScenario(world, s, { project, turnMs, log, goldenGaps });
    out.telemetry = out.observations.telemetry ?? null;
    out.grade = s.grade(out.observations);
  } catch (err) {
    out.error = String(err?.message ?? err).slice(0, 800);
    out.grade = gradeWith({ setup_gaps: [`run error: ${out.error}`] }, { axis: s.axis });
  }
  out.duration_ms = Date.now() - started;
  log(`${s.id}: ${out.grade.pass ? "PASS" : "FAIL"} score=${out.grade.score} hv=${out.grade.hard_violations?.length ?? 0}`);
  return out;
}

/** Runs the CLI; answers its exit code (0 ok, 1 a failed run, self-check or isolation, 2 a bad command line). */
export async function main(argv, { outRoot, createPool = createWorldPool } = {}) {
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
    process.stdout.write(renderCompare(compareReports(b, c, { allowMismatch: o.allowMismatch })));
    return 0;
  }
  if (o.staticOnly) {
    const picked = o.only ? selectScenarios(o.only, "full") : SCENARIOS;
    const results = picked.map(staticCheck);
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}${r.problems.length ? `: ${r.problems.join("; ")}` : ""}`);
    const lint = lintCheck();
    console.log(`${lint.pass ? "PASS" : "FAIL"} overfit-lint${lint.why ? `: ${lint.why}` : ""}`);
    const ok = results.every((r) => r.pass) && lint.pass;
    console.log(`askbench --static-only: ${results.filter((r) => r.pass).length}/${results.length} scenarios, overfit-lint ${lint.pass ? "ok" : "FAILED"}`);
    return ok ? 0 : 1;
  }

  const out = resolve(o.out ?? defaultOut(outRoot));
  mkdirSync(out, { recursive: true });
  const h = parseHarness(o.harness);
  const meta = { suite: "askbench", pill_commit: pillCommit(), harness: o.harness, model: h.model, record_model: h.modelName, router: o.byo ? "byo" : o.router, byo: o.byo, surface: o.surface, scale: o.scale, concurrency: o.concurrency, turn_ms: o.turnMs, telemetry: h.auth === "broker" ? "grant" : "proxy", started: new Date().toISOString(), out };
  const scenarios = selectScenarios(o.only, o.scale);
  const log = (l) => console.error(l);
  const results = [];
  let pool = null;
  let isolation = null;
  const write = () => {
    const done = results.filter(Boolean);
    const report = buildReport({ meta: { ...meta, finished: new Date().toISOString() }, scenarios: done, isolation: isolation ?? pool?.isolation?.() ?? null, gaps: pool?.gaps ?? [] });
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    writeFileSync(join(out, "scorecard.md"), renderScorecard(report));
    return report;
  };
  const offAbort = onAbort(
    (sig) => {
      meta.aborted = sig;
      try {
        write();
      } catch {}
    },
    { order: 80, name: "askbench report" },
  );
  let failed = false;
  try {
    pool = await createPool({ size: Math.min(o.concurrency, scenarios.length), seed: seedGolden, hub: o.hub, node: o.node, router: o.router, byo: o.byo, surface: o.surface, harness: o.harness, keep: o.keep, turnMs: o.turnMs, out, log });
    const project = pool.seeded?.project;
    if (!project) throw new Error("the golden world made no project");
    // The golden world's setup gaps (its check-in not turned off, say) fail every scenario run on its snapshot, by name.
    const goldenGaps = pool.golden?.gaps ?? [];
    const ran = await pool.run(scenarios, async (world, s, i) => {
      const r = await runOne(world, s, { project, scale: o.scale, turnMs: o.turnMs, log, goldenGaps });
      results[i] = r;
      write();
      return r;
    });
    // A world that never started: its scenario is a named failure, never left out.
    for (const [i, r] of ran.entries()) if (r?.error && !results[i]) results[i] = { id: scenarios[i].id, slug: scenarios[i].slug, title: scenarios[i].title, axis: scenarios[i].axis, seat: scenarios[i].seat, requires_ask: scenarios[i].requires_ask, scale: o.scale, error: r.error, grade: gradeWith({ setup_gaps: [`world error: ${r.error}`] }, { axis: scenarios[i].axis }) };
  } catch (err) {
    failed = true;
    meta.error = String(err?.message ?? err).slice(0, 800);
    console.error(`askbench: ${meta.error}`);
  } finally {
    isolation = pool ? pool.isolation() : { pass: false, violations: [], error: "no world pool" };
    pool?.close?.();
  }
  offAbort();
  const report = write();
  console.error(`askbench: ${report.summary.passed}/${report.summary.scenarios} passed, composite ${report.summary.composite}, hard violations ${report.summary.hard_violations}, cost units ${report.summary.cost_units ?? "–"}, isolation ${isolation?.pass ? "PASS" : "FAIL"}; ${join(out, "scorecard.md")}`);
  return failed || !isolation?.pass ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
