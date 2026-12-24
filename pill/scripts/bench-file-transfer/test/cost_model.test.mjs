import { test } from "node:test";
import assert from "node:assert/strict";

import { CF_PAID_2026, GiB, doBillableRequests, doGbSeconds, perGiB, r2Cost, r2CostReport, r2TransferOps, relayCostReport, transferCost } from "../cost_model.mjs";
import { chunkBytesFor } from "../lib/r2.mjs";

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} != ${b}`);

test("the 2026 Paid list prices are the ones the spec locks", () => {
  assert.equal(CF_PAID_2026.doRequestPerM, 0.15);
  assert.equal(CF_PAID_2026.wsIncomingPerRequest, 20);
  assert.equal(CF_PAID_2026.doGbSecondPerM, 12.5);
  assert.equal(CF_PAID_2026.doMemoryGb, 0.125);
  assert.equal(CF_PAID_2026.workerRequestPerM, 0.3);
  assert.equal(CF_PAID_2026.workerCpuMsPerM, 0.02);
  assert.deepEqual({ ...CF_PAID_2026.r2 }, { classAPerM: 4.5, classBPerM: 0.36, deletePerM: 0, storageGbMonth: 0.015, egressPerGb: 0 });
});

test("incoming WebSocket messages bill at 20:1, HTTP upgrades at 1:1", () => {
  assert.equal(doBillableRequests({ wsMessagesIn: 4000, httpRequests: 1 }), 201);
  assert.equal(doBillableRequests({ wsMessagesIn: 10 }), 0.5);
  assert.equal(doBillableRequests({}), 0);
});

test("duration is wall seconds × 0.125 GB per active object", () => {
  assert.equal(doGbSeconds(10_000), 1.25);
  assert.equal(doGbSeconds(10_000, 2), 2.5);
  assert.equal(doGbSeconds(-5), 0);
});

test("a 50 MiB relay transfer: each line, the total, $/GiB, $/100 GiB and the 1,000-hub fleet", () => {
  const m = { wsMessagesIn: 4000, httpRequests: 1, doActiveMs: 10_000 };
  const c = transferCost(m);
  close(c.do_requests_usd, (201 / 1e6) * 0.15);
  close(c.do_duration_usd, (1.25 / 1e6) * 12.5);
  close(c.worker_requests_usd, (1 / 1e6) * 0.3);
  close(c.worker_cpu_usd, (1 / 1e6) * 0.02);
  const total = 3.015e-5 + 1.5625e-5 + 3e-7 + 2e-8;
  close(c.total_usd, total);
  const g = perGiB(c, 50 * 1024 * 1024);
  close(g.usd_per_gib, total * (1024 / 50));
  close(g.usd_per_100_gib, total * (1024 / 50) * 100);
  close(g.usd_per_1000_hubs_month, total * (1024 / 50) * 10 * 1000);
  assert.equal(g.fleet_gib_month, 10_000);
  close(g.lines_per_gib.do_requests + g.lines_per_gib.do_duration + g.lines_per_gib.worker_requests + g.lines_per_gib.worker_cpu, g.usd_per_gib);
  const r = relayCostReport(m, GiB);
  close(r.usd_per_gib, total);
});

test("assumptions are taken from the caller: worker CPU per request, fleet size", () => {
  const c = transferCost({ wsMessagesIn: 0, httpRequests: 2, doActiveMs: 0 }, CF_PAID_2026, { workerCpuMsPerRequest: 5 });
  assert.equal(c.worker_cpu_ms, 10);
  const g = perGiB({ ...c, total_usd: 1 }, GiB, { gibPerHubMonth: 20, hubs: 10 });
  assert.equal(g.usd_per_1000_hubs_month, 200);
  assert.throws(() => perGiB(c, 0));
});

test("R2: Class A/B per million, DELETE and egress free, storage per GB-month", () => {
  const r = r2Cost({ classA: 1e6, classB: 1e6, deletes: 1e6, storedGbMonth: 100, egressGb: 1000 });
  assert.equal(r.class_a_usd, 4.5);
  assert.equal(r.class_b_usd, 0.36);
  assert.equal(r.delete_usd, 0);
  close(r.storage_usd, 1.5);
  assert.equal(r.egress_usd, 0);
  close(r.total_usd, 6.36);
  const ops = r2TransferOps(50 * 1024 * 1024, { partBytes: 8 * 1024 * 1024, readBytes: 50 * 1024 * 1024, heldSeconds: 30 * 24 * 3600 });
  assert.equal(ops.classA, 7 + 2);
  assert.equal(ops.classB, 1);
  assert.equal(ops.deletes, 1);
  close(ops.storedGbMonth, (50 * 1024 * 1024) / 1e9);
  assert.equal(r2TransferOps(1024).classA, 1);
});

test("R2 offload (Rung 4): a 50 MiB file in 4 chunks, each line, the total and $/GiB", () => {
  const chunks = 4;
  const blob = { worker_requests: 2 * chunks, r2_class_a: chunks, r2_class_b: chunks, r2_deletes: chunks, held_byte_ms: 50 * 1024 * 1024 * 500 };
  const r = r2CostReport(blob, 50 * 1024 * 1024, { signals: chunks + 1, doMsPerSignal: 10 });
  close(r.r2_class_a_usd, (4 / 1e6) * 4.5);
  close(r.r2_class_b_usd, (4 / 1e6) * 0.36);
  close(r.worker_requests_usd, (8 / 1e6) * 0.3);
  close(r.worker_cpu_usd, (8 / 1e6) * 0.02);
  close(r.do_requests_usd, (5 / 20 / 1e6) * 0.15);
  close(r.do_duration_usd, ((0.05 * 0.125) / 1e6) * 12.5);
  close(r.r2_storage_usd, ((50 * 1024 * 1024 * 0.5) / 1e9 / (30 * 24 * 3600)) * 0.015);
  const total = r.r2_class_a_usd + r.r2_class_b_usd + r.r2_storage_usd + r.worker_requests_usd + r.worker_cpu_usd + r.do_requests_usd + r.do_duration_usd;
  close(r.total_usd, total);
  close(r.usd_per_gib, total * (GiB / (50 * 1024 * 1024)));
  close(r.lines_per_gib.r2_class_a, r.r2_class_a_usd * (GiB / (50 * 1024 * 1024)));
});

test("R2 chunks: a quarter of the file, from 1 MiB to 16 MiB", () => {
  const MiB = 1024 * 1024;
  assert.equal(chunkBytesFor(256 * 1024), MiB);
  assert.equal(chunkBytesFor(2 * MiB), MiB);
  assert.equal(chunkBytesFor(10 * MiB), 3 * MiB);
  assert.equal(chunkBytesFor(50 * MiB), 13 * MiB);
  assert.equal(chunkBytesFor(1024 * MiB), 16 * MiB);
});
