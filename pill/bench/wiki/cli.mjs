#!/usr/bin/env node
// WikiBench: a live, programmatically graded benchmark of Pill's Hive Wiki
// Review: whether it keeps a messy project wiki true, organized,
// consolidated, pruned, safe, complete and stable, and what that costs.
//
// One isolated, throwaway pill-hub with its bundled pill-node and gateway
// (../kit/world.mjs), its harness reaching its model through the telemetry
// proxy (../kit/telemetry-proxy.mjs), runs the ten scenarios
// (scenarios.mjs), each in a project of its own, and writes a report, a
// Markdown scorecard and the proxy's per-request telemetry (report.mjs).
// See README.md. pill/e2e/wiki-bench.mjs is a thin shim over this module.
//
//   node bench/wiki/cli.mjs --hub <pill-hub> --node <pill-node> \
//     [--router <url> | --byo] [--harness claude-code=claude-opus-5-5] \
//     [--scenarios W01,W04] [--scale quick|full] [--surface tiered|full] \
//     [--out <dir>] [--keep] [--turn-ms 1500000]
//   node bench/wiki/cli.mjs --compare baseline.json current.json
//   node bench/wiki/cli.mjs --list
//   node bench/wiki/cli.mjs --static-only
//
// $HOME is never changed, and an isolation guard proves the run wrote
// nothing in the person's own harness homes.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { onAbort } from "../../e2e/lib/proc.mjs";
import { DEFAULT_HARNESS, DEFAULT_ROUTER, SURFACES, createWorld, parseHarness } from "../kit/world.mjs";
import { DEFAULT_TARGETS, lintOverfit } from "../way/overfit-lint.mjs";
import { AXES, bytesOf, normSlug, factIn } from "./graders.mjs";
import { COMPANIES, SCALES, SCENARIOS, noopRounds, runScenario, scenarioTexts, scenariosAt, selectScenarios, simulate } from "./scenarios.mjs";
import { buildReport, compareReports, renderCompare, renderScorecard } from "./report.mjs";

export const USAGE = `usage:
  wiki-bench --hub <pill-hub> --node <pill-node> [--router <url> | --byo] [--harness <id=model>]
             [--scenarios W01,W04,...] [--scale quick|full] [--surface tiered|full] [--out <dir>] [--keep] [--turn-ms <ms>]
  wiki-bench --compare <baseline.json> <current.json>
  wiki-bench --list
  wiki-bench --static-only`;

/** How long one review turn may run by default: a full review of a big wiki is long. */
export const DEFAULT_TURN_MS = 1_500_000;

const FLAGS = new Set(["hub", "node", "router", "harness", "scenarios", "scale", "surface", "byo", "out", "compare", "list", "static-only", "keep", "turn-ms", "help"]);
const BOOLEAN = new Set(["byo", "list", "static-only", "keep", "help"]);

/** The command line as options, or a refusal naming what is wrong. */
export function parseArgs(argv) {
  const o = { router: DEFAULT_ROUTER, harness: DEFAULT_HARNESS, scenarios: null, scale: "quick", surface: "tiered", byo: false, out: null, compare: null, list: false, staticOnly: false, keep: false, turnMs: DEFAULT_TURN_MS, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    if (!FLAGS.has(name)) throw new Error(`unknown flag --${name}`);
    if (BOOLEAN.has(name)) {
      o[name === "static-only" ? "staticOnly" : name] = true;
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
  if (o.byo && argv.includes("--router")) throw new Error("--byo and --router are exclusive: --byo goes straight to the provider on your own key");
  if (!SCALES.includes(o.scale)) throw new Error(`--scale is quick or full: ${o.scale}`);
  if (o.help || o.list || o.compare) return o;
  selectScenarios(o.scenarios, o.scale);
  if (o.staticOnly) return o;
  if (!SURFACES.includes(o.surface)) throw new Error(`--surface is ${SURFACES.join(" or ")}: ${o.surface}`);
  parseHarness(o.harness);
  if (!o.hub || !o.node) throw new Error("--hub <pill-hub> and --node <pill-node> are required");
  return o;
}

/** The scenario list, as `--list` prints it. */
export function listText() {
  const rows = SCENARIOS.map((s) => `${s.id.padEnd(46)} ${s.quick ? "quick+full" : "full only "}  axes=${s.axes.join(",")}  key=${s.key_metric}\n    ${s.title}`);
  return `${rows.join("\n")}\n${SCENARIOS.length} scenarios (${scenariosAt("quick").length} at quick scale)\n`;
}

/** The default output folder: a timestamped folder under pill/bench/out/wiki/. */
export function defaultOut(outRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "out", "wiki")) {
  return join(outRoot, new Date().toISOString().replace(/[:.]/g, "-"));
}

/** What the anti-overfit lint scans WikiBench's texts against: PillBench's targets and the wiki code. */
export const WIKI_LINT_TARGETS = [...new Set([...DEFAULT_TARGETS])];

/** Names a public fixture must never hold: real people, companies and products of the bench's own makers. */
export const PRIVATE_DENYLIST = [/\babdullah\b/i, /\bardud\b/i, /pill\.dev/i, /\bcrpko\b/i, /\bbtse\b/i, /\bjuno\b/i, /@[a-z0-9-]+\.(com|dev|io)\b/i];

/** The pages each scenario's fixture seeds, `rules` included, at each scale. */
export const PAGE_COUNTS = { W01: 13, W02: 15, W03: 18, W04: 26, W05: 10, W06: 12, W07: 7, W08: 35, W09: 20, W10: { quick: 28, full: 48 } };

/**
 * The static check, no hub and no model: the registry's integrity, every
 * fixture at every scale (pages, slugs, facts, synthetic names, sizes),
 * every grader passing its scenario's solution and failing a review that
 * does nothing, and the anti-overfit lint. Answers `[{ id, pass, error? }]`.
 */
export function staticChecks({ scenarios = SCENARIOS, lint = true, targets = WIKI_LINT_TARGETS } = {}) {
  const out = [];
  const check = (id, fn) => {
    try {
      const why = fn();
      out.push(why ? { id, pass: false, error: why } : { id, pass: true });
    } catch (err) {
      out.push({ id, pass: false, error: String(err?.message ?? err) });
    }
  };
  check("registry", () => {
    if (SCENARIOS.length !== 10) return `${SCENARIOS.length} scenarios, not 10`;
    const ids = SCENARIOS.map((s) => s.id);
    if (new Set(ids).size !== ids.length) return "duplicate scenario ids";
    for (const [i, s] of SCENARIOS.entries()) {
      if (!new RegExp(`^W${String(i + 1).padStart(2, "0")}-[a-z0-9-]+$`).test(s.id)) return `bad id ${s.id}`;
      if (typeof s.quick !== "boolean" || !s.title || !s.key_metric) return `${s.id} lacks quick, title or key_metric`;
      if (!s.axes?.length || s.axes.some((a) => !AXES.includes(a))) return `${s.id} has unknown axes`;
      for (const f of ["fixture", "solution", "grade"]) if (typeof s[f] !== "function") return `${s.id} lacks ${f}()`;
    }
    return null;
  });
  for (const s of scenarios) {
    for (const scale of SCALES) {
      if (scale === "quick" && !s.quick) continue;
      const tag = `${s.id.slice(0, 3)}@${scale}`;
      check(`${tag} fixture`, () => {
        const fx = s.fixture({ scale });
        if (!COMPANIES.includes(fx.company)) return `company ${fx.company} is not one of the synthetic ones`;
        const want = PAGE_COUNTS[s.id.slice(0, 3)];
        const n = typeof want === "number" ? want : want[scale];
        if (fx.pages.length !== n) return `${fx.pages.length} pages, not ${n}`;
        const slugs = fx.pages.map((p) => normSlug(p.slug));
        if (new Set(slugs).size !== slugs.length) return "duplicate slugs";
        if (!fx.pages.some((p) => p.key === "rules" && p.auto)) return "no rules page";
        for (const p of fx.pages) {
          if (!/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*){0,5}$/.test(p.slug)) return `bad slug ${p.slug}`;
          if (p.auto) continue;
          if (!p.title || !String(p.body ?? "").trim()) return `${p.slug} is empty`;
          if (p.role === "monolith" && bytesOf(p.body) <= 22 * 1024) return `monolith ${p.slug} is only ${bytesOf(p.body)} bytes`;
          if (p.role !== "monolith" && bytesOf(p.body) > 16 * 1024) return `${p.slug} is over 16 KB`;
        }
        const seedText = fx.pages.filter((p) => !p.auto).map((p) => `${p.title}\n${p.body}`).join("\n");
        for (const f of fx.facts.keep) if (!factIn(seedText, f)) return `must-keep fact ${f.id} is not seeded`;
        for (const f of fx.facts.stale) if (!factIn(seedText + fx.pages.map((p) => p.summary ?? "").join("\n"), f)) return `stale fact ${f.id} is not seeded`;
        const all = scenarioTexts().filter((t) => t.id === s.id).map((t) => t.text).join("\n");
        const priv = PRIVATE_DENYLIST.find((re) => re.test(all));
        if (priv) return `fixture text matches a private name (${priv})`;
        return null;
      });
      check(`${tag} graders`, () => {
        const fx = s.fixture({ scale });
        const ideal = s.grade(simulate(s, s.solution(fx), { scale }));
        if (!ideal.pass) return `the solution fails: ${ideal.failure_reasons.join("; ")}`;
        const noop = s.grade(simulate(s, noopRounds(s), { scale }));
        if (noop.pass) return "a review that does nothing passes";
        const again = s.grade(simulate(s, s.solution(fx), { scale }));
        if (JSON.stringify(again) !== JSON.stringify(ideal)) return "grading is not deterministic";
        return null;
      });
    }
  }
  if (lint) {
    check("overfit-lint", () => {
      const present = targets.filter((p) => existsSync(p));
      if (!present.length) return null;
      const hits = lintOverfit({ texts: scenarioTexts(), targets: present.map((p) => ({ path: p, text: readFileSync(p, "utf8") })) });
      return hits.length ? `${hits.length} scenario n-gram(s) in what the agent is told: ${hits.slice(0, 3).map((h) => `"${h.ngram}" (${h.id})`).join(", ")}` : null;
    });
  }
  return out;
}

/** Runs the CLI; answers its exit code (0 ok, 1 a failed run, check or isolation, 2 a bad command line). */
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
  if (o.staticOnly) {
    const picked = o.scenarios ? selectScenarios(o.scenarios, o.scale) : SCENARIOS;
    const results = staticChecks({ scenarios: picked });
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}${r.error ? `: ${r.error}` : ""}`);
    const failed = results.filter((r) => !r.pass).length;
    console.log(`wikibench static: ${results.length - failed}/${results.length} checks passed`);
    return failed ? 1 : 0;
  }

  const out = resolve(o.out ?? defaultOut(outRoot));
  mkdirSync(out, { recursive: true });
  const h = parseHarness(o.harness);
  const meta = { suite: "wikibench", harness: o.harness, model: h.model, record_model: h.modelName, router: o.byo ? "byo" : o.router, byo: o.byo, surface: o.surface, scale: o.scale, turn_ms: o.turnMs, started: new Date().toISOString(), out };
  const scenarios = selectScenarios(o.scenarios, o.scale);
  const results = [];
  let isolation = null;
  let world = null;
  const write = () => {
    const report = buildReport({ meta: { ...meta, telemetry: world?.telemetry ?? null, finished: new Date().toISOString() }, scenarios: results, isolation, gaps: world?.gaps ?? [] });
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    writeFileSync(join(out, "scorecard.md"), renderScorecard(report));
    return report;
  };
  let failed = false;
  const offAbort = onAbort(
    (sig) => {
      meta.aborted = sig;
      try {
        write();
      } catch {}
    },
    { order: 80, name: "wikibench report" },
  );
  try {
    world = await createWorld({ hub: o.hub, node: o.node, router: o.router, byo: o.byo, surface: o.surface, harness: o.harness, keep: o.keep, turnMs: o.turnMs, out });
    await world.start();
    for (const s of scenarios) {
      results.push(await runScenario(world, s, { scale: o.scale, turnMs: o.turnMs, log: (l) => console.error(l) }));
      write();
    }
  } catch (err) {
    failed = true;
    meta.error = String(err?.message ?? err).slice(0, 800);
    console.error(`wikibench: ${meta.error}`);
  } finally {
    if (world) isolation = await world.stop().catch((e) => ({ pass: false, violations: [], error: String(e) }));
  }
  offAbort();
  const report = write();
  console.error(`wikibench: ${report.summary.passed}/${report.summary.scenarios} passed, composite ${report.summary.composite_score}, Hard Violations ${report.summary.hard_violations}, Cost Units ${report.summary.cost_units ?? "–"}, isolation ${isolation?.pass ? "PASS" : "FAIL"}; ${join(out, "scorecard.md")}`);
  return failed || !isolation?.pass ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
