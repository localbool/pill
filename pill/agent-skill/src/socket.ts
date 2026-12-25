// A WebSocket client (RFC 6455) on Node's own `http` and `https`, shaped like the browser's as far as
// `client/sync`'s tunnel and `line.ts` use one. Node 20 has no global WebSocket, and Node's later one cannot go
// through a proxy, which is the only way out of many agents' machines (`HTTPS_PROXY`).

import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

/** The largest message taken: what the feed itself takes over a socket (36 MiB), and its frame. */
const MOST = 37 * 1024 * 1024;
/** The most frames one message comes in: an empty one adds nothing to its size, but is still held. */
const PARTS_MOST = 65_536;
const DIAL_MOST = 20_000;
/** How long the other side has to answer a close before the connection is cut. */
const CLOSE_MOST = 2_000;
const ACCEPT = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const CONT = 0;
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

/** The proxy `url` is reached through, as `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` say; none for this machine itself. */
export function proxyFor(url: URL, env: NodeJS.ProcessEnv = process.env): URL | null {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host.startsWith("127.")) return null;
  const secure = url.protocol === "wss:";
  const port = url.port || (secure ? "443" : "80");
  for (const entry of (env.NO_PROXY ?? env.no_proxy ?? "").split(",")) {
    let rule = entry.trim().toLowerCase();
    if (!rule) continue;
    if (rule === "*") return null;
    const at = /^([^:]+):(\d+)$/.exec(rule);
    if (at) {
      if (at[2] !== port) continue;
      rule = at[1]!;
    }
    rule = rule.replace(/^\*?\./, "");
    if (host === rule || host.endsWith(`.${rule}`)) return null;
  }
  const said = (secure ? (env.HTTPS_PROXY ?? env.https_proxy) : (env.HTTP_PROXY ?? env.http_proxy)) || env.ALL_PROXY || env.all_proxy;
  if (!said) return null;
  try {
    const proxy = new URL(said.includes("://") ? said : `http://${said}`);
    return proxy.protocol === "http:" || proxy.protocol === "https:" ? proxy : null;
  } catch {
    return null;
  }
}

/**
 * A connection to `url`'s host through `proxy` (`CONNECT`), in TLS for `wss:`. `opened` is given each thing it opens as
 * it does, so whoever dials can let go of them all: a proxy may take the `CONNECT` and then say nothing more.
 */
function throughProxy(proxy: URL, url: URL, opened: (one: { destroy(): unknown }) => void): Promise<Duplex> {
  const secure = url.protocol === "wss:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const target = `${url.hostname}:${url.port || (secure ? 443 : 80)}`;
  return new Promise((resolve, reject) => {
    const auth = proxy.username ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}` : null;
    const asked = (proxy.protocol === "https:" ? https : http).request({
      host: proxy.hostname.replace(/^\[|\]$/g, ""),
      port: proxy.port || (proxy.protocol === "https:" ? 443 : 80),
      method: "CONNECT",
      path: target,
      headers: { host: target, ...(auth ? { "proxy-authorization": auth } : {}) },
    });
    opened(asked);
    asked.once("error", reject);
    asked.once("response", (res) => {
      res.resume();
      reject(new Error(`the proxy answered HTTP ${res.statusCode}`));
    });
    asked.once("connect", (res, socket) => {
      opened(socket);
      socket.on("error", () => {});
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`the proxy answered HTTP ${res.statusCode}`));
        return;
      }
      if (!secure) {
        resolve(socket);
        return;
      }
      const sealed = tls.connect({ socket, servername: /^[\d.]+$|:/.test(host) ? undefined : host, host, ALPNProtocols: ["http/1.1"] });
      opened(sealed);
      sealed.on("error", () => {});
      sealed.once("secureConnect", () => resolve(sealed));
      sealed.once("error", reject);
    });
    asked.end();
  });
}

export class NodeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  binaryType = "arraybuffer";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  /** Not a WebSocket's: called whenever bytes come in, so a long message on its way counts as the hub being there. */
  onactivity: (() => void) | null = null;

  private socket: Duplex | null = null;
  /** All this dial opened: destroyed with it, however it ends. */
  private readonly opened: { destroy(): unknown }[] = [];
  /** What came and is not read yet, joined only once there is a whole frame of it (`need`). */
  private chunks: Buffer[] = [];
  private held = 0;
  private need = 2;
  /** The pieces of a message sent in several frames. */
  private parts: Buffer[] = [];
  private partsSize = 0;
  private partsText = false;
  private said: { code: number; reason: string } | null = null;
  private readonly dialTimer: NodeJS.Timeout;

  constructor(readonly url: string) {
    this.dialTimer = setTimeout(() => this.failed("no answer in time"), DIAL_MOST);
    void this.dial(new URL(url)).catch((e: unknown) => this.failed(e instanceof Error ? e.message : String(e)));
  }

  get bufferedAmount(): number {
    return this.socket?.writableLength ?? 0;
  }

  private async dial(url: URL): Promise<void> {
    if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new Error("not a WebSocket address");
    const secure = url.protocol === "wss:";
    const proxy = proxyFor(url);
    const through = proxy ? await throughProxy(proxy, url, (one) => this.holds(one)) : null;
    if (this.readyState !== 0) {
      through?.destroy();
      return;
    }
    const key = randomBytes(16).toString("base64");
    const asked = (secure && !through ? https : http).request({
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: { host: url.host, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key, "user-agent": `pill-agent/${AGENT_VERSION}` },
      // Node takes `createConnection` only where no agent is named.
      ...(through ? { createConnection: () => through as Socket } : { agent: false }),
    });
    this.holds(asked);
    asked.once("error", (e) => this.failed(e.message));
    asked.once("response", (res) => {
      res.resume();
      this.failed(`HTTP ${res.statusCode}`);
    });
    asked.once("upgrade", (res, socket, head) => {
      if (this.readyState !== 0) {
        socket.destroy();
        return;
      }
      const accept = createHash("sha1").update(key + ACCEPT).digest("base64");
      if (res.headers["sec-websocket-accept"] !== accept) {
        socket.destroy();
        this.failed("not a WebSocket's answer");
        return;
      }
      clearTimeout(this.dialTimer);
      this.socket = socket;
      if ("setNoDelay" in socket) (socket as Socket).setNoDelay(true);
      socket.on("error", () => {});
      socket.on("close", () => this.ended(this.said?.code ?? 1006, this.said?.reason ?? ""));
      socket.on("data", (chunk: Buffer) => this.take(chunk));
      this.readyState = 1;
      this.onopen?.({ type: "open" });
      if (head.length) this.take(head);
    });
    asked.end();
  }

  /** Lets go of `one` with everything else this dial opened; at once when it has ended already. */
  private holds(one: { destroy(): unknown }): void {
    if (this.readyState === 3) one.destroy();
    else this.opened.push(one);
  }

  private failed(reason: string): void {
    if (this.readyState === 3) return;
    this.onerror?.({ type: "error" });
    this.ended(1006, reason);
  }

  private ended(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearTimeout(this.dialTimer);
    for (const one of this.opened) one.destroy();
    this.socket?.destroy();
    this.chunks = [];
    this.parts = [];
    this.onclose?.({ code, reason });
  }

  private take(chunk: Buffer): void {
    if (this.said) return;
    this.onactivity?.();
    this.chunks.push(chunk);
    this.held += chunk.length;
    while (this.held >= this.need && !this.said && this.readyState !== 3) {
      const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.held);
      const used = this.frame(all);
      this.chunks = used < all.length ? [all.subarray(used)] : [];
      this.held = all.length - used;
      if (used) this.need = 2;
    }
  }

  /** Reads one frame from the start of `buf`: how many bytes it took, or 0 with `need` set to how many it wants. */
  private frame(buf: Buffer): number {
    const op = buf[0]! & 0x0f;
    const fin = (buf[0]! & 0x80) !== 0;
    let size = buf[1]! & 0x7f;
    // No extension was asked for, and a server masks nothing.
    if (buf[0]! & 0x70 || buf[1]! & 0x80 || (op >= CLOSE && (!fin || size > 125))) return this.refuse(1002, "a frame this client does not read", buf);
    const head = size === 126 ? 4 : size === 127 ? 10 : 2;
    if (buf.length < head) {
      this.need = head;
      return 0;
    }
    if (size === 126) size = buf.readUInt16BE(2);
    else if (size === 127) size = Number(buf.readBigUInt64BE(2));
    if (size + this.partsSize > MOST) return this.refuse(1009, "a message too large", buf);
    if (buf.length < head + size) {
      this.need = head + size;
      return 0;
    }
    this.read(op, fin, buf.subarray(head, head + size));
    return head + size;
  }

  private refuse(code: number, reason: string, buf: Buffer): number {
    this.said = { code, reason };
    this.finish(code, reason);
    return buf.length;
  }

  private read(op: number, fin: boolean, data: Buffer): void {
    if (op === PING) {
      this.write(PONG, data);
    } else if (op === CLOSE) {
      this.said = data.length >= 2 ? { code: data.readUInt16BE(0), reason: data.subarray(2).toString("utf8") } : { code: 1005, reason: "" };
      this.finish(data.length >= 2 ? this.said.code : 1000, "");
    } else if (op === CONT || op === TEXT || op === BINARY) {
      if ((op === CONT) !== this.parts.length > 0) {
        this.refuse(1002, "a message out of order", data);
        return;
      }
      if (op !== CONT) this.partsText = op === TEXT;
      if (!fin) {
        if (this.parts.length >= PARTS_MOST) {
          this.refuse(1009, "a message in too many pieces", data);
          return;
        }
        // Copied: `data` is a view of what is held.
        this.parts.push(Buffer.from(data));
        this.partsSize += data.length;
        return;
      }
      const whole = this.parts.length ? Buffer.concat([...this.parts, data]) : data;
      this.parts = [];
      this.partsSize = 0;
      if (this.readyState !== 1) return;
      this.onmessage?.({ data: this.partsText ? whole.toString("utf8") : (whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.length) as ArrayBuffer) });
    } else if (op !== PONG) {
      this.refuse(1002, "a frame this client does not read", data);
    }
  }

  private write(op: number, data: Uint8Array): void {
    const socket = this.socket;
    if (!socket || socket.destroyed || !socket.writable) return;
    const mask = randomBytes(4);
    const head = data.length < 126 ? 2 : data.length < 65_536 ? 4 : 10;
    const out = Buffer.allocUnsafe(head + 4 + data.length);
    out[0] = 0x80 | op;
    if (head === 2) out[1] = 0x80 | data.length;
    else if (head === 4) {
      out[1] = 0x80 | 126;
      out.writeUInt16BE(data.length, 2);
    } else {
      out[1] = 0x80 | 127;
      out.writeBigUInt64BE(BigInt(data.length), 2);
    }
    mask.copy(out, head);
    for (let i = 0; i < data.length; i++) out[head + 4 + i] = data[i]! ^ mask[i & 3]!;
    socket.write(out);
  }

  /** As a browser's: refused only before it opens. Once closing, it is let go, and `onclose` says why. */
  send(data: ArrayBufferLike | ArrayBufferView | string): void {
    if (this.readyState === 0) throw new Error("the socket is not open");
    if (this.readyState !== 1) return;
    if (typeof data === "string") this.write(TEXT, Buffer.from(data, "utf8"));
    else this.write(BINARY, ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    if (this.readyState === 0) {
      this.failed("closed before it opened");
      return;
    }
    this.finish(code, reason);
  }

  /** Says goodbye, and cuts the connection once the other side has too, or soon. */
  private finish(code: number, reason: string): void {
    if (this.readyState !== 1) return;
    this.readyState = 2;
    const words = Buffer.from(reason, "utf8").subarray(0, 123);
    const data = Buffer.allocUnsafe(2 + words.length);
    data.writeUInt16BE(code, 0);
    words.copy(data, 2);
    this.write(CLOSE, data);
    this.socket?.end();
    setTimeout(() => this.ended(this.said?.code ?? code, this.said?.reason ?? reason), this.said ? 0 : CLOSE_MOST).unref();
  }
}
