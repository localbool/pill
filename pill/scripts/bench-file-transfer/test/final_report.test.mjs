import { test } from "node:test";
import assert from "node:assert/strict";

import { finalReport } from "../lib/final_report.mjs";

const cell = (transport, direction, size, MBps, extra = {}) => ({
  transport,
  direction,
  size,
  runs: [{ integrity: { pass: true } }],
  summary: { MBps: { median: MBps }, ...extra },
});
const cost = (usd) => ({ usd_per_gib: usd, usd_per_100_gib: usd * 100, usd_per_1000_hubs_month: usd * 10000, lines_per_gib: { do_requests: usd / 2, do_duration: usd / 2, worker_requests: 0, worker_cpu: 0 } });
const dm = (msgs, ms, tail) => ({ ws_messages_in_hub: msgs, ws_messages_in_device: 0, window_grants_received: 1, serializeAttachment_calls: 2, pump_ticks: 3, do_active_wall_ms: ms, do_billable_ms: ms, do_tail_ms: tail });

test("the closing report flags a cell under 95% of Phase 1, and says the cost cut and what moved", () => {
  const phase1 = { run_id: "p1", cells: [cell("lan", "upload", 1, 100), cell("pill-link-eu", "download", 1, 10, { cost: cost(0.0002), do: dm(700, 1500, 2000) })], idle: { quiet_s: 15, lone_reads: 10, quiet: { do_billable_ms: 0 }, lone: { do_billable_ms: 20000, billable_ms_per_read: 2000, serializeAttachment_calls: 20 } } };
  const phase2 = { run_id: "p2", cells: [cell("lan", "upload", 1, 90), cell("pill-link-eu", "download", 1, 12, { cost: cost(0.0001), do: dm(300, 900, 40) })], idle: { quiet_s: 15, lone_reads: 10, quiet: { do_billable_ms: 0 }, lone: { do_billable_ms: 30, billable_ms_per_read: 3, serializeAttachment_calls: 20 } } };
  const md = finalReport({ baseline: { run_id: "b", cells: [] }, phase1, phase2 });
  assert.match(md, /\| lan \| upload \| .* \| ×0\.90 ⚠ \|/);
  assert.match(md, /Cells under 95% of Phase 1: \*\*1\*\*/);
  assert.match(md, /\| pill-link-eu \| download \| .* −50% \|/);
  assert.match(md, /700 → 300/);
  assert.match(md, /2,000 → 40/);
  assert.match(md, /2000\.0 ms \| 3\.0 ms/);
});
