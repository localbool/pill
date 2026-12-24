#!/usr/bin/env node
// Sizes tear MBT `cover:` floors over many seeds, never one (wiki engineering/tear-testing §5, TEAR-W6): runs
// `tear test <target> --fixed --runs N --seed S --json` for each calibration seed, reads every bare label's share
// (`tests[].report.labels[]`, labels collected without a category: the only ones a `cover` key matches in tear
// 0.4.0), and recommends for each (test, label):
//
//   floor = max(0, ⌊min − 300·√(p(1−p)/runs)⌋),  p = min/100,  min = the lowest share across the seeds (%)
//
// that is, the lowest share less three binomial SDs at that share, rounded down. A label with floor 0 or a share
// under 5% on some seed cannot hold a floor (`omit_or_reweight`: leave it out, or weight the model's choices toward
// it first). A label a seed never collected counts 0% there. With --verify-seeds, the held-out seeds then run and
// every recommended floor must hold on each (share ≥ floor). Zero dependencies; runs where tear-run.sh does.
//
//   node pill/scripts/tear-cover-calibrate.mjs pill/client/app/test/beside-deliverables.tear.ts
//   node pill/scripts/tear-cover-calibrate.mjs FILE --seeds 1..12 --verify-seeds 13..24 --json
//
// Options:
//   --runs <N>            trials per seed (default 200, as the PR gate runs)
//   --seeds <list>        calibration seeds: `1..12` (default), `1,3,5`, `1..3,7`
//   --verify-seeds <list> held-out seeds to check the floors on (default: none)
//   --test <id>           one test of the target (tear's --test)
//   --schedule <s>        random | pct (tear's --schedule)
//   --json                one JSON report on stdout
//   --dry-run             print each tear command, run nothing
//   --help                this text
//
// tear: TEAR_RUN_BIN (an executable given tear's arguments) when set, else `bash tear-run.sh` beside this script.
// TEAR_RUN_BIN is this script's alone: tear runs without it, so a wrapper that reads it too (tear-browser.sh, for
// `*.tear.tsx`) runs tear-run.sh instead of itself again. tear-browser.sh finds @anomaly/tear-browser from the
// working directory, so run it from pill/client/app:
//   cd pill/client/app && TEAR_BROWSER_REQUIRED=1 TEAR_RUN_BIN=$PWD/../../scripts/tear-browser.sh \
//     node ../../scripts/tear-cover-calibrate.mjs test/x.tear.tsx
// Each tear run is noted on stderr as it starts and ends (seconds, exit), so a slow seed shows.
// A floor of 100 (a share of 100% on every seed, 0 misses: 3 SDs of 0) holds only when the label is structurally
// certain (wiki engineering/tear-testing §5); such a row says `zero_miss: true`, with `nonstructural_floor`, the
// floor for a label that is not: 0 misses over all runs·seeds trials bound the miss rate at the rule of three, so
// p = 1 − 3/(runs·seeds) and ⌊100·p − 300·√(p(1−p)/runs)⌋, within 0..99 (0 when p ≤ 0).
// tear's own exit 1 (a counterexample or an unmet floor) still yields its labels and is only warned about.
// --json also lists every tear run (`seed_runs`: phase, seed, tear's exit and status).
// Exit: 0 floors recommended (and held on every held-out seed); 1 a run gave no report, or a held-out seed dipped
// under a recommended floor; 2 a usage fault (nothing run).

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `usage: tear-cover-calibrate.mjs <target> [--runs N] [--seeds 1..12] [--verify-seeds 13..24] [--test ID]
                                [--schedule random|pct] [--json] [--dry-run] [--help]

Recommends tear \`cover:\` floors from the lowest share across seeds less 3 binomial SDs, and checks them on
held-out seeds. Exit 0: floors recommended (and held). 1: a run gave no report, or a held-out seed dipped under a
floor. 2: a usage fault (nothing run).
`;

const here = path.dirname(fileURLToPath(import.meta.url));
/** Shares under this (%) on some seed cannot hold a floor. */
const RARE_PCT = 5;
const MAX_SEEDS = 1000;

function fault(msg) {
  process.stderr.write(`tear-cover-calibrate: ${msg}\n`);
  process.exit(2);
}

function note(msg) {
  process.stderr.write(`tear-cover-calibrate: ${msg}\n`);
}

/** `1..12`, `1,3,5`, `1..3,7` → [1, 2, …], in order, each once; positive integers only. */
export function parseSeeds(spec, flag) {
  const seeds = [];
  for (const part of String(spec).split(",")) {
    const m = /^\s*(\d+)\s*(?:\.\.\s*(\d+)\s*)?$/.exec(part);
    if (!m) fault(`${flag} ${JSON.stringify(spec)}: want seeds like 1..12, 1,3,5 or 1..3,7`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a) fault(`${flag} ${JSON.stringify(part.trim())}: want a range of positive seeds, low..high`);
    if (b - a + 1 > MAX_SEEDS) fault(`${flag}: at most ${MAX_SEEDS} seeds`);
    for (let s = a; s <= b; s++) if (!seeds.includes(s)) seeds.push(s);
  }
  if (seeds.length > MAX_SEEDS) fault(`${flag}: at most ${MAX_SEEDS} seeds`);
  return seeds;
}

function parseArgs(argv) {
  const o = { target: null, runs: 200, seeds: parseSeeds("1..12", "--seeds"), verifySeeds: [], test: null, schedule: null, json: false, dryRun: false };
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v === "" || v.startsWith("--")) fault(`${a} needs a value\n${HELP}`);
      return v;
    };
    switch (a) {
      case "--runs": {
        const v = value();
        if (!/^\d+$/.test(v) || Number(v) < 1 || !Number.isSafeInteger(Number(v))) fault(`--runs ${JSON.stringify(v)}: want a positive integer`);
        o.runs = Number(v);
        break;
      }
      case "--seeds":
        o.seeds = parseSeeds(value(), "--seeds");
        break;
      case "--verify-seeds":
        o.verifySeeds = parseSeeds(value(), "--verify-seeds");
        break;
      case "--test":
        o.test = value();
        break;
      case "--schedule": {
        const v = value();
        if (v !== "random" && v !== "pct") fault(`--schedule ${JSON.stringify(v)}: want random or pct`);
        o.schedule = v;
        break;
      }
      case "--json":
        o.json = true;
        break;
      case "--dry-run":
        o.dryRun = true;
        break;
      case "-h":
      case "--help":
        process.stdout.write(HELP);
        process.exit(0);
        break;
      default:
        if (a.startsWith("-")) fault(`unknown option ${JSON.stringify(a)}\n${HELP}`);
        targets.push(a);
    }
  }
  if (targets.length !== 1) fault(`want exactly one target (a *.tear.ts file or a host's Cargo.toml), got ${targets.length}\n${HELP}`);
  o.target = targets[0];
  if (!existsSync(o.target)) fault(`no such target: ${o.target}`);
  const overlap = o.verifySeeds.filter((s) => o.seeds.includes(s));
  if (overlap.length) fault(`--verify-seeds must be held out: ${overlap.join(",")} also calibrate`);
  return o;
}

function tearArgs(o, seed) {
  const args = ["test", o.target, "--fixed", "--runs", String(o.runs), "--seed", String(seed), "--json"];
  if (o.test) args.push("--test", o.test);
  if (o.schedule) args.push("--schedule", o.schedule);
  return args;
}

function tearCommand() {
  const bin = process.env.TEAR_RUN_BIN;
  return bin ? { cmd: bin, pre: [] } : { cmd: "bash", pre: [path.join(here, "tear-run.sh")] };
}

const quote = (s) => (/^[A-Za-z0-9_./:=,+-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** tear's JSON on stdout: the whole of it, else its last line that parses as a report. */
export function parseReport(stdout) {
  const text = stdout.trim();
  const candidates = [text, ...text.split("\n").reverse()];
  for (const c of candidates) {
    if (!c.trim().startsWith("{")) continue;
    try {
      const v = JSON.parse(c);
      if (v && typeof v === "object" && (Array.isArray(v.tests) || "labels" in v || "testId" in v || "status" in v)) return v;
    } catch {
      // not this one
    }
  }
  return null;
}

/** Map test id → Map bare label → percent, from one report (a multi-test `tests[]` or one test's report). */
export function bareShares(report, fallbackTest) {
  const out = new Map();
  const entries = Array.isArray(report.tests)
    ? report.tests.map((t) => [String(t.test ?? t.testId ?? fallbackTest), t.report ?? {}])
    : [[String(report.testId ?? report.test ?? fallbackTest), report]];
  for (const [id, r] of entries) {
    const labels = out.get(id) ?? new Map();
    for (const l of Array.isArray(r.labels) ? r.labels : []) {
      if (!l || typeof l.tag !== "string") continue;
      if (l.category !== undefined && l.category !== null && l.category !== "") continue; // categorized: no cover key matches it
      // tear's shares carry float noise (28.000000000000004): kept to 6 places.
      const pct = Math.round(Number(l.percent) * 1e6) / 1e6;
      if (Number.isFinite(pct)) labels.set(l.tag, pct);
    }
    out.set(id, labels);
  }
  return out;
}

/** The floor §5 recommends for a share of `minPct` % over `runs` trials. */
export function recommend(minPct, runs) {
  const p = minPct / 100;
  const sd = 300 * Math.sqrt((p * (1 - p)) / runs);
  const floor = Math.max(0, Math.floor(minPct - sd));
  const action = floor === 0 || minPct < RARE_PCT ? "omit_or_reweight" : "floor";
  return { sd, floor, action };
}

/**
 * A 100% share on every seed has an SD of 0, so §5's floor is 100: it holds only for a label collected on every
 * trial by construction. For one that is not, this floor: 0 misses in all `runs`·`seedCount` trials bound the miss
 * rate at 3/(runs·seedCount) (rule of three, 95%), so p = 1 − 3/(runs·seedCount), centred at 100·p, less 3 SDs of
 * one seed's share (`runs` trials), rounded down, within 0..99. 0 when p ≤ 0 (too few trials to bound anything) or
 * the counts are not positive. Null for any share under 100%, or none (NaN, undefined).
 */
export function nonstructuralFloor(minPct, runs, seedCount = 1) {
  if (!(minPct >= 100)) return null;
  if (!(runs > 0) || !(seedCount > 0)) return 0;
  const p = Math.max(0, Math.min(1, 1 - 3 / (runs * seedCount)));
  if (p <= 0) return 0;
  const sd = 300 * Math.sqrt((p * (1 - p)) / runs);
  return Math.min(99, Math.max(0, Math.floor(100 * p - sd)));
}

/** The environment tear runs in: this one less TEAR_RUN_BIN (ours alone; a wrapper reading it would run itself). */
export function tearEnv(env) {
  const out = { ...env };
  delete out.TEAR_RUN_BIN;
  return out;
}

/** One tear run: `run` ({ phase, seed, exit, status }) always, then `shares` or `error`. */
function runSeed(o, seed, phase, at) {
  const { cmd, pre } = tearCommand();
  note(`${phase} seed ${seed} (${at}): tear test --runs ${o.runs}`);
  const started = Date.now();
  const r = spawnSync(cmd, [...pre, ...tearArgs(o, seed)], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"], env: tearEnv(process.env) });
  note(`${phase} seed ${seed}: tear ${r.error ? `failed to run (${r.error.code ?? r.error.message})` : r.signal ? `killed by ${r.signal}` : `exited ${r.status}`} after ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const run = { phase, seed, exit: r.status ?? null, status: null };
  if (r.error) return { run: { ...run, status: "error" }, error: `seed ${seed}: ${r.error.message}` };
  const report = parseReport(r.stdout ?? "");
  if (!report) return { run, error: `seed ${seed}: tear exited ${r.status} with no JSON report` };
  run.status = typeof report.status === "string" ? report.status : null;
  if (r.status !== 0 && r.status !== 1) return { run, error: `seed ${seed}: tear exited ${r.status} (${report.status ?? "no status"}${report.error ? `: ${report.error}` : ""})` };
  if (r.status === 1 || (report.status && report.status !== "pass")) note(`seed ${seed}: tear says ${report.status ?? "fail"} (exit ${r.status}); its labels still count`);
  return { run, shares: bareShares(report, o.test ?? "default") };
}

const round2 = (x) => Math.round(x * 100) / 100;

function main() {
  const o = parseArgs(process.argv.slice(2));
  const { cmd, pre } = tearCommand();
  if (o.dryRun) {
    for (const s of o.seeds) process.stdout.write(`calibrate seed ${s}: ${[cmd, ...pre, ...tearArgs(o, s)].map(quote).join(" ")}\n`);
    for (const s of o.verifySeeds) process.stdout.write(`verify seed ${s}: ${[cmd, ...pre, ...tearArgs(o, s)].map(quote).join(" ")}\n`);
    process.exit(0);
  }

  const errors = [];
  // test → label → { seed → pct }
  const seen = new Map();
  // Every tear run, so a seed tear failed (a counterexample may cut trials short) shows in the JSON too.
  const seedRuns = [];
  for (const [i, seed] of o.seeds.entries()) {
    const r = runSeed(o, seed, "calibrate", `${i + 1}/${o.seeds.length}`);
    seedRuns.push(r.run);
    if (r.error) {
      errors.push(r.error);
      continue;
    }
    for (const [test, labels] of r.shares) {
      const byLabel = seen.get(test) ?? new Map();
      for (const [label, pct] of labels) {
        const bySeed = byLabel.get(label) ?? new Map();
        bySeed.set(seed, pct);
        byLabel.set(label, bySeed);
      }
      seen.set(test, byLabel);
    }
  }

  const rows = [];
  const cover = {};
  if (!errors.length) {
    for (const [test, byLabel] of seen) {
      for (const [label, bySeed] of byLabel) {
        const pcts = o.seeds.map((s) => bySeed.get(s) ?? 0);
        const missing = o.seeds.filter((s) => !bySeed.has(s));
        const minPct = Math.min(...pcts);
        const maxPct = Math.max(...pcts);
        const { sd, floor, action } = recommend(minPct, o.runs);
        const row = { test, label, min_pct: minPct, max_pct: maxPct, sd: round2(sd), floor, action, missing_seeds: missing, percents: Object.fromEntries(o.seeds.map((s, i) => [s, pcts[i]])) };
        if (action === "floor" && floor === 100) Object.assign(row, { zero_miss: true, nonstructural_floor: nonstructuralFloor(minPct, o.runs, o.seeds.length) });
        rows.push(row);
        if (action === "floor") (cover[test] ??= {})[label] = floor;
      }
    }
  }

  let verify = null;
  if (!errors.length && o.verifySeeds.length) {
    const failures = [];
    for (const [i, seed] of o.verifySeeds.entries()) {
      const r = runSeed(o, seed, "verify", `${i + 1}/${o.verifySeeds.length}`);
      seedRuns.push(r.run);
      if (r.error) {
        errors.push(r.error);
        continue;
      }
      for (const row of rows) {
        if (row.action !== "floor") continue;
        const pct = r.shares.get(row.test)?.get(row.label) ?? 0;
        if (pct < row.floor) failures.push({ seed, test: row.test, label: row.label, pct, floor: row.floor });
      }
    }
    verify = { seeds: o.verifySeeds, ok: failures.length === 0 && !errors.length, failures };
  }

  const ok = !errors.length && (verify === null || verify.ok);
  const result = { target: o.target, runs: o.runs, seeds: o.seeds, verify_seeds: o.verifySeeds, test: o.test, schedule: o.schedule, status: ok ? "ok" : "fail", errors, seed_runs: seedRuns, labels: rows, cover, verify };

  if (o.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const w = (s) => process.stdout.write(`${s}\n`);
    w(`tear-cover-calibrate: ${o.target} · runs ${o.runs} · seeds ${o.seeds.join(",")}${o.test ? ` · test ${o.test}` : ""}${o.schedule ? ` · schedule ${o.schedule}` : ""}`);
    for (const e of errors) w(`ERROR ${e}`);
    if (rows.length) {
      w(["test", "label", "min%", "max%", "3sd", "floor", "action"].join("\t"));
      for (const r of rows) w([r.test, r.label, r.min_pct, r.max_pct, r.sd, r.floor, r.action].join("\t"));
      w("cover floors (each test's `cover:`):");
      for (const [test, floors] of Object.entries(cover)) w(`  ${test}: ${JSON.stringify(floors)}`);
      const rare = rows.filter((r) => r.action !== "floor");
      if (rare.length) w(`omit or reweight first: ${rare.map((r) => `${r.test}/${r.label} (min ${r.min_pct}%)`).join(", ")}`);
      const certain = rows.filter((r) => r.zero_miss);
      if (certain.length) w(`floor 100 at 0 misses, structural labels only (else the nonstructural floor): ${certain.map((r) => `${r.test}/${r.label} (else ${r.nonstructural_floor})`).join(", ")}`);
    } else if (!errors.length) {
      w("no bare labels collected: nothing to floor");
    }
    if (verify) {
      w(`held-out seeds ${verify.seeds.join(",")}: ${verify.ok ? "every floor held" : "FAILED"}`);
      for (const f of verify.failures) w(`FAIL seed ${f.seed} ${f.test}/${f.label}: ${f.pct}% < floor ${f.floor}`);
    }
  }
  process.exit(ok ? 0 : 1);
}

/** Run as a script (also through a symlink: both sides resolved), not imported. */
function isEntry() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return path.resolve(process.argv[1]) === self;
  }
}

if (isEntry()) main();
