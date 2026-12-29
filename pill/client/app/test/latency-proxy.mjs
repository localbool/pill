// A proxy of a test's own between the page and the demo's hub (UI Quality Gate L2b): it holds a command on its way to
// the hub for as long as a test says, or answers it itself with a refusal the hub never saw, and can hold the hub's
// `rows` frames back from the page (`holdRows`). Shared by the tests of writes under a slow line
// (optimistic-latency.test.mjs, hide-settled-prefs.test.mjs, new-project-sheet.test.mjs).
//
// It speaks the WebSocket protocol (RFC 6455) itself with Node's own modules: it serves the demo's HTTP as it is, and on
// `/feed` reads every frame both ways, so a held frame goes up whole and a frame of its own goes down between the hub's.
// It asks the hub for no compression (`Sec-WebSocket-Extensions` left out), so each frame is the line's own:
// `[1 (version), 0 (flags), ...JSON]`, but for the app's own raw DEFLATE on a larger frame (bit 0 of the flags), which
// the rows hold inflates to read. A held command is held alone: every frame after it (pings, reads, other commands)
// goes on at once, with no head-of-line wait behind it.

import { createHash } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { inflateRawSync } from "node:zlib";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A WebSocket frame as a server writes one: whole, binary, unmasked. */
function serverFrame(payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x82, n]) : n < 65536 ? Buffer.from([0x82, 126, n >> 8, n & 0xff]) : Buffer.concat([Buffer.from([0x82, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}
/** A hub's frame on the line: the frames' version (1), no flags, then the JSON. */
const pillFrame = (json) => serverFrame(Buffer.concat([Buffer.from([1, 0]), Buffer.from(J(json), "utf8")]));

/**
 * Reads WebSocket frames out of a byte stream, whole: each frame's own bytes as they came (`raw`, so a frame passed on
 * is the very one sent, its mask and all) and its payload unmasked.
 */
function frameReader(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      if (buf.length < 2) return;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        at = 10;
      }
      const maskAt = at;
      if (masked) at += 4;
      if (buf.length < at + len) return;
      const raw = Buffer.from(buf.subarray(0, at + len));
      const payload = Buffer.from(buf.subarray(at, at + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[maskAt + (i & 3)];
      buf = buf.subarray(at + len);
      onFrame({ fin: (raw[0] & 0x80) !== 0, op: raw[0] & 0x0f, payload, raw });
    }
  };
}
/** The line's frame a WebSocket message carries, or null: `[1, 0, ...JSON]`, or `[1, 1, ...JSON deflated]`, read. */
function pillMessage(f) {
  if (f.op !== 2 || !f.fin || f.payload.length < 3 || f.payload[0] !== 1 || f.payload[1] > 1) return null;
  try {
    const body = f.payload[1] & 1 ? inflateRawSync(f.payload.subarray(2)) : f.payload.subarray(2);
    return JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}

/** The frame's kind (`t`), deflated or not (bit 0 of the flags: raw DEFLATE, as the hub sends a larger frame). */
function frameKind(f) {
  if (f.op !== 2 || !f.fin || f.payload.length < 3 || f.payload[0] !== 1) return null;
  try {
    const body = f.payload[1] & 1 ? inflateRawSync(f.payload.subarray(2)) : f.payload.subarray(2);
    return JSON.parse(body.toString("utf8"))?.t ?? null;
  } catch {
    return null;
  }
}

/**
 * A proxy in front of the demo's server (`upstreamPort`): its HTTP passed through as it is, and its feed (`/feed`) read
 * frame by frame both ways. `hold(name, { delayMs, refuse })` takes the next command of that name off the line for
 * `delayMs`, or, with no `delayMs`, until `release(name)`: for a test that reads what is true while it is held, whose
 * reads take as long as the machine makes them. Then it goes up to the hub as it was sent, or, with
 * `refuse: { reason }`, never goes and the proxy answers it with `{ t: "refused", id, reason, rejected }`. `commands` is
 * every command it has seen, with when it was held, forwarded or refused (`Date.now()`, the clock the page's samples use
 * too). `holdRows()` keeps the hub's `rows` frames from the page, in their order, until `releaseRows()` (every other
 * frame, a command's answer included, goes on): what a command changed reaches the page well after its answer, as on a
 * slow line catching up. `cut()` takes the page offline: its feed is closed and every dial of it refused, until
 * `mend()`. The hub itself goes on.
 */
export async function createLatencyProxy(upstreamPort) {
  const holds = new Map();
  /** The commands held until `release`, by name: what sends each one on. */
  const waiting = new Map();
  /** While set, the hub's `rows` frames wait here, in order, with the line each is for. */
  let downHeld = false;
  const downQueue = [];
  const commands = [];
  /** Where `commands` stood when each name was last held: `seen` answers only with one sent after it. */
  const marks = new Map();
  const sockets = new Set();
  let lines = 0;
  /** Whether the page is cut off (`cut`), and the feeds it has open. */
  let off = false;
  const feeds = new Set();
  const server = createServer((req, res) => {
    const up = httpRequest({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(up);
  });
  server.on("connection", (s) => (sockets.add(s), s.on("close", () => sockets.delete(s))));
  server.on("upgrade", (req, client, head) => {
    if (off || !req.url?.startsWith("/feed")) return client.destroy();
    feeds.add(client);
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const up = connect(upstreamPort, "127.0.0.1");
    sockets.add(up);
    const end = () => (up.destroy(), client.destroy());
    up.on("error", end);
    client.on("error", end);
    up.on("close", () => (sockets.delete(up), client.destroy()));
    client.on("close", () => (feeds.delete(client), up.destroy()));
    // What the browser sends: every frame read; a command a test holds is kept back, the rest go up as they came.
    const fromClient = frameReader((f) => {
      const m = pillMessage(f);
      if (m?.t === "cmd") {
        const seen = { id: m.id, name: m.name, args: m.args, at: Date.now() };
        commands.push(seen);
        const h = holds.get(m.name);
        if (h) {
          holds.delete(m.name);
          seen.heldAt = Date.now();
          seen.delayMs = h.delayMs;
          const goOn = () => {
            if (client.destroyed || up.destroyed) return;
            if (h.refuse) {
              seen.refusedAt = Date.now();
              client.write(pillFrame({ t: "refused", id: m.id, reason: h.refuse.reason, rejected: { why: h.refuse.why ?? "refused_by_test" } }));
            } else {
              seen.forwardedAt = Date.now();
              up.write(f.raw);
            }
          };
          if (h.delayMs === undefined) waiting.set(m.name, [...(waiting.get(m.name) ?? []), goOn]);
          else setTimeout(goOn, h.delayMs);
          return;
        }
        seen.forwardedAt = Date.now();
      }
      up.write(f.raw);
    });
    // What the hub sends: passed down frame by frame, so a refusal of the proxy's own never lands inside one of its.
    const fromHub = frameReader((f) => {
      if (downHeld && frameKind(f) === "rows") return void downQueue.push([client, f.raw]);
      client.write(f.raw);
    });
    let shook = false;
    let pending = Buffer.alloc(0);
    up.on("data", (chunk) => {
      if (shook) return fromHub(chunk);
      pending = Buffer.concat([pending, chunk]);
      const at = pending.indexOf("\r\n\r\n");
      if (at < 0) return;
      const headText = pending.subarray(0, at).toString("latin1");
      const rest = pending.subarray(at + 4);
      pending = Buffer.alloc(0);
      shook = true;
      client.write(Buffer.from(headText + "\r\n\r\n", "latin1"));
      if (!/^HTTP\/1\.1 101/.test(headText)) {
        // Not a WebSocket after all: whatever else comes is passed on untouched.
        up.removeAllListeners("data");
        if (rest.length) client.write(rest);
        up.pipe(client);
        return;
      }
      const accept = headText.match(/sec-websocket-accept:\s*(\S+)/i)?.[1];
      if (accept !== createHash("sha1").update(key + WS_GUID).digest("base64")) return end();
      if (/sec-websocket-extensions/i.test(headText)) return end(); // never negotiated: asked for none
      lines++;
      client.on("data", fromClient);
      if (head?.length) fromClient(head);
      if (rest.length) fromHub(rest);
    });
    up.on("connect", () => {
      const out = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i].toLowerCase() === "sec-websocket-extensions") continue;
        out.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      up.write(out.join("\r\n") + "\r\n\r\n");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: server.address().port,
    commands,
    lines: () => lines,
    /** Takes the page offline until `mend`: its feed closed, and each new one refused. */
    cut() {
      off = true;
      for (const c of feeds) c.destroy();
    },
    /** Lets the page dial again. */
    mend() {
      off = false;
    },
    /** Keeps the hub's `rows` frames from the page until `releaseRows`. */
    holdRows() {
      downHeld = true;
    },
    /** Sends the held `rows` frames on, in their order; how many there were. */
    releaseRows() {
      downHeld = false;
      const n = downQueue.length;
      for (const [client, raw] of downQueue.splice(0)) if (!client.destroyed) client.write(raw);
      return n;
    },
    heldRows: () => downQueue.length,
    hold(name, h) {
      holds.set(name, h);
      marks.set(name, commands.length);
    },
    /** Sends on what `hold(name)` holds with no `delayMs`, and holds no later one; how many there were. */
    release(name) {
      holds.delete(name);
      const held = waiting.get(name) ?? [];
      waiting.delete(name);
      for (const goOn of held) goOn();
      return held.length;
    },
    /** The first command of that name sent since it was last held, once it is. */
    async seen(name, ms = 10_000) {
      const end = Date.now() + ms;
      const from = marks.get(name) ?? 0;
      for (;;) {
        const c = commands.slice(from).find((x) => x.name === name);
        if (c) return c;
        if (Date.now() > end) throw new Error(`no ${name} was sent: ${J(commands.map((x) => x.name))}`);
        await sleep(10);
      }
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}
