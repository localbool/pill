// Dialing a sandbox's endpoint as the hub does: HTTP GET /healthz and a
// WebSocket at /ws, the endpoint's query (its `?_token=` key) kept and its
// v1.2 `headers` attached on every request and on the upgrade. A raw
// WebSocket client (net / tls), so custom headers go on the upgrade and a
// test can cut the connection at will.
//
// Also: putting the probe server (mock/probe-server.py or .mjs) into a
// sandbox and starting it there on its own (setsid), listening on the
// sandbox's 127.0.0.1 only, or on 0.0.0.0 where the plugin says its edge
// reaches no loopback listener (v1.2 `capabilities.bind_all_interfaces`:
// Blaxel, Modal), as the hub starts `pill-node sandbox-server` there.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { PROBE_MJS, PROBE_PY } from "./runenv.mjs";
import { shExec, shQuote, startLine, STATE_DIR } from "./jobproto.mjs";
import { sleep } from "../../lib/proc.mjs";

/**
 * The probe's health path through an endpoint: `/_pill/healthz`, never
 * `/healthz`, which a provider's gateway may answer itself (Blaxel's does,
 * without its token), so a 200 there proves nothing of the sandbox.
 */
export const HEALTH_PATH = "/_pill/healthz";

/** Whether a plugin's sandboxes are reached only on a server bound to every interface. */
export function bindsAll(plugin) {
  const caps = typeof plugin?.capabilities === "function" ? plugin.capabilities() : plugin?.capabilities;
  return caps?.bind_all_interfaces === true;
}

/** Where the probe listens in the sandbox. */
export const listenHost = (bindAll) => (bindAll ? "0.0.0.0" : "127.0.0.1");

/** The URL for a path on an endpoint, its query kept (the hub's ws_url_of, for http too). */
export function urlAt(endpoint, path) {
  const u = new URL(endpoint);
  // As the hub's ws_url_of: an authority with a user name in it is no endpoint.
  if (u.username || u.password || /^[a-z]+:\/\/[^/?#]*@/i.test(endpoint)) throw new Error("the endpoint's URL names a user (user@host): the hub refuses it");
  const q = u.search;
  return `${u.protocol}//${u.host}${path}${q}`;
}

/** GET a URL with headers; `{ status, body }`, or `{ status: 0, error }` when it cannot connect. */
export async function httpGet(url, headers = {}, ms = 15_000) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(ms), redirect: "manual" });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    return { status: 0, error: String(e?.cause?.code ?? e?.message ?? e) };
  }
}

/**
 * Opens a WebSocket (ws:// or wss://, or an http(s) endpoint turned into its
 * /ws), the headers on the upgrade. Resolves to a small client, or rejects
 * with the HTTP status the upgrade got.
 */
export function openWs(endpoint, headers = {}, { ms = 15_000 } = {}) {
  const u = new URL(endpoint.replace(/^http/, "ws"));
  const secure = u.protocol === "wss:";
  const port = Number(u.port || (secure ? 443 : 80));
  const key = randomBytes(16).toString("base64");
  const path = `${u.pathname}${u.search}`;
  return new Promise((resolve, reject) => {
    const sock = secure ? tlsConnect({ host: u.hostname, port, servername: u.hostname }) : netConnect({ host: u.hostname, port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`websocket: no upgrade in ${ms} ms`));
    }, ms);
    sock.once("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`websocket: ${e.code ?? e.message}`));
    });
    sock.once(secure ? "secureConnect" : "connect", () => {
      const lines = [`GET ${path} HTTP/1.1`, `Host: ${u.host}`, "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Key: ${key}`, "Sec-WebSocket-Version: 13", ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
      sock.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    let buf = Buffer.alloc(0);
    let open = false;
    const waiting = [];
    const frames = [];
    let closed = false;
    const client = {
      send(text) {
        const data = Buffer.from(text);
        const mask = randomBytes(4);
        const len = data.length;
        const head = len < 126 ? Buffer.from([0x81, 0x80 | len]) : len < 65536 ? Buffer.from([0x81, 0x80 | 126, len >> 8, len & 255]) : (() => {
          const b = Buffer.alloc(10);
          b[0] = 0x81;
          b[1] = 0x80 | 127;
          b.writeBigUInt64BE(BigInt(len), 2);
          return b;
        })();
        const body = Buffer.from(data);
        for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
        sock.write(Buffer.concat([head, mask, body]));
      },
      /** The next text frame, or rejects when the connection ends first. */
      next(ms2 = 15_000) {
        if (frames.length) return Promise.resolve(frames.shift());
        if (closed) return Promise.reject(new Error("websocket closed"));
        return new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error(`websocket: no frame in ${ms2} ms`)), ms2);
          waiting.push({ res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) });
        });
      },
      get closed() {
        return closed;
      },
      /** Resolves once the connection is gone (a drop from the far side). */
      whenClosed(ms2 = 15_000) {
        if (closed) return Promise.resolve(true);
        return new Promise((res) => {
          const t = setTimeout(() => res(false), ms2);
          sock.once("close", () => (clearTimeout(t), res(true)));
        });
      },
      close() {
        try {
          sock.end(Buffer.from([0x88, 0x80, 0, 0, 0, 0]));
        } catch {}
        sock.destroy();
      },
      /** Cuts the TCP connection with no close frame (a network drop). */
      cut() {
        sock.destroy();
      },
    };
    const parse = () => {
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 0x0f;
        let n = buf[1] & 0x7f;
        let at = 2;
        if (n === 126) {
          if (buf.length < 4) return;
          n = buf.readUInt16BE(2);
          at = 4;
        } else if (n === 127) {
          if (buf.length < 10) return;
          n = Number(buf.readBigUInt64BE(2));
          at = 10;
        }
        if (buf.length < at + n) return;
        const data = buf.subarray(at, at + n).toString("utf8");
        buf = buf.subarray(at + n);
        if (op === 8) {
          sock.destroy();
          return;
        }
        if (op === 1 || op === 2) {
          const w = waiting.shift();
          if (w) w.res(data);
          else frames.push(data);
        }
      }
    };
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const at = buf.indexOf("\r\n\r\n");
        if (at < 0) return;
        const head = buf.subarray(0, at).toString("latin1");
        buf = buf.subarray(at + 4);
        const status = Number(head.split(" ")[1]);
        clearTimeout(timer);
        if (status !== 101) {
          sock.destroy();
          const e = new Error(`websocket upgrade refused: HTTP ${status}`);
          e.status = status;
          reject(e);
          return;
        }
        const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
        if (!head.toLowerCase().includes(`sec-websocket-accept: ${accept.toLowerCase()}`)) {
          sock.destroy();
          reject(new Error("websocket: a wrong Sec-WebSocket-Accept"));
          return;
        }
        open = true;
        resolve(client);
      }
      parse();
    });
    sock.on("close", () => {
      closed = true;
      for (const w of waiting.splice(0)) w.rej(new Error("websocket closed"));
    });
  });
}

/**
 * Puts the probe server in the sandbox and starts it on 127.0.0.1:<port>,
 * or 0.0.0.0:<port> with `bindAll` (left out: as the plugin says, `bindsAll`)
 * (python3 first, node second). Returns `{ runtime, marker, dir, host }`,
 * or throws with `noRuntime` when the sandbox has neither.
 */
export async function startProbe(plugin, id, port, { marker = `probe-${randomBytes(4).toString("hex")}`, stateDir = STATE_DIR, bindAll = bindsAll(plugin) } = {}) {
  const host = listenHost(bindAll);
  const has = await plugin.call(["exec", "--", id, "sh", "-c", "command -v python3 >/dev/null 2>&1 && echo python3; command -v node >/dev/null 2>&1 && echo node; true"]);
  const runtimes = has.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  const runtime = runtimes.includes("python3") ? "python3" : runtimes.includes("node") ? "node" : null;
  if (!runtime) {
    const e = new Error("the sandbox has neither python3 nor node for the probe server");
    e.noRuntime = true;
    throw e;
  }
  const src = readFileSync(runtime === "python3" ? PROBE_PY : PROBE_MJS);
  const file = runtime === "python3" ? ".pill-e2e-probe.py" : ".pill-e2e-probe.mjs";
  const put = await plugin.call(["exec", "--", id, "sh", "-c", `cat > ${shQuote(file)}`], { stdin: src });
  if (put.code !== 0) throw new Error(`probe upload: exit ${put.code}`);
  const dir = `${stateDir}/pill-e2e-probe-${port}-${marker}`;
  const started = await plugin.call(shExec(id, startLine(dir, `exec ${runtime} "$PWD/${file}" ${port} ${shQuote(marker)} ${host}`)), { timeoutMs: 60_000 });
  if (started.code !== 0) throw new Error(`probe start: exit ${started.code}: ${(started.stderr || started.stdout).slice(-300)}`);
  // Listening inside the sandbox.
  for (let i = 0; i < 50; i++) {
    const r = await plugin.call(["exec", "--", id, "sh", "-c", `grep -q listening ${shQuote(`${dir}/out`)} && echo up || true`]);
    if (r.stdout.includes("up")) return { runtime, marker, dir, host };
    await sleep(200);
  }
  throw new Error("the probe server did not start listening in the sandbox");
}
