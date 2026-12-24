// The campaign's closing report: Baseline → Phase 1 (speed) → Phase 2 (speed + cost), from result files (run.mjs JSON).
//
//   node lib/final_report.mjs --baseline=results/baseline-79e5935.json --phase1=results/ab-phase1.json \
//        --phase2=results/ab-phase2.json [--out=results/final-report.md]
//
// Phase 1 and Phase 2 are meant to come from one boat.dev machine, back to back, with the same harness (ab.sh), so
// their speeds compare without machine-to-machine variance; the baseline is the campaign's own run (79e5935), costed
// with the overlay of its day (active span, no timers counted: a lower bound on what it was billed).

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { CF_PAID_2026, DEFAULT_ASSUMPTIONS } from "../cost_model.mjs";
import { sizeLabel } from "./payload.mjs";

const f = (x, d = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—");
const i = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x).toLocaleString("en-US") : "—");
const usd = (x) => (typeof x === "number" && Number.isFinite(x) ? (x >= 1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toPrecision(3)}`) : "—");
const pct = (x) => (typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");

const ORDER = ["lan", "tailscale-local", "tailscale-wan", "pill-link-eu", "pill-link-dubai"];
const RELAY = new Set(["pill-link-eu", "pill-link-dubai"]);

/** Cells by `transport direction size`. */
function index(res) {
  const m = new Map();
  for (const c of res?.cells ?? []) m.set(`${c.transport} ${c.direction} ${c.size}`, c);
  return m;
}

const mbps = (c) => c?.summary?.MBps?.median;
const sha = (c) => (c ? (c.runs.every((r) => r.integrity?.pass === true) ? "PASS" : c.runs.some((r) => r.capped) ? "capped" : "FAIL") : "—");
const billable = (d) => (d ? (d.do_billable_ms ?? d.do_active_wall_ms) : undefined);
const msgsIn = (d) => (d ? d.ws_messages_in_hub + d.ws_messages_in_device : undefined);

/** What a lone small message (an open app's chatter) costs the hub's object, per million, at its billed ms. */
function perMillionLone(ms) {
  const gbs = (ms / 1000) * CF_PAID_2026.doMemoryGb * 1e6;
  return (gbs / 1e6) * CF_PAID_2026.doGbSecondPerM + (1e6 / CF_PAID_2026.wsIncomingPerRequest / 1e6) * CF_PAID_2026.doRequestPerM;
}

export function finalReport({ baseline, phase1, phase2 }) {
  const B = index(baseline);
  const P1 = index(phase1);
  const P2 = index(phase2);
  const keys = [...new Set([...P1.keys(), ...P2.keys()])].map((k) => P2.get(k) ?? P1.get(k));
  const rank = (t) => (ORDER.includes(t) ? ORDER.indexOf(t) : ORDER.length);
  keys.sort((a, b) => rank(a.transport) - rank(b.transport) || a.direction.localeCompare(b.direction) || a.size - b.size);
  const key = (c) => `${c.transport} ${c.direction} ${c.size}`;
  const out = [];
  const a = { ...DEFAULT_ASSUMPTIONS, ...(phase2?.cost_assumptions ?? {}) };

  out.push("# File transfer: Baseline → Phase 1 (speed) → Phase 2 (speed + cost)");
  out.push("");
  for (const [label, r] of [["Baseline", baseline], ["Phase 1", phase1], ["Phase 2", phase2]]) {
    out.push(`- **${label}**: \`${r?.run_id ?? "?"}\` · pill \`${r?.env?.pill_commit ?? "?"}\` · pill-link \`${r?.env?.pill_link_commit ?? "?"}\` · ${r?.env?.cpus ?? "?"}× ${r?.env?.cpu_model ?? "cpu"}`);
  }
  const rounds = phase2?.cells?.[0]?.rounds;
  out.push(
    rounds
      ? `- Phase 1 and Phase 2 ran on one boat.dev machine with the same harness, alternated in ${rounds} rounds (A B, B A, …; \`ab.sh\`), each round every cell once after a warmup, pooled per code (\`lib/pool.mjs\`): drift on the machine falls on both. The baseline ran on its own day.`
      : "- Phase 1 and Phase 2 ran back to back on one boat.dev machine with the same harness. The baseline ran on its own day.",
  );
  out.push("- Cost: Cloudflare Workers Paid 2026 marginal prices. DO requests cost $0.15/M, with incoming WS messages billed 20:1. DO duration costs $12.50/M GB-s at 0.125 GB. Workers cost $0.30/M requests and $0.02/M CPU-ms.");
  out.push("- Phase 1 and Phase 2 duration is **billable** time: the spans while an event ran or a timer was pending, as Cloudflare bills a Durable Object that cannot hibernate. The baseline's is its active span, which counts no timer, so it understates the baseline's cost.");
  out.push("");

  // ---------------------------------------------------------------- speed
  let regressions = 0;
  let worst = Infinity;
  out.push(`## Speed (MB/s, median of ${phase2?.cells?.[0]?.runs?.length ?? 3} runs; SHA-256 on every run)`);
  out.push("");
  out.push("| Transport | Dir | Size | Baseline | Phase 1 | Phase 2 | P2 / P1 | P2 / Baseline | SHA P1 · P2 |");
  out.push("|---|---|---|---|---|---|---|---|---|");
  for (const c of keys) {
    const b = mbps(B.get(key(c)));
    const p1 = mbps(P1.get(key(c)));
    const p2 = mbps(P2.get(key(c)));
    const ratio = p1 > 0 && p2 > 0 ? p2 / p1 : undefined;
    if (ratio !== undefined) worst = Math.min(worst, ratio);
    const flag = ratio !== undefined && ratio < 0.95 ? " ⚠" : "";
    if (flag) regressions++;
    out.push(`| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${f(b)} | ${f(p1)} | ${f(p2)} | ×${f(ratio)}${flag} | ${b > 0 && p2 > 0 ? `×${f(p2 / b, 1)}` : "—"} | ${sha(P1.get(key(c)))} · ${sha(P2.get(key(c)))} |`);
  }
  out.push("");
  out.push(`Cells under 95% of Phase 1: **${regressions}** (worst ×${f(worst)}). ⚠ marks one.`);
  out.push("");

  // ---------------------------------------------------------------- cost
  const relay = keys.filter((c) => RELAY.has(c.transport));
  out.push("## Cloudflare cost per GiB moved (pill.link)");
  out.push("");
  out.push("| Transport | Dir | Size | Baseline $/GiB | Phase 1 $/GiB | Phase 2 $/GiB | P2 vs P1 | P2 requests · duration · Workers | P2 $/100 GiB | P2 $/1,000 hubs/mo |");
  out.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const c of relay) {
    const kb = B.get(key(c))?.summary?.cost;
    const k1 = P1.get(key(c))?.summary?.cost;
    const k2 = P2.get(key(c))?.summary?.cost;
    const l = k2?.lines_per_gib;
    const cut = k1 && k2 ? 1 - k2.usd_per_gib / k1.usd_per_gib : undefined;
    out.push(
      `| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${usd(kb?.usd_per_gib)} | ${usd(k1?.usd_per_gib)} | ${usd(k2?.usd_per_gib)} | ${cut === undefined ? "—" : `−${pct(cut)}`} | ${l ? `${usd(l.do_requests)} · ${usd(l.do_duration)} · ${usd(l.worker_requests + l.worker_cpu)}` : "—"} | ${usd(k2?.usd_per_100_gib)} | ${usd(k2?.usd_per_1000_hubs_month)} |`,
    );
  }
  out.push("");
  out.push(`Fleet: ${a.hubs.toLocaleString("en-US")} active hubs × ${a.gibPerHubMonth} GiB/hub/month = ${((a.hubs * a.gibPerHubMonth) / 1024).toFixed(1)} TiB/month, all at that cell's size and way.`);
  out.push("");

  // ---------------------------------------------------------------- what moved
  out.push("## Where it went: the hub's Durable Object, median run (Phase 1 → Phase 2)");
  out.push("");
  out.push("| Transport | Dir | Size | WS msgs in | of them Window grants from the hub | serializeAttachment | pump ticks | DO billable ms | past the last frame ms | wire amp |");
  out.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const c of relay) {
    const c1 = P1.get(key(c));
    const c2 = P2.get(key(c));
    const d1 = c1?.summary?.do;
    const d2 = c2?.summary?.do;
    const pair = (x, y, fmt = i) => `${fmt(x)} → ${fmt(y)}`;
    out.push(
      `| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${pair(msgsIn(d1), msgsIn(d2))} | ${pair(d1?.window_grants_received, d2?.window_grants_received)} | ${pair(d1?.serializeAttachment_calls, d2?.serializeAttachment_calls)} | ${pair(d1?.pump_ticks, d2?.pump_ticks)} | ${pair(billable(d1), billable(d2))} | ${pair(d1?.do_tail_ms, d2?.do_tail_ms)} | ${pair(c1?.summary?.wire_amp, c2?.summary?.wire_amp, (x) => f(x, 3))} |`,
    );
  }
  out.push("");

  // ---------------------------------------------------------------- between transfers
  const q1 = phase1?.idle;
  const q2 = phase2?.idle;
  if (q1 || q2) {
    out.push("## Between transfers: an open line, no file moving");
    out.push("");
    out.push("| | Phase 1 | Phase 2 |");
    out.push("|---|---|---|");
    out.push(`| Quiet ${q2?.quiet_s ?? q1?.quiet_s} s, nothing sent: DO billable ms | ${i(q1?.quiet?.do_billable_ms)} | ${i(q2?.quiet?.do_billable_ms)} |`);
    out.push(`| ${q2?.lone_reads ?? q1?.lone_reads} lone small reads, 1 s apart: DO billable ms | ${i(q1?.lone?.do_billable_ms)} | ${i(q2?.lone?.do_billable_ms)} |`);
    out.push(`| … per lone read | ${f(q1?.lone?.billable_ms_per_read, 1)} ms | ${f(q2?.lone?.billable_ms_per_read, 1)} ms |`);
    out.push(`| … serializeAttachment calls | ${i(q1?.lone?.serializeAttachment_calls)} | ${i(q2?.lone?.serializeAttachment_calls)} |`);
    out.push(`| $ per 1M lone messages (duration + requests) | ${usd(q1 ? perMillionLone(q1.lone.billable_ms_per_read) : undefined)} | ${usd(q2 ? perMillionLone(q2.lone.billable_ms_per_read) : undefined)} |`);
    out.push("");
    out.push("Billable: while an event ran or a timer was pending. Between frames, with no timer pending, the object is hibernation-eligible and bills $0; each frame bills only its own handling (the quiet window's one message is the line's own keepalive), and no timer outlives it (`do_tail_ms` 0).");
    out.push("");
  }
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (k) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3);
  const load = (p) => (p ? JSON.parse(readFileSync(p, "utf8")) : null);
  const md = finalReport({ baseline: load(arg("baseline")), phase1: load(arg("phase1")), phase2: load(arg("phase2")) });
  if (arg("out")) writeFileSync(arg("out"), md);
  process.stdout.write(md + "\n");
}
