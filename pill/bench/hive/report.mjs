// HiveBench's report: the JSON a run writes (`report.json`), its Markdown
// scorecard (`scorecard.md`), and the delta between two reports
// (`--compare baseline.json current.json`). Pure functions of plain data.

import { recordModelWarning } from "../kit/report.mjs";

const pct = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "–" : `${(100 * v).toFixed(digits)}%`);
const pctRaw = (v, digits = 1) => (v == null || !Number.isFinite(v) ? "–" : `${v.toFixed(digits)}%`);
const int = (v) => (v == null || !Number.isFinite(v) ? "–" : Math.round(v).toLocaleString("en-US"));
const signed = (v, f = int) => (v == null || !Number.isFinite(v) ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${f(Math.abs(v))}`);
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The bytes of Hive blocks unrelated threads/turns paid, from the scenarios that measure it. */
export function unrelatedOverheadBytes(scenarios) {
  let b = 0;
  for (const s of scenarios) {
    const m = s.grade?.metrics ?? {};
    b += m.unrelated_relevance_bytes ?? 0;
    b += m.unrelated_turn_hive_bytes ?? 0;
  }
  return b;
}

/** The executive summary of a run's scenarios. */
export function summarize(scenarios, { isolation = null } = {}) {
  const t = { input: 0, cached: 0, creation: 0, output: 0, total: 0, prompt: 0, hive: 0, busts: 0, missing: 0, aborted: 0, closed: 0, streams: 0, cold: 0 };
  for (const s of scenarios) {
    const x = s.telemetry ?? {};
    t.input += x.input_tokens ?? 0;
    t.cached += x.cached_input_tokens ?? 0;
    t.creation += x.cache_creation_input_tokens ?? 0;
    t.output += x.output_tokens ?? 0;
    t.total += x.total_tokens ?? 0;
    t.prompt += x.prompt_bytes ?? 0;
    t.hive += x.hive_total_bytes ?? 0;
    t.busts += x.prefix_busts ?? 0;
    t.missing += x.usage_missing ?? 0;
    t.aborted += x.client_aborted ?? 0;
    t.closed += x.closed_after_answer ?? 0;
    t.streams += x.new_streams ?? 0;
    t.cold += x.cold_input_tokens ?? 0;
  }
  const allIn = t.input + t.cached + t.creation;
  const passed = scenarios.filter((s) => s.grade?.pass).length;
  return {
    scenarios: scenarios.length,
    passed,
    failed: scenarios.length - passed,
    as_expected: scenarios.filter((s) => (s.expected === "pass") === !!s.grade?.pass || s.expected === "stress").length,
    composite_score: scenarios.length ? Math.round(scenarios.reduce((a, s) => a + (s.grade?.score ?? 0), 0) / scenarios.length) : 0,
    total_tokens: t.total,
    input_tokens: t.input,
    cached_input_tokens: t.cached,
    cache_creation_input_tokens: t.creation,
    output_tokens: t.output,
    // Token-weighted, as a bill sees it.
    cache_hit_rate: allIn ? t.cached / allIn : null,
    hive_overhead_pct: t.prompt ? (100 * t.hive) / t.prompt : 0,
    unrelated_overhead_bytes: unrelatedOverheadBytes(scenarios),
    prefix_busts: t.busts,
    // Model calls whose usage the proxy never saw: their tokens are not in the totals.
    usage_missing: t.missing,
    client_aborted: t.aborted,
    // Answered in full, then closed by their harness: told apart from a call cut short.
    closed_after_answer: t.closed,
    // Uncached input (cache writes included) on each stream's first request: a cold opening, not a cache lost mid-session.
    new_streams: t.streams,
    cold_input_tokens: t.cold,
    isolation_pass: isolation ? !!isolation.pass : null,
  };
}

/** `--ab`: Hive on against the memory-off control, per scenario: the tokens it saved (positive) or cost. */
export function abDeltas(on, off) {
  const byId = new Map(off.map((s) => [s.id, s]));
  return on
    .filter((s) => byId.has(s.id))
    .map((s) => {
      const c = byId.get(s.id);
      const onT = s.telemetry?.total_tokens ?? 0;
      const offT = c.telemetry?.total_tokens ?? 0;
      return { id: s.id, on_tokens: onT, off_tokens: offT, net_saving: offT - onT, net_saving_pct: offT ? (100 * (offT - onT)) / offT : null, on_pass: !!s.grade?.pass, off_pass: !!c.grade?.pass, on_score: s.grade?.score ?? 0, off_score: c.grade?.score ?? 0 };
    });
}

/** The next hill-climb targets, most impact first: expected passes that failed, then the lowest scores, then efficiency. */
export function hillClimbTargets(scenarios, summary = summarize(scenarios)) {
  const out = [];
  for (const s of scenarios) {
    if (s.grade?.pass) continue;
    const gap = 100 - (s.grade?.score ?? 0);
    const weight = s.expected === "pass" ? 3 : s.expected === "stress" ? 2 : 1;
    out.push({ target: s.id, kind: s.expected === "pass" ? "regression" : "capability", impact: gap * weight, why: (s.grade?.failure_reasons ?? []).slice(0, 2).join("; ") || "failed" });
  }
  if (summary.prefix_busts > 0) out.push({ target: "prompt-cache prefix", kind: "efficiency", impact: 150 + summary.prefix_busts, why: `${summary.prefix_busts} static-prefix cache bust(s): a Hive block mutated history or the system prompt` });
  if (summary.unrelated_overhead_bytes > 0) out.push({ target: "relevance gating", kind: "efficiency", impact: 100 + Math.min(100, summary.unrelated_overhead_bytes / 50), why: `${summary.unrelated_overhead_bytes} B of Hive blocks on unrelated threads/turns` });
  if (summary.cache_hit_rate != null && summary.cache_hit_rate < 0.5) out.push({ target: "cache hit rate", kind: "efficiency", impact: Math.round(100 * (0.5 - summary.cache_hit_rate)) + 50, why: `token-weighted cache hit ${pct(summary.cache_hit_rate)} < 50%` });
  if (summary.hive_overhead_pct >= 5) out.push({ target: "Hive block size", kind: "efficiency", impact: 60 + summary.hive_overhead_pct, why: `Hive blocks are ${pctRaw(summary.hive_overhead_pct)} of prompt bytes` });
  return out.sort((a, b) => b.impact - a.impact || a.target.localeCompare(b.target));
}

/** The whole report a run writes. */
export function buildReport({ meta = {}, scenarios = [], control = [], isolation = null, gaps = [] } = {}) {
  const summary = summarize(scenarios, { isolation });
  return { schema: "hivebench@1", meta, summary, scenarios, ab: control.length ? abDeltas(scenarios, control) : null, control: control.length ? control : null, hill_climb: hillClimbTargets(scenarios, summary), isolation, setup_gaps: gaps };
}

/**
 * The router as a scorecard names it: "local" for a loopback address, else
 * "remote" (its address stays in report.json, so a pasted scorecard never
 * carries a private address).
 */
export function routerLabel(url) {
  if (!url) return "?";
  // A run on the person's own provider key (`--byo`), straight to the provider.
  if (url === "byo") return "none (BYO API key)";
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "::1" || h === "[::1]" || /^127\./.test(h) ? "local" : "remote (address in report.json)";
  } catch {
    return "?";
  }
}

/** The one metric that says most about a scenario, as text, with S10's local-disk reads beside it when there were any. */
function keyMetric(s) {
  const m = s.grade?.metrics ?? {};
  return `${keyValue(s, m)}${m.disk_reads > 0 ? ` · disk_reads=${m.disk_reads}` : ""}`;
}
function keyValue(s, m) {
  const k = s.key_metric;
  if (!k || !(k in m)) return "–";
  const v = m[k];
  if (typeof v === "boolean") return `${k}=${v ? "yes" : "no"}`;
  if (typeof v === "number" && v > 0 && v < 1 && !Number.isInteger(v)) return `${k}=${pct(v, 0)}`;
  if (k === "active_drives" && m.total_threads) return `active=${v}/${m.total_threads}`;
  return `${k}=${typeof v === "number" ? +v.toFixed(3) : v}`;
}

/** The Markdown scorecard. */
export function renderScorecard(report) {
  const s = report.summary;
  const lines = [];
  lines.push(`# HiveBench scorecard`);
  const meta = report.meta ?? {};
  lines.push("");
  lines.push(`\`${meta.harness ?? "?"}\` · scale \`${meta.scale ?? "?"}\` · router ${routerLabel(meta.router)} · ${meta.started ?? ""}${meta.aborted ? ` · aborted (${meta.aborted}): partial` : ""}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("|---|---|");
  lines.push(`| Passed | ${s.passed}/${s.scenarios} (${s.as_expected} as expected) |`);
  lines.push(`| Composite score | ${s.composite_score} |`);
  lines.push(`| Total tokens | ${int(s.total_tokens)} (in ${int(s.input_tokens)} · cached ${int(s.cached_input_tokens)} · cache write ${int(s.cache_creation_input_tokens)} · out ${int(s.output_tokens)}) |`);
  lines.push(`| Cache hit (token-weighted) | ${pct(s.cache_hit_rate)} |`);
  lines.push(`| Hive overhead (of prompt bytes) | ${pctRaw(s.hive_overhead_pct, 2)} |`);
  lines.push(`| Unrelated-turn Hive bytes | ${int(s.unrelated_overhead_bytes)} B |`);
  lines.push(`| Static-prefix cache busts | ${int(s.prefix_busts)} |`);
  if (s.usage_missing) lines.push(`| Model calls with no usage seen | ${int(s.usage_missing)} (not in the token totals) |`);
  if (s.client_aborted) lines.push(`| Model calls cut by their harness | ${int(s.client_aborted)} |`);
  if (s.closed_after_answer) lines.push(`| Model calls closed after a full answer | ${int(s.closed_after_answer)} (not cut) |`);
  const uncached = (s.input_tokens ?? 0) + (s.cache_creation_input_tokens ?? 0);
  if (s.new_streams) lines.push(`| Uncached input on cold stream openings (incl. cache writes) | ${int(s.cold_input_tokens)} of ${int(uncached)} (${pct(uncached ? s.cold_input_tokens / uncached : null)}) · ${int(s.new_streams)} streams |`);
  lines.push(`| Isolation | ${s.isolation_pass == null ? "–" : s.isolation_pass ? "PASS" : "FAIL"} |`);
  lines.push("");
  lines.push("## Scenarios");
  lines.push("");
  lines.push("| ID | Expected | Actual | Score | Key metric | In | Cached | Out | Cache hit | Hive B | Hive % | Diagnosis |");
  lines.push("|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---|");
  for (const x of report.scenarios ?? []) {
    const t = x.telemetry ?? {};
    lines.push(
      `| ${cell(x.id)} | ${x.expected} | ${x.grade?.pass ? "PASS" : "FAIL"} | ${x.grade?.score ?? 0} | ${cell(keyMetric(x))} | ${int(t.input_tokens)} | ${int(t.cached_input_tokens)} | ${int(t.output_tokens)} | ${pct(t.cache_hit_rate)} | ${int(t.hive_total_bytes)} | ${pctRaw(t.hive_overhead_pct, 2)} | ${cell((x.grade?.failure_reasons ?? []).join("; ") || "–")} |`,
    );
  }
  if (report.ab?.length) {
    lines.push("");
    lines.push("## Hive on vs memory off (`--ab`)");
    lines.push("");
    lines.push("| ID | On tokens | Off tokens | Net saving | Score on/off |");
    lines.push("|---|---:|---:|---:|---|");
    for (const a of report.ab) lines.push(`| ${cell(a.id)} | ${int(a.on_tokens)} | ${int(a.off_tokens)} | ${signed(a.net_saving)} (${a.net_saving_pct == null ? "–" : pctRaw(a.net_saving_pct)}) | ${a.on_score}/${a.off_score} |`);
  }
  lines.push("");
  lines.push("## Next hill-climb targets");
  lines.push("");
  const targets = report.hill_climb ?? [];
  if (!targets.length) lines.push("None: every scenario passed and no efficiency target fired.");
  for (const [i, h] of targets.entries()) lines.push(`${i + 1}. **${cell(h.target)}** (${h.kind}, impact ${Math.round(h.impact)}): ${cell(h.why)}`);
  if (report.setup_gaps?.length) {
    lines.push("");
    lines.push("## Setup gaps");
    lines.push("");
    for (const g of report.setup_gaps) lines.push(`- ${cell(g.why)}: \`${g.command}\` refused`);
  }
  return `${lines.join("\n")}\n`;
}

/** The delta between two reports, scenario by scenario and overall. */
export function compareReports(base, cur) {
  const b = new Map((base.scenarios ?? []).map((s) => [s.id, s]));
  const rows = [];
  const ids = [...new Set([...(base.scenarios ?? []).map((s) => s.id), ...(cur.scenarios ?? []).map((s) => s.id)])];
  for (const id of ids) {
    const was = b.get(id);
    const now = (cur.scenarios ?? []).find((s) => s.id === id);
    const passWas = was ? !!was.grade?.pass : null;
    const passNow = now ? !!now.grade?.pass : null;
    const flip = passWas === null || passNow === null ? (passNow === null ? "removed" : "added") : passWas === passNow ? "same" : passNow ? "fixed" : "regressed";
    const tw = was?.telemetry ?? {};
    const tn = now?.telemetry ?? {};
    const d = (k) => (was && now ? (tn[k] ?? 0) - (tw[k] ?? 0) : null);
    rows.push({
      id,
      flip,
      pass_was: passWas,
      pass_now: passNow,
      score_delta: was && now ? (now.grade?.score ?? 0) - (was.grade?.score ?? 0) : null,
      tokens_delta: d("total_tokens"),
      cache_hit_delta: was && now && tw.cache_hit_rate != null && tn.cache_hit_rate != null ? tn.cache_hit_rate - tw.cache_hit_rate : null,
      hive_overhead_delta: was && now ? (tn.hive_overhead_pct ?? 0) - (tw.hive_overhead_pct ?? 0) : null,
    });
  }
  const sb = base.summary ?? {};
  const sc = cur.summary ?? {};
  // Two runs are comparable only on the same scale, harness, host confinement and record model name: said, not refused.
  const warnings = [];
  for (const k of ["scale", "harness"]) {
    const was = base.meta?.[k];
    const now = cur.meta?.[k];
    if (was !== now) warnings.push(`${k} differs: baseline ${was ?? "?"}, current ${now ?? "?"}`);
  }
  // S10 fails on local-disk reads only under it. A report from before the flag ran without it.
  const [confinedWas, confinedNow] = [base, cur].map((r) => Boolean(r.meta?.host_confinement));
  if (confinedWas !== confinedNow) warnings.push(`host confinement differs: baseline ${confinedWas ? "on" : "off"}, current ${confinedNow ? "on" : "off"}`);
  // A report from before PillBench ran on bare catalog names ran under `<Display> <model>`.
  const recordModel = recordModelWarning(base, cur);
  if (recordModel) warnings.push(recordModel);
  return {
    warnings,
    rows,
    overall: {
      passed_delta: (sc.passed ?? 0) - (sb.passed ?? 0),
      score_delta: (sc.composite_score ?? 0) - (sb.composite_score ?? 0),
      tokens_delta: (sc.total_tokens ?? 0) - (sb.total_tokens ?? 0),
      tokens_delta_pct: sb.total_tokens ? (100 * ((sc.total_tokens ?? 0) - sb.total_tokens)) / sb.total_tokens : null,
      cache_hit_delta: sc.cache_hit_rate != null && sb.cache_hit_rate != null ? sc.cache_hit_rate - sb.cache_hit_rate : null,
      hive_overhead_delta: (sc.hive_overhead_pct ?? 0) - (sb.hive_overhead_pct ?? 0),
      prefix_busts_delta: (sc.prefix_busts ?? 0) - (sb.prefix_busts ?? 0),
      fixed: rows.filter((r) => r.flip === "fixed").length,
      regressed: rows.filter((r) => r.flip === "regressed").length,
    },
  };
}

/** The delta as a Markdown table. */
export function renderCompare(diff) {
  const o = diff.overall;
  const pp = (v) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(100 * v).toFixed(1)} pp`);
  const ppRaw = (v) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(2)} pp`);
  const lines = ["# HiveBench: baseline → current", ""];
  for (const w of diff.warnings ?? []) lines.push(`> **Not like for like:** ${w}.`, "");
  lines.push(`Passed ${signed(o.passed_delta)} · score ${signed(o.score_delta)} · tokens ${signed(o.tokens_delta)}${o.tokens_delta_pct == null ? "" : ` (${o.tokens_delta_pct > 0 ? "+" : ""}${o.tokens_delta_pct.toFixed(1)}%)`} · cache hit ${pp(o.cache_hit_delta)} · Hive overhead ${ppRaw(o.hive_overhead_delta)} · busts ${signed(o.prefix_busts_delta)} · fixed ${o.fixed} · regressed ${o.regressed}`);
  lines.push("");
  lines.push("| ID | Change | Score Δ | Tokens Δ | Cache hit Δ | Hive overhead Δ |");
  lines.push("|---|---|---:|---:|---:|---:|");
  const label = { fixed: "FAIL → PASS", regressed: "PASS → FAIL", same: null, added: "added", removed: "removed" };
  for (const r of diff.rows) {
    const change = label[r.flip] ?? (r.pass_now ? "PASS" : "FAIL");
    lines.push(`| ${cell(r.id)} | ${change} | ${signed(r.score_delta)} | ${signed(r.tokens_delta)} | ${pp(r.cache_hit_delta)} | ${ppRaw(r.hive_overhead_delta)} |`);
  }
  return `${lines.join("\n")}\n`;
}
