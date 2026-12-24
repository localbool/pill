// A video or a recording read over pill.link, played by the browser's own player a part at a time (HTTP Range), never
// read whole into the page first: the player asks an address on this device, and the page answers each range from a
// `RelayRangeSource` (`relayRange.ts`), the file read over the line in 510 KiB blocks.
//
// Two such addresses, the first there is:
//   - This machine's media proxy (the iOS and Android apps' `PillNative.mediaProxyInfo()`, the desktop app's
//     `media_proxy_info`): `http://127.0.0.1:<port>/m/<streamId>?t=<token>`, served by the native shell (`206` by
//     Range), the bytes handed to it over one loopback WebSocket (`ws://127.0.0.1:<port>/bridge?t=<token>`):
//       page → native, text: {"op":"register","streamId","size","mime"} {"op":"unregister","streamId"}
//                             {"op":"end","reqId"} {"op":"error","reqId","status","message"}
//       native → page, text: {"op":"range","reqId","streamId","start","end"} (end inclusive) {"op":"cancel","reqId"}
//       page → native, binary: [reqId: u32 big-endian][the bytes], in order, never base64.
//     (Shared media-proxy contract, locked with the native shells.)
//   - The page's own service worker (`/pill-stream-sw.js`, web and PWA): `/__pill_stream/<streamId>` on the app's own
//     origin, which the worker answers by Range (`206`, `416`), asking the page for each range's bytes over a
//     `MessageChannel`, one block's part per pull, and letting go at once when the player does.
// Neither (an older app shell, a browser with no service worker): null, and the caller reads the file whole as before.

import type { RelayRangeSource } from "./relayRange";

/** The loopback proxy's address and token, as the shell gives them. */
export interface ProxyInfo {
  port: number;
  token: string;
}

/** A stream a player reads, and how to let it go. */
export interface RelayStream {
  url: string;
  kind: "loopback" | "sw";
  close(): void;
}

/** Where the service worker is, and the path it answers (`public/pill-stream-sw.js`). */
export const STREAM_WORKER = "/pill-stream-sw.js";
export const STREAM_PATH = "/__pill_stream/";
/** How long a shell's `mediaProxyInfo` may take before it is taken for none (an older shell may never answer). */
export const PROXY_INFO_MOST = 1_500;
/** How long the bridge's socket may take to open (a stale port that takes the connection but never upgrades it). */
export const BRIDGE_OPEN_MOST = 2_000;
/** How long the service worker may take to start and take this page. */
export const WORKER_READY_MOST = 4_000;
/** Bytes a binary frame to the proxy holds at most (four of them make a block). */
export const FRAME_BYTES = 128 * 1024;
/** Bytes queued on the bridge before sending waits: under the 4 MiB the native side holds a request to. */
export const BRIDGE_HIGH_WATER = 2 * 1024 * 1024;
/** How often a send waiting on a full socket looks again (no event says it drained). */
export const DRAIN_POLL_MS = 25;
/** How long after a proxy that did not answer the shell is asked again where it is (it may have moved). */
export const PROXY_RETRY_MS = 250;

const TOKEN = /^[0-9a-f]{32,128}$/i;

/** A stream registered: what the proxy and the worker answer it from. */
export interface Registered {
  source: RelayRangeSource;
  size: number;
  mime: string;
}

const streams = new Map<string, Registered>();

/** A fresh stream id: 128 random bits, in hex. */
export function newStreamId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** `p`, or null once `ms` passes (what an older shell's never-answered call comes to). */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      () => (clearTimeout(timer), resolve(null)),
    );
  });
}

/** A shell's answer as `ProxyInfo`, or null: a port on this machine and a token of hex. */
export function proxyInfoOf(v: unknown): ProxyInfo | null {
  if (!v || typeof v !== "object") return null;
  const { port, token } = v as { port?: unknown; token?: unknown };
  const p = typeof port === "string" ? Number(port) : port;
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 65_535) return null;
  if (typeof token !== "string" || !TOKEN.test(token)) return null;
  return { port: p, token };
}

type Globals = {
  Capacitor?: { registerPlugin?(name: string): unknown; Plugins?: Record<string, unknown>; isNativePlatform?(): boolean };
  __TAURI_INTERNALS__?: { invoke?(cmd: string, args?: unknown): Promise<unknown> };
};

/**
 * This machine's media proxy, where the shell has one: the iOS or Android app's `PillNative.mediaProxyInfo()`, the
 * desktop app's `media_proxy_info`. Null in a browser, or in an older shell (which refuses the call, or never answers).
 */
export async function mediaProxyInfo(g: Globals = globalThis as Globals): Promise<ProxyInfo | null> {
  try {
    const cap = g.Capacitor;
    if (cap && cap.isNativePlatform?.() !== false) {
      const plugin = (cap.registerPlugin?.("PillNative") ?? cap.Plugins?.PillNative) as { mediaProxyInfo?: (o?: unknown) => Promise<unknown> } | undefined;
      if (plugin && typeof plugin.mediaProxyInfo === "function") {
        const got = proxyInfoOf(await within(plugin.mediaProxyInfo({}), PROXY_INFO_MOST));
        if (got) return got;
      }
    }
    const invoke = g.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === "function") return proxyInfoOf(await within(invoke("media_proxy_info"), PROXY_INFO_MOST));
  } catch {
    // No proxy here.
  }
  return null;
}

// ------------------------------------------------------------------------------------------ the loopback bridge

/** The WebSocket the bridge uses (tests hand their own). */
export type SocketLike = {
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: string;
  send(data: string | ArrayBufferView | ArrayBuffer): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
};

const OPEN = 1;

/**
 * One loopback WebSocket to this machine's media proxy, every stream on it. A range the proxy asks for is answered
 * from its stream's source a block's part at a time, `FRAME_BYTES` a frame, each after the last is sent on its way
 * (`bufferedAmount` under `BRIDGE_HIGH_WATER`, as the proxy holds a request to 4 MiB); `end` once all of it is sent,
 * `error` (with its status) when it could not be read. A `cancel` lets the read go at once. A socket that closes with
 * streams still open is opened again, and every stream registered again (the proxy fails what was on the old one).
 */
export class LoopbackBridge {
  readonly info: ProxyInfo;
  private socket: SocketLike | null = null;
  private opening: Promise<void> | null = null;
  private readonly mine = new Set<string>();
  private readonly serving = new Map<number, AbortController>();
  private closed = false;
  private reopenTries = 0;
  /** Streams on their way to being registered (`reserve`). */
  private pending = 0;

  constructor(
    info: ProxyInfo,
    private readonly make: (url: string) => SocketLike = (url) => new WebSocket(url) as unknown as SocketLike,
    private readonly lookup: (streamId: string) => Registered | undefined = (id) => streams.get(id),
    private readonly rediscover: () => Promise<ProxyInfo | null> = () => mediaProxyInfo(),
  ) {
    this.info = info;
  }

  /** The bridge's own address. */
  get bridgeUrl(): string {
    return `ws://127.0.0.1:${this.info.port}/bridge?t=${encodeURIComponent(this.info.token)}`;
  }

  /** A stream's address for the player. */
  streamUrl(streamId: string): string {
    return `http://127.0.0.1:${this.info.port}/m/${streamId}?t=${encodeURIComponent(this.info.token)}`;
  }

  /** How many streams are on it. */
  get size(): number {
    return this.mine.size;
  }

  /**
   * Opens the socket, once: resolves when it is open, fails when it could not be, or did not within
   * `BRIDGE_OPEN_MOST` (that socket is let go as one that closed: a stream on its way still gets the reopen tries).
   */
  open(): Promise<void> {
    if (this.socket && this.socket.readyState === OPEN) return Promise.resolve();
    if (this.opening) return this.opening;
    const p = new Promise<void>((resolve, reject) => {
      let ws: SocketLike;
      try {
        ws = this.make(this.bridgeUrl);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      ws.binaryType = "arraybuffer";
      let opened = false;
      const timer = setTimeout(() => {
        ws.onopen = ws.onerror = ws.onclose = ws.onmessage = null;
        try {
          ws.close();
        } catch {
          // Gone already.
        }
        reject(new Error("The media proxy did not answer"));
        this.lost(ws);
      }, BRIDGE_OPEN_MOST);
      ws.onopen = () => {
        clearTimeout(timer);
        opened = true;
        this.socket = ws;
        this.reopenTries = 0;
        // Every stream again: the proxy keeps registrations, but a new shell may not.
        for (const id of this.mine) this.sendRegister(id);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        if (!opened) reject(new Error("The media proxy did not answer"));
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (!opened) reject(new Error("The media proxy did not answer"));
        this.lost(ws);
      };
      ws.onmessage = (ev) => this.heard(ev.data);
    });
    this.opening = p;
    p.then(
      () => (this.opening = null),
      () => (this.opening = null),
    );
    return p;
  }

  /** Puts a stream on the bridge. */
  register(streamId: string): void {
    this.mine.add(streamId);
    this.sendRegister(streamId);
  }

  /** Takes a stream off; the bridge closes once none is left. */
  unregister(streamId: string): void {
    if (!this.mine.delete(streamId)) return;
    this.sendText({ op: "unregister", streamId });
    if (!this.wanted) this.close();
  }

  /**
   * Keeps the bridge open for a stream not yet registered (its first block still being read, `openRelayStream`): the
   * last stream let go meanwhile never closes it under the new one. The release given back lets it go (once).
   */
  reserve(): () => void {
    this.pending++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.pending--;
      if (!this.wanted) this.close();
    };
  }

  close(): void {
    this.closed = true;
    for (const ctl of this.serving.values()) ctl.abort();
    this.serving.clear();
    const ws = this.socket;
    this.socket = null;
    try {
      ws?.close();
    } catch {
      // Gone already.
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private sendRegister(streamId: string): void {
    const s = this.lookup(streamId);
    if (s) this.sendText({ op: "register", streamId, size: s.size, mime: s.mime });
  }

  private sendText(msg: Record<string, unknown>): boolean {
    const ws = this.socket;
    if (!ws || ws.readyState !== OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Streams on it, or on their way to it (`reserve`): what keeps it open, and opens it again when its socket goes. */
  private get wanted(): boolean {
    return this.mine.size > 0 || this.pending > 0;
  }

  /**
   * The socket went: what it was serving stops. With streams still open, or one on its way (a drop while its first
   * block is read: else it would register into no socket), the shell is asked again where its proxy is
   * (`mediaProxyInfo`: iOS may tear the listener down on suspend and start it again on a new port, the same token):
   * on the same port and token the socket is opened again (a few tries) and every stream registered again; anywhere
   * else, or none, this bridge is done. Its streams' addresses named the old port: their players fail and re-mint
   * (`MediaAdapter`'s silent re-mint), and the new mint opens a bridge to wherever the proxy is now.
   */
  private lost(ws: SocketLike): void {
    if (this.socket !== ws && this.socket !== null) return;
    this.socket = null;
    for (const ctl of this.serving.values()) ctl.abort();
    this.serving.clear();
    if (this.closed || !this.wanted) return;
    if (this.reopenTries >= 3) return this.close();
    const wait = 250 * 2 ** this.reopenTries++;
    setTimeout(() => {
      if (this.closed || !this.wanted) return;
      void this.rediscover()
        .catch(() => null)
        .then((now) => {
          if (this.closed) return;
          if (!now || now.port !== this.info.port || now.token !== this.info.token) return this.close();
          return this.open().catch(() => undefined);
        });
    }, wait);
  }

  private heard(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const reqId = msg.reqId;
    if (typeof reqId !== "number" || !Number.isInteger(reqId) || reqId < 0 || reqId > 0xffff_ffff) return;
    if (msg.op === "cancel") {
      this.serving.get(reqId)?.abort();
      this.serving.delete(reqId);
      return;
    }
    if (msg.op === "range" && typeof msg.streamId === "string" && typeof msg.start === "number" && typeof msg.end === "number") {
      void this.serve(reqId, msg.streamId, msg.start, msg.end);
    }
  }

  /** Answers one range (`end` inclusive) a frame at a time, then `end`; `error` when it could not be read. */
  async serve(reqId: number, streamId: string, start: number, end: number): Promise<void> {
    const s = this.lookup(streamId);
    if (!s || !this.mine.has(streamId)) return void this.sendText({ op: "error", reqId, status: 404, message: "no such stream" });
    const ctl = new AbortController();
    this.serving.get(reqId)?.abort();
    this.serving.set(reqId, ctl);
    const ws = this.socket;
    let sent = 0;
    try {
      for await (const chunk of s.source.chunks(start, end + 1, ctl.signal)) {
        for (let at = 0; at < chunk.length; at += FRAME_BYTES) {
          const part = chunk.subarray(at, Math.min(chunk.length, at + FRAME_BYTES));
          await this.drained(ws, ctl.signal);
          const frame = new Uint8Array(4 + part.length);
          new DataView(frame.buffer).setUint32(0, reqId);
          frame.set(part, 4);
          ws!.send(frame);
          sent += part.length;
        }
      }
      if (!ctl.signal.aborted) this.sendText({ op: "end", reqId });
    } catch (e) {
      // A cancel, or the socket gone: nothing more to say. Else the read failed: said, with the bytes sent so far kept.
      if (!ctl.signal.aborted && this.socket === ws) this.sendText({ op: "error", reqId, status: sent ? 502 : statusOf(e), message: "The file could not be read" });
    } finally {
      if (this.serving.get(reqId) === ctl) this.serving.delete(reqId);
    }
  }

  /** Waits until the socket has room (`BRIDGE_HIGH_WATER`); fails once it is gone or the read is let go. */
  private async drained(ws: SocketLike | null, signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted) throw new Error("cancelled");
      if (!ws || ws.readyState !== OPEN || this.socket !== ws) throw new Error("the bridge closed");
      if (ws.bufferedAmount < BRIDGE_HIGH_WATER) return;
      await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
    }
  }
}

/** The status a failed read is said with: a range past the end is 416; else the file's machine or the hub failed it. */
function statusOf(e: unknown): number {
  return e instanceof RangeError ? 416 : 502;
}

let bridge: LoopbackBridge | null = null;

/** The bridge to `info`'s proxy, opened (the same one while it is open). */
async function bridgeTo(info: ProxyInfo): Promise<LoopbackBridge> {
  if (!bridge || bridge.isClosed || bridge.info.port !== info.port || bridge.info.token !== info.token) {
    bridge?.close();
    bridge = new LoopbackBridge(info);
  }
  await bridge.open();
  return bridge;
}

// ------------------------------------------------------------------------------------------ the service worker

type WorkerContainer = {
  controller: { postMessage(m: unknown): void } | null;
  register(url: string, opts?: { scope?: string; type?: string }): Promise<unknown>;
  ready: Promise<unknown>;
  addEventListener(type: string, fn: (ev: { data?: unknown; ports?: readonly MessagePort[] }) => void): void;
  removeEventListener?(type: string, fn: (ev: unknown) => void): void;
};

let listening = false;
let workerReady: Promise<boolean> | null = null;

/** What the worker asks a page, and the page's answers (`public/pill-stream-sw.js`). */
export type WorkerAsk = { pillStream: 1; op: "meta"; streamId: string } | { pillStream: 1; op: "range"; streamId: string; start: number; end: number };

/**
 * Answers the worker's asks for this page's streams: `meta` (its size and type, or `missing`) and `range` (`end`
 * inclusive), the bytes a block's part per `pull`, then `end`; `cancel` lets the read go. Each answer is a copy whose
 * buffer is handed over, never the block the source keeps.
 */
export function answerWorker(data: unknown, port: MessagePort | undefined, lookup: (id: string) => Registered | undefined = (id) => streams.get(id)): boolean {
  const ask = data as Partial<WorkerAsk> | null;
  if (!port || !ask || ask.pillStream !== 1 || typeof ask.streamId !== "string") return false;
  const s = lookup(ask.streamId);
  if (ask.op === "meta") {
    port.postMessage(s ? { op: "meta", size: s.size, mime: s.mime } : { op: "missing" });
    port.close();
    return true;
  }
  if (ask.op !== "range" || typeof ask.start !== "number" || typeof ask.end !== "number") return false;
  if (!s) {
    port.postMessage({ op: "error", status: 404 });
    port.close();
    return true;
  }
  const ctl = new AbortController();
  const it = s.source.chunks(ask.start, ask.end + 1, ctl.signal);
  let pulling = false;
  const finish = () => {
    port.onmessage = null;
    port.close();
  };
  port.onmessage = (ev: MessageEvent) => {
    const op = (ev.data as { op?: unknown } | null)?.op;
    if (op === "cancel") {
      ctl.abort();
      void it.return(undefined).catch(() => undefined);
      return finish();
    }
    if (op !== "pull" || pulling) return;
    pulling = true;
    it.next().then(
      (r) => {
        pulling = false;
        if (ctl.signal.aborted) return;
        if (r.done) {
          port.postMessage({ op: "end" });
          return finish();
        }
        const copy = r.value.slice();
        port.postMessage({ op: "chunk", bytes: copy }, [copy.buffer as ArrayBuffer]);
      },
      () => {
        pulling = false;
        if (ctl.signal.aborted) return;
        port.postMessage({ op: "error", status: 502 });
        finish();
      },
    );
  };
  port.start?.();
  return true;
}

/** Whether this page may use a stream worker: a secure page of its own origin, served over HTTP(S), with workers. */
export function workerUsable(g: { location?: { protocol?: string }; isSecureContext?: boolean; navigator?: { serviceWorker?: unknown } } = globalThis as never): boolean {
  const protocol = g.location?.protocol;
  return (protocol === "https:" || protocol === "http:") && g.isSecureContext === true && !!g.navigator?.serviceWorker;
}

/**
 * The stream worker running and this page its client, at most `WORKER_READY_MOST`: registered (scope `/`, so it
 * hears this page's media requests; it answers `/__pill_stream/` alone and lets everything else go to the network
 * untouched), then waited on until it takes this page (`clients.claim`). False where it can't be (no worker, a
 * reload that skipped it), and the caller reads the file whole instead.
 */
export function streamWorkerReady(): Promise<boolean> {
  if (!workerUsable()) return Promise.resolve(false);
  const sw = (navigator as unknown as { serviceWorker: WorkerContainer }).serviceWorker;
  if (!listening) {
    listening = true;
    sw.addEventListener("message", (ev) => void answerWorker(ev.data, ev.ports?.[0]));
  }
  if (sw.controller && workerReady) return workerReady;
  const ready = (async () => {
    try {
      await sw.register(STREAM_WORKER, { scope: "/" });
      const reg = (await within(sw.ready, WORKER_READY_MOST)) as { active?: { postMessage(m: unknown): void } | null } | null;
      if (sw.controller) return true;
      // Running, not yet this page's: a new worker claims the page as it starts; one already active (a hard reload
      // skips it) is asked to (`claim`).
      const off: { done: (() => void) | null } = { done: null };
      const claimed = new Promise<void>((resolve) => {
        off.done = () => resolve();
        sw.addEventListener("controllerchange", off.done);
      });
      reg?.active?.postMessage({ pillStream: 1, op: "claim" });
      await within(claimed, WORKER_READY_MOST);
      if (off.done) sw.removeEventListener?.("controllerchange", off.done as (ev: unknown) => void);
      return !!sw.controller;
    } catch {
      return false;
    }
  })();
  workerReady = ready;
  void ready.then((ok) => {
    if (!ok && workerReady === ready) workerReady = null;
  });
  return ready;
}

// ------------------------------------------------------------------------------------------ opening a stream

/** How a stream is opened (tests hand their own). */
export interface StreamWays {
  proxy?: () => Promise<ProxyInfo | null>;
  bridge?: (info: ProxyInfo) => Promise<LoopbackBridge>;
  worker?: () => Promise<boolean>;
  origin?: () => string | null;
}

/**
 * Opens `source` as an address a player reads by Range: through this machine's media proxy where the shell has one,
 * else through the page's stream worker; null where neither is (the caller then reads it whole, and nothing was read
 * here). Once a way is found, the first block is read (`probe`: a file that can't be read fails here, as a whole read
 * would): the player's first asks (`bytes=0-1`, the header) are answered from it at once. `close` lets the stream and
 * its source go; a source with no stream is let go here.
 */
export async function openRelayStream(source: RelayRangeSource, opts: { mime?: string | null; signal?: AbortSignal | null; ways?: StreamWays } = {}): Promise<RelayStream | null> {
  const ways = opts.ways ?? {};
  const askProxy = ways.proxy ?? mediaProxyInfo;
  const open = ways.bridge ?? bridgeTo;
  const id = newStreamId();
  const letGo = () => {
    streams.delete(id);
    source.close();
  };
  /** Registers the stream once its first block is in. */
  const ready = async () => {
    const { size, mime: said } = await source.probe(opts.signal);
    const mime = opts.mime && opts.mime !== "application/octet-stream" ? opts.mime : said;
    streams.set(id, { source, size, mime });
  };
  const ask = async (): Promise<ProxyInfo | null> => {
    try {
      return await askProxy();
    } catch {
      return null;
    }
  };
  const bridgeOf = async (info: ProxyInfo | null): Promise<LoopbackBridge | null> => {
    if (!info || opts.signal?.aborted) return null;
    try {
      return await open(info);
    } catch {
      return null;
    }
  };
  let info = await ask();
  let b = await bridgeOf(info);
  if (info && !b && !opts.signal?.aborted) {
    // The proxy did not answer where it was: the shell may have started it again elsewhere (iOS after a suspend).
    await new Promise((r) => setTimeout(r, PROXY_RETRY_MS));
    info = await ask();
    b = await bridgeOf(info);
  }
  let probed = false;
  if (b) {
    // Held open while the first block is read: another stream let go meanwhile never closes it under this one.
    const release = b.reserve();
    try {
      await ready();
      probed = true;
    } catch (e) {
      release();
      letGo();
      throw e;
    }
    if (b.isClosed) {
      // Gone all the same (its socket lost, or the proxy moved): wherever the shell says it is now.
      release();
      const again = await bridgeOf(await ask());
      b = again;
      if (b) b.register(id);
    } else {
      b.register(id);
      release();
    }
    if (b) {
      const bridged = b;
      return {
        url: bridged.streamUrl(id),
        kind: "loopback",
        close: () => {
          bridged.unregister(id);
          letGo();
        },
      };
    }
  }
  const origin = (ways.origin ?? pageOrigin)();
  let worker = false;
  try {
    worker = !!origin && !opts.signal?.aborted && (await (ways.worker ?? streamWorkerReady)());
  } catch {
    worker = false;
  }
  if (worker) {
    if (!probed) {
      try {
        await ready();
      } catch (e) {
        letGo();
        throw e;
      }
    }
    return { url: `${origin}${STREAM_PATH}${id}`, kind: "sw", close: letGo };
  }
  letGo();
  return null;
}

function pageOrigin(): string | null {
  const o = (globalThis as { location?: { origin?: unknown } }).location?.origin;
  return typeof o === "string" && o !== "null" && /^https?:\/\//.test(o) ? o : null;
}

/** How many streams are open now (tests). */
export function openStreams(): number {
  return streams.size;
}
