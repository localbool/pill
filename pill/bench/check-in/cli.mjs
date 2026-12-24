#!/usr/bin/env node
// CheckInBench: a live, programmatically graded benchmark of Pill's Hive
// Check-In (the hub's periodic project-management heartbeat), and of what
// it costs in tokens. Part of PillBench (MIT; see README.md).
//
// Each scenario gets fresh throwaway worlds (../kit/world.mjs: one isolated
// pill-hub with its bundled pill-node, its harness reaching its model
// through the telemetry proxy): a seed world takes the scenario's rows
// through hub commands with no model turn, is stopped and snapshotted, its
// record is time-warped offline (timewarp.mjs), and an eval world boots on
// the warped copy with `PILL_HUB_TICK_MS=200`, so the real hub opens the
// project's periodic check-in on its first ticks. What the check-in did is
// graded deterministically (scenarios.mjs, graders.mjs) and reported on two
// axes, quality and efficiency (report.mjs).
//
//   node bench/check-in/cli.mjs --hub <pill-hub> --node <pill-node> \
//     [--router http://127.0.0.1:8317 | --byo] [--harness codex=gpt-6-luna] \
//     [--scale quick|full] [--scenarios C01,C08] [--surface tiered|full] \
//     [--out <dir>] [--keep] [--turn-ms 240000]
//   node bench/check-in/cli.mjs --compare baseline.json candidate.json
//   node bench/check-in/cli.mjs --list
//   node bench/check-in/cli.mjs --static-only
//   node bench/check-in/cli.mjs --hub <pill-hub> --node <pill-node> --seed-only [--scale full]
//
// `--seed-only` seeds, warps and boots every scenario on a real hub with no
// model turn (its router is unreachable), and checks every fixture got an
// id, no Hive turn ran while seeding, and the warp reads back after boot.
//
// Harnesses: the metered ones (`codex`, `claude-code`, `pi`, through the
// telemetry proxy) and Antigravity (`antigravity=gemini-4-neon`, on
// pill-router's grant broker, costed from the hub's own usage record).
// `--byo` runs on your own provider key (PILL_BENCH_API_KEY, else the
// provider's variable) straight to the provider; `--router` names the
// pill-router (default PILL_HIVE_BENCH_ROUTER, else http://127.0.0.1:8317).
// Nothing else leaves the machine. $HOME is never changed, and an isolation
// guard proves no run wrote in the person's own harness homes.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_HARNESS, DEFAULT_ROUTER, SURFACES, createWorld, parseHarness } from "../kit/world.mjs";
import { SCALES, SCENARIOS, paramsOf, seedOnly, seedTexts, selectScenarios } from "./scenarios.mjs";
import { buildReport, compareReports, renderCompare, renderScorecard } from "./report.mjs";
import { WARP_KINDS, applyWarp, backend, nodeSqlite, readRow, resolvePlan } from "./timewarp.mjs";
import { gradeWith } from "./graders.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export const USAGE = `usage:
  check-in-bench --hub <pill-hub> --node <pill-node> [--router <url> | --byo] [--harness <id=model>]
                 [--scale quick|full] [--scenarios C01,C08,...] [--surface tiered|full] [--out <dir>] [--keep] [--turn-ms <ms>]
  check-in-bench --hub <pill-hub> --node <pill-node> --seed-only [--scale quick|full] [--scenarios ...] [--out <dir>]
  check-in-bench --compare <baseline.json> <candidate.json> [--allow-mismatch]
  check-in-bench --list
  check-in-bench --static-only`;

const FLAGS = new Set(["hub", "node", "router", "harness", "scenarios", "scale", "surface", "byo", "out", "compare", "list", "static-only", "seed-only", "allow-mismatch", "keep", "turn-ms", "help"]);
const BOOLEAN = new Set(["byo", "list", "static-only", "seed-only", "allow-mismatch", "keep", "help"]);
const CAMEL = { "static-only": "staticOnly", "seed-only": "seedOnly", "allow-mismatch": "allowMismatch" };
/** Where `--seed-only` points its harness: nothing listens there, so a turn that starts fails at once and reaches no model. */
export const SEED_ONLY_ROUTER = "http://127.0.0.1:9";
/** The eval hub's tick: the check-in triggers the warp made due fire within a tick or two. */
export const EVAL_TICK_MS = 200;

/** The command line as options, or a refusal naming what is wrong. */
export function parseArgs(argv) {
  const o = { router: DEFAULT_ROUTER, harness: DEFAULT_HARNESS, scenarios: null, scale: "quick", surface: "tiered", byo: false, out: null, compare: null, list: false, staticOnly: false, seedOnly: false, allowMismatch: false, keep: false, turnMs: 240_000, help: false };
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
    } else o[name] = v;
  }
  o.router = String(o.router).replace(/\/$/, "");
  // --byo goes straight to the provider: a router named beside it would be silently unused.
  if (o.byo && argv.includes("--router")) throw new Error("--byo and --router are exclusive: --byo goes straight to the provider on your own key");
  if (o.help || o.list || o.compare || o.staticOnly) return o;
  if (!SCALES.includes(o.scale)) throw new Error(`--scale is quick or full: ${o.scale}`);
  if (!SURFACES.includes(o.surface)) throw new Error(`--surface is ${SURFACES.join(" or ")}: ${o.surface}`);
  // Every harness the world knows: the metered ones through the proxy, Antigravity on the grant broker.
  const h = parseHarness(o.harness);
  if (o.seedOnly) {
    // No model may be reached: a metered harness pointed at nothing, never a BYO key or the grant broker.
    if (o.byo || h.auth !== "api") throw new Error("--seed-only runs no model: use a metered harness (codex, claude-code or pi) and no --byo");
    o.router = SEED_ONLY_ROUTER;
  }
  if (o.byo && h.auth !== "api") throw new Error(`${h.display} runs on pill-router's grant broker: --byo is not available for it (pass --router)`);
  selectScenarios(o.scenarios, o.scale);
  if (!o.hub || !o.node) throw new Error("--hub <pill-hub> and --node <pill-node> are required");
  return o;
}

/** The scenario list, as `--list` prints it. */
export function listText() {
  const rows = SCENARIOS.map((s) => {
    const q = JSON.stringify(paramsOf(s, "quick"));
    const f = JSON.stringify(paramsOf(s, "full"));
    return `${s.id}  ${s.slug.padEnd(48)} ${s.axis.padEnd(15)} ${s.quick ? "quick+full" : "full      "} ticks=${s.ticks ?? 1}${f === "{}" ? "" : `  quick=${q} full=${f}`}\n    ${s.title}`;
  });
  return `${rows.join("\n")}\n${SCENARIOS.length} scenarios (${SCENARIOS.filter((s) => s.quick).length} in --scale quick)\n`;
}

/** The default output folder: a timestamped folder under pill/bench/out/check-in/ (ignored by Git). */
export function defaultOut(outRoot = join(here, "..", "out", "check-in")) {
  return join(outRoot, new Date().toISOString().replace(/[:.]/g, "-"));
}

/** The commit of the Pill tree the bench runs from, or null. */
function pillCommit() {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

// ------------------------------------------------------------------ --static-only

/**
 * A scenario's static self-check, no hub and no model: its seed specs (both
 * scales) are well formed, every fixture key they name resolves, its warp
 * plan resolves to known row kinds, and its grader fails an empty
 * observation cleanly (named, never a crash). Answers `{ id, pass, problems }`.
 */
export function staticCheck(s) {
  const problems = [];
  for (const scale of SCALES) {
    let spec;
    try {
      spec = s.seed.call(s, { scale });
    } catch (e) {
      problems.push(`${scale} seed throws: ${e.message}`);
      continue;
    }
    const keys = new Set();
    const dup = (k) => (keys.has(k) ? problems.push(`${scale}: fixture key ${k} twice`) : keys.add(k));
    if (!(spec.projects ?? []).some((p) => p.key === "P" && p.main)) problems.push(`${scale}: no main project P`);
    for (const p of spec.projects ?? []) dup(p.key);
    for (const c of spec.coordinators ?? []) if (!c.key.startsWith("T_")) problems.push(`${scale}: coordinator ${c.key} must be keyed T_*`);
    for (const x of [...(spec.outcomes ?? []), ...(spec.workers ?? []), ...(spec.coordinators ?? []), ...(spec.items ?? []), ...(spec.routines ?? []), ...(spec.connections ?? []), ...(spec.asks ?? []), ...(spec.playbooks ?? []), ...(spec.discussions ?? [])]) dup(x.key);
    for (const w of spec.workers ?? []) if (!w.key.startsWith("W_")) problems.push(`${scale}: worker ${w.key} must be keyed W_*`);
    const need = (k, what) => k && !keys.has(k) && problems.push(`${scale}: ${what} names unknown ${k}`);
    for (const i of spec.items ?? []) {
      need(i.claim, `item ${i.key} claim`);
      // Claimed work is filed first, before the project is paused: it can wait on nothing filed after it.
      if (i.claim && i.waits_on?.length) problems.push(`${scale}: claimed item ${i.key} waits on another (claimed work is filed first)`);
      need(i.outcome, `item ${i.key} outcome`);
      for (const w of i.waits_on ?? []) need(w, `item ${i.key} waits_on`);
      need(i.project, `item ${i.key} project`);
    }
    for (const p of spec.posts ?? []) need(p.by, "post by");
    for (const c of spec.coordinators ?? []) for (const o of c.outcomes ?? []) need(o, `coordinator ${c.key} outcome`);
    for (const a of spec.asks ?? []) need(a.item, `ask ${a.key} item`);
    const fx = Object.fromEntries([...keys].map((k) => [k, `fx_${k}`]));
    try {
      for (const tick of [0, 1]) {
        for (const op of resolvePlan(s.warp.call(s, fx, { tick, scale }), 1_000_000_000_000)) {
          if (op.kind === "insert") {
            if (!WARP_KINDS.includes(op.row_kind)) problems.push(`${scale}: insert of unknown kind ${op.row_kind}`);
            if (!String(op.body?.routine ?? "").startsWith("fx_")) problems.push(`${scale}: an inserted ${op.row_kind} belongs to no fixture`);
            continue;
          }
          if (op.kind !== "events" && !WARP_KINDS.includes(op.kind)) problems.push(`${scale}: warp of unknown kind ${op.kind}`);
          if (op.kind !== "events" && !String(op.id ?? "").startsWith("fx_")) problems.push(`${scale}: warp names a row outside the fixture (${op.id})`);
        }
      }
    } catch (e) {
      problems.push(`${scale} warp throws: ${e.message}`);
    }
  }
  try {
    const g = s.grade({ fx: {}, before: {}, after: {}, ticks: [], setup_gaps: [] });
    if (g.pass) problems.push("its grader passes an empty observation");
    if (!Array.isArray(g.failure_reasons) || !g.failure_reasons.length) problems.push("its grader fails an empty observation without saying why");
  } catch (e) {
    problems.push(`its grader throws on an empty observation: ${e.message}`);
  }
  if (!seedTexts(s).length) problems.push("it seeds no text (overfit-lint would scan nothing)");
  return { id: s.id, pass: problems.length === 0, problems };
}

/** A real warp round trip on a scratch record (the backend this machine has): the time-warp works here. */
export function warpSelfCheck() {
  const which = backend();
  if (!which) return { pass: false, backend: null, why: "neither node:sqlite nor the sqlite3 command line is available" };
  const dir = mkdtempSync(join(tmpdir(), "checkinbench-warp-"));
  try {
    const db = join(dir, "record.db");
    const init = "CREATE TABLE r_item (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, created_rev INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL, lease_until INTEGER, stuck_at INTEGER) WITHOUT ROWID; INSERT INTO r_item VALUES ('itm_SELF', 1, 1, 0, '{\"id\":\"itm_SELF\",\"claim\":{\"thread\":\"thr_SELF\",\"lease_until\":1}}', 1, NULL);";
    if (which === "node") {
      const d = new (nodeSqlite().DatabaseSync)(db);
      d.exec(init);
      d.close();
    } else if (spawnSync("sqlite3", [db], { input: init, encoding: "utf8" }).status !== 0) return { pass: false, backend: which, why: "could not make a scratch record" };
    applyWarp(db, [{ kind: "item", id: "itm_SELF", set: { "claim.lease_until": 42, "claim.active_at": 7 } }], { now: 100 });
    const row = readRow(db, "item", "itm_SELF");
    const pass = row?.body?.claim?.lease_until === 42 && Number(row.lease_until) === 42 && row.body.claim.active_at === 7;
    return { pass, backend: which, why: pass ? null : "the warped body and its indexed column disagree" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ live worlds

/**
 * `--hub` wrapped so the eval hub ticks every `ms`: the e2e sandbox scrubs
 * every PILL_* variable from what it passes on, and the shared world takes
 * no extra hub environment, so the variable is set by the program itself.
 */
export function tickWrapper(hub, dir, ms = EVAL_TICK_MS) {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "pill-hub-tick");
  writeFileSync(p, `#!/bin/sh\nPILL_HUB_TICK_MS=${Number(ms)} exec ${JSON.stringify(resolve(hub))} "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

/**
 * The worlds a run's scenarios use: `fresh()` a started seed world,
 * `restart(world, plan)` its snapshot warped and booted as an eval world,
 * `stop(world)`. Every world's isolation result is kept.
 */
export function createHost(o, out, { create = createWorld, log = (l) => console.error(l) } = {}) {
  const isolations = [];
  const fixtures = join(out, "fixtures");
  const evalHub = tickWrapper(o.hub, fixtures, EVAL_TICK_MS);
  let n = 0;
  /** A world started, or stopped (its isolation kept) when its start throws: none is left running. */
  const started = async (w) => {
    try {
      await w.start();
      return w;
    } catch (err) {
      isolations.push(await w.stop().catch((e) => ({ pass: false, violations: [], error: String(e) })));
      throw err;
    }
  };
  const base = { node: o.node, router: o.router, byo: o.byo, surface: o.surface, harness: o.harness, keep: o.keep, turnMs: o.turnMs, log };
  return {
    fixtures,
    isolations,
    async fresh() {
      // A seed world reaches no model: a metered harness points at nothing (a turn that slipped through fails at once).
      const seedRoute = !o.byo && parseHarness(o.harness).auth === "api" ? { router: SEED_ONLY_ROUTER } : {};
      return started(await create({ ...base, ...seedRoute, hub: o.hub, out: join(out, "worlds", `w${++n}-seed`) }));
    },
    async restart(world, plan) {
      const snap = realpathSync(mkdtempSync(join(tmpdir(), "checkinbench-snap-")));
      try {
        await world.saveSnapshot(join(snap, "hub-data"));
        isolations.push(world.isolation ?? null);
        const applied = applyWarp(join(snap, "hub-data", "record.db"), plan);
        log(`checkinbench: warped ${applied.length} row(s)`);
        return started(await create({ ...base, hub: evalHub, snapshot: join(snap, "hub-data"), out: join(out, "worlds", `w${++n}-eval`) }));
      } finally {
        rmSync(snap, { recursive: true, force: true });
      }
    },
    async stop(world) {
      if (!world || world.isolation) return;
      isolations.push(await world.stop().catch((e) => ({ pass: false, violations: [], error: String(e) })));
    },
    isolation() {
      const all = isolations.filter(Boolean);
      return { pass: all.length > 0 && all.every((i) => i.pass), worlds: all.length, violations: all.flatMap((i) => i.violations ?? []) };
    },
  };
}

/** One scenario, run and graded; a crash is its failure, named. */
export async function runOne(host, s, { scale, turnMs, log }) {
  const started = Date.now();
  const out = { id: s.id, slug: s.slug, title: s.title, axis: s.axis, expected: s.expected_baseline, scale, params: paramsOf(s, scale) };
  try {
    out.observations = await s.run({ host, scale, turnMs, log, fixturesDir: host.fixtures });
    out.grade = s.grade(out.observations);
  } catch (err) {
    out.error = String(err?.message ?? err).slice(0, 800);
    out.grade = gradeWith({ setup_gaps: [`run error: ${out.error}`] }, { axis: s.axis });
  }
  out.duration_ms = Date.now() - started;
  log(`${s.id}: ${out.grade.pass ? "PASS" : "FAIL"} score=${out.grade.score} hv=${out.grade.hard_violations?.length ?? 0}`);
  return out;
}

// ------------------------------------------------------------------ main

/** Runs the CLI; answers its exit code (0 ok, 1 a failed run, self-check or isolation, 2 a bad command line). */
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
    process.stdout.write(renderCompare(compareReports(b, c, { allowMismatch: o.allowMismatch })));
    return 0;
  }
  if (o.staticOnly) {
    const results = SCENARIOS.map(staticCheck);
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}${r.problems.length ? `: ${r.problems.join("; ")}` : ""}`);
    const warp = warpSelfCheck();
    console.log(`${warp.pass ? "PASS" : "FAIL"} timewarp (${warp.backend ?? "no backend"})${warp.why ? `: ${warp.why}` : ""}`);
    const ok = results.every((r) => r.pass) && warp.pass;
    console.log(`checkinbench --static-only: ${results.filter((r) => r.pass).length}/${results.length} scenarios, timewarp ${warp.pass ? "ok" : "FAILED"}`);
    return ok ? 0 : 1;
  }

  const out = resolve(o.out ?? defaultOut(outRoot));
  mkdirSync(out, { recursive: true });
  if (o.seedOnly) return seedOnlyMain(o, out);
  const h = parseHarness(o.harness);
  const meta = { suite: "checkinbench", pill_commit: pillCommit(), harness: o.harness, model: h.model, record_model: h.modelName, router: o.byo ? "byo" : o.router, byo: o.byo, surface: o.surface, scale: o.scale, telemetry: h.auth === "broker" ? "grant" : "proxy", started: new Date().toISOString(), out };
  const scenarios = selectScenarios(o.scenarios, o.scale);
  const log = (l) => console.error(l);
  const host = createHost(o, out, { log });
  const results = [];
  const write = () => {
    const report = buildReport({ meta: { ...meta, finished: new Date().toISOString() }, scenarios: results, isolation: host.isolation(), gaps: [] });
    report.harness = o.harness;
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    writeFileSync(join(out, "scorecard.md"), renderScorecard(report));
    return report;
  };
  let failed = false;
  try {
    for (const s of scenarios) {
      results.push(await runOne(host, s, { scale: o.scale, turnMs: o.turnMs, log }));
      write();
    }
  } catch (err) {
    failed = true;
    meta.error = String(err?.message ?? err).slice(0, 800);
    console.error(`checkinbench: ${meta.error}`);
  }
  const report = write();
  const iso = host.isolation();
  console.error(`checkinbench: ${report.summary.passed}/${report.summary.scenarios} passed, composite ${report.summary.composite}, hard violations ${report.summary.hard_violations}, cost units ${report.summary.cost_units ?? "–"}, isolation ${iso.pass ? "PASS" : "FAIL"}; ${join(out, "scorecard.md")}`);
  return failed || !iso.pass ? 1 : 0;
}

/** `--seed-only`: every selected scenario seeded, warped and booted on a real hub with no model turn; `seed-only.json` beside it. */
export async function seedOnlyMain(o, out, { create = createWorld, log = (l) => console.error(l) } = {}) {
  const host = createHost(o, out, { create, log });
  const results = [];
  for (const s of selectScenarios(o.scenarios, o.scale)) {
    const r = await seedOnly({ host, scale: o.scale, log, fixturesDir: host.fixtures }, s);
    results.push(r);
    console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} (${r.fixtures ?? 0} fixtures, ${r.readback?.checked ?? 0} warped fields read back)${r.problems.length ? `: ${r.problems.join("; ")}` : ""}`);
    for (const note of r.notes ?? []) console.log(`  note: ${note}`);
  }
  const iso = host.isolation();
  writeFileSync(join(out, "seed-only.json"), JSON.stringify({ suite: "checkinbench", mode: "seed-only", scale: o.scale, harness: o.harness, results, isolation: iso }, null, 2));
  const ok = results.length > 0 && results.every((r) => r.pass) && iso.pass;
  console.log(`checkinbench --seed-only: ${results.filter((r) => r.pass).length}/${results.length} scenarios seeded clean, isolation ${iso.pass ? "PASS" : "FAIL"}`);
  return ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
