// The pill.link relay, from the client's side: reading a pairing link of
// either kind, and a WebSocket-shaped line over an end-to-end encrypted
// stream through the relay, so `Line`, `Engine` and `pair` work through it
// unchanged (`docs/places.md`, `vendor/pill-link/docs/protocol.md`).
//
// A direct link names the hub's own address and its `hpk_` key:
//   https://hub.example.com/#k=hpk_0123456789abcdef0123&t=pd_…
// A relay link names the relay, the hub's id and its Ed25519 key, which this
// screen checks end to end before anything is sent:
//   https://pill.link/pair/<hub_id>#k=<43 characters>&t=pd_…
// The fragment never leaves the screen: browsers do not send it.

import { isTailscaleIp } from "./tailnet.js";
import { HubKeyMismatchError, PillLinkTunnel, TunnelError, parsePairingLink } from "./pill_link/tunnel.js";
import type { TunnelOptions } from "./pill_link/tunnel.js";

export { HubKeyMismatchError, TunnelError } from "./pill_link/tunnel.js";
export type { TunnelOptions } from "./pill_link/tunnel.js";

/** The relay a link goes through when it names none of its own. */
export const DEFAULT_RELAY = "https://pill.link";

/**
 * The largest message a line through the relay takes from the hub, and the
 * hub from it once welcomed: what the feed takes over a socket
 * (`inbound_most`, 36 MiB), so a dictation is as large either way.
 */
export const RELAY_MAX_MESSAGE = 36 * 1024 * 1024;
/** The most received-but-unread bytes a line through the relay holds: a whole largest message and room besides. */
export const RELAY_MAX_QUEUED = 48 * 1024 * 1024;
/**
 * How long a dial through the relay may take before it is given up: the
 * relay's answer and then the hub's (each up to 30 s), not a socket's 10 s.
 */
export const RELAY_DIAL_MOST = 65_000;

/**
 * Whether `host` (a URL's `hostname`) is this machine: where a plain http hub address is allowed. Exactly
 * `localhost`, `127.0.0.0/8` or `[::1]`, as the hub reads one (`proto/src/api.rs` `loopback`, and `routes.ts`
 * `isLoopbackHost`, kept apart so the two files do not import each other).
 */
function isLoopback(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(h);
}


/** A pairing link to the hub's own address. */
export interface DirectPairLink {
  mode: "direct";
  /** The hub's address, such as `https://hub.example.com` (no trailing `/`). */
  hubUrl: string;
  /** Its feed, `ws(s)://…/`. */
  feedUrl: string;
  /** The hub's key as the link names it (`hpk_…`). */
  hubKey: string;
  /** The one-time pairing token. */
  token: string;
}

/** A pairing link through a relay. */
export interface RelayPairLink {
  mode: "relay";
  /** The relay's origin (and base path, if any), such as `https://pill.link`. */
  relayUrl: string;
  /** What the relay routes the hub by: 32 characters of `a-z2-7`. */
  hubId: string;
  /** The hub's Ed25519 key: 43 characters of base64url, checked end to end. */
  hubKey: string;
  token: string;
}

export type PairLink = DirectPairLink | RelayPairLink;

/** How a paired device reaches its hub, kept beside its token. */
export type HubConnection = { mode: "direct"; url: string } | { mode: "relay"; relayUrl: string; hubId: string; hubKey: string };

/** A link that is not a pairing link, and why. */
export class PairLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairLinkError";
  }
}

/**
 * Reads a pairing link of either kind. A link whose key is the hub's `hpk_`
 * key is a direct one: the hub's address, `#k=` and `#t=`, as today. Any
 * other is a relay link, read exactly as the relay's own clients read it,
 * and refused when malformed or when its key is not the key of the hub its
 * path names, before its token is ever sent.
 */
export async function parsePairLink(raw: string): Promise<PairLink> {
  const text = raw.trim();
  const hashAt = text.indexOf("#");
  if (hashAt < 0) throw new PairLinkError("a pairing link has #k= and #t= after its address");
  const fragment = new URLSearchParams(text.slice(hashAt + 1));
  const hubKey = fragment.get("k")?.trim() ?? "";
  if (!hubKey) throw new PairLinkError("no k= in the link");
  if (!hubKey.startsWith("hpk_")) {
    let link;
    try {
      link = await parsePairingLink(text);
    } catch (e) {
      throw new PairLinkError(e instanceof Error ? e.message : String(e));
    }
    if (!link.token) throw new PairLinkError("no t= in the link");
    return { mode: "relay", relayUrl: link.relay, hubId: link.hubId, hubKey: link.hubKey, token: link.token };
  }
  let url: URL;
  try {
    url = new URL(text.slice(0, hashAt));
  } catch {
    throw new PairLinkError("not an address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new PairLinkError("not an http(s) link");
  // Plain http carries the token and the feed unencrypted: only to a hub on
  // this machine, or at a Tailscale address (`100.64.0.0/10`,
  // `fd7a:115c:a1e0::/48`), whose traffic WireGuard carries encrypted. A hub
  // elsewhere is reached over https, or through a relay.
  if (url.protocol === "http:" && !isLoopback(url.hostname) && !isTailscaleIp(url.hostname)) {
    throw new PairLinkError("a plain http link is for a hub on this machine or the tailnet alone: use https");
  }
  if (url.username || url.password) throw new PairLinkError("a pairing link has no name or password in it");
  const token = fragment.get("t")?.trim() ?? "";
  if (!token) throw new PairLinkError("no t= in the link");
  // A direct link names the hub's address; an older form put `/pair` after it.
  const path = url.pathname.replace(/\/+$/, "").replace(/\/pair$/, "");
  const hubUrl = `${url.protocol}//${url.host}${path}`;
  const feedUrl = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}${path}/`;
  return { mode: "direct", hubUrl, feedUrl, hubKey, token };
}

/** How a device paired through `link` reaches its hub from then on. */
export function connectionOf(link: PairLink): HubConnection {
  return link.mode === "relay" ? { mode: "relay", relayUrl: link.relayUrl, hubId: link.hubId, hubKey: link.hubKey } : { mode: "direct", url: link.feedUrl };
}

/** Where a line through a relay goes: the relay and the hub's key. */
export interface RelayTarget {
  relayUrl: string;
  hubKey: string;
}

/** The address a line through a relay is named by (what `EngineOptions.url` holds): for logs and names alone. */
export function relayLineUrl(target: RelayTarget & { hubId?: string }): string {
  return `${target.relayUrl.replace(/\/+$/, "")}/pair/${target.hubId ?? "hub"}`;
}

type Listener = (event: never) => void;

/**
 * A close code and reason from the reason a hub closed a stream with: the
 * hub puts the feed's close code first (`4001 the device is not paired`)
 * when it is not a plain close; anything else is a plain close (1000).
 */
export function closeOf(said: string): { code: number; reason: string } {
  const found = /^([1-4]\d{3})(?: ([\s\S]*))?$/.exec(said);
  if (found) {
    const code = Number(found[1]);
    if (code >= 1001 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015) return { code, reason: found[2] ?? "" };
  }
  return { code: 1000, reason: said };
}

/** A socket that says when the hub is heard short of a whole message (`RelaySocket.onactivity`), as `Line` takes it. */
export type Activity = WebSocket & { onactivity: (() => void) | null };

/** Which way a line's tunnel goes: through a relay (`relaySocket`), or straight to the hub's `/e2e` (`e2eSocket`). */
export type TunnelKind = "relay" | "e2e";

/**
 * The console line for a tunnel that failed to open: its way, close code and error's name, and for this package's own
 * `TunnelError` its words with any address (`scheme://…`) and fragment (`#…`, where a link's key and token go) taken
 * out, at most 200 characters. Any other error (a browser's `SyntaxError`, a `DOMException`) is said by name only: its
 * words are not this package's, and may quote an address.
 */
export function tunnelFailureLine(kind: TunnelKind, code: number, e: unknown): string {
  const raw = e instanceof Error ? e.name : typeof e;
  const name = /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(raw) ? raw : "Error";
  if (!(e instanceof TunnelError)) return `pill.dev: ${kind} tunnel failed: ${code} ${name}`;
  const said = e.message
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, "<address>")
    .replace(/#\S*/g, "<fragment>")
    .slice(0, 200);
  return `pill.dev: ${kind} tunnel failed: ${code} ${name}: ${said}`;
}

/**
 * A WebSocket in shape, over an end-to-end stream through a relay: `open`
 * once the hub has proved its key, each message from the hub a binary
 * `message`, and `close` when the stream ends (with the relay's close code
 * when the relay refused it, such as 4004 when the hub is not connected,
 * 1006 when it turned the dial away at the door with HTTP 429 or 503, and
 * the feed's own code, such as 4001, when the hub closed it).
 * The address it is made with is not dialled: the relay and the hub's key
 * are.
 */
class RelaySocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  binaryType: BinaryType = "arraybuffer";
  readyState = 0;
  readonly protocol = "";
  readonly extensions = "";
  bufferedAmount = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  /**
   * Not a WebSocket's: called for each frame from the hub that opened, a piece of a long message as much as a whole
   * one, so whoever holds the line (`Line`) knows the hub is there while a large answer is still coming in, with no
   * `message` until its last piece.
   */
  onactivity: (() => void) | null = null;
  private tunnel: PillLinkTunnel | null = null;
  private closedOnce = false;
  /** The WebSocket the tunnel is being opened on, until it is open: closed with this one. */
  private outer: WebSocket | null = null;

  /**
   * The most data one sealed frame carries, as the hub agreed (`PLK2`): past 16 KiB through a relay only when the
   * relay announced frames that large, which also says it holds 4 MiB a stream (`pace.ts`). 0 before it opens.
   */
  get fragment(): number {
    return this.tunnel?.fragment ?? 0;
  }
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    readonly url: string,
    connect: (options: TunnelOptions) => Promise<PillLinkTunnel>,
    options: TunnelOptions,
    /** Which way it goes, for a failure said on the console: through a relay, or straight to the hub's `/e2e`. */
    private readonly kind: TunnelKind = "relay",
  ) {
    void this.run(() => connect({ ...options, WebSocket: this.outerClass(options.WebSocket), onFragment: both(options.onFragment, () => this.onactivity?.()) }));
  }

  /**
   * The WebSocket class the tunnel dials with: `given`, or the global one, each kept so that `close()` ends a handshake
   * under way, which a tunnel does not do itself. Once this one is closed it makes no more: a hub that refused the
   * version 2 hello is not dialled again with version 1 for nobody.
   */
  private outerClass(given: typeof WebSocket | undefined): typeof WebSocket {
    const dial = (url: string | URL): WebSocket => {
      if (this.closedOnce || this.readyState >= 2) throw new TunnelError("the line was closed");
      return (this.outer = new (given ?? globalThis.WebSocket)(url));
    };
    // A constructor that returns an object gives that object: the real socket, not a wrapper.
    return function (url: string | URL) {
      return dial(url);
    } as unknown as typeof WebSocket;
  }

  private fire(type: "open" | "message" | "close" | "error", event: object) {
    const handler = this[`on${type}`] as ((event: never) => void) | null;
    handler?.(event as never);
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  private async run(connect: () => Promise<PillLinkTunnel>) {
    let tunnel: PillLinkTunnel;
    try {
      tunnel = await connect();
    } catch (e) {
      // Closed by its owner while it was being opened: no failure to say, and its `close` is said already.
      if (this.closedOnce || this.readyState >= 2) return;
      const error = e instanceof TunnelError ? e : new TunnelError(String(e));
      // Whoever answered is not the hub with the key this side holds: said apart from a way that did not answer.
      const code = e instanceof HubKeyMismatchError ? E2E_KEY_MISMATCH : unsealedCode(error.code);
      // Said where a developer can see it (a WebView's console, `adb logcat`), never with an address, key or token.
      console.warn(tunnelFailureLine(this.kind, code, e));
      this.ended(code, error.message, true);
      return;
    }
    // The tunnel's to close from here on.
    this.outer = null;
    // Closed by its owner while it was being opened.
    if (this.readyState !== 0) {
      tunnel.close();
      return;
    }
    this.tunnel = tunnel;
    this.readyState = 1;
    this.fire("open", { type: "open" });
    for (;;) {
      let message: Uint8Array | null;
      try {
        message = await tunnel.recv();
      } catch (e) {
        const error = e instanceof TunnelError ? e : new TunnelError(String(e));
        this.ended(unsealedCode(error.code), error.message, true);
        return;
      }
      if (this.readyState !== 1) return;
      if (message === null) {
        // The hub ended the stream on purpose. What it said before that
        // (a `bye`, `paired`) came as frames; the feed's own close code, when
        // not a plain close, leads the reason (`4001 …` for a device whose
        // token no longer opens the hub), and is the close's code here, as
        // it would be on a socket.
        const { code, reason } = closeOf(tunnel.closeReason ?? "");
        this.ended(code, reason, false);
        return;
      }
      this.fire("message", { type: "message", data: ownBuffer(message) });
    }
  }

  private ended(code: number, reason: string, failed: boolean) {
    if (this.closedOnce) return;
    this.closedOnce = true;
    this.readyState = 3;
    if (failed) this.fire("error", { type: "error" });
    this.fire("close", { type: "close", code, reason, wasClean: !failed });
  }

  send(data: ArrayBufferLike | ArrayBufferView | string): void {
    if (this.readyState !== 1 || !this.tunnel) throw new Error("the line through the relay is not open");
    const bytes =
      typeof data === "string"
        ? new TextEncoder().encode(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data as ArrayBuffer);
    this.tunnel.send(bytes);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.tunnel?.close(reason);
    try {
      this.outer?.close(1000);
    } catch {
      // closed already
    }
    this.outer = null;
    // As a WebSocket does: the close comes after, not inside, the call.
    setTimeout(() => this.ended(code, reason, false), 0);
  }
}

/**
 * A message as the ArrayBuffer a WebSocket gives: its own, as it is, when it is all of it (one put together from several
 * frames: the tunnel keeps no other hold of it), else a copy of its part (one frame's, which begins after its kind byte).
 */
export function ownBuffer(message: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = message;
  if (byteOffset === 0 && byteLength === buffer.byteLength) return buffer as ArrayBuffer;
  return buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer;
}

/** Both callbacks, the one given with the options first. */
function both(given: (() => void) | undefined, own: () => void): () => void {
  return given
    ? () => {
        given();
        own();
      }
    : own;
}

/**
 * The close code to say for a stream that ended outside the seal: the outer WebSocket's own close (the relay's, or
 * anyone's on the path of a plain `ws://` way), or a failure on this side. Never 4001, the feed's "the device is not
 * paired", which `Line` takes as the device signed out and the engine as a reason to wipe its copy: the hub says that
 * only inside the seal (its `bye`, or the reason it closes the stream with, read by `closeOf`). Nor none: 1006.
 */
function unsealedCode(code: number): number {
  return !code || code === 4001 ? 1006 : code;
}

/**
 * A WebSocket class whose lines go through the relay to the hub with
 * `target.hubKey`, end to end: what `EngineOptions.socket`, `LineOptions.socket`
 * and `pair`'s `socket` take. The address each is made with is not dialled.
 */
export function relaySocket(target: RelayTarget, options: TunnelOptions = {}): typeof WebSocket {
  const fixed = { relayUrl: target.relayUrl, hubKey: target.hubKey };
  // As large as the feed takes over a socket, unless told otherwise.
  const bounded: TunnelOptions = { maxMessage: RELAY_MAX_MESSAGE, maxQueued: RELAY_MAX_QUEUED, ...options };
  if ((bounded.maxQueued ?? 0) < (bounded.maxMessage ?? 0)) bounded.maxQueued = bounded.maxMessage;
  class Through extends RelaySocket {
    constructor(url: string | URL) {
      super(String(url), (options) => PillLinkTunnel.connect(fixed.relayUrl, fixed.hubKey, options), bounded, "relay");
    }
  }
  return Through as unknown as typeof WebSocket;
}

/**
 * The close code of a line whose other end did not prove the hub's key: the
 * end-to-end handshake's signature did not match the key this side holds.
 * Nothing of this side's went down it.
 */
export const E2E_KEY_MISMATCH = 4403;

/**
 * A WebSocket class whose lines go straight to the hub, end to end, with the
 * pill.link handshake on the hub's own port: each is made with the address
 * of the hub's `/e2e` (`e2eUrlOf`) and opens only once the hub there proved
 * `hubKey`, the hub's Ed25519 key. What `MultiLine` dials a way to the local
 * network with, so nothing of the device's crosses it in the clear.
 */
export function e2eSocket(hubKey: string, options: TunnelOptions = {}): typeof WebSocket {
  const bounded: TunnelOptions = { maxMessage: RELAY_MAX_MESSAGE, maxQueued: RELAY_MAX_QUEUED, handshakeTimeoutMs: 10_000, ...options };
  if ((bounded.maxQueued ?? 0) < (bounded.maxMessage ?? 0)) bounded.maxQueued = bounded.maxMessage;
  class Straight extends RelaySocket {
    constructor(url: string | URL) {
      const at = String(url);
      super(at, (options) => PillLinkTunnel.connectUrl(at, hubKey, options), bounded, "e2e");
    }
  }
  return Straight as unknown as typeof WebSocket;
}
