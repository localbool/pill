// Cloudflare Workers Paid (2026 list prices) cost of moving bytes through the pill.link relay, from what the
// instrumented HubRelay Durable Object counted during a transfer (cf-overlay/bench_entry.ts).
//
// Marginal prices, beyond what the plan includes each month (Workers Paid includes 10M requests and 30M CPU-ms;
// Durable Objects include 1M requests and 400,000 GB-s): what one more GiB through the relay adds to the bill.
//
//   Durable Objects requests   $0.15 / 1M billable requests. Incoming WebSocket messages bill at 20:1 (20 messages
//                              = 1 request); each HTTP request, a WebSocket upgrade included, is 1.
//   Durable Objects duration   $12.50 / 1M GB-s, at 128 MB (0.125 GB) per object while it is active (not
//                              hibernated). Outgoing messages are free; what they cost is the time the object stays up.
//   Workers requests           $0.30 / 1M (the edge Worker runs once per HTTP request: each tunnel or hub connect)
//   Workers CPU                $0.02 / 1M CPU-ms
//   R2 (for a Phase 1/2 store-and-forward comparison)
//                              Class A $4.50 / 1M, Class B $0.36 / 1M, DELETE free, storage $0.015 / GB-month,
//                              egress free.
//
// Fleet scale: `$/1,000 active hubs/month` at `gibPerHubMonth` (10 GiB by default) each.

export const GiB = 1024 ** 3;

export const CF_PAID_2026 = Object.freeze({
  doRequestPerM: 0.15,
  wsIncomingPerRequest: 20,
  doGbSecondPerM: 12.5,
  doMemoryGb: 0.125,
  workerRequestPerM: 0.3,
  workerCpuMsPerM: 0.02,
  r2: Object.freeze({ classAPerM: 4.5, classBPerM: 0.36, deletePerM: 0, storageGbMonth: 0.015, egressPerGb: 0 }),
});

/** Assumptions the instrumented relay cannot measure locally; each is said in the report. */
export const DEFAULT_ASSUMPTIONS = Object.freeze({
  /** CPU of the edge Worker per request it routes (a tunnel or hub connect): parse, rate-limit, hand to the object. */
  workerCpuMsPerRequest: 1,
  /** How many objects are active at once for one transfer: the hub's one. */
  activeObjects: 1,
  /** Fleet traffic per active hub per month. */
  gibPerHubMonth: 10,
  hubs: 1000,
});

/**
 * Billable Durable Object requests: incoming WebSocket messages at 20:1 plus HTTP requests (upgrades) at 1:1.
 * Fractional: a transfer's share of the 20-message bundles, not rounded per transfer.
 */
export function doBillableRequests({ wsMessagesIn = 0, httpRequests = 0 }, prices = CF_PAID_2026) {
  return wsMessagesIn / prices.wsIncomingPerRequest + httpRequests;
}

/** GB-seconds of `activeMs` wall time for `objects` objects of `doMemoryGb` each. */
export function doGbSeconds(activeMs, objects = 1, prices = CF_PAID_2026) {
  return (Math.max(0, activeMs) / 1000) * prices.doMemoryGb * objects;
}

/**
 * The cost in USD of one transfer through the relay, line by line, from the relay's own counts:
 * `{ wsMessagesIn, httpRequests, doActiveMs, workerRequests }`. `workerRequests` defaults to `httpRequests` (each
 * upgrade passes the edge Worker once).
 */
export function transferCost(m, prices = CF_PAID_2026, assumptions = DEFAULT_ASSUMPTIONS) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const billable = doBillableRequests(m, prices);
  const gbs = doGbSeconds(m.doActiveMs ?? 0, a.activeObjects, prices);
  const workerRequests = m.workerRequests ?? m.httpRequests ?? 0;
  const workerCpuMs = m.workerCpuMs ?? workerRequests * a.workerCpuMsPerRequest;
  const lines = {
    do_requests_usd: (billable / 1e6) * prices.doRequestPerM,
    do_duration_usd: (gbs / 1e6) * prices.doGbSecondPerM,
    worker_requests_usd: (workerRequests / 1e6) * prices.workerRequestPerM,
    worker_cpu_usd: (workerCpuMs / 1e6) * prices.workerCpuMsPerM,
  };
  const total = lines.do_requests_usd + lines.do_duration_usd + lines.worker_requests_usd + lines.worker_cpu_usd;
  return { ...lines, total_usd: total, do_billable_requests: billable, do_gb_seconds: gbs, worker_requests: workerRequests, worker_cpu_ms: workerCpuMs };
}

/**
 * A transfer's cost scaled to its bytes: `$/GiB`, `$/100 GiB`, and `$/1,000 hubs/month` at `gibPerHubMonth` each,
 * with each line's share. `rawBytes`: the file's own size (what a person moved), not what crossed the wire.
 */
export function perGiB(cost, rawBytes, assumptions = DEFAULT_ASSUMPTIONS) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  if (!(rawBytes > 0)) throw new Error("rawBytes must be positive");
  const scale = GiB / rawBytes;
  const usdPerGiB = cost.total_usd * scale;
  const fleetGiB = a.gibPerHubMonth * a.hubs;
  return {
    usd_per_gib: usdPerGiB,
    usd_per_100_gib: usdPerGiB * 100,
    usd_per_1000_hubs_month: usdPerGiB * fleetGiB,
    fleet_gib_month: fleetGiB,
    lines_per_gib: {
      do_requests: cost.do_requests_usd * scale,
      do_duration: cost.do_duration_usd * scale,
      worker_requests: cost.worker_requests_usd * scale,
      worker_cpu: cost.worker_cpu_usd * scale,
    },
  };
}

/** Everything for one measured relay transfer: its line costs and its per-GiB and fleet figures. */
export function relayCostReport(metrics, rawBytes, prices = CF_PAID_2026, assumptions = DEFAULT_ASSUMPTIONS) {
  const cost = transferCost(metrics, prices, assumptions);
  return { ...cost, ...perGiB(cost, rawBytes, assumptions) };
}

/**
 * R2's cost of a store-and-forward transfer (Phase 1/2 Rung 4): `classA` writes (PUT, multipart parts, completes),
 * `classB` reads (GET, HEAD), `deletes` (free), `storedGbMonth` GB-months held, `egressGb` (free).
 */
export function r2Cost({ classA = 0, classB = 0, deletes = 0, storedGbMonth = 0, egressGb = 0 }, prices = CF_PAID_2026) {
  const r = prices.r2;
  const lines = {
    class_a_usd: (classA / 1e6) * r.classAPerM,
    class_b_usd: (classB / 1e6) * r.classBPerM,
    delete_usd: (deletes / 1e6) * r.deletePerM,
    storage_usd: storedGbMonth * r.storageGbMonth,
    egress_usd: egressGb * r.egressPerGb,
  };
  return { ...lines, total_usd: Object.values(lines).reduce((a, b) => a + b, 0) };
}

/**
 * The R2 operations of moving `bytes` once through a bucket with multipart parts of `partBytes`: create + parts +
 * complete (Class A), one GET per `readBytes` range (Class B), one DELETE; held `heldSeconds`.
 */
export function r2TransferOps(bytes, { partBytes = 8 * 1024 * 1024, readBytes = bytes, heldSeconds = 3600 } = {}) {
  const parts = Math.max(1, Math.ceil(bytes / partBytes));
  const classA = parts === 1 ? 1 : parts + 2;
  const classB = Math.max(1, Math.ceil(bytes / Math.max(1, readBytes)));
  const storedGbMonth = (bytes / 1e9) * (heldSeconds / (30 * 24 * 3600));
  return { classA, classB, deletes: 1, storedGbMonth, egressGb: bytes / 1e9 };
}

/**
 * Rung 4: the cost of one transfer by ephemeral R2 offload, from the overlay's Worker-side counts (`/__bench_blob_metrics`):
 * `{ worker_requests, r2_class_a, r2_class_b, r2_deletes, held_byte_ms }`, plus the end-to-end tunnel messages that
 * carried the key and each chunk's arrival (`signals`: one incoming WebSocket message each at the hub's Durable
 * Object, which wakes for each for about `doMsPerSignal`). Shaped as `relayCostReport`, so the tables read both.
 */
export function r2CostReport(blob, rawBytes, { signals = 0, doMsPerSignal = 10 } = {}, prices = CF_PAID_2026, assumptions = DEFAULT_ASSUMPTIONS) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const r2 = r2Cost(
    {
      classA: blob.r2_class_a ?? 0,
      classB: blob.r2_class_b ?? 0,
      deletes: blob.r2_deletes ?? 0,
      storedGbMonth: (blob.held_byte_ms ?? 0) / 1e9 / 1000 / (30 * 24 * 3600),
    },
    prices,
  );
  const tunnel = transferCost({ wsMessagesIn: signals, httpRequests: 0, workerRequests: 0, doActiveMs: signals * doMsPerSignal }, prices, a);
  const workerRequests = blob.worker_requests ?? 0;
  const workerCpuMs = workerRequests * a.workerCpuMsPerRequest;
  const lines = {
    r2_class_a_usd: r2.class_a_usd,
    r2_class_b_usd: r2.class_b_usd,
    r2_storage_usd: r2.storage_usd,
    worker_requests_usd: (workerRequests / 1e6) * prices.workerRequestPerM,
    worker_cpu_usd: (workerCpuMs / 1e6) * prices.workerCpuMsPerM,
    do_requests_usd: tunnel.do_requests_usd,
    do_duration_usd: tunnel.do_duration_usd,
  };
  const total = Object.values(lines).reduce((x, y) => x + y, 0);
  const cost = { ...lines, total_usd: total, worker_requests: workerRequests, worker_cpu_ms: workerCpuMs, signals };
  const per = perGiB(cost, rawBytes, a);
  const scale = GiB / rawBytes;
  per.lines_per_gib = {
    ...per.lines_per_gib,
    r2_class_a: lines.r2_class_a_usd * scale,
    r2_class_b: lines.r2_class_b_usd * scale,
    r2_storage: lines.r2_storage_usd * scale,
  };
  return { ...cost, ...per };
}
