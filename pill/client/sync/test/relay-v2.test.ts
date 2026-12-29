// pill.link's version 2 handshake (`PLK2`) from the device's side: AES-256-GCM in WebCrypto and a fragment size the
// hub agrees, against a hub made up here from the spec (pill/vendor/pill-link/crates/crypto/src/lib.rs, "Version 2").
// The real hub's answer is checked end to end by real-hub.test.ts and the transfer benchmark; here, each byte of the
// handshake and every fallback: a hub that refuses a version 2 hello (4000, as every hub built before it does), one
// that answers it with version 1, and a reply altered on the way.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HubKeyMismatchError,
  KIND_FINAL,
  KIND_MORE,
  MAGIC,
  MAGIC_V2,
  MAX_FRAGMENT,
  MAX_FRAGMENT_V2,
  MAX_SEALED_V2,
  MessageOpener,
  Opener,
  PillLinkTunnel,
  Sealer,
  base64urlEncode,
  concat,
  sealMessage,
} from "../src/pill_link/tunnel.js";
import { e2eSocket, ownBuffer } from "../src/relay.js";

const text = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

async function sha256(...parts: Uint8Array[]): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: text.encode(info) }, key, bytes * 8));
}

function u32(n: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

const nonce = (counter: number): Bytes => {
  const out = new Uint8Array(12);
  new DataView(out.buffer).setBigUint64(4, BigInt(counter));
  return out;
};

/** A hub made up here: version 2 as the spec says (or only version 1, `v1Only`), with frames of `limit` at most. */
async function madeUpHub(opts: { limit?: number; v1Only?: boolean; answerV1?: boolean } = {}) {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const hellos: Uint8Array[] = [];
  /** The hub's side of one stream once it answered: it opens the device's frames, seals its own. */
  const answer = async (hello: Uint8Array) => {
    hellos.push(hello);
    const v2 = hello.length === 41 && MAGIC_V2.every((b, i) => hello[i] === b);
    if (v2 && opts.v1Only) return null;
    const asV2 = v2 && !opts.answerV1;
    const client = hello.slice(5, 37);
    const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
    const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
    const offer = asV2 ? new DataView(hello.buffer, hello.byteOffset + 37, 4).getUint32(0) : 0;
    const fragment = asV2 ? Math.min(offer, opts.limit ?? MAX_FRAGMENT_V2) : MAX_FRAGMENT;
    const v = asV2 ? "v2" : "v1";
    const th = asV2
      ? await sha256(text.encode("pill-link/v2/e2e-transcript"), pub, hello, ephPub, u32(fragment))
      : await sha256(text.encode("pill-link/v1/e2e-transcript"), pub, client, ephPub);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, concat(text.encode(`pill-link/${v}/e2e-signature`), th)));
    const peer = await crypto.subtle.importKey("raw", client, { name: "X25519" }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256));
    const reply = asV2 ? concat(MAGIC_V2, new Uint8Array([2]), ephPub, u32(fragment), sig) : concat(MAGIC, new Uint8Array([2]), ephPub, sig);
    const c2h = await hkdf(shared, th, `pill-link/${v} c2h`, 32);
    const h2c = await hkdf(shared, th, `pill-link/${v} h2c`, 32);
    if (!asV2) return { reply, fragment, v2: false as const };
    const toHub = await crypto.subtle.importKey("raw", c2h, { name: "AES-GCM" }, false, ["decrypt"]);
    const toDevice = await crypto.subtle.importKey("raw", h2c, { name: "AES-GCM" }, false, ["encrypt"]);
    let sent = 0;
    let read = 0;
    const params = (n: number) => ({ name: "AES-GCM", iv: nonce(n), additionalData: MAGIC_V2, tagLength: 128 });
    return {
      reply,
      fragment,
      v2: true as const,
      seal: async (kind: number, data: Uint8Array) => new Uint8Array(await crypto.subtle.encrypt(params(sent++), toDevice, concat(new Uint8Array([kind]), data))),
      open: async (sealed: Uint8Array) => new Uint8Array(await crypto.subtle.decrypt(params(read++), toHub, sealed as BufferSource)),
    };
  };
  return { hubKey: base64urlEncode(pub), answer, hellos };
}

type Hub = Awaited<ReturnType<typeof madeUpHub>>;
type Answered = NonNullable<Awaited<ReturnType<Hub["answer"]>>>;

/** The far end of a socket: what the hub sends the device. */
interface Wire {
  deliver(bytes: Uint8Array): void;
}

/** A socket whose far end is `hub`: answers the hello (or closes 4000, as a hub refusing it), then hands frames to `onFrame`. */
function wiresTo(hub: Hub, onFrame: (answered: Answered, frame: Uint8Array, wire: Wire) => void | Promise<void> = () => {}, alter?: (reply: Uint8Array) => void) {
  const dials: Made[] = [];
  class Made {
    readyState = 0;
    binaryType = "arraybuffer";
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    answered: Answered | null = null;
    readonly heard: Uint8Array[] = [];
    private chain: Promise<void> = Promise.resolve();
    constructor(readonly url: string) {
      dials.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      }, 1);
    }
    send(data: Uint8Array) {
      const bytes = new Uint8Array(data);
      this.heard.push(bytes);
      this.chain = this.chain.then(async () => {
        if (!this.answered) {
          const answered = await hub.answer(bytes);
          if (!answered) return this.shut(4000, "handshake failed");
          this.answered = answered;
          alter?.(answered.reply);
          return this.deliver(answered.reply);
        }
        await onFrame(this.answered, bytes, this);
      });
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
    }
    deliver(bytes: Uint8Array) {
      if (this.readyState !== 1) return;
      this.onmessage?.({ type: "message", data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    }
    shut(code: number, reason: string) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ type: "close", code, reason });
    }
  }
  return { WebSocket: Made as unknown as typeof WebSocket, dials };
}

const URL_ = "ws://hub.test:7420/e2e";

test("version 2: AES-256-GCM both ways, a 1 MiB message in 512 KiB fragments, in order", async () => {
  const hub = await madeUpHub();
  // The hub echoes each whole message back, sealed by itself, in fragments of the agreed size.
  let parts: Uint8Array[] = [];
  const { WebSocket, dials } = wiresTo(hub, async (answered, frame, wire) => {
    assert.ok(answered.v2);
    assert.ok(frame.length <= MAX_SEALED_V2);
    const plain = await answered.open(frame);
    parts.push(plain.subarray(1));
    if (plain[0] !== KIND_FINAL) return;
    const whole = concat(...parts);
    parts = [];
    for (let at = 0; at < whole.length; at += answered.fragment) {
      const end = Math.min(whole.length, at + answered.fragment);
      wire.deliver(await answered.seal(end === whole.length ? KIND_FINAL : KIND_MORE, whole.subarray(at, end)));
    }
  });
  const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket });
  assert.equal(tunnel.version, 2);
  assert.equal(tunnel.fragment, MAX_FRAGMENT_V2);
  assert.equal(MAX_FRAGMENT_V2, 512 * 1024);
  assert.equal(hub.hellos[0]!.length, 41);
  assert.deepEqual(hub.hellos[0]!.subarray(0, 4), MAGIC_V2);
  assert.equal(new DataView(hub.hellos[0]!.buffer, hub.hellos[0]!.byteOffset + 37, 4).getUint32(0), 512 * 1024, "the hello offers 512 KiB");
  const big = Uint8Array.from({ length: 1024 * 1024 + 7 }, (_, i) => (i * 31) & 255);
  tunnel.send(big);
  tunnel.send("after it");
  assert.deepEqual(await tunnel.recv(), big);
  assert.deepEqual(new TextDecoder().decode((await tunnel.recv())!), "after it");
  // Hello, then 3 frames of the 1 MiB message (2 full, 1 of 7 bytes), then 1 of the second.
  assert.deepEqual(dials[0]!.heard.map((f) => f.length), [41, ...Array(2).fill(MAX_SEALED_V2), 1 + 7 + 16, 1 + 8 + 16]);
  tunnel.close();
});

test("a message sent is copied once, before send returns: the caller's bytes are its own again, a part of a larger buffer too", async () => {
  for (const [hub, version] of [[await madeUpHub(), 2], [await madeUpHub({ v1Only: true }), 1]] as const) {
    const heard: Uint8Array[] = [];
    const { WebSocket } = wiresTo(hub, async (answered, frame) => {
      if (answered.v2) heard.push(await answered.open(frame));
      else heard.push(frame);
    });
    const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket });
    assert.equal(tunnel.version, version);
    // A view that begins and ends inside its buffer, two fragments long.
    const size = tunnel.fragment + 1_000;
    const buffer = new Uint8Array(size + 64).fill(0xee);
    const view = buffer.subarray(32, 32 + size);
    for (let i = 0; i < size; i++) view[i] = (i * 31) & 255;
    const before = buffer.slice();
    tunnel.send(view);
    assert.deepEqual(buffer, before, "never written to");
    buffer.fill(0);
    for (let i = 0; i < 200 && heard.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(heard.length, 2);
    if (version === 2) {
      assert.deepEqual(heard.map((f) => f[0]), [KIND_MORE, KIND_FINAL]);
      assert.deepEqual(concat(...heard.map((f) => f.subarray(1))), before.subarray(32, 32 + size), "what it was when sent");
    }
    tunnel.close();
  }
});

test("version 1: what is sealed is what the bytes were when sent, from a part of a larger buffer", () => {
  const key = new Uint8Array(32).fill(9);
  const buffer = new Uint8Array(MAX_FRAGMENT + 300).map((_, i) => i & 255);
  const view = buffer.subarray(100, 100 + MAX_FRAGMENT + 50);
  const was = view.slice();
  const frames = sealMessage(new Sealer(key), view);
  buffer.fill(0);
  const opener = new MessageOpener(new Opener(key));
  assert.equal(opener.push(frames[0]!), null);
  const got = opener.push(frames[1]!);
  assert.ok(got?.type === "message");
  assert.deepEqual(got.data, was);
});

test("a message received whole in its own buffer is handed on as that buffer; a part of one is copied, and no more than it", async () => {
  const own = new Uint8Array([1, 2, 3]);
  assert.equal(ownBuffer(own), own.buffer, "no copy");
  const buffer = new Uint8Array([9, 1, 2, 3, 9]);
  for (const part of [buffer.subarray(1, 4), buffer.subarray(1), buffer.subarray(0, 4)]) {
    const got = ownBuffer(part);
    assert.notEqual(got, buffer.buffer);
    assert.deepEqual(new Uint8Array(got), new Uint8Array(part));
  }
  assert.equal(ownBuffer(buffer.subarray(2, 2)).byteLength, 0);

  // Through the socket: one frame's message (its data begins after the kind byte), and one of two frames.
  const hub = await madeUpHub();
  const short = Uint8Array.from([1, 0, 123, 125]);
  const long = Uint8Array.from({ length: MAX_FRAGMENT_V2 + 9 }, (_, i) => (i * 7) & 255);
  const { WebSocket } = wiresTo(hub, async (answered, _frame, wire) => {
    assert.ok(answered.v2);
    wire.deliver(await answered.seal(KIND_FINAL, short));
    wire.deliver(await answered.seal(KIND_MORE, long.subarray(0, MAX_FRAGMENT_V2)));
    wire.deliver(await answered.seal(KIND_FINAL, long.subarray(MAX_FRAGMENT_V2)));
  });
  const socket = new (e2eSocket(hub.hubKey, { WebSocket }))(URL_);
  const got: ArrayBuffer[] = [];
  socket.onmessage = (e) => got.push(e.data as ArrayBuffer);
  await new Promise<void>((done, fail) => {
    socket.onopen = () => done();
    socket.onclose = (e) => fail(new Error(e.reason));
  });
  socket.send(new Uint8Array([1]));
  for (let i = 0; i < 200 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(got.every((data) => data instanceof ArrayBuffer), "as a WebSocket gives them");
  assert.deepEqual(got.map((data) => new Uint8Array(data)), [short, long]);
  socket.onclose = null;
  socket.close();
});

test("version 2: the hub's way limits the fragment (here 64 KiB), and the device holds to it", async () => {
  const hub = await madeUpHub({ limit: 64 * 1024 });
  const { WebSocket, dials } = wiresTo(hub);
  const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket });
  assert.equal(tunnel.version, 2);
  assert.equal(tunnel.fragment, 64 * 1024);
  tunnel.send(new Uint8Array(200 * 1024));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(dials[0]!.heard.slice(1).map((f) => f.length), [...Array(3).fill(1 + 64 * 1024 + 16), 1 + 8 * 1024 + 16]);
  tunnel.close();
});

test("an older relay or hub answers 256 KiB or 16 KiB to the 512 KiB offer, and the device holds to it both ways", async () => {
  for (const limit of [256 * 1024, 16 * 1024]) {
    const hub = await madeUpHub({ limit });
    // The hub echoes each whole message back in fragments of the agreed size, as the 1 MiB test's does.
    let parts: Uint8Array[] = [];
    const { WebSocket, dials } = wiresTo(hub, async (answered, frame, wire) => {
      assert.ok(answered.v2);
      assert.ok(frame.length <= 1 + limit + 16, `a frame of ${frame.length} through a ${limit} way`);
      const plain = await answered.open(frame);
      parts.push(plain.subarray(1));
      if (plain[0] !== KIND_FINAL) return;
      const whole = concat(...parts);
      parts = [];
      for (let at = 0; at < whole.length; at += answered.fragment) {
        const end = Math.min(whole.length, at + answered.fragment);
        wire.deliver(await answered.seal(end === whole.length ? KIND_FINAL : KIND_MORE, whole.subarray(at, end)));
      }
    });
    const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket });
    assert.equal(tunnel.version, 2);
    assert.equal(tunnel.fragment, limit);
    const big = Uint8Array.from({ length: 600 * 1024 + 3 }, (_, i) => (i * 7) & 255);
    tunnel.send(big);
    assert.deepEqual(await tunnel.recv(), big);
    const full = Math.floor(big.length / limit);
    assert.deepEqual(dials[0]!.heard.slice(1).map((f) => f.length), [...Array(full).fill(1 + limit + 16), 1 + (big.length - full * limit) + 16]);
    tunnel.close();
  }
});

test("a hub that knows only version 1 refuses the hello: the tunnel opens again on version 1, and stays on it", async () => {
  const hub = await madeUpHub({ v1Only: true });
  const { WebSocket, dials } = wiresTo(hub);
  const url = "ws://old-hub.test/e2e";
  const tunnel = await PillLinkTunnel.connectUrl(url, hub.hubKey, { WebSocket });
  assert.equal(tunnel.version, 1);
  assert.equal(tunnel.fragment, MAX_FRAGMENT);
  assert.deepEqual(hub.hellos.map((h) => h.length), [41, 37]);
  assert.equal(dials.length, 2);
  tunnel.close();
  // The next tunnel to that hub offers version 1 at once.
  const again = await PillLinkTunnel.connectUrl(url, hub.hubKey, { WebSocket });
  assert.equal(again.version, 1);
  assert.deepEqual(hub.hellos.map((h) => h.length), [41, 37, 37]);
  again.close();
});

test("a hub may answer a version 2 hello with version 1: taken as a version 1 handshake, no second tunnel", async () => {
  const hub = await madeUpHub({ answerV1: true });
  const { WebSocket, dials } = wiresTo(hub);
  const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket });
  assert.equal(tunnel.version, 1);
  assert.equal(dials.length, 1);
  tunnel.close();
});

test("a version 2 reply altered on the way (its fragment, or any byte) is not the hub's", async () => {
  const hub = await madeUpHub();
  for (const at of [5, 37, 40, 41, 104]) {
    const { WebSocket } = wiresTo(hub, () => {}, (reply) => {
      reply[at]! ^= 1;
    });
    await assert.rejects(PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket, handshakeTimeoutMs: 2_000 }), (e: unknown) => e instanceof HubKeyMismatchError || (e as Error).message === "malformed handshake reply", `byte ${at}`);
  }
});

test("version 1 when asked: the 37-byte hello", async () => {
  const hub = await madeUpHub();
  const { WebSocket } = wiresTo(hub);
  const tunnel = await PillLinkTunnel.connectUrl(URL_, hub.hubKey, { WebSocket, version: 1 });
  assert.equal(tunnel.version, 1);
  assert.equal(hub.hellos[0]!.length, 37);
  tunnel.close();
});
