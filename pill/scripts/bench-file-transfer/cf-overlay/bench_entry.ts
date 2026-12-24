// The benchmark's entry for pill-link/cf in `wrangler dev` (workerd): the real Worker and the real HubRelay Durable
// Object, unchanged, wrapped to count what a transfer costs the relay. Copied into a throwaway checkout of
// pill-tech/pill-link as `cf/bench/bench_entry.ts` (never into pill-link's own tree), run with
// `wrangler dev --config bench/wrangler.bench.toml`. Nothing here changes how the relay behaves: it only counts.
//
// GET /__bench_metrics?hub=<hub_id>   the object's counters since the last reset (JSON)
// GET /__bench_reset?hub=<hub_id>     zeroes them
//
// Counters (module-wide in the object's isolate, so across every socket of the one hub the bench runs):
//   ws_messages_in_hub / _device      webSocketMessage calls, by the socket's role (its attachment's `r`)
//   ws_bytes_in_hub / _device         their sizes
//   ws_messages_out_hub / _device     WebSocket.send calls the object made (prototype wrapped), by role
//   ws_bytes_out_hub / _device
//   serializeAttachment_calls         WebSocket.serializeAttachment calls (prototype wrapped)
//   window_grants_sent                Window frames sent to the hub (kind byte 4 on a hub socket): credit handed back
//   window_grants_received            Window frames from the hub (`grant` calls): credit for device → hub data
//   pump_ticks                        `pump` beats
//   flushes                           deferred attachment writes (`flush`: at once once idle, or its backstop timer);
//                                     each counts as an event, so a write after the last message (the object kept
//                                     awake by its timer) is inside do_active_wall_ms
//   http_requests / ws_upgrades       requests the object served (upgrades among them), the bench's own excluded
//   do_active_wall_ms                 wall time from the first to the last event (message, beat, request) since reset
//   do_billable_ms                    wall time the object could not hibernate, as Cloudflare bills it: while an event
//                                     ran or any timer was pending (setTimeout: the pump, the attachment flush), summed
//                                     over the busy spans since reset. Pauses with no timer (a far side's round trip)
//                                     are free; a timer left pending past the last event is not.
//   do_tail_ms                        of that, what ran past the last event: timers alone keeping it up
//   timers_pending                    timers pending now (0: hibernation-eligible); the bench reads metrics once it is 0
//   peak_do_held_bytes                the most `heldFromDevices + heldToDevices` (flow-control cost held in memory)
//   peak_held_from_devices / _to_devices

import worker, { HubRelay as RealHubRelay } from "../src/index.ts";
import type { Env } from "../src/hub_relay.ts";

type Counters = Record<string, number>;

const fresh = (): Counters => ({
  ws_messages_in_hub: 0,
  ws_messages_in_device: 0,
  ws_bytes_in_hub: 0,
  ws_bytes_in_device: 0,
  ws_messages_out_hub: 0,
  ws_messages_out_device: 0,
  ws_bytes_out_hub: 0,
  ws_bytes_out_device: 0,
  serializeAttachment_calls: 0,
  window_grants_sent: 0,
  window_grants_received: 0,
  pump_ticks: 0,
  flushes: 0,
  http_requests: 0,
  ws_upgrades: 0,
  first_event_at: 0,
  last_event_at: 0,
  peak_do_held_bytes: 0,
  peak_held_from_devices: 0,
  peak_held_to_devices: 0,
  busy_ms: 0,
  last_idle_at: 0,
});

let M: Counters = fresh();
let resetAt = Date.now();
const hubSockets = new WeakSet<object>();
const instrumented = { send: false, serializeAttachment: false, timers: false };
let instrumentedTimers = false;

function mark(): void {
  const now = Date.now();
  if (!M.first_event_at) M.first_event_at = now;
  M.last_event_at = now;
}

// Busy spans: an event running (`depth`) or a timer pending (`timers`). Hibernation needs neither (Durable Objects
// lifecycle); billing stops once both are gone, even before the runtime hibernates the object.
let depth = 0;
const timers = new Set<unknown>();
let busySince: number | null = null;
function busyCheck(): void {
  const busy = depth > 0 || timers.size > 0;
  const now = Date.now();
  if (busy && busySince === null) busySince = now;
  else if (!busy && busySince !== null) {
    M.busy_ms += now - busySince;
    M.last_idle_at = now;
    busySince = null;
  }
}
function enter(): void {
  depth++;
  busyCheck();
}
function leave(): void {
  depth--;
  busyCheck();
}
try {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  (globalThis as { setTimeout: unknown }).setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const id: unknown = realSet(
      (...a: unknown[]) => {
        timers.delete(id);
        depth++;
        try {
          fn(...a);
        } finally {
          depth--;
          busyCheck();
        }
      },
      ms,
      ...rest,
    );
    timers.add(id);
    busyCheck();
    return id;
  };
  (globalThis as { clearTimeout: unknown }).clearTimeout = (id: unknown) => {
    timers.delete(id);
    realClear(id as Parameters<typeof clearTimeout>[0]);
    busyCheck();
  };
  instrumentedTimers = true;
} catch {
  // Left unwrapped: `do_billable_ms` falls back to the active span.
}

function sizeOf(data: unknown): number {
  if (typeof data === "string") return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

// The socket's own methods, counted. Guarded: a runtime whose WebSocket prototype cannot be wrapped says so in the
// metrics (`instrumented`) rather than failing the relay.
try {
  const proto = (globalThis as unknown as { WebSocket: { prototype: Record<string, unknown> } }).WebSocket.prototype;
  const send = proto.send as (this: WebSocket, data: unknown) => void;
  proto.send = function (this: WebSocket, data: unknown) {
    const hub = hubSockets.has(this);
    const n = sizeOf(data);
    if (hub) {
      M.ws_messages_out_hub++;
      M.ws_bytes_out_hub += n;
      if (ArrayBuffer.isView(data) && (data as Uint8Array).byteLength > 0 && new Uint8Array((data as Uint8Array).buffer, (data as Uint8Array).byteOffset, 1)[0] === 4) M.window_grants_sent++;
    } else {
      M.ws_messages_out_device++;
      M.ws_bytes_out_device += n;
    }
    return send.call(this, data);
  };
  instrumented.send = true;
  const serialize = proto.serializeAttachment as (this: WebSocket, v: unknown) => void;
  proto.serializeAttachment = function (this: WebSocket, v: unknown) {
    M.serializeAttachment_calls++;
    return serialize.call(this, v);
  };
  instrumented.serializeAttachment = true;
} catch {
  // Left uncounted; `instrumented` says which.
}

type Internals = { heldFromDevices?: number; heldToDevices?: number; pump: () => void; grant: (s: number, c: number) => void; flush?: () => void };

function sampleHeld(self: Internals): void {
  const from = self.heldFromDevices ?? 0;
  const to = self.heldToDevices ?? 0;
  if (from > M.peak_held_from_devices) M.peak_held_from_devices = from;
  if (to > M.peak_held_to_devices) M.peak_held_to_devices = to;
  if (from + to > M.peak_do_held_bytes) M.peak_do_held_bytes = from + to;
}

export class HubRelay extends RealHubRelay {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const self = this as unknown as Internals;
    const pump = self.pump;
    self.pump = () => {
      M.pump_ticks++;
      mark();
      pump.call(self);
      sampleHeld(self);
    };
    const flush = self.flush;
    if (typeof flush === "function") {
      self.flush = () => {
        M.flushes++;
        mark();
        flush.call(self);
      };
    }
    const grant = self.grant;
    self.grant = (stream: number, credit: number) => {
      M.window_grants_received++;
      grant.call(self, stream, credit);
    };
  }

  override async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/__bench_metrics") {
      const span = M.first_event_at && M.last_event_at ? M.last_event_at - M.first_event_at : 0;
      const now = Date.now();
      // A span still open (a timer pending) counts up to now: the bench reads once `timers_pending` is 0.
      const billable = M.busy_ms + (busySince !== null ? now - busySince : 0);
      const end = busySince !== null ? now : M.last_idle_at;
      const tail = M.last_event_at && end > M.last_event_at ? end - M.last_event_at : 0;
      instrumented.timers = instrumentedTimers;
      return Response.json({
        ...M,
        do_active_wall_ms: span,
        do_billable_ms: instrumentedTimers ? billable : span,
        do_tail_ms: tail,
        timers_pending: timers.size,
        since_reset_ms: now - resetAt,
        instrumented,
      });
    }
    if (path === "/__bench_reset") {
      M = fresh();
      resetAt = Date.now();
      // A span open across the reset starts again now.
      if (busySince !== null) busySince = Date.now();
      return Response.json({ ok: true });
    }
    mark();
    M.http_requests++;
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") M.ws_upgrades++;
    enter();
    try {
      const answer = await super.fetch(request);
      sampleHeld(this as unknown as Internals);
      return answer;
    } finally {
      leave();
    }
  }

  override async alarm(): Promise<void> {
    mark();
    enter();
    try {
      await super.alarm();
    } finally {
      leave();
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    mark();
    enter();
    try {
      await this.onMessage(ws, message);
    } finally {
      leave();
    }
  }

  private async onMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as { r?: string } | null;
    const n = sizeOf(message);
    if (att?.r === "hub") {
      hubSockets.add(ws);
      M.ws_messages_in_hub++;
      M.ws_bytes_in_hub += n;
    } else {
      M.ws_messages_in_device++;
      M.ws_bytes_in_device += n;
    }
    await super.webSocketMessage(ws, message);
    sampleHeld(this as unknown as Internals);
  }
}

// ---------------------------------------------------------------- Rung 4: zero-knowledge ephemeral R2 offload
//
// A stateless pass-through the benchmark measures against the HubRelay tunnel: the sender seals a file in chunks
// under a fresh per-file AES-256-GCM key (never sent here: it goes to the receiver inside the end-to-end tunnel) and
// PUTs each chunk's ciphertext; the receiver GETs each chunk as it lands, and the object is deleted as its GET body
// ends (no extra request). Only ciphertext and an unguessable 128-bit blob id ever reach this Worker or R2.
//
//   PUT /v1/blob/<id>/<n>    body: chunk n's ciphertext (Content-Length known); 201
//   GET /v1/blob/<id>/<n>    chunk n's ciphertext, deleted once read; 404 if missing
//   GET /__bench_blob_metrics, /__bench_blob_reset    Worker-side counts (R2 Class A/B ops, deletes, requests, bytes)

type BlobEnv = Env & { BENCH_BLOBS?: R2Bucket };

const freshBlob = () => ({ worker_requests: 0, r2_class_a: 0, r2_class_b: 0, r2_deletes: 0, bytes_in: 0, bytes_out: 0, peak_stored_bytes: 0, stored_bytes: 0, held_byte_ms: 0 });
let B = freshBlob();
const putAt = new Map<string, { at: number; size: number }>();

const BLOB_PATH = /^\/v1\/blob\/([0-9a-f]{32})\/(\d{1,6})$/;

async function blob(request: Request, env: BlobEnv, ctx: ExecutionContext, id: string, n: string): Promise<Response> {
  const bucket = env.BENCH_BLOBS;
  if (!bucket) return new Response("no R2 binding\n", { status: 501 });
  B.worker_requests++;
  const key = `${id}/${n}`;
  if (request.method === "PUT") {
    const size = Number(request.headers.get("content-length") ?? NaN);
    if (!Number.isFinite(size) || size <= 0 || size > 100 * 1024 * 1024 || !request.body) return new Response("length\n", { status: 411 });
    await bucket.put(key, request.body);
    B.r2_class_a++;
    B.bytes_in += size;
    B.stored_bytes += size;
    if (B.stored_bytes > B.peak_stored_bytes) B.peak_stored_bytes = B.stored_bytes;
    putAt.set(key, { at: Date.now(), size });
    return new Response(null, { status: 201 });
  }
  if (request.method === "GET") {
    const object = await bucket.get(key);
    B.r2_class_b++;
    if (!object) return new Response("not found\n", { status: 404 });
    // Deleted as the body ends: the read is the only one.
    const done = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        B.bytes_out += chunk.byteLength;
        c.enqueue(chunk);
      },
      flush() {
        ctx.waitUntil(
          bucket.delete(key).then(() => {
            B.r2_deletes++;
            const held = putAt.get(key);
            if (held) {
              B.stored_bytes -= held.size;
              B.held_byte_ms += held.size * (Date.now() - held.at);
              putAt.delete(key);
            }
          }),
        );
      },
    });
    return new Response(object.body.pipeThrough(done), { headers: { "content-length": String(object.size), "cache-control": "no-store" } });
  }
  return new Response("method\n", { status: 405 });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const isBlob = BLOB_PATH.exec(url.pathname);
    if (isBlob) return blob(request, env as BlobEnv, ctx, isBlob[1]!, isBlob[2]!);
    if (url.pathname === "/__bench_blob_metrics") return Response.json(B);
    if (url.pathname === "/__bench_blob_reset") {
      B = freshBlob();
      return Response.json({ ok: true });
    }
    if (url.pathname === "/__bench_metrics" || url.pathname === "/__bench_reset") {
      const hub = url.searchParams.get("hub") ?? "";
      const stub = env.HUB_RELAY.get(env.HUB_RELAY.idFromName(hub));
      return stub.fetch(`https://do${url.pathname}`);
    }
    return (worker as ExportedHandler<Env>).fetch!(request as never, env, ctx);
  },
} satisfies ExportedHandler<Env>;
