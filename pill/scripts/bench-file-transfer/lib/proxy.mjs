// An inline TCP proxy that adds round-trip time and jitter, and counts the bytes that cross it each way.
//
// It runs as a child process of its own (`node lib/proxy.mjs`), never inside the benchmark's own process: the client's
// JavaScript (ChaCha20, base64, framing) blocks its event loop for tens of milliseconds at a time, and a proxy sharing
// that loop would add that time to the network's. It is driven by JSON lines on stdin and answers on stdout:
//
//   {"id":1,"op":"listen","name":"lan","target":"127.0.0.1:4100"}   -> {"id":1,"ok":true,"port":40123}
//   {"id":2,"op":"profile","name":"lan","rttMs":1,"jitterMs":0.2}   -> {"id":2,"ok":true}
//   {"id":3,"op":"stats","name":"lan","reset":true}                 -> {"id":3,"ok":true,"up":…,"down":…,"conns":…}
//   {"id":4,"op":"close"}                                           -> exits
//
// Delay model (per direction, per chunk read from the socket): one-way delay = rttMs / 2 + U(-jitterMs/2, +jitterMs/2),
// never below 0. Delivery keeps TCP's order: a chunk is never written before one read earlier on the same direction
// (`due = max(previous due, now + delay)`). `rateMbps` (optional) adds a serialisation delay per chunk, a bottleneck
// link of that rate. Backpressure: past `highWaterBytes` held in one direction the source socket is paused (as a
// kernel's TCP buffers would stop taking bytes), and resumed once below half of it.
//
// Pure helpers (`oneWayMs`, `Scheduler`) are exported for the unit tests.

import net from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** One direction's delay for one chunk, in ms. `rand` in [0, 1). */
export function oneWayMs(profile, rand = Math.random()) {
  const base = Math.max(0, Number(profile?.rttMs) || 0) / 2;
  const jitter = Math.max(0, Number(profile?.jitterMs) || 0);
  return Math.max(0, base + (rand - 0.5) * jitter);
}

/**
 * The order-keeping delivery clock of one direction: `next(now, delayMs, bytes, rateMbps)` is when a chunk read at
 * `now` is written. Never earlier than the chunk before it, and never earlier than its own serialisation at `rateMbps`.
 */
export class Scheduler {
  lastDue = 0;
  lastSerialized = 0;
  next(now, delayMs, bytes = 0, rateMbps = 0) {
    let sent = now;
    if (rateMbps > 0) {
      const ser = (bytes * 8) / (rateMbps * 1000); // ms
      sent = Math.max(now, this.lastSerialized) + ser;
      this.lastSerialized = sent;
    }
    const due = Math.max(this.lastDue, sent + delayMs);
    this.lastDue = due;
    return due;
  }
}

const HIGH_WATER = 8 * 1024 * 1024;

/** One listener: a name, where it forwards, its profile now, and what crossed it. */
class Listener {
  constructor(name, target) {
    this.name = name;
    const [host, port] = splitHostPort(target);
    this.host = host;
    this.port = port;
    this.profile = { rttMs: 0, jitterMs: 0, rateMbps: 0 };
    this.highWater = HIGH_WATER;
    this.up = 0;
    this.down = 0;
    this.upChunks = 0;
    this.downChunks = 0;
    this.conns = 0;
    this.open = new Set();
    this.server = net.createServer((client) => this.accept(client));
  }

  listen(port = 0) {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => resolve(this.server.address().port));
    });
  }

  accept(client) {
    this.conns++;
    client.setNoDelay(true);
    const upstream = net.connect(this.port, this.host);
    upstream.setNoDelay(true);
    this.open.add(client);
    const end = () => {
      this.open.delete(client);
      client.destroy();
      upstream.destroy();
    };
    client.on("error", end);
    upstream.on("error", end);
    this.pipe(client, upstream, "up");
    this.pipe(upstream, client, "down");
  }

  /** `from` → `to`, each chunk delivered after its delay, in order; `from`'s end closes `to` once all is delivered. */
  pipe(from, to, dir) {
    const clock = new Scheduler();
    const queue = [];
    let held = 0;
    let timer = null;
    let ended = false;
    let paused = false;
    const flush = () => {
      timer = null;
      const now = performance.now();
      while (queue.length && queue[0].due <= now + 0.25) {
        const item = queue.shift();
        held -= item.buf.length;
        if (!to.destroyed) to.write(item.buf);
      }
      if (paused && held < this.highWater / 2) {
        paused = false;
        from.resume();
      }
      if (queue.length) arm();
      else if (ended && !to.destroyed) to.end();
    };
    const arm = () => {
      if (timer || !queue.length) return;
      timer = setTimeout(flush, Math.max(0, queue[0].due - performance.now()));
    };
    from.on("data", (buf) => {
      if (dir === "up") {
        this.up += buf.length;
        this.upChunks++;
      } else {
        this.down += buf.length;
        this.downChunks++;
      }
      const now = performance.now();
      const due = clock.next(now, oneWayMs(this.profile), buf.length, this.profile.rateMbps || 0);
      queue.push({ due, buf });
      held += buf.length;
      if (held > this.highWater && !paused) {
        paused = true;
        from.pause();
      }
      arm();
    });
    from.on("end", () => {
      ended = true;
      if (!queue.length && !to.destroyed) to.end();
    });
    from.on("close", () => {
      ended = true;
      if (!queue.length) to.destroy();
    });
  }

  stats(reset) {
    const out = { up: this.up, down: this.down, upChunks: this.upChunks, downChunks: this.downChunks, conns: this.conns, open: this.open.size, profile: this.profile };
    if (reset) {
      this.up = 0;
      this.down = 0;
      this.upChunks = 0;
      this.downChunks = 0;
      this.conns = 0;
    }
    return out;
  }

  close() {
    for (const c of this.open) c.destroy();
    this.server.close();
  }
}

export function splitHostPort(target) {
  const at = String(target).lastIndexOf(":");
  if (at < 0) throw new Error(`target needs host:port: ${target}`);
  return [String(target).slice(0, at).replace(/^\[|\]$/g, ""), Number(String(target).slice(at + 1))];
}

async function main() {
  const listeners = new Map();
  const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, op, name } = msg;
    try {
      if (op === "listen") {
        const l = new Listener(name, msg.target);
        if (msg.highWaterBytes) l.highWater = msg.highWaterBytes;
        const port = await l.listen(msg.port ?? 0);
        listeners.set(name, l);
        say({ id, ok: true, port });
      } else if (op === "profile") {
        const l = listeners.get(name);
        if (!l) throw new Error(`no listener ${name}`);
        l.profile = { rttMs: Number(msg.rttMs) || 0, jitterMs: Number(msg.jitterMs) || 0, rateMbps: Number(msg.rateMbps) || 0 };
        say({ id, ok: true });
      } else if (op === "stats") {
        const l = listeners.get(name);
        if (!l) throw new Error(`no listener ${name}`);
        say({ id, ok: true, ...l.stats(!!msg.reset) });
      } else if (op === "close") {
        for (const l of listeners.values()) l.close();
        say({ id, ok: true });
        process.exit(0);
      } else {
        throw new Error(`unknown op ${op}`);
      }
    } catch (e) {
      say({ id, ok: false, error: String(e?.message ?? e) });
    }
  }
  for (const l of listeners.values()) l.close();
  process.exit(0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
