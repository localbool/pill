// What a run found: `report.json` (the schema below, checked before it is
// written) and `report.html`, a scorecard that stands on its own: no script,
// no font, no stylesheet or picture from anywhere else; readable at 390 px,
// in light and dark.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export const REPORT_VERSION = 1;

/** Check and lane statuses. Anything starting `skipped_` is a skip with its reason in the name. */
export const PASS = "pass";
export const FAIL = "fail";
/** An advisory check that found something (or could not run): shown, never a failure. */
export const WARN = "warn";
export const isSkip = (s) => typeof s === "string" && (s.startsWith("skipped") || s === "dormant_pre_v1" || s === "planned");
export const validStatus = (s) => s === PASS || s === FAIL || s === WARN || isSkip(s);

/** One lane's record, filled as it runs. */
export class LaneRecorder {
  constructor(id, name) {
    this.id = id;
    this.name = name;
    this.checks = [];
    this.metrics = {};
    this.artifacts = [];
    this.notes = [];
    this.statusOverride = null;
    this.reason = null;
    this.t0 = Date.now();
  }
  /** Runs one check; a throw is its failure. `fn` may return detail (string) or { detail, data, status }. */
  async check(name, fn) {
    const t = Date.now();
    try {
      const r = await fn();
      const rec = { name, status: PASS, ms: Date.now() - t };
      if (typeof r === "string") rec.detail = r;
      else if (r && typeof r === "object") {
        if (r.status) rec.status = r.status;
        if (r.detail) rec.detail = String(r.detail);
        if (r.data !== undefined) rec.data = r.data;
      }
      this.checks.push(rec);
      return rec;
    } catch (e) {
      const rec = { name, status: FAIL, ms: Date.now() - t, detail: String(e?.message ?? e).slice(0, 2000) };
      this.checks.push(rec);
      return rec;
    }
  }
  pass(name, detail, data) {
    this.checks.push({ name, status: PASS, ms: 0, ...(detail ? { detail } : {}), ...(data !== undefined ? { data } : {}) });
  }
  fail(name, detail, data) {
    this.checks.push({ name, status: FAIL, ms: 0, detail: String(detail), ...(data !== undefined ? { data } : {}) });
  }
  /** A skip, its reason in its status; `gate` names the capability a pending check waits for. */
  skip(name, status, detail, { gate } = {}) {
    this.checks.push({ name, status: isSkip(status) ? status : `skipped_${status}`, ms: 0, ...(detail ? { detail } : {}), ...(gate ? { gate } : {}) });
  }
  plan(name, detail) {
    this.checks.push({ name, status: "planned", ms: 0, ...(detail ? { detail } : {}) });
  }
  metric(key, value) {
    this.metrics[key] = value;
  }
  artifact(path, kind = "file", note) {
    this.artifacts.push({ path, kind, ...(note ? { note } : {}) });
  }
  note(text) {
    this.notes.push(String(text));
  }
  /** The whole lane reports this status (dormant, skipped) whatever its checks say. */
  setStatus(status, reason) {
    this.statusOverride = status;
    this.reason = reason ?? null;
  }
  toJSON() {
    let status;
    if (this.statusOverride) status = this.statusOverride;
    else if (this.checks.some((c) => c.status === FAIL)) status = FAIL;
    else if (this.checks.some((c) => c.status === PASS || c.status === WARN)) status = PASS;
    else if (this.checks.every((c) => c.status === "planned") && this.checks.length) status = "planned";
    else status = this.checks[0]?.status ?? "skipped_empty";
    return {
      id: this.id,
      name: this.name,
      status,
      ...(this.reason ? { reason: this.reason } : {}),
      durationMs: Date.now() - this.t0,
      checks: this.checks,
      metrics: this.metrics,
      artifacts: this.artifacts,
      notes: this.notes,
    };
  }
}

export function newReport({ runId, mode, plan, environment = {} }) {
  return {
    version: REPORT_VERSION,
    runId,
    mode,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    plan,
    environment,
    capabilities: {},
    lanes: [],
    harnesses: [],
    scaleMetrics: {},
    uiMetrics: {},
    visualChecks: { screenshots: [], lint: null },
    mobileChecks: { sessions: [], released: [] },
    isolationProof: null,
    overallPass: false,
    summary: null,
  };
}

// ------------------------------------------------------------------- --strict
// A skip is expected when it says something true about the build or the mode,
// and unexpected when something that should have run did not:
//
//   dormant_pre_v1              Lane 7 with no previous release: expected
//   planned                     a dry run: expected
//   skipped_pending_slice_<x>   expected only while its gate is absent from the
//                               hub's capabilities (a gate that is present and
//                               still skipped as pending is unexpected)
//   skipped_live_only           expected only when the run is not --live
//   skipped_no_idle_override    Lane 2's idleReaper without PILL_E2E_IDLE_REAP_S,
//   skipped_no_second_model     its model switch without PILL_E2E_<ID>_MODEL_2,
//   skipped_not_selected        and a cell PILL_E2E_CELLS left out: off by
//                               configuration, so expected
//   skipped_harness_not_installed  expected only for an optional harness
//   skipped_no_fixture_account  (OPTIONAL_HARNESSES: Pi); for the others, unexpected
//   anything else               (no runner, tool not installed, no thinking
//                               pieces, budget, no mobile artifact, ...) unexpected
//
// --strict fails the run on any unexpected skip: a lane's, a check's or a
// harness cell's.

export const EXPECTED_SKIPS = new Set(["dormant_pre_v1", "planned", "skipped_live_only", "skipped_no_idle_override", "skipped_no_second_model", "skipped_not_selected"]);

/** Lane 2 harnesses a machine may well not have: not installed, or no fixture account, is expected for these alone. */
export const OPTIONAL_HARNESSES = new Set(["pi"]);

/** Whether a skip status is expected in this report (see above). `harness`: the Lane 2 harness it is about, if any. */
export function expectedSkip(status, { live = false, capabilities = {}, gate = null, harness = null } = {}) {
  if (status === "dormant_pre_v1" || status === "planned") return true;
  if (status === "skipped_no_idle_override" || status === "skipped_no_second_model" || status === "skipped_not_selected") return true;
  if (status === "skipped_harness_not_installed" || status === "skipped_no_fixture_account") return OPTIONAL_HARNESSES.has(harness);
  if (status === "skipped_live_only") return !live;
  const m = /^skipped_pending_slice_(.+)$/.exec(String(status));
  if (m) {
    if (gate) return capabilities?.[gate]?.present !== true;
    // No gate named: expected while no gate of that slice is present.
    return !Object.values(capabilities ?? {}).some((c) => c?.slice === m[1] && c?.present === true);
  }
  return false;
}

/** Every unexpected skip in the report: lanes, checks and harness cells. */
export function unexpectedSkips(report) {
  const live = !!(report.plan?.live ?? report.mode === "live");
  const capabilities = report.capabilities ?? {};
  const out = [];
  const judge = (where, name, status, gate, harness = null) => {
    if (isSkip(status) && !expectedSkip(status, { live, capabilities, gate, harness })) out.push({ where, name, status });
  };
  for (const l of Array.isArray(report.lanes) ? report.lanes : []) {
    judge(`lane ${l.id}`, l.name, l.status);
    for (const c of l.checks ?? []) judge(`lane ${l.id}`, c.name, c.status, c.gate, /^harness:/.test(c.name) ? c.name.slice("harness:".length) : null);
  }
  const cellGates = { editRerun: "edit_rerun" };
  for (const h of Array.isArray(report.harnesses) ? report.harnesses : []) {
    judge(`harness ${h.id}`, h.id, h.status, null, h.id);
    for (const [k, v] of Object.entries(h.cells ?? {})) judge(`harness ${h.id}`, k, v, cellGates[k]);
  }
  for (const c of Array.isArray(report.selfTest) ? report.selfTest : []) judge("self-test", c.name, c.status);
  return out;
}

/** Judges the run: every lane run without a failure, the real homes untouched; with --strict, no unexpected skip. */
export function finalizeReport(report, { strict = false } = {}) {
  report.finishedAt = new Date().toISOString();
  const failed = report.lanes.filter((l) => l.status === FAIL).map((l) => l.id);
  const skipped = report.lanes.filter((l) => isSkip(l.status)).map((l) => l.id);
  const isoOk = !!report.isolationProof && report.isolationProof.pass === true;
  const unexpected = unexpectedSkips(report);
  report.overallPass = failed.length === 0 && isoOk && !report.aborted && (!strict || unexpected.length === 0);
  report.summary = {
    lanes: report.lanes.length,
    passed: report.lanes.filter((l) => l.status === PASS).map((l) => l.id),
    failed,
    skipped,
    unexpectedSkips: unexpected,
    isolation: isoOk ? "pass" : "fail",
    strict,
    ...(report.aborted ? { aborted: report.aborted } : {}),
  };
  return report;
}

const TYPES = {
  version: "number",
  runId: "string",
  mode: "string",
  startedAt: "string",
  finishedAt: "string",
  lanes: "array",
  harnesses: "array",
  scaleMetrics: "object",
  uiMetrics: "object",
  visualChecks: "object",
  mobileChecks: "object",
  isolationProof: "object",
  overallPass: "boolean",
};

const typeOf = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

/** The schema, checked by hand: a list of what is wrong, empty when nothing is. */
export function validateReport(r) {
  const errors = [];
  if (!r || typeof r !== "object") return ["the report is not an object"];
  for (const [k, t] of Object.entries(TYPES)) if (typeOf(r[k]) !== t) errors.push(`${k}: ${typeOf(r[k])}, want ${t}`);
  if (Number.isNaN(Date.parse(r.startedAt))) errors.push("startedAt is not a date");
  if (r.finishedAt && Number.isNaN(Date.parse(r.finishedAt))) errors.push("finishedAt is not a date");
  for (const [i, l] of (Array.isArray(r.lanes) ? r.lanes : []).entries()) {
    if (!Number.isInteger(l.id) || l.id < 1 || l.id > 8) errors.push(`lanes[${i}].id: ${l.id}`);
    if (typeof l.name !== "string") errors.push(`lanes[${i}].name`);
    if (!validStatus(l.status)) errors.push(`lanes[${i}].status: ${l.status}`);
    if (!Array.isArray(l.checks)) errors.push(`lanes[${i}].checks`);
    for (const [j, c] of (l.checks ?? []).entries()) {
      if (typeof c.name !== "string") errors.push(`lanes[${i}].checks[${j}].name`);
      if (!validStatus(c.status)) errors.push(`lanes[${i}].checks[${j}].status: ${c.status}`);
    }
  }
  for (const [i, h] of (Array.isArray(r.harnesses) ? r.harnesses : []).entries()) {
    if (typeof h.id !== "string") errors.push(`harnesses[${i}].id`);
    if (!validStatus(h.status)) errors.push(`harnesses[${i}].status: ${h.status}`);
  }
  const iso = r.isolationProof;
  if (iso && typeof iso === "object") {
    if (typeof iso.pass !== "boolean") errors.push("isolationProof.pass");
    if (!["strict", "attributed"].includes(iso.mode)) errors.push(`isolationProof.mode: ${iso.mode}`);
    if (!Array.isArray(iso.violations)) errors.push("isolationProof.violations");
  }
  const lanesFailed = (Array.isArray(r.lanes) ? r.lanes : []).some((l) => l.status === FAIL);
  if (r.overallPass === true && (lanesFailed || iso?.pass !== true)) errors.push("overallPass is true with a failed lane or a failed isolation proof");
  return errors;
}

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A relative path, kept only when it stays inside the report's folder and is a plain file name path. */
const localRef = (p, dir) => {
  if (!p) return null;
  const r = p.startsWith("/") ? relative(dir, p) : p;
  if (!r || r.startsWith("..") || /^[a-z]+:/i.test(r)) return null;
  return r.split("/").map(encodeURIComponent).join("/");
};

const badge = (s) => {
  const cls = s === PASS ? "ok" : s === FAIL ? "bad" : "skip";
  const label = s === PASS ? "Pass" : s === FAIL ? "Fail" : s === WARN ? "Warn" : s.replace(/^skipped_?/, "skipped ").replace(/_/g, " ").trim();
  return `<span class="b ${cls}">${esc(label)}</span>`;
};

const fmt = (v) => (typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Pictures small enough go into report.html itself (data URIs), so it shows them standing alone. */
export const INLINE_SHOT_MAX_BYTES = 320 * 1024;
export const INLINE_SHOTS_BUDGET_BYTES = 8 * 1024 * 1024;

function inlineShot(p, dir, budget) {
  try {
    const abs = isAbsolute(p) ? p : resolve(dir, p);
    if (!existsSync(abs) || !/\.png$/i.test(abs)) return null;
    const size = statSync(abs).size;
    if (size > INLINE_SHOT_MAX_BYTES || size > budget.left) return null;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
    budget.left -= size;
    return `data:image/png;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export function renderHtml(report, dir = ".") {
  const lanes = (Array.isArray(report.lanes) ? report.lanes : [])
    .map((l) => {
      const checks = l.checks
        .map((c) => `<li>${badge(c.status)}<span class="n">${esc(c.name)}</span>${c.ms ? `<span class="ms">${c.ms} ms</span>` : ""}${c.detail ? `<div class="d">${esc(c.detail.slice(0, 600))}</div>` : ""}</li>`)
        .join("");
      const metrics = Object.entries(l.metrics ?? {})
        .filter(([, v]) => v !== null && v !== undefined)
        .slice(0, 40)
        .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(fmt(v).slice(0, 160))}</td></tr>`)
        .join("");
      return `<section class="lane"><h2><span>Lane ${l.id}</span> ${esc(l.name)} ${badge(l.status)}</h2>${l.reason ? `<p class="d">${esc(l.reason)}</p>` : ""}<ul class="checks">${checks}</ul>${metrics ? `<table class="m">${metrics}</table>` : ""}</section>`;
    })
    .join("");
  const harnessList = Array.isArray(report.harnesses) ? report.harnesses : [];
  // The columns: the cells the harnesses report, in the order they first appear (Lane 2's CELLS order).
  const harnessCols = [...new Set(["signIn", "model", "reasoning", "thinking", "compaction", "tools", "steer", "queue", "interrupt", "editRerun", "isolation", ...harnessList.flatMap((h) => Object.keys(h.cells ?? {}))])];
  const harnesses = harnessList.length
    ? `<section><h2>Harness matrix</h2><div class="scroll"><table class="hm"><tr><th>Harness</th>${harnessCols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${harnessList
        .map((h) => `<tr><th>${esc(h.id)} ${badge(h.status)}</th>${harnessCols.map((c) => `<td>${h.cells?.[c] ? badge(h.cells[c]) : "<span class=\"q\">–</span>"}</td>`).join("")}</tr>`)
        .join("")}</table></div></section>`
    : "";
  const iso = report.isolationProof;
  const isoHtml = iso
    ? `<section><h2>Real-home isolation ${badge(iso.pass ? PASS : FAIL)}</h2><p class="d">Mode ${esc(iso.mode)}: ${iso.created} created, ${iso.modified} changed, ${iso.removed} removed across ${Object.keys(iso.dirs ?? {}).length} folders; ${iso.violations.length} traced to this run${iso.mode === "attributed" ? `, ${iso.noise} by other processes` : ""}.</p>${iso.violations.length ? `<ul class="checks">${iso.violations.slice(0, 20).map((v) => `<li>${badge(FAIL)}<span class="n">${esc(v.change)} ${esc(v.path)}</span></li>`).join("")}</ul>` : ""}</section>`
    : "";
  const shots = (report.visualChecks?.screenshots ?? []).slice(0, 120);
  const budget = { left: INLINE_SHOTS_BUDGET_BYTES };
  const shotsHtml = shots.length
    ? `<section><h2>Screens</h2><div class="g">${shots
        .map((s) => {
          const ref = localRef(s.path, dir);
          const label = `${s.screen} · ${s.viewport} · ${s.theme}`;
          const data = s.path ? inlineShot(s.path, dir, budget) : null;
          if (data) return `<a${ref ? ` href="${esc(ref)}"` : ""}><img loading="lazy" src="${data}" alt="${esc(label)}"><span>${esc(label)}</span></a>`;
          return ref ? `<a href="${esc(ref)}"><img loading="lazy" src="${esc(ref)}" alt="${esc(label)}"><span>${esc(label)}</span></a>` : "";
        })
        .join("")}</div></section>`
    : "";
  const scale = Object.entries(report.scaleMetrics ?? {})
    .map(([tier, m]) => `<tr><th>${esc(tier)}</th><td>${esc(fmt(m?.writeToClientP95Ms ?? "–"))}</td><td>${esc(fmt(m?.livePieceP95Ms ?? "–"))}</td><td>${esc(fmt(m?.hubRssPeakMiB ?? "–"))}</td><td>${badge(m?.status ?? "skipped")}</td></tr>`)
    .join("");
  const scaleHtml = scale ? `<section><h2>Scale</h2><div class="scroll"><table class="hm"><tr><th>Tier</th><th>write→client p95 ms</th><th>live piece p95 ms</th><th>hub RSS MiB</th><th></th></tr>${scale}</table></div></section>` : "";
  const s = report.summary ?? {};
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>pill-e2e ${esc(report.mode)} ${esc(report.runId)}</title>
<style>
:root{--bg:#fbfaf7;--fg:#1b1a17;--mu:#6b675e;--ln:#e4e0d6;--ok:#17663a;--okb:#e2f3e8;--bad:#a3201b;--badb:#fbe5e3;--sk:#5d5a52;--skb:#eeebe4;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#121211;--fg:#ecebe6;--mu:#a29e94;--ln:#2c2b28;--ok:#7dd8a0;--okb:#173323;--bad:#ff9d94;--badb:#3d1714;--sk:#bdb9af;--skb:#262522;--card:#1a1a18}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:20px 14px 48px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:0 0 10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}h2>span:first-child{color:var(--mu);font-weight:500}
section{background:var(--card);border:1px solid var(--ln);border-radius:12px;padding:14px;margin:12px 0}
.top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;color:var(--mu);font-size:13px}
.b{display:inline-block;font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap}.ok{background:var(--okb);color:var(--ok)}.bad{background:var(--badb);color:var(--bad)}.skip{background:var(--skb);color:var(--sk)}
.checks{list-style:none;margin:0;padding:0}.checks li{padding:7px 0;border-top:1px solid var(--ln);display:flex;flex-wrap:wrap;gap:8px;align-items:baseline}.checks li:first-child{border-top:0}
.n{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}.ms{color:var(--mu);font-size:12px;font-variant-numeric:tabular-nums}.d{flex-basis:100%;color:var(--mu);font-size:13px;margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:5px 6px;border-top:1px solid var(--ln);vertical-align:top;overflow-wrap:anywhere}th{font-weight:500;color:var(--mu)}
.m th{width:45%}.scroll{overflow-x:auto}.hm th:first-child{position:sticky;left:0;background:var(--card);min-width:120px}.q{color:var(--mu)}
.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}.g a{color:inherit;text-decoration:none;font-size:12px}.g img{width:100%;aspect-ratio:3/4;object-fit:cover;object-position:top;border:1px solid var(--ln);border-radius:8px;display:block;margin-bottom:4px;background:var(--skb)}
</style></head><body><main>
<h1>pill-e2e · ${esc(report.mode)} ${badge(report.overallPass ? PASS : FAIL)}</h1>
<div class="top"><span>${esc(report.runId)}</span><span>${esc(report.startedAt)}</span><span>${(s.passed ?? []).length} passed · ${(s.failed ?? []).length} failed · ${(s.skipped ?? []).length} skipped · ${(s.unexpectedSkips ?? []).length} unexpected skip(s)${s.strict ? " (strict)" : ""}</span>${report.aborted ? `<span>aborted: ${esc(report.aborted)}</span>` : ""}</div>
${isoHtml}${lanes}${harnesses}${scaleHtml}${shotsHtml}
</main></body></html>
`;
}

/** Writes report.json and report.html into `dir`; the schema is checked first and its errors kept in the report. */
export function writeReport(dir, report) {
  mkdirSync(dir, { recursive: true });
  const errors = validateReport(report);
  if (errors.length) {
    report.schemaErrors = errors;
    report.overallPass = false;
  }
  const json = join(dir, "report.json");
  const html = join(dir, "report.html");
  writeFileSync(json, JSON.stringify(report, null, 2));
  writeFileSync(html, renderHtml(report, dir));
  return { json, html, errors };
}
