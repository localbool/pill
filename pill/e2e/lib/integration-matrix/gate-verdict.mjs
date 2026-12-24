#!/usr/bin/env node
// The release connect-matrix gate's verdict (scripts/release-connect-matrix-gate.sh): what each tier's report says
// blocks, less the known waivers, written to `gate.json`.
//
// A waiver file (`--known-waivers`, none by default) lists breaches known before a release, one `id:kind` (Tier 1,
// e.g. `github:install_asset_404`) or `id:code` (Tier 2, e.g. `linear:stuck-disabled`) a line; `#` starts a comment.
// A line waives that breach in every cell. An id is a manifest's, never `*` (no glob; the only breach recorded under
// the id `*`, `rows-unreadable`, is never waived): a line with `*` in its id is a bad file. Only a breach a tier's
// report names can be waived: a tier that crashed (exit 2), wrote no report, or had a cell that could not run fails
// the gate whatever the file says. A breach that says a check did not run (UNWAIVABLE: `harness_crash`,
// `profile_row_unreadable`, `harness`, `rows-unreadable`) is never waived either: a waiver line naming one is a bad
// file (exit 2).
//
//   node pill/e2e/lib/integration-matrix/gate-verdict.mjs --out DIR --decision '<json>' \
//     [--tier1 EXIT] [--tier2 EXIT] [--known-waivers FILE] [--error 'why']
//   node pill/e2e/lib/integration-matrix/gate-verdict.mjs --check-waivers FILE
//
// Writes DIR/gate.json and prints one line. Exits 0 when the gate passes, 1 when it does not, 2 on a bad call.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gateBlocking } from "../../integration-connect-ui-matrix.mjs";

const LINE = /^[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9_.-]+$/;

/**
 * Breaches that say a check did not run, never a known product bug: Tier 1's `harness_crash` and
 * `profile_row_unreadable`, Tier 2's `harness` and `rows-unreadable`. No waiver file may name one, and no verdict
 * subtracts one.
 */
export const UNWAIVABLE = new Set(["harness_crash", "profile_row_unreadable", "harness", "rows-unreadable"]);

/** Whether a breach's kind (Tier 1) or code (Tier 2) can never be waived. */
export const isUnwaivable = (kind) => UNWAIVABLE.has(String(kind ?? ""));

/**
 * A waiver file's breaches: a Set of `id:kind` keys. Throws on a line that is not one, that has `*` in its id (never a
 * glob, and no waivable breach is recorded under it), or that names an UNWAIVABLE kind.
 */
export function parseWaivers(text) {
  const keys = new Set();
  String(text ?? "")
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.replace(/#.*/, "").trim();
      if (!line) return;
      const id = line.includes(":") ? line.slice(0, line.indexOf(":")) : line;
      if (id.includes("*")) throw new Error(`waivers line ${i + 1}: "${raw.trim()}" has * in its id: ids are literal, never globs, and no waivable breach is recorded under *`);
      if (!LINE.test(line)) throw new Error(`waivers line ${i + 1}: "${raw.trim()}" is not id:kind`);
      const kind = line.slice(line.indexOf(":") + 1);
      if (isUnwaivable(kind)) throw new Error(`waivers line ${i + 1}: "${kind}" says a check did not run and is never waived`);
      keys.add(line);
    });
  return keys;
}

export function readWaivers(file) {
  if (!file) return new Set();
  if (!existsSync(file)) throw new Error(`no waiver file ${file}`);
  return parseWaivers(readFileSync(file, "utf8"));
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** One tier's breaches from its report: `{ breaches: [{ id, kind, cell? }], unwaivable: [why] }`. */
export function tierBreaches(tier, report) {
  if (!report) return { breaches: [], unwaivable: ["its report could not be read"] };
  if (tier === "tier1") {
    if (!report.gate || !Array.isArray(report.gate.breaches)) return { breaches: [], unwaivable: ["its report has no gate section"] };
    return { breaches: report.gate.breaches.map((b) => ({ id: b.id, kind: b.kind, severity: b.severity })), unwaivable: [] };
  }
  const failed = (report.cells ?? []).filter((c) => c.error).map((c) => `cell ${c.cell} could not run: ${String(c.error).slice(0, 200)}`);
  return { breaches: gateBlocking(report.records ?? []).map((b) => ({ id: b.id, kind: b.code, severity: b.sev, cell: b.cell })), unwaivable: failed };
}

/** Groups breaches by `id:kind`: `[{ key, id, kind, count, cells? }]`. */
function group(list) {
  const by = new Map();
  for (const b of list) {
    const key = `${b.id}:${b.kind}`;
    const g = by.get(key) ?? { key, id: b.id, kind: b.kind, severity: b.severity, count: 0 };
    g.count++;
    if (b.cell) (g.cells ??= []).includes(b.cell) || g.cells.push(b.cell);
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * The verdict of one tier that ran with exit `code` and wrote `report`: exit 0 passes; exit 1 passes only when every
 * breach its report names is waived and nothing unwaivable happened; anything else fails.
 */
export function judgeTier(tier, code, report, waivers = new Set()) {
  if (code == null) return null;
  const { breaches, unwaivable } = code === 0 ? { breaches: [], unwaivable: [] } : tierBreaches(tier, report);
  if (code !== 0 && code !== 1) unwaivable.unshift(`it crashed (exit ${code})`);
  if (code === 1 && !unwaivable.length && !breaches.length) unwaivable.push("it failed with no breach in its report");
  const all = group(breaches);
  // A check that did not run is never waived, whatever set of keys came in.
  const waives = (g) => waivers.has(g.key) && !isUnwaivable(g.kind);
  const waived = all.filter(waives);
  const fresh = all.filter((g) => !waives(g));
  return { exit: code, pass: !unwaivable.length && !fresh.length, unwaivable, waived, new_breaches: fresh };
}

/** gate.json: the decision, each tier's verdict, the waived and new breaches across tiers, and the result. */
export function gateReport({ decision, out, tier1 = null, tier2 = null, reports = {}, waivers = new Set(), waiversFile = null, error = null }) {
  const tiers = {};
  if (tier1 != null) tiers.tier1 = judgeTier("tier1", tier1, reports.tier1, waivers);
  if (tier2 != null) tiers.tier2 = judgeTier("tier2", tier2, reports.tier2, waivers);
  const ran = Object.values(tiers);
  const tag = (t) => (g) => ({ tier: t, ...g });
  const waived = Object.entries(tiers).flatMap(([t, v]) => v.waived.map(tag(t)));
  const fresh = Object.entries(tiers).flatMap(([t, v]) => v.new_breaches.map(tag(t)));
  const used = new Set(waived.map((w) => w.key));
  const pass = !error && (decision?.run === false || (ran.length > 0 && ran.every((v) => v.pass)));
  return {
    decision,
    ...(error ? { error } : {}),
    waivers_file: waiversFile,
    waivers: waivers.size,
    unused_waivers: [...waivers].filter((k) => !used.has(k)).sort(),
    tiers,
    waived,
    new_breaches: fresh,
    pass,
    out,
  };
}

function parseArgs(argv) {
  const o = { out: null, decision: null, tier1: null, tier2: null, waivers: null, error: null, check: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v == null) throw new Error(`${a} needs a value`);
      return v;
    };
    const code = (v) => {
      if (!/^\d+$/.test(v)) throw new Error(`${a} is an exit code, got ${JSON.stringify(v)}`);
      return Number(v);
    };
    switch (a) {
      case "--out": o.out = val(); break;
      case "--decision": o.decision = JSON.parse(val()); break;
      case "--tier1": o.tier1 = code(val()); break;
      case "--tier2": o.tier2 = code(val()); break;
      case "--known-waivers": o.waivers = val() || null; break;
      case "--error": o.error = val(); break;
      case "--check-waivers": o.check = val(); break;
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  return o;
}

export function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  if (o.check != null) {
    const n = readWaivers(o.check).size;
    console.log(`waivers: ${n}`);
    return 0;
  }
  if (!o.out) throw new Error("--out is required");
  const out = resolve(o.out);
  mkdirSync(out, { recursive: true });
  const waivers = readWaivers(o.waivers);
  const reports = { tier1: o.tier1 != null ? readJson(join(out, "tier1.json")) : null, tier2: o.tier2 != null ? readJson(join(out, "tier2.json")) : null };
  const g = gateReport({ decision: o.decision, out, tier1: o.tier1, tier2: o.tier2, reports, waivers, waiversFile: o.waivers ? resolve(o.waivers) : null, error: o.error });
  writeFileSync(join(out, "gate.json"), JSON.stringify(g, null, 2) + "\n");
  const t = Object.entries(g.tiers).map(([k, v]) => `${k} exit ${v.exit}${v.waived.length ? ` (${v.waived.length} waived)` : ""}${v.new_breaches.length ? ` ${v.new_breaches.length} new` : ""}${v.unwaivable.length ? ` ${v.unwaivable.length} unwaivable` : ""}`);
  console.log(`connect gate: ${g.pass ? "PASS" : "FAIL"}${t.length ? ` · ${t.join(" · ")}` : ""}${g.error ? ` · ${g.error}` : ""} · ${join(out, "gate.json")}`);
  if (!g.pass) for (const b of g.new_breaches.slice(0, 20)) console.error(`[connect-gate] new: ${b.tier} ${b.key}${b.cells ? ` (${b.cells.join(", ")})` : ""}`);
  return g.pass ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`[connect-gate] ${e.message}`);
    process.exit(2);
  }
}
