// The Markdown summary of a results JSON (run.mjs writes both; `node lib/report.mjs results/<id>.json` remakes it).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { sizeLabel } from "./payload.mjs";

const f = (x, d = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—");
const i = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x).toLocaleString("en-US") : "—");
const usd = (x) => (typeof x === "number" && Number.isFinite(x) ? (x >= 1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toPrecision(3)}`) : "—");

function mode(cell) {
  if (cell.mode === "slow") return cell.runs.some((r) => r.capped) ? "1 run, capped" : "1 run";
  return `${cell.runs.length} runs`;
}

function sha(cell) {
  if (cell.runs.some((r) => r.capped)) return cell.runs.every((r) => r.capped || r.integrity?.pass) ? "n/a (capped)" : "FAIL";
  return cell.runs.every((r) => r.integrity?.pass) ? "PASS" : "FAIL";
}

export function markdown(res) {
  const out = [];
  out.push(`# File transfer baseline — ${res.run_id}`);
  out.push("");
  out.push(`- pill \`${res.env.pill_commit ?? "?"}\` · pill-link \`${res.env.pill_link_commit ?? "?"}\` · node ${res.env.node} · ${res.env.cpus}× ${res.env.cpu_model ?? "cpu"} · ${res.env.host ?? ""}`);
  out.push(`- started ${res.started_at} · took ${f(res.took_s, 0)} s · fresh hub per suite (temp data dir, new Ed25519 identity, release checks off)`);
  out.push(`- MB/s = 10^6 bytes/s of the file itself. Wire = bytes crossing the proxy on the device's leg in the transfer's direction (TCP payload: WebSocket/HTTP framing included). CPU = client JS (V8 sampling profiler).`);
  out.push("");
  out.push("## Throughput, latency, integrity");
  out.push("");
  out.push("| Transport | RTT | Path | Dir | Size | Runs | MB/s (median) | MB/s p95-low | Wall ms (median) | Wall ms p95 | TTFB ms | SHA-256 | Wire amp | crypto / base64 / framing / other ms | DO msgs in (hub+dev) | $/GiB |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const c of res.cells) {
    const s = c.summary;
    const cpu = s.cpu;
    const doIn = s.do ? `${i(s.do.ws_messages_in_hub)} + ${i(s.do.ws_messages_in_device)}` : "—";
    out.push(
      `| ${c.transport} | ${c.profile ? `${c.profile.rttMs}±${c.profile.jitterMs} ms` : "live"} | ${c.path} | ${c.direction} | ${sizeLabel(c.size)} | ${mode(c)} | ${f(s.MBps.median)} | ${f(s.MBps.p5)} | ${i(s.wall_ms.median)} | ${i(s.wall_ms.p95)} | ${i(s.ttfb_ms.median)} | ${sha(c)} | ${f(s.wire_amp, 3)} | ${cpu ? `${i(cpu.crypto_ms)} / ${i(cpu.base64_ms)} / ${i(cpu.framing_ms)} / ${i(cpu.other_ms)}` : "—"} | ${doIn} | ${s.cost ? usd(s.cost.usd_per_gib) : "—"} |`,
    );
  }
  const relayCells = res.cells.filter((c) => c.summary.do);
  if (relayCells.length) {
    out.push("");
    out.push("## HubRelay Durable Object (workerd, instrumented) — median run");
    out.push("");
    out.push("| Transport | Dir | Size | ws in hub | ws in dev | ws out hub | ws out dev | serializeAttachment | window grants sent | grants recv | pump ticks | DO active ms | DO billable ms | tail ms | peak held B | upgrades |");
    out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const c of relayCells) {
      const d = c.summary.do;
      out.push(
        `| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${i(d.ws_messages_in_hub)} | ${i(d.ws_messages_in_device)} | ${i(d.ws_messages_out_hub)} | ${i(d.ws_messages_out_device)} | ${i(d.serializeAttachment_calls)} | ${i(d.window_grants_sent)} | ${i(d.window_grants_received)} | ${i(d.pump_ticks)} | ${i(d.do_active_wall_ms)} | ${i(d.do_billable_ms)} | ${i(d.do_tail_ms)} | ${i(d.peak_do_held_bytes)} | ${i(d.ws_upgrades)} |`,
      );
    }
    out.push("");
    out.push("## Cloudflare Paid 2026 cost (marginal, from the median run's counts)");
    out.push("");
    out.push("| Transport | Dir | Size | DO requests $/GiB | DO duration $/GiB | Workers $/GiB | Total $/GiB | $/100 GiB | $/1,000 hubs/mo @ 10 GiB |");
    out.push("|---|---|---|---|---|---|---|---|---|");
    for (const c of relayCells) {
      const k = c.summary.cost;
      if (!k) continue;
      out.push(
        `| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${usd(k.lines_per_gib.do_requests)} | ${usd(k.lines_per_gib.do_duration)} | ${usd(k.lines_per_gib.worker_requests + k.lines_per_gib.worker_cpu)} | ${usd(k.usd_per_gib)} | ${usd(k.usd_per_100_gib)} | ${usd(k.usd_per_1000_hubs_month)} |`,
      );
    }
    out.push("");
    out.push(`Assumptions: ${Object.entries(res.cost_assumptions ?? {}).map(([k, v]) => `${k}=${v}`).join(", ")}. Prices: DO $0.15/M requests (WS in 20:1), $12.50/M GB-s at 0.125 GB; Workers $0.30/M requests, $0.02/M CPU-ms.`);
  }
  const r2Cells = res.cells.filter((c) => c.summary.r2);
  if (r2Cells.length) {
    out.push("");
    out.push("## Rung 4: zero-knowledge ephemeral R2 offload (workerd local R2) — median run");
    out.push("");
    out.push("| Transport | Dir | Size | Chunks | Worker reqs | R2 Class A | R2 Class B | deletes | peak stored B | R2 $/GiB | Workers $/GiB | tunnel $/GiB | Total $/GiB | $/1,000 hubs/mo @ 10 GiB |");
    out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const c of r2Cells) {
      const b = c.summary.r2;
      const k = c.summary.cost;
      const l = k?.lines_per_gib ?? {};
      out.push(
        `| ${c.transport} | ${c.direction} | ${sizeLabel(c.size)} | ${i(b.chunks)} × ${sizeLabel(b.chunk_bytes)} | ${i(b.worker_requests)} | ${i(b.r2_class_a)} | ${i(b.r2_class_b)} | ${i(b.r2_deletes)} | ${i(b.peak_stored_bytes)} | ${usd((l.r2_class_a ?? 0) + (l.r2_class_b ?? 0) + (l.r2_storage ?? 0))} | ${usd((l.worker_requests ?? 0) + (l.worker_cpu ?? 0))} | ${usd((l.do_requests ?? 0) + (l.do_duration ?? 0))} | ${usd(k?.usd_per_gib)} | ${usd(k?.usd_per_1000_hubs_month)} |`,
      );
    }
    out.push("");
    out.push("R2's own latency and per-object throughput are workerd's local simulation (not calibrated): speed is an upper bound; the billable operations are exact. Tunnel: one signal per chunk and the key, 10 ms of Durable Object time each (assumed).");
  }
  if (res.calibration) {
    const cal = res.calibration;
    out.push("");
    out.push(`## Live relay calibration (${cal.url ?? "pill.link"})`);
    out.push("");
    if (cal.error) {
      out.push(`Not run: ${cal.error}`);
    } else {
      out.push(`- boat.dev → ${cal.url ?? "pill.link"}: healthz RTT median ${f(cal.rtt.healthz.median, 1)} ms (p95 ${f(cal.rtt.healthz.p95, 1)}), TCP connect ${f(cal.rtt.connect?.median, 1)} ms, hub status (edge + DO) ${f(cal.rtt.status?.median, 1)} ms · CF colo ${cal.colo ?? "?"}`);
      if (cal.rtt.app_live) out.push(`- app round trip through the relay (1-byte attachment.file read): live ${f(cal.rtt.app_live.median, 1)} ms (p95 ${f(cal.rtt.app_live.p95, 1)}), workerd at 0 ms ${f(cal.rtt.app_workerd_0ms?.median, 1)} ms`);
      out.push(`- workerd calibration profile: ${cal.profile.rttMs} ms ± ${cal.profile.jitterMs} ms on both legs${cal.method ? ` (${cal.method})` : ""}`);
      out.push("");
      out.push("| Dir | Size | Live MB/s | workerd MB/s | workerd / live | Within 15% |");
      out.push("|---|---|---|---|---|---|");
      for (const r of cal.rows) out.push(`| ${r.direction} | ${sizeLabel(r.size)} | ${f(r.live_MBps)} | ${f(r.workerd_MBps)} | ${f(r.ratio, 3)} | ${r.within ? "yes" : "no"} |`);
      out.push("");
      out.push(`Verdict: ${cal.verdict}`);
    }
  }
  if (res.bottlenecks?.length) {
    out.push("");
    out.push("## Key bottleneck measurements");
    out.push("");
    for (const b of res.bottlenecks) out.push(`- ${b}`);
  }
  out.push("");
  if (res.idle) {
    const q = res.idle.quiet;
    const l = res.idle.lone;
    out.push("");
    out.push(`## Between transfers (${res.idle.transport}, a line open): what the hub's object is billed`);
    out.push("");
    out.push("| Window | DO msgs in | serializeAttachment | pump ticks | DO billable ms | of it past the last event | per read |");
    out.push("|---|---|---|---|---|---|---|");
    out.push(`| quiet ${res.idle.quiet_s} s, nothing sent | ${i(q.ws_messages_in)} | ${i(q.serializeAttachment_calls)} | ${i(q.pump_ticks)} | ${i(q.do_billable_ms)} | ${i(q.do_tail_ms)} | — |`);
    out.push(`| ${res.idle.lone_reads} lone small reads, 1 s apart | ${i(l.ws_messages_in)} | ${i(l.serializeAttachment_calls)} | ${i(l.pump_ticks)} | ${i(l.do_billable_ms)} | ${i(l.do_tail_ms)} | ${f(l.billable_ms_per_read, 1)} ms |`);
    out.push("");
    out.push("Billable: while an event ran or a timer was pending (the object cannot hibernate), as Cloudflare bills duration.");
  }
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.stdout.write(markdown(JSON.parse(readFileSync(process.argv[2], "utf8"))));
}
