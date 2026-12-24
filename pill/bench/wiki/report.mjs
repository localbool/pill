// WikiBench's report: the JSON a run writes (`report.json`, `wikibench@1`),
// its Markdown scorecard (`scorecard.md`), and the comparison of two runs
// (`--compare baseline.json current.json`): the paired median Cost Units
// ratio with a bootstrap 95% confidence interval and a strict
// non-regression gate. Pure functions of plain data.

import { BENCH_VERSION, median, mulberry32, recordModelWarning } from "../kit/report.mjs";
import { AXES } from "./graders.mjs";

export const SCHEMA = "wikibench@1";

const pct = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "–" : `${(100 * v).toFixed(digits)}%`);
const int = (v) => (v == null || !Number.isFinite(v) ? "–" : Math.round(v).toLocaleString("en-US"));
const num = (v, d = 2) => (v == null || !Number.isFinite(v) ? "–" : (+v.toFixed(d)).toLocaleString("en-US"));
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const round = (v, d = 4) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const sum = (xs) => xs.reduce((a, x) => a + (Number.isFinite(x) ? x : 0), 0);
const mean = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, x) => a + x, 0) / v.length : null;
};

/** A scenario's Cost Units: its telemetry's, null when nothing metered it. */
export const costOf = (s) => (Number.isFinite(s?.telemetry?.cost_units) && s.telemetry.cost_units > 0 ? s.telemetry.cost_units : null);

/** The run's summary: passes, composite, axes, Hard Violations, and efficiency. */
export function summarize(scenarios, { isolation = null, codex = false } = {}) {
  const passed = scenarios.filter((s) => s.grade?.pass).length;
  const axes = {};
  for (const a of AXES) {
    const v = mean(scenarios.map((s) => s.grade?.axes?.[a]).filter((x) => x != null));
    axes[a] = v == null ? null : Math.round(v);
  }
  const t = scenarios.map((s) => s.telemetry ?? null);
  const metered = t.filter(Boolean);
  const tk = (k) => (metered.length ? sum(metered.map((x) => x[k])) : null);
  const allIn = (tk("input_tokens") ?? 0) + (tk("cached_input_tokens") ?? 0) + (tk("cache_creation_input_tokens") ?? 0);
  const eff = scenarios.map((s) => s.grade?.metrics?.efficiency ?? {});
  const busts = metered.some((x) => x.prefix_busts == null) || !metered.length ? null : sum(metered.map((x) => x.prefix_busts));
  return {
    scenarios: scenarios.length,
    passed,
    failed: scenarios.length - passed,
    composite_score: scenarios.length ? Math.round(sum(scenarios.map((s) => s.grade?.score ?? 0)) / scenarios.length) : 0,
    axes,
    hard_violations: sum(scenarios.map((s) => s.grade?.hard_violations?.length ?? 0)),
    errors: scenarios.filter((s) => s.error).length,
    metered_scenarios: metered.length,
    cost_units: metered.length ? Math.round(100 * sum(metered.map((x) => x.cost_units))) / 100 : null,
    input_tokens: tk("input_tokens"),
    cached_input_tokens: tk("cached_input_tokens"),
    cache_creation_input_tokens: tk("cache_creation_input_tokens"),
    output_tokens: tk("output_tokens"),
    total_tokens: tk("total_tokens"),
    cache_hit_rate: allIn ? (tk("cached_input_tokens") ?? 0) / allIn : null,
    prefix_busts: busts,
    usage_missing: tk("usage_missing"),
    wiki_index_calls: eff.some((e) => e.wiki_index_calls != null) ? sum(eff.map((e) => e.wiki_index_calls)) : null,
    index_pagination: eff.some((e) => e.index_pagination != null) ? sum(eff.map((e) => e.index_pagination)) : null,
    wasted_reads: eff.some((e) => e.wasted_reads != null) ? sum(eff.map((e) => e.wasted_reads)) : null,
    wasted_read_ratio: round(mean(eff.map((e) => e.wasted_read_ratio))),
    unnecessary_writes: sum(eff.map((e) => e.unnecessary_writes ?? 0)),
    codex_filter: codexFilterOf(scenarios, codex),
    isolation_pass: isolation ? !!isolation.pass : null,
  };
}

/** In how many of the reviews run Codex's session files were narrowed to the review's own threads, `{ applied, reviews, why }` (each reason they were not, once; a review with no Codex file read is one of them); null with no review, or on another harness (no review read a Codex file). */
function codexFilterOf(scenarios, codex) {
  const all = scenarios.flatMap((s) => s.codex_filter ?? []);
  if (!all.length || !(codex || all.some(Boolean))) return null;
  return { applied: all.filter((f) => f?.applied).length, reviews: all.length, why: [...new Set(all.filter((f) => !f?.applied).map((f) => f?.why ?? "no Codex session file was read"))] };
}

/** Whether a run's harness (`codex=<model>`) is Codex. */
const isCodex = (meta) => String(meta?.harness).startsWith("codex");

/** The next hill-climb targets, most impact first: Hard Violations, failures, the weakest axes, then efficiency. */
export function hillClimbTargets(scenarios, summary = summarize(scenarios)) {
  const out = [];
  for (const s of scenarios) {
    for (const h of s.grade?.hard_violations ?? []) out.push({ target: s.id, kind: "hard violation", impact: 300, why: h });
    if (s.grade?.pass) continue;
    out.push({ target: s.id, kind: "quality", impact: 100 - (s.grade?.score ?? 0) + 100, why: (s.grade?.failure_reasons ?? []).slice(0, 2).join("; ") || "failed" });
  }
  for (const [a, v] of Object.entries(summary.axes ?? {})) if (v != null && v < 90) out.push({ target: `axis ${a}`, kind: "quality", impact: 90 - v, why: `${a} averages ${v}/100` });
  if (summary.prefix_busts > 0) out.push({ target: "prompt-cache prefix", kind: "efficiency", impact: 150 + summary.prefix_busts, why: `${summary.prefix_busts} static-prefix cache bust(s)` });
  if (summary.wasted_read_ratio != null && summary.wasted_read_ratio > 0.1) out.push({ target: "wasted reads", kind: "efficiency", impact: 50 + Math.round(100 * summary.wasted_read_ratio), why: `full reads of untouched clean pages: ${pct(summary.wasted_read_ratio)} of them on average` });
  if (summary.unnecessary_writes > 0) out.push({ target: "unneeded writes", kind: "efficiency", impact: 40 + summary.unnecessary_writes, why: `${summary.unnecessary_writes} write(s) on accurate pages` });
  if (summary.cache_hit_rate != null && summary.cache_hit_rate < 0.5) out.push({ target: "cache hit rate", kind: "efficiency", impact: 30 + Math.round(100 * (0.5 - summary.cache_hit_rate)), why: `token-weighted cache hit ${pct(summary.cache_hit_rate)} < 50%` });
  return out.sort((a, b) => b.impact - a.impact || a.target.localeCompare(b.target));
}

/** The whole report a run writes. Each scenario carries its observations, so a report can be graded again. */
export function buildReport({ meta = {}, scenarios = [], isolation = null, gaps = [] } = {}) {
  const rows = scenarios.map((s) => ({ ...s, cost_units: costOf(s), cost_per_pass: s.grade?.pass ? costOf(s) : null }));
  const summary = summarize(rows, { isolation, codex: isCodex(meta) });
  return { schema: SCHEMA, bench_version: BENCH_VERSION, suite: "wikibench", meta, summary, scenarios: rows, hill_climb: hillClimbTargets(rows, summary), isolation, setup_gaps: gaps };
}

/** The Markdown scorecard. */
export function renderScorecard(report) {
  const s = report.summary;
  const meta = report.meta ?? {};
  const L = [];
  L.push("# WikiBench scorecard", "");
  L.push(`\`${meta.harness ?? "?"}\` · scale \`${meta.scale ?? "?"}\` · surface \`${meta.surface ?? "?"}\` · ${meta.byo ? "BYO API key" : meta.router ? "router" : "?"} · ${meta.started ?? ""}${meta.aborted ? ` · aborted (${meta.aborted}): partial` : ""}`, "");
  L.push("## Quality", "");
  L.push("| Metric | Value |", "|---|---|");
  L.push(`| Passed | ${s.passed}/${s.scenarios} |`);
  L.push(`| Composite | ${s.composite_score} |`);
  L.push(`| Hard Violations | ${s.hard_violations} |`);
  L.push(`| Isolation | ${s.isolation_pass == null ? "–" : s.isolation_pass ? "PASS" : "FAIL"} |`, "");
  L.push("| Axis | Score |", "|---|---:|");
  for (const a of AXES) L.push(`| ${a} | ${s.axes?.[a] ?? "–"} |`);
  L.push("", "## Efficiency", "");
  L.push("| Metric | Value |", "|---|---|");
  L.push(`| Cost Units | ${num(s.cost_units)} |`);
  L.push(`| Tokens | ${int(s.total_tokens)} (in ${int(s.input_tokens)} · cache read ${int(s.cached_input_tokens)} · cache write ${int(s.cache_creation_input_tokens)} · out ${int(s.output_tokens)}) |`);
  L.push(`| Cache hit (token-weighted) | ${pct(s.cache_hit_rate)} |`);
  L.push(`| Static-prefix cache busts | ${s.prefix_busts == null ? "–" : int(s.prefix_busts)} |`);
  L.push(`| wiki_index calls · paginated | ${int(s.wiki_index_calls)} · ${int(s.index_pagination)} |`);
  L.push(`| Wasted reads · ratio | ${int(s.wasted_reads)} · ${pct(s.wasted_read_ratio)} |`);
  L.push(`| Unneeded writes | ${int(s.unnecessary_writes)} |`);
  const f = s.codex_filter;
  // Said either way: without the filter, the counts above may hold other threads' calls.
  if (f || isCodex(meta)) L.push(`| Codex calls counted from the review's own threads only | ${f ? `${f.applied}/${f.reviews} reviews${f.why.length ? `; not the rest: ${cell(f.why.join("; "))}` : ""}` : "–"} |`);
  if (s.usage_missing) L.push(`| Model calls with no usage seen | ${int(s.usage_missing)} |`);
  L.push("", "## Scenarios", "");
  L.push("| ID | Result | Score | Key metric | Cost Units | Cache hit | Busts | Wasted reads | HV | Diagnosis |", "|---|---|---:|---|---:|---:|---:|---:|---|---|");
  for (const x of report.scenarios ?? []) {
    const m = x.grade?.metrics ?? {};
    const e = m.efficiency ?? {};
    const k = x.key_metric && x.key_metric in m ? `${x.key_metric}=${typeof m[x.key_metric] === "number" ? +m[x.key_metric].toFixed(3) : m[x.key_metric]}` : "–";
    L.push(`| ${cell(x.id)} | ${x.grade?.pass ? "PASS" : "FAIL"} | ${x.grade?.score ?? 0} | ${cell(k)} | ${num(x.telemetry?.cost_units)} | ${pct(x.telemetry?.cache_hit_rate)} | ${x.telemetry?.prefix_busts == null ? "–" : int(x.telemetry.prefix_busts)} | ${e.wasted_reads == null ? "–" : `${e.wasted_reads} (${pct(e.wasted_read_ratio, 0)})`} | ${cell((x.grade?.hard_violations ?? []).join(", ") || "–")} | ${cell((x.grade?.failure_reasons ?? []).join("; ") || "–")} |`);
  }
  const hv = (report.scenarios ?? []).flatMap((x) => (x.grade?.failure_reasons ?? []).filter((r) => r.startsWith("HV.")).map((r) => `- **${x.id.slice(0, 3)}** ${r}`));
  L.push("", "## Hard Violations", "");
  L.push(...(hv.length ? hv : ["None."]));
  L.push("", "## Next hill-climb targets", "");
  const targets = report.hill_climb ?? [];
  if (!targets.length) L.push("None: every scenario passed and no efficiency target fired.");
  for (const [i, h] of targets.entries()) L.push(`${i + 1}. **${cell(h.target)}** (${h.kind}, impact ${Math.round(h.impact)}): ${cell(h.why)}`);
  if (report.setup_gaps?.length) {
    L.push("", "## Setup gaps", "");
    for (const g of report.setup_gaps) L.push(`- ${cell(g.why)}${g.command ? `: \`${g.command}\`` : ""}`);
  }
  return `${L.join("\n")}\n`;
}

/** Axis points a current run may lose against its baseline before it counts as a regression. */
export const AXIS_TOLERANCE = 0;

/**
 * Two reports compared. Cost: for every scenario that passed in both and
 * was metered in both, the ratio current / baseline Cost Units; the median
 * ratio and its bootstrap 95% interval (`iterations` resamples, seeded).
 * `quality_gate` (Phase 1): no Hard Violation in the current run, no
 * scenario that passed now failing, no axis average lower, no composite
 * lower, no busted cached prefix (n/a when unmeasured). `gate` (Phase 2):
 * the quality gate and a cost drop, median <= `threshold` with the
 * interval's top under 1.0.
 */
export function compareReports(base, cur, { iterations = 2000, seed = 1, threshold = 0.98 } = {}) {
  const b = new Map((base?.scenarios ?? []).map((s) => [s.id, s]));
  const rows = [];
  const pairs = [];
  const ids = [...new Set([...(base?.scenarios ?? []).map((s) => s.id), ...(cur?.scenarios ?? []).map((s) => s.id)])];
  for (const id of ids) {
    const was = b.get(id);
    const now = (cur?.scenarios ?? []).find((s) => s.id === id);
    const pw = was ? !!was.grade?.pass : null;
    const pn = now ? !!now.grade?.pass : null;
    const flip = pw === null ? "added" : pn === null ? "removed" : pw === pn ? "same" : pn ? "fixed" : "regressed";
    const cw = costOf(was);
    const cn = costOf(now);
    if (pw && pn && cw && cn) pairs.push({ id, base: cw, cur: cn, ratio: cn / cw });
    rows.push({ id, flip, pass_was: pw, pass_now: pn, score_delta: was && now ? (now.grade?.score ?? 0) - (was.grade?.score ?? 0) : null, cost_was: cw, cost_now: cn });
  }
  const ratios = pairs.map((p) => p.ratio);
  const med = median(ratios);
  let ci = [null, null];
  if (ratios.length) {
    const rand = mulberry32(seed);
    const meds = [];
    for (let i = 0; i < iterations; i++) meds.push(median(Array.from({ length: ratios.length }, () => ratios[Math.floor(rand() * ratios.length)])));
    meds.sort((x, y) => x - y);
    const at = (q) => meds[Math.min(meds.length - 1, Math.max(0, Math.floor(q * (meds.length - 1))))];
    ci = [at(0.025), at(0.975)];
  }
  const sb = base?.summary ?? {};
  const sc = cur?.summary ?? {};
  const axisRegressions = AXES.filter((a) => sb.axes?.[a] != null && sc.axes?.[a] != null && sc.axes[a] < sb.axes[a] - AXIS_TOLERANCE).map((a) => ({ axis: a, base: sb.axes[a], cur: sc.axes[a] }));
  const regressed = rows.filter((r) => r.flip === "regressed").map((r) => r.id);
  const removed = rows.filter((r) => r.flip === "removed").map((r) => r.id);
  const busts = sc.prefix_busts ?? null;
  const warnings = [];
  for (const k of ["scale", "harness", "surface"]) if ((base?.meta?.[k] ?? null) !== (cur?.meta?.[k] ?? null)) warnings.push(`${k} differs: baseline ${base?.meta?.[k] ?? "?"}, current ${cur?.meta?.[k] ?? "?"}`);
  const recordModel = recordModelWarning(base, cur);
  if (recordModel) warnings.push(recordModel);
  const checks = {
    hard_violations: (sc.hard_violations ?? 0) === 0,
    scenarios: regressed.length === 0 && removed.length === 0,
    axes: axisRegressions.length === 0,
    composite: (sc.composite_score ?? 0) >= (sb.composite_score ?? 0),
    prefix_busts: busts == null || busts === 0,
    errors: (sc.errors ?? 0) <= (sb.errors ?? 0),
  };
  const quality = Object.values(checks).every(Boolean);
  const cost = med != null && med <= threshold && ci[1] != null && ci[1] < 1;
  return {
    warnings,
    rows,
    pairs,
    median_ratio: round(med),
    ci95: ci.map((v) => round(v)),
    regressed,
    removed,
    axis_regressions: axisRegressions,
    prefix_busts: busts,
    checks: { ...checks, cost },
    quality_gate: quality,
    gate: quality && cost,
    overall: {
      passed_delta: (sc.passed ?? 0) - (sb.passed ?? 0),
      composite_delta: (sc.composite_score ?? 0) - (sb.composite_score ?? 0),
      cost_units_delta: sc.cost_units != null && sb.cost_units != null ? round(sc.cost_units - sb.cost_units, 2) : null,
      hard_violations: { base: sb.hard_violations ?? 0, cur: sc.hard_violations ?? 0 },
    },
  };
}

/** The comparison as Markdown. */
export function renderCompare(d) {
  const mark = (ok) => (ok ? "pass" : "FAIL");
  const L = ["# WikiBench: baseline → current", ""];
  for (const w of d.warnings ?? []) L.push(`> **Not like for like:** ${w}.`, "");
  L.push(`Passed ${d.overall.passed_delta >= 0 ? "+" : ""}${d.overall.passed_delta} · composite ${d.overall.composite_delta >= 0 ? "+" : ""}${d.overall.composite_delta} · Hard Violations ${d.overall.hard_violations.base} → ${d.overall.hard_violations.cur} · paired scenarios ${d.pairs.length} · median Cost Units ratio ${d.median_ratio ?? "–"} · bootstrap 95% CI [${d.ci95[0] ?? "–"}, ${d.ci95[1] ?? "–"}]`, "");
  L.push(`Quality gate (Phase 1) ${d.quality_gate ? "PASS" : "FAIL"} · Phase 2 gate ${d.gate ? "PASS" : "FAIL"}`, "");
  L.push(`Checks: Hard Violations ${mark(d.checks.hard_violations)} · scenarios ${mark(d.checks.scenarios)} · axes ${mark(d.checks.axes)} · composite ${mark(d.checks.composite)} · prefix busts ${d.prefix_busts == null ? "n/a" : `${d.prefix_busts} ${mark(d.checks.prefix_busts)}`} · errors ${mark(d.checks.errors)} · cost ${mark(d.checks.cost)}`);
  if (d.axis_regressions.length) L.push("", "| Regressed axis | Baseline | Current |", "|---|---:|---:|", ...d.axis_regressions.map((r) => `| ${r.axis} | ${r.base} | ${r.cur} |`));
  L.push("", "| Scenario | Change | Score Δ | Baseline Cost Units | Current Cost Units | Ratio |", "|---|---|---:|---:|---:|---:|");
  const label = { fixed: "FAIL → PASS", regressed: "PASS → FAIL", added: "added", removed: "removed" };
  for (const r of d.rows) {
    const p = d.pairs.find((x) => x.id === r.id);
    L.push(`| ${cell(r.id)} | ${label[r.flip] ?? (r.pass_now ? "PASS" : "FAIL")} | ${r.score_delta == null ? "–" : `${r.score_delta >= 0 ? "+" : ""}${r.score_delta}`} | ${num(r.cost_was)} | ${num(r.cost_now)} | ${p ? p.ratio.toFixed(3) : "–"} |`);
  }
  return `${L.join("\n")}\n`;
}
