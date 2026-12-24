// A long answer through the relay (or end to end on the local network) keeps the line alive while it comes in
// (waves/active #22036). pill.link carries a message in sealed fragments of at most 16 KiB (`MAX_FRAGMENT`): a 4 MiB
// file piece is hundreds of them, tens of seconds on a phone, and the hub's answer to a ping waits behind it. Until its
// last fragment nothing reached `onmessage`, so `Line` heard nothing and dropped a live line ("Connection dropped") at
// `deadAfter`, or at `probeWait` after a wake.
//
//   - `PillLinkTunnel` tells `onFragment` of each frame from the hub that opened (its seal checked): a `KIND_MORE`
//     piece as much as a message's last; never one that failed to open.
//   - `RelaySocket` (`relaySocket`, `e2eSocket`) passes it on as `onactivity`; `MultiLine`'s socket passes on its way's.
//   - `Line` takes it as the hub heard: no drop at `deadAfter`, and a wake check's probe is answered by it. With nothing
//     coming in, the line is still dropped as before.
//
// A hub made up here: the handshake as `docs/protocol.md` says it (Ed25519-signed transcript, X25519, HKDF), its
// frames sealed with the session's hub-to-device key.

import { test } from "node:test";
import assert from "node:assert/strict";

import { KIND_FINAL, KIND_MORE, MAGIC, PillLinkTunnel, Sealer, TunnelError, base64urlEncode, concat } from "../src/pill_link/tunnel.js";
import { Line } from "../src/line.js";
import type { LineState } from "../src/line.js";
import { MultiLine } from "../src/multiline.js";
import { e2eSocket } from "../src/relay.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

const enc = new TextEncoder();

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
}

async function hkdf(ikm: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: string, bytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, key, bytes * 8));
}

interface Hub {
  /** The hub's Ed25519 key, as a pairing link names it. */
  key: string;
  /** Every socket dialled to it, newest last. */
  sockets: FakeHubSocket[];
  Socket: typeof WebSocket;
}

interface FakeHubSocket {
  readyState: number;
  /** Sends a sealed piece of a message (`KIND_MORE`) of `bytes` bytes. */
  more(bytes?: number): void;
  /** Sends a message's last piece. */
  final(data: Uint8Array): void;
  /** Sends a frame that does not open. */
  tampered(): void;
  /** Whether the handshake is done. */
  ready(): boolean;
}

/** A hub that answers the handshake and sends what a test tells it to, never answering a ping. */
async function hub(): Promise<Hub> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const hubKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const sockets: FakeHubSocket[] = [];
  class HubSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "blob";
    bufferedAmount = 0;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    private sealer: Sealer | null = null;
    constructor(readonly url: string) {
      sockets.push(this as unknown as FakeHubSocket);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      }, 1);
    }
    send(data: Uint8Array | ArrayBuffer) {
      if (this.readyState !== 1) throw new Error("not open");
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      // The hello first (37 bytes, or a version 2 hello of 41, answered as version 1 as a hub may); after it, what
      // the device sends (its hello frames, pings) goes unanswered.
      if (!this.sealer && (bytes.length === 37 || bytes.length === 41)) void this.reply(bytes.slice());
    }
    private async reply(hello: Uint8Array<ArrayBuffer>) {
      const device = hello.subarray(5, 37);
      const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
      const ephPublic = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
      const th = await sha256(enc.encode("pill-link/v1/e2e-transcript"), hubKey, device, ephPublic);
      const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, concat(enc.encode("pill-link/v1/e2e-signature"), th)));
      const peer = await crypto.subtle.importKey("raw", device.slice(), { name: "X25519" }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256));
      this.sealer = new Sealer(await hkdf(shared, th, "pill-link/v1 h2c", 32));
      this.deliver(concat(MAGIC, new Uint8Array([2]), ephPublic, signature));
    }
    private deliver(bytes: Uint8Array) {
      if (this.readyState !== 1) return;
      this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
    }
    ready() {
      return this.sealer !== null;
    }
    more(bytes = 1024) {
      this.deliver(this.sealer!.seal(KIND_MORE, new Uint8Array(bytes)));
    }
    final(data: Uint8Array) {
      this.deliver(this.sealer!.seal(KIND_FINAL, data));
    }
    tampered() {
      const frame = this.sealer!.seal(KIND_MORE, new Uint8Array(64));
      frame[frame.length - 1] = (frame[frame.length - 1] ?? 0) ^ 1;
      this.deliver(frame);
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
    }
  }
  return { key: base64urlEncode(hubKey), sockets, Socket: HubSocket as unknown as typeof WebSocket };
}

/** Sends a piece every `every` ms for `ms` ms on `s`; resolves when done. */
async function stream(s: FakeHubSocket, ms: number, every = 100): Promise<number> {
  let sent = 0;
  for (const end = Date.now() + ms; Date.now() < end; ) {
    s.more();
    sent++;
    await sleep(every);
  }
  return sent;
}

test("the tunnel tells onFragment of each frame that opened, a KIND_MORE piece too, and of none that did not", async () => {
  const h = await hub();
  let fragments = 0;
  const tunnel = await PillLinkTunnel.connectUrl("wss://hub.example/e2e", h.key, { WebSocket: h.Socket, onFragment: () => fragments++ });
  const s = h.sockets[0]!;
  s.more(16 * 1024);
  s.more(16 * 1024);
  s.more(16 * 1024);
  s.final(enc.encode("done"));
  const got = await tunnel.recv();
  assert.equal(got?.length, 3 * 16 * 1024 + 4, "the message whole, at its last piece");
  assert.equal(fragments, 4, "every piece, before the message was whole");
  s.tampered();
  await assert.rejects(tunnel.recv(), (e: unknown) => e instanceof TunnelError && /authentication/.test(e.message));
  assert.equal(fragments, 4, "a frame that did not open is not the hub's");
});

test("a long answer coming in a piece at a time keeps the line past deadAfter; silence still drops it", async () => {
  const h = await hub();
  const states: Array<[LineState, string | undefined]> = [];
  const line = new Line({
    url: "ws://hub.example/e2e",
    socket: e2eSocket(h.key, { WebSocket: h.Socket }),
    greet: () => [],
    frame: () => {},
    state: (s, why) => states.push([s, why]),
    pingAfter: 300,
    deadAfter: 600,
    waitFirst: 20,
    waitMost: 50,
    dialMost: 5_000,
  });
  line.dial();
  await until(() => line.state === "open", 5_000, "open through the end-to-end socket");
  const s = h.sockets[0]!;
  const sent = await stream(s, 1_500);
  assert.ok(sent >= 10);
  assert.equal(line.state, "open", "never dropped while the answer came in");
  assert.deepEqual(states.filter(([st]) => st === "offline"), [], "no drop");
  assert.equal(h.sockets.length, 1, "never dialled again");
  // The hub goes quiet (no pong, no piece): dropped as before.
  await until(() => states.some(([st, why]) => st === "offline" && why === "nothing heard from the hub"), 3_000, "dropped once nothing came");
  line.stop("done");
});

test("a wake check's probe is answered by pieces coming in, though the ping's answer waits behind them", async () => {
  const h = await hub();
  const states: Array<[LineState, string | undefined]> = [];
  const line = new Line({
    url: "ws://hub.example/e2e",
    socket: e2eSocket(h.key, { WebSocket: h.Socket }),
    greet: () => [],
    frame: () => {},
    state: (s, why) => states.push([s, why]),
    pingAfter: 60_000,
    deadAfter: 60_000,
    probeMost: 300,
    waitFirst: 20,
    waitMost: 50,
    dialMost: 5_000,
  });
  line.dial();
  await until(() => line.state === "open", 5_000, "open");
  // Silent past the check's 1.5 s: a wake sends a ping and waits `probeMost` for anything.
  await sleep(1_700);
  line.nudge("wake");
  await stream(h.sockets[0]!, 1_000);
  assert.equal(line.state, "open", "the pieces answered the check");
  assert.deepEqual(states.filter(([st]) => st === "offline"), []);
  assert.equal(h.sockets.length, 1);
  // Silent again, woken, and nothing comes: dialled again as before.
  await sleep(1_700);
  line.nudge("wake");
  await until(() => states.some(([st, why]) => st === "offline" && why === "the hub did not answer the wake check"), 3_000, "the unanswered check drops it");
  line.stop("done");
});

test("MultiLine's socket passes its way's onactivity on to the line", async () => {
  const PRIMARY = "wss://hub.example.com/";
  const KEY = "hpk_0123456789abcdef0123";
  const made: Array<{ onactivity: (() => void) | null; readyState: number }> = [];
  class Way {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "blob";
    bufferedAmount = 0;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onactivity: (() => void) | null = null;
    constructor(readonly url: string) {
      made.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      }, 1);
    }
    send() {}
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
    }
  }
  const m = new MultiLine({
    primary: { url: PRIMARY },
    pageSecure: false,
    stagger: 30,
    dialMost: 500,
    verifyMost: 200,
    upgradeEvery: 0,
    upgradeSoon: 10,
    socket: Way as unknown as typeof WebSocket,
    fetchJson: async () => ({ hub_key: KEY }),
    hubKey: KEY,
    routes: [],
  });
  const states: Array<[LineState, string | undefined]> = [];
  const line = new Line({
    url: PRIMARY,
    socket: m.socketClass(),
    greet: () => [],
    frame: () => {},
    state: (s, why) => {
      states.push([s, why]);
      m.lineState(s);
    },
    pingAfter: 300,
    deadAfter: 600,
    waitFirst: 20,
    waitMost: 50,
    dialMost: 5_000,
  });
  m.attach(line);
  line.dial();
  await until(() => line.state === "open", 5_000, "open on the paired way");
  const way = made.find((w) => w.readyState === 1)!;
  assert.equal(typeof way.onactivity, "function", "the way's activity is listened to");
  for (const end = Date.now() + 1_500; Date.now() < end; ) {
    way.onactivity?.();
    await sleep(100);
  }
  assert.equal(line.state, "open");
  assert.deepEqual(states.filter(([st]) => st === "offline"), []);
  line.stop("done");
  m.stop();
});
