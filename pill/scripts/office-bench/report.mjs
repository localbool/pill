#!/usr/bin/env node
// Renders out/results.json (run-bench.mjs) as Markdown tables: per engine x browser, cold load,
// payload, memory, leak, per-fixture round-trip verdicts, RTL, external fetches and COOP/COEP.
//   node report.mjs [out/results.json]
import { readFileSync } from "node:fs";

const R = JSON.parse(readFileSync(process.argv[2] || "out/results.json", "utf8"));
const MB = (b) => (b / 1048576).toFixed(1);
const lines = [];
const p = (s = "") => lines.push(s);

// Qualification summary: one row per engine, Chromium / WebKit pairs.
const pair = (E, f) => ["chromium", "webkit"].map((b) => (E.runs[b] ? f(E.runs[b]) : "-")).join(" / ");
const fx = (r) => Object.values(r.fixtures || {});
const maxPeak = (r) => Math.max(0, ...fx(r).map((x) => x.peakEditMB ?? x.peakMB ?? 0)).toFixed(0);
const leakOf = (r) => Object.entries(r.leak || {}).map(([f, l]) => `${f.split(".")[1]} ${l.growthMB ?? "err"}`).join(", ");
p("| Engine | Formats | Licence (declared) | Cold load fetched MB | All engine assets fetched over the run raw / gzip / br MB | Init ms (C / W) | Max peak PSS MB over baseline (C / W) | 5× open/close growth MB (C / W) | No-op pass (C / W) | Edited pass (C / W) | RTL markers kept | External fetches | Needs COOP/COEP |");
p("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const [e, E] of Object.entries(R.engines)) {
  const any = E.runs.chromium || E.runs.webkit;
  const lic = [...new Set(E.licenses.list.filter((x) => (any.steps?.init?.info?.formats ? true : true)).slice(0, 1).map((x) => x.license))].join(", ");
  const n = (r, k) => `${fx(r).filter((x) => x[k]?.pass).length}/${fx(r).length}`;
  const rtlKept = fx(any).filter((x) => x.noop?.rtl?.before > 0).every((x) => x.noop.rtl.kept && x.edited?.rtl?.kept !== false) ? "yes" : "NO";
  const ext = Object.values(E.runs).reduce((s, r) => s + (r.external?.proxy?.length || 0) + (r.external?.page?.length || 0), 0);
  const coi = Object.values(E.runs).every((r) => r.probe?.crossOriginIsolated === false && r.steps?.init?.ok) ? "no (ran without)" : "?";
  p(`| ${e} | ${(any.steps?.init?.info?.formats || []).join(", ")} | ${lic}${E.licenses.flagged.length ? " ⚠" : ""} | ${MB(any.coldLoad.bytes)} | ${MB(any.payload.rawBytes)} / ${MB(any.payload.gzipBytes)} / ${MB(any.payload.brotliBytes)} | ${pair(E, (r) => r.steps?.init?.ms ?? "FAIL")} | ${pair(E, maxPeak)} | ${pair(E, leakOf)} | ${pair(E, (r) => n(r, "noop"))} | ${pair(E, (r) => n(r, "edited"))} | ${rtlKept} | ${ext} | ${coi} |`);
}
p();
p(`Run: ${R.startedAt} → ${R.finishedAt ?? "(partial)"} · Node ${R.node} · ${R.host.cpus} vCPU / ${R.host.memGB} GB · fonts: ${Object.keys(R.fonts || {}).join(", ") || "none"}`);
p();
p("| Engine | Browser | Init ms | Cold fetch MB (req) | Payload raw / gzip / br MB | Peak init MB | SAB refs | crossOriginIsolated | External attempts |");
p("|---|---|---:|---:|---:|---:|---|---|---|");
for (const [e, E] of Object.entries(R.engines)) for (const [b, r] of Object.entries(E.runs)) {
  const ext = [...(r.external?.proxy || []), ...(r.external?.page || [])];
  p(`| ${e} | ${b} ${r.version ?? ""} | ${r.steps?.init?.ok ? r.steps.init.ms : `FAIL`} | ${r.coldLoad ? `${MB(r.coldLoad.bytes)} (${r.coldLoad.requests})` : "-"} | ${r.payload ? `${MB(r.payload.rawBytes)} / ${MB(r.payload.gzipBytes)} / ${MB(r.payload.brotliBytes)}` : "-"} | ${r.peakInitMB ?? "-"} | ${r.payload?.usesSharedArrayBuffer?.length ? "yes" : "no"} | ${r.probe?.crossOriginIsolated ?? "-"} | ${ext.length ? ext.slice(0, 3).join(" ") + (ext.length > 3 ? ` (+${ext.length - 3})` : "") : "0"} |`);
}
p();
p("| Engine | Browser | Fixture | Open→paint ms | Render mode | Peak MB | No-op pass (pres %) | Edit ok | Edited pass (pres %) | 2nd pass | Arabic / RTL | Failures |");
p("|---|---|---|---:|---|---:|---|---|---|---|---|---|");
for (const [e, E] of Object.entries(R.engines)) for (const [b, r] of Object.entries(E.runs)) for (const [f, x] of Object.entries(r.fixtures || {})) {
  if (x.crash) { p(`| ${e} | ${b} | ${f} | - | - | - | - | - | - | - | - | CRASH: ${x.crash.replace(/\|/g, "/").slice(0, 160)} |`); continue; }
  const v = x.open?.view || {};
  const fails = [...(x.open?.ok ? [] : [`open: ${x.open?.error}`]), ...(x.noopSave?.ok ? [] : [`save: ${x.noopSave?.error}`]), ...(x.editStep?.ok ? [] : [`edit: ${x.editStep?.error}`]), ...(x.noop?.failures || []).map((s) => `noop: ${s}`), ...(x.edited?.failures || []).map((s) => `edit: ${s}`)];
  if (x.noop?.unexpectedlyChanged?.length) fails.push(`noop rewrote ${x.noop.unexpectedlyChanged.join(",")}`);
  if (x.edited?.unexpectedlyChanged?.length) fails.push(`edit rewrote ${x.edited.unexpectedlyChanged.join(",")}`);
  p(`| ${e} | ${b} | ${f} | ${x.open?.ok ? x.open.firstPaintMs : "FAIL"} | ${v.mode ?? "-"} | ${x.peakEditMB ?? x.peakMB ?? "-"} | ${x.noop ? `${x.noop.pass ? "PASS" : "FAIL"} (${x.noop.preservationPct}%)` : "-"} | ${x.editStep?.ok ? "yes" : "no"} | ${x.edited ? `${x.edited.pass ? "PASS" : "FAIL"} (${x.edited.preservationPct ?? "-"}%)` : "-"} | ${x.edited?.secondPass ? (x.edited.secondPass.ok ? "stable" : `drift ${x.edited.secondPass.drift?.length ?? "?"}`) : "-"} | ${v.arabicText ? "ar" : "-"}/${v.rtlDom ? "rtl" : "-"}${x.noop?.rtl ? ` m${x.noop.rtl.before}→${x.noop.rtl.after}` : ""} | ${fails.join("; ").replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 420)} |`);
}
p();
p("| Engine | Browser | 5× open/close (stress fixture) | PSS MB samples | Growth MB | JS heap growth MB |");
p("|---|---|---|---|---:|---:|");
for (const [e, E] of Object.entries(R.engines)) for (const [b, r] of Object.entries(E.runs)) for (const [f, l] of Object.entries(r.leak || {})) {
  p(`| ${e} | ${b} | ${f} | ${l.samples.map((s) => s.mb).join(", ")} | ${l.growthMB ?? `ERR ${String(l.error).slice(0, 80)}`} | ${l.jsHeapGrowthMB ?? "-"} |`);
}
p();
p("| Engine | Packages (transitive) | Non-permissive / unknown licences |");
p("|---|---:|---|");
for (const [e, E] of Object.entries(R.engines)) p(`| ${e} | ${E.licenses.packages} | ${E.licenses.flagged.map((x) => `${x.name}@${x.version}: ${x.license}`).join(", ") || "none"} |`);
p();
for (const [e, E] of Object.entries(R.engines)) for (const [b, r] of Object.entries(E.runs)) {
  if (r.fatal) p(`- **${e}/${b} fatal:** ${r.fatal.slice(0, 300)}`);
  const errs = [...new Set(r.errors || [])];
  if (errs.length) p(`- ${e}/${b} page errors (${errs.length}): ${errs.slice(0, 3).map((s) => s.slice(0, 200)).join(" · ")}`);
}
console.log(lines.join("\n"));
