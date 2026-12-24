// The client's side of a transfer, through the real code: @pill/sync's engine (its line, its pace.ts pacer, its
// pill.link tunnel and end-to-end socket, compiled from pill/client/sync) and the app's own transfer code
// (`uploadFile` and `readKeptPieces` of pill/client/app/src/attach/transfer.ts, compiled into .build/), as the app
// runs them. Download over a direct way also follows the app's `files/stream.ts`: a ticket from
// `files.stream_ticket`, then one plain HTTP GET of `/files/stream/<ticket>` at the engine's `directHttpOrigin()`.
//
// Every WebSocket the engine or the tunnel opens is counted here (messages and payload bytes each way) by a counting
// subclass put in place of the global WebSocket before anything is dialled.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Digest } from "./payload.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const BENCH = resolve(HERE, "..");
export const PILL = resolve(BENCH, "../..");
export const SYNC_DIST = resolve(PILL, "client/sync/dist/src");
export const TRANSFER_JS = resolve(BENCH, ".build/app/src/attach/transfer.js");

/** Client-side WebSocket counts since the last `resetWs()`. */
export const ws = { sent: 0, sentBytes: 0, received: 0, receivedBytes: 0, opened: 0 };

export function resetWs() {
  ws.sent = 0;
  ws.sentBytes = 0;
  ws.received = 0;
  ws.receivedBytes = 0;
  ws.opened = 0;
}

function byteLength(data) {
  if (typeof data === "string") return Buffer.byteLength(data);
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  if (data && typeof data.size === "number") return data.size;
  return 0;
}

/**
 * The browser's own base64, as the app finds it in a page: `FileReader.readAsDataURL` (how `transfer.ts` reads a file
 * up) and `Uint8Array.fromBase64` / `toBase64` (how it decodes a piece read back), each native in every browser the app
 * runs in. Node 24 has none of them, so without these the app falls back to its pure-JS loops and the benchmark would
 * time Node's fallback, not the product. Backed by Node's own (native) Buffer base64; installed only where missing.
 */
export function browserBase64() {
  if (typeof globalThis.FileReader !== "function") {
    globalThis.FileReader = class FileReader {
      constructor() {
        this.result = null;
        this.error = null;
        this.onload = null;
        this.onerror = null;
      }
      readAsDataURL(blob) {
        blob.arrayBuffer().then(
          (b) => {
            this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(b).toString("base64")}`;
            this.onload?.({ target: this });
          },
          (e) => {
            this.error = e;
            this.onerror?.({ target: this });
          },
        );
      }
    };
  }
  if (typeof Uint8Array.fromBase64 !== "function") {
    Uint8Array.fromBase64 = (s) => {
      const b = Buffer.from(s, "base64");
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    };
  }
  if (typeof Uint8Array.prototype.toBase64 !== "function") {
    Object.defineProperty(Uint8Array.prototype, "toBase64", {
      configurable: true,
      writable: true,
      value: function toBase64() {
        return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString("base64");
      },
    });
  }
}

let installed = false;
/** Puts the counting WebSocket in place of the global one (once). */
export function countWebSockets() {
  if (installed) return;
  installed = true;
  const Base = globalThis.WebSocket;
  class Counted extends Base {
    constructor(...args) {
      super(...args);
      ws.opened++;
      this.addEventListener("message", (e) => {
        ws.received++;
        ws.receivedBytes += byteLength(e.data);
      });
    }
    send(data) {
      ws.sent++;
      ws.sentBytes += byteLength(data);
      return super.send(data);
    }
  }
  globalThis.WebSocket = Counted;
}

/** The compiled modules, loaded once. Throws with what to build when they are missing. */
export async function loadClient() {
  for (const f of [resolve(SYNC_DIST, "local.js"), TRANSFER_JS]) {
    if (!existsSync(f)) throw new Error(`missing ${f}: build @pill/sync (npm ci && npx tsc -p . in pill/client/sync) and the transfer code (npx --prefix ../../client/sync tsc -p tsconfig.transfer.json here) first, or run boat.sh`);
  }
  countWebSockets();
  browserBase64();
  const at = (p) => import(pathToFileURL(resolve(SYNC_DIST, p)).href);
  const [local, relay, tunnel, transfer] = await Promise.all([at("local.js"), at("relay.js"), at("pill_link/tunnel.js"), import(pathToFileURL(TRANSFER_JS).href)]);
  return { startLocal: local.startLocal, relay, tunnel, transfer };
}

async function until(test, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * An engine on one way to the hub:
 *   `{ kind: "direct", url }`             plain `ws://` (the Tailscale way: no seal, the tailnet's own WireGuard)
 *   `{ kind: "e2e", url, e2eKey }`        the hub's `/e2e`, sealed end to end (the local network)
 *   `{ kind: "relay", relayUrl, hubKey }` through a pill.link relay, sealed end to end, paced (`pace.ts`)
 */
export async function connect(client, way, token) {
  const base = { token, waitFirst: 20, waitMost: 1000, dialMost: 30_000, healthz: null, locks: null };
  let opts;
  if (way.kind === "direct") opts = { ...base, url: way.url };
  else if (way.kind === "e2e") opts = { ...base, url: way.url, socket: client.relay.e2eSocket(way.e2eKey), e2eKey: way.e2eKey };
  else if (way.kind === "relay") {
    const target = { relayUrl: way.relayUrl, hubKey: way.hubKey };
    opts = { ...base, url: client.relay.relayLineUrl(target), relay: target };
  } else throw new Error(`unknown way ${way.kind}`);
  const local = await client.startLocal(opts);
  await until(() => local.pill.status.caughtUp && local.pill.status.line === "open", 90_000, `the engine open and caught up (${way.kind})`);
  return local;
}

/**
 * Whether the engine's line carries a file's bytes as they are (its welcome said `binary_bytes`), as the app asks it
 * (`sync.ts` `lineTakesBytes`) before each piece. False on code from before it.
 */
function takesBytes(local) {
  return () => (local.pill.status?.features ?? []).includes("binary_bytes");
}

/** A Send for `uploadFile`: the engine's command, its answer awaited. `onAnswer` is told of each answer. */
function sender(local, onAnswer) {
  return async (name, args) => {
    const a = await local.pill.send(name, args).answer;
    onAnswer?.(a);
    return a;
  };
}

/**
 * Uploads `bytes` through the app's `uploadFile`: whole up to its piece size, else in pieces (`CHUNK_BYTES` direct,
 * `RELAY_CHUNK_BYTES` through a relay). `capMs`: past it, stopped between pieces (`UploadStopped`), and the bytes
 * acknowledged so far are what counts. TTFB here is the first answer from the hub.
 */
export async function upload(client, local, bytes, name, { relay = false, capMs = 0, direct = false } = {}) {
  const blob = new Blob([bytes]);
  const t0 = performance.now();
  let firstAnswer = null;
  let acked = 0;
  let capped = false;
  const send = sender(local, () => {
    if (firstAnswer === null) firstAnswer = performance.now();
  });
  let kept = null;
  try {
    // Straight to the hub (Tailscale, this machine): the app's own direct way, as `files/stream.ts` `directUpload` gives
    // it (an upload ticket, then `PUT /files/upload/<ticket>`); a hub that makes none falls back to the line.
    const directWay = direct
      ? {
          origin: () => local.engine.directHttpOrigin(),
          ticket: async (upload_id) => {
            const t = await local.pill.read("files.upload_ticket", { upload_id });
            if (firstAnswer === null) firstAnswer = performance.now();
            return t;
          },
        }
      : undefined;
    kept = await client.transfer.uploadFile(send, blob, name, "application/octet-stream", {
      relay,
      binary: takesBytes(local),
      direct: directWay,
      // As the app: pieces pipelined only where the hub says it takes them (its welcome's `pipelined_upload`).
      pipelined: () => local.pill.hasFeature("pipelined_upload"),
      // As the app (`files/stream.ts` `relayFragment`): the fragment the relay agreed, so a 512 KiB line keeps more on its way.
      fragment: () => local.pill.status?.relayFragment ?? 0,
      onProgress: (n) => (acked = n),
      stopped: () => {
        if (capMs > 0 && performance.now() - t0 > capMs) capped = true;
        return capped;
      },
    });
    acked = bytes.length;
  } catch (e) {
    if (!(capped && e?.name === "UploadStopped")) throw e;
  }
  const t1 = performance.now();
  return { wallMs: t1 - t0, ttfbMs: firstAnswer === null ? null : firstAnswer - t0, bytes: acked, capped, kept };
}

/**
 * Reads a kept file through the app's `readKeptPieces` (`attachment.file` reads: `CHUNK_BYTES` pieces direct,
 * `RELAY_READ_BYTES` through a relay), hashing what came. `capMs`: past it, stopped between pieces.
 */
export async function downloadPieces(client, local, id, { relay = false, capMs = 0 } = {}) {
  const t0 = performance.now();
  let firstPiece = null;
  let got = 0;
  let capped = false;
  const read = async (args) => {
    const piece = await local.pill.read("attachment.file", args);
    if (firstPiece === null) firstPiece = performance.now();
    if (piece?.bytes instanceof Uint8Array) got += piece.bytes.length;
    else if (typeof piece?.bytes_b64 === "string") {
      const b = piece.bytes_b64;
      got += (b.length / 4) * 3 - (b.endsWith("==") ? 2 : b.endsWith("=") ? 1 : 0);
    }
    return piece;
  };
  let res = null;
  try {
    res = await client.transfer.readKeptPieces(read, { attachment: id }, {
      relay,
      // As the app (`files/threadFile.ts`): many reads ahead only through a relay that holds 4 MiB a stream.
      wide: () => !!local.pill.status.relayWide,
      binary: takesBytes(local),
      fragment: () => local.pill.status?.relayFragment ?? 0,
      stopped: () => {
        if (capMs > 0 && performance.now() - t0 > capMs) capped = true;
        return capped;
      },
    });
  } catch (e) {
    if (!(capped && e?.name === "ReadStopped")) throw e;
  }
  const t1 = performance.now();
  let sha256 = null;
  let size = got;
  if (res) {
    const buf = new Uint8Array(await res.blob.arrayBuffer());
    sha256 = new Digest().update(buf).hex();
    size = buf.length;
  }
  return { wallMs: t1 - t0, ttfbMs: firstPiece === null ? null : firstPiece - t0, bytes: size, capped, sha256, size };
}

/**
 * Reads a kept file as the app's `files/stream.ts` does over a direct way: a ticket (`files.stream_ticket`), then one
 * HTTP GET of `/files/stream/<ticket>` at the engine's `directHttpOrigin()`, streamed and hashed as it comes. TTFB is
 * the first body byte.
 */
export async function downloadStream(local, id, { capMs = 0 } = {}) {
  const origin = local.engine.directHttpOrigin();
  if (!origin) throw new Error("no direct HTTP origin on this way (relay or /e2e): the app would read over the line");
  const t0 = performance.now();
  const ticket = await local.pill.read("files.stream_ticket", { target: { kind: "attachment", attachment: id }, disposition: "attachment" });
  const path = ticket?.url_path;
  if (typeof path !== "string" || !path.startsWith("/files/stream/")) throw new Error(`no ticket: ${JSON.stringify(ticket)}`);
  const stop = new AbortController();
  const res = await fetch(origin + path, { cache: "no-store", signal: stop.signal });
  if (!res.ok || !res.headers.get("content-disposition")) throw new Error(`/files/stream answered ${res.status}`);
  const digest = new Digest();
  let firstByte = null;
  let capped = false;
  const reader = res.body.getReader();
  for (;;) {
    let r;
    try {
      r = await reader.read();
    } catch (e) {
      if (capped) break;
      throw e;
    }
    if (r.done) break;
    if (firstByte === null) firstByte = performance.now();
    digest.update(r.value);
    if (capMs > 0 && performance.now() - t0 > capMs) {
      capped = true;
      stop.abort();
      break;
    }
  }
  const t1 = performance.now();
  return { wallMs: t1 - t0, ttfbMs: firstByte === null ? null : firstByte - t0, bytes: digest.size, capped, sha256: capped ? null : digest.hex(), size: digest.size, origin };
}
