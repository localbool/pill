// A line through a relay in fewer round trips: the end-to-end hello in the WebSocket upgrade, the line's own hello
// inside it (`PLK3`), and the region the hub is in (`RelayHint`). Against the vectors the Rust side is pinned to
// (pill/vendor/pill-link/web/test/vectors-v3.json), and a relay and hub made up here from the spec
// (pill/vendor/pill-link/docs/protocol.md, "The hello in the upgrade" and "Version 3"). The real ones are met in
// crates/hub/tests/link/relay.rs and relay.test.ts.

import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { RELAY_EARLY_HELLO } from "../src/frames.js";
import { startLocal } from "../src/local.js";
import { MultiLine } from "../src/multiline.js";
import {
  CARRIED_PROTOCOL,
  HubKeyMismatchError,
  Initiator,
  KIND_FINAL,
  MAGIC_V2,
  MAGIC_V3,
  MAX_EARLY,
  PillLinkTunnel,
  base64urlDecode,
  base64urlEncode,
  concat,
  montgomery,
} from "../src/pill_link/tunnel.js";
import type { DialNews } from "../src/pill_link/tunnel.js";
import { forgetRelayHints, hubTakesEarly, readRelayHint, relayHint, relaySocket, rememberRelayHint, watchRelayHints } from "../src/relay.js";
import type { RelayHint } from "../src/relay.js";
import { relayRoute } from "../src/routes.js";
import type { LastRoute } from "../src/routes.js";
import { PILL, until } from "./hub.js";

const text = new TextEncoder();
const RELAY = "https://relay.test";
type Bytes = Uint8Array<ArrayBuffer>;

// ------------------------------------------------------------------ the vectors

const v = JSON.parse(readFileSync(resolve(PILL, "vendor/pill-link/web/test/vectors-v3.json"), "utf8")) as Record<string, string> & {
  ts: number;
  max_fragment: number;
  fragment: number;
  early: string[];
  client_to_hub: { kind: number; data: string; sealed: string }[];
  hub_to_client: { kind: number; data: string; sealed: string }[];
};
const b = base64urlDecode;
const vectors = () => Initiator.create(v.hub_key!, b(v.client_ephemeral_secret!), { maxFragment: v.max_fragment, early: v.early.map(b), now: v.ts });

test("version 3: the hello, the session and its frames are the Rust side's, byte for byte", async () => {
  assert.equal(base64urlEncode(montgomery(b(v.hub_key!))), v.hub_x25519);
  const init = await vectors();
  assert.equal(init.version, 3);
  assert.equal(base64urlEncode(init.hello()), v.hello);
  const session = await init.finish(b(v.reply!));
  assert.deepEqual([session.version, session.fragment, session.earlyTaken], [3, v.fragment, true]);
  assert.equal(base64urlEncode(session.sessionId), v.session_id);
  const sealed = await Promise.all(v.client_to_hub.map((f) => session.sealer.sealAsync(f.kind, b(f.data))));
  assert.deepEqual(sealed.map(base64urlEncode), v.client_to_hub.map((f) => f.sealed));
  const opened = await Promise.all(v.hub_to_client.map((f) => session.opener.openAsync(b(f.sealed))));
  assert.deepEqual(opened.map((o) => base64urlEncode(o.data)), v.hub_to_client.map((f) => f.data));
  assert.equal((await (await vectors()).finish(b(v.reply_not_taken!))).earlyTaken, false);
});

test("version 3: a reply changed anywhere, or of another version, is refused", async () => {
  const reply = b(v.reply!);
  for (let i = 0; i < reply.length; i++) {
    const changed = reply.slice();
    changed[i]! ^= 1;
    await assert.rejects((await vectors()).finish(changed), `byte ${i}`);
  }
  // `taken` alone: as good as read, or as good as lost, and the hub signed neither.
  const lied = reply.slice();
  lied[41] = 0;
  await assert.rejects((await vectors()).finish(lied), HubKeyMismatchError);
  const older = JSON.parse(readFileSync(resolve(PILL, "vendor/pill-link/web/test/vectors-v2.json"), "utf8")) as { reply: string };
  await assert.rejects((await vectors()).finish(b(older.reply)), /malformed/);
});

test("more than a hello carries is not said early", async () => {
  const make = (early: Uint8Array[]) => Initiator.create(v.hub_key!, undefined, { maxFragment: 1 << 16, early });
  const most = MAX_EARLY - 16 - 4;
  assert.equal((await make([new Uint8Array(most)])).hello().length, 49 + MAX_EARLY);
  for (const early of [[new Uint8Array(most + 1)], [], Array.from({ length: 17 }, () => new Uint8Array(1))]) {
    const init = await make(early);
    assert.equal(init.version, 2);
    assert.equal(init.hello().length, 41);
  }
});

// ------------------------------------------------------------------ a relay and a hub made up here

const sha256 = async (...parts: Uint8Array[]): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: text.encode(info) }, key, bytes * 8));
}
const u32 = (n: number): Bytes => new Uint8Array(new Uint32Array([n]).buffer).reverse() as Bytes;
const aes = (n: number, aad: Uint8Array) => {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(n));
  return { name: "AES-GCM", iv, additionalData: aad as BufferSource, tagLength: 128 };
};
const aesKey = (raw: Uint8Array) => crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
const starts = (bytes: Uint8Array, magic: Uint8Array) => magic.every((c, i) => bytes[i] === c);

interface Behaviour {
  /** The relay: passes on a carried hello; ignores it, naming no subprotocol; or fails the upgrade, as Chromium does over that; or has no such hub. */
  relay: "carries" | "ignores" | "fails" | "offline";
  /** The hub: reads version 3's early data; answers version 3 and does not; or knows no version 3. */
  hub: "reads" | "declines" | "older";
}

/** One dial of the line, as the relay and the hub saw it. */
interface Dial {
  url: string;
  offered: string[];
  /** Frames on the socket before the hub's reply went. */
  sentHello: boolean;
  version: number;
  /** What the hub was told, in order, as JSON; `early`: how many of it in the hello. */
  heard: Array<Record<string, unknown>>;
  early: number;
  say(frame: object): Promise<void>;
  shut(code: number, reason?: string): void;
  closed: boolean;
}

/** `frame` as the feed packs it: its version, no flags, its JSON. */
const packed = (frame: object): Bytes => concat(new Uint8Array([1, 0]), text.encode(JSON.stringify(frame)));
const unpacked = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(bytes.subarray(2))) as Record<string, unknown>;

async function world(t: TestContext, behaviour: Behaviour, onHello?: (dial: Dial) => void) {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const seed = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32);
  const scalar = createHash("sha512").update(seed).digest().subarray(0, 32);
  const long = await crypto.subtle.importKey("pkcs8", Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), scalar]), { name: "X25519" }, false, ["deriveBits"]);
  const dials: Dial[] = [];

  const agree = async (key: CryptoKey, peer: Uint8Array) => {
    const other = await crypto.subtle.importKey("raw", peer as BufferSource, { name: "X25519" }, false, []);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: other }, key, 256));
  };

  /** The hub's answer to a hello: null, it refuses it. */
  const answer = async (hello: Uint8Array) => {
    const v3 = starts(hello, MAGIC_V3);
    if (v3 && behaviour.hub === "older") return null;
    assert.ok(v3 || starts(hello, MAGIC_V2));
    const client = hello.slice(5, 37);
    const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
    const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
    const fragment = u32(64 * 1024);
    const early: Uint8Array[] = [];
    let ikm: Uint8Array = await agree(eph.privateKey, client);
    let tail: Uint8Array = new Uint8Array();
    let transcript: Uint8Array = hello;
    if (v3) {
      const head = hello.slice(0, 49);
      const es = await agree(long, client);
      const key = await aesKey(await hkdf(es, await sha256(text.encode("pill-link/v3/e2e-early"), pub, head), "pill-link/v3 early", 32));
      const plain = new Uint8Array(await crypto.subtle.decrypt(aes(0, head), key, hello.slice(49)));
      assert.ok(Math.abs(Number(new DataView(head.buffer).getBigUint64(41)) - Date.now()) < 60_000);
      for (let at = 0; at < plain.length; ) {
        const len = new DataView(plain.buffer).getUint32(at);
        early.push(plain.slice(at + 4, at + 4 + len));
        at += 4 + len;
      }
      if (behaviour.hub === "declines") early.length = 0;
      tail = new Uint8Array([early.length ? 1 : 0]);
      ikm = concat(ikm, es);
      transcript = await sha256(hello);
    }
    const n = v3 ? "v3" : "v2";
    const th = await sha256(text.encode(`pill-link/${n}/e2e-transcript`), pub, transcript, ephPub, fragment, tail);
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, concat(text.encode(`pill-link/${n}/e2e-signature`), th)));
    const up = await aesKey(await hkdf(ikm, th, `pill-link/${n} c2h`, 32));
    const down = await aesKey(await hkdf(ikm, th, `pill-link/${n} h2c`, 32));
    return { reply: concat(v3 ? MAGIC_V3 : MAGIC_V2, new Uint8Array([2]), ephPub, fragment, tail, sig), up, down, early, version: v3 ? 3 : 2 };
  };

  class Socket {
    readyState = 0;
    protocol = "";
    bufferedAmount = 0;
    binaryType = "arraybuffer";
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    private chain: Promise<unknown> = Promise.resolve();
    private up: CryptoKey | null = null;
    private read = 0;
    readonly dial: Dial;
    constructor(url: string, protocols: string[] = []) {
      let down: CryptoKey | null = null;
      let sent = 0;
      this.dial = {
        url, offered: protocols, sentHello: false, version: 0, heard: [], early: 0, closed: false,
        say: async (frame) => {
          const at = sent++;
          this.deliver(new Uint8Array(await crypto.subtle.encrypt(aes(at, MAGIC_V2), down!, concat(new Uint8Array([KIND_FINAL]), packed(frame)))));
        },
        shut: (code, reason = "") => this.end(code, reason),
      };
      dials.push(this.dial);
      const hello = async (bytes: Uint8Array) => {
        const done = await answer(bytes);
        if (!done) return this.end(4000, "handshake failed");
        this.up = done.up;
        down = done.down;
        this.dial.version = done.version;
        this.dial.early = done.early.length;
        this.deliver(done.reply);
        for (const message of done.early) this.hears(message);
      };
      this.hello = hello;
      setTimeout(() => {
        if (this.readyState !== 0) return;
        if (protocols.length && behaviour.relay === "fails") return this.end(1006, "");
        this.readyState = 1;
        const carried = protocols.length > 0 && behaviour.relay === "carries";
        if (carried) {
          this.protocol = CARRIED_PROTOCOL;
          assert.deepEqual([protocols.length, protocols[0]], [2, CARRIED_PROTOCOL]);
          this.chain = this.chain.then(() => hello(base64urlDecode(protocols[1]!.slice(5))));
        }
        if (behaviour.relay === "offline") this.protocol = CARRIED_PROTOCOL;
        this.onopen?.({ type: "open" });
        if (behaviour.relay === "offline") this.end(4004, "hub offline");
      }, 1);
    }
    private readonly hello: (bytes: Uint8Array) => Promise<void>;
    private hears(message: Uint8Array) {
      const frame = unpacked(message);
      this.dial.heard.push(frame);
      if (frame.t === "hello") onHello?.(this.dial);
    }
    send(data: Uint8Array) {
      const bytes = new Uint8Array(data);
      this.chain = this.chain.then(async () => {
        if (!this.up) {
          this.dial.sentHello = true;
          return this.hello(bytes);
        }
        const plain = new Uint8Array(await crypto.subtle.decrypt(aes(this.read++, MAGIC_V2), this.up, bytes));
        if (plain[0] === KIND_FINAL) this.hears(plain.subarray(1));
      });
    }
    private deliver(bytes: Uint8Array) {
      if (this.readyState === 1) this.onmessage?.({ type: "message", data: bytes.slice().buffer });
    }
    private end(code: number, reason: string) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dial.closed = true;
      this.onclose?.({ type: "close", code, reason });
    }
    close(code = 1000, reason = "") {
      if (this.readyState < 2) setTimeout(() => this.end(code, reason), 0);
    }
  }

  const before = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  const asked: string[] = [];
  const status = { headers: { "X-Pill-Relay-Hello": "1", "X-Pill-Relay-Region": "weur" } as Record<string, string>, online: true, code: 200 };
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ online: status.online }), { status: status.code, headers: status.headers });
  }) as typeof fetch;
  forgetRelayHints();
  t.after(() => {
    Object.assign(globalThis, before);
    forgetRelayHints();
  });
  const hubKey = base64urlEncode(pub);
  return { target: { relayUrl: RELAY, hubKey }, hubKey, dials, asked, status, behaviour };
}

const HELLO = packed({ t: "hello", token: "x" });
const OPEN = packed({ t: "open", thread: "a", have: 1 });

// ------------------------------------------------------------------ the tunnel

test("each way a hello can go, what is said early is heard once, first, and before anything else", async (t) => {
  for (const relay of ["carries", "ignores"] as const) {
    for (const hub of ["reads", "declines", "older"] as const) {
      const w = await world(t, { relay, hub });
      const news: DialNews[] = [];
      const tunnel = await PillLinkTunnel.connect(RELAY, w.hubKey, { carry: true, region: "weur", early: () => [HELLO, OPEN], told: (n) => news.push(n) });
      const what = `${relay}, ${hub}`;
      const last = w.dials.at(-1)!;
      assert.equal(w.dials.length, hub === "older" ? 2 : 1, what);
      assert.match(last.url, /^wss:\/\/relay\.test\/v1\/tunnel\/[a-z2-7]{32}\?r=weur$/);
      assert.equal(last.sentHello, relay === "ignores", what);
      assert.equal(last.version, hub === "older" ? 2 : 3, what);
      assert.equal(last.early, hub === "reads" ? 2 : 0, what);
      const each = relay === "carries" ? "carried" : "uncarried";
      assert.deepEqual(news, hub === "older" ? [each, "early_refused", each] : [each], what);
      // A hub that refused the version is told nothing yet: its caller says it all, as ever.
      assert.equal(tunnel.saidEarly !== null, hub !== "older", what);
      tunnel.send(packed({ t: "ping", n: 1 }));
      const said = hub === "older" ? ["ping"] : ["hello", "open", "ping"];
      await until(() => last.heard.length === said.length, 5_000, what);
      assert.deepEqual(last.heard.map((f) => f.t), said, what);
      await last.say({ t: "pong", n: 1 });
      assert.deepEqual(unpacked((await tunnel.recv())!), { t: "pong", n: 1 });
      tunnel.close();
    }
  }
});

test("without a hint, nothing is offered: a dial is as it was", async (t) => {
  const w = await world(t, { relay: "fails", hub: "reads" });
  const tunnel = await PillLinkTunnel.connect(RELAY, w.hubKey);
  assert.deepEqual([w.dials[0]!.offered, w.dials[0]!.version, w.dials[0]!.url.includes("?")], [[], 2, false]);
  tunnel.close();
});

test("a relay that refuses the tunnel is heard, though the hello went with the upgrade", async (t) => {
  const w = await world(t, { relay: "offline", hub: "reads" });
  const news: DialNews[] = [];
  const dialled = PillLinkTunnel.connect(RELAY, w.hubKey, { carry: true, told: (n) => news.push(n) });
  await assert.rejects(dialled, (e: unknown) => (e as { code: number }).code === 4004);
  assert.ok(!news.includes("uncarried"), "no reason to give up on carrying it");
});

// ------------------------------------------------------------------ what is known of a relay

/** Opens a line of `relaySocket`'s; resolves once open, or closed. */
async function line(target: { relayUrl: string; hubKey: string }, early?: () => Uint8Array[] | null) {
  const Socket = relaySocket(target, {}, early ? { early } : {});
  const ws = new Socket("x");
  const opened = await new Promise<boolean>((done) => {
    ws.onopen = () => done(true);
    ws.onclose = () => done(false);
  });
  return { ws: ws as WebSocket & { saidEarly: readonly Uint8Array[] | null }, opened };
}

test("a relay is asked what it can do once a line is open, and the next dial goes by it", async (t) => {
  const w = await world(t, { relay: "carries", hub: "reads" });
  const first = await line(w.target);
  assert.deepEqual(w.dials[0]!.offered, []);
  await until(() => relayHint(w.target) !== null, 5_000, "the relay's answer");
  assert.match(w.asked[0]!, /^https:\/\/relay\.test\/v1\/hub\/[a-z2-7]{32}\/status$/);
  assert.partialDeepStrictEqual(relayHint(w.target), { region: "weur", hello: true });
  first.ws.close();

  hubTakesEarly(w.target, true);
  const early = [HELLO];
  const second = await line(w.target, () => early);
  assert.equal(second.ws.saidEarly, early);
  assert.match(w.dials[1]!.url, /\?r=weur$/);
  assert.equal(w.dials[1]!.sentHello, false);
  assert.deepEqual(w.dials[1]!.heard, [{ t: "hello", token: "x" }]);
  assert.equal(w.asked.length, 1, "not asked again within the hour");
  second.ws.close();

  // The hub moved, and the hour is up.
  w.status.headers["X-Pill-Relay-Region"] = "me";
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60_000 });
  (await line(w.target)).ws.close();
  await until(() => relayHint(w.target)?.region === "me", 5_000, "the new region");
  assert.match(w.asked[1]!, /\/status\?r=weur$/);
  assert.equal(relayHint(w.target)!.early, true, "what the hub said stands");
  t.mock.timers.reset();
});

test("a relay's answer that is no help changes nothing it should not", async (t) => {
  const w = await world(t, { relay: "carries", hub: "reads" });
  const kept: RelayHint = { region: "weur", hello: true, early: true, at: 1 };
  const ask = async () => {
    forgetRelayHints();
    rememberRelayHint(w.target, kept);
    const { ws } = await line(w.target);
    await new Promise((r) => setTimeout(r, 30));
    ws.close();
    return relayHint(w.target)!;
  };
  w.status.code = 503;
  assert.deepEqual(await ask(), kept);
  w.status.code = 200;
  // Offline for a moment: the region it was in is still the best guess.
  w.status.headers = { "X-Pill-Relay-Hello": "1" };
  w.status.online = false;
  assert.partialDeepStrictEqual(await ask(), { region: "weur", hello: true });
  // A relay with no regions, and one that is no longer to be offered hellos.
  w.status.online = true;
  w.status.headers = { "X-Pill-Relay-Region": "no such place!" };
  const after = await ask();
  assert.deepEqual([after.region, after.hello, after.early], [undefined, undefined, true]);
});

test("a relay that no longer takes hellos is given up on after two dials, not one", async (t) => {
  const w = await world(t, { relay: "fails", hub: "reads" });
  rememberRelayHint(w.target, { hello: true, region: "me", at: Date.now() });
  assert.equal((await line(w.target)).opened, false);
  assert.equal(relayHint(w.target)!.hello, true, "one failure may be the network");
  assert.equal((await line(w.target)).opened, false);
  assert.deepEqual([relayHint(w.target)!.hello, relayHint(w.target)!.region], [undefined, "me"]);
  delete w.status.headers["X-Pill-Relay-Hello"];
  const { ws, opened } = await line(w.target);
  assert.equal(opened, true);
  await until(() => w.asked.length === 1, 5_000, "asked again at once");
  await until(() => relayHint(w.target)!.at > 0, 5_000, "its answer");
  assert.equal(relayHint(w.target)!.hello, undefined);
  ws.close();
});

test("a hub gone back to an older version is said nothing early after the dial that shows it", async (t) => {
  const w = await world(t, { relay: "carries", hub: "older" });
  rememberRelayHint(w.target, { hello: true, early: true, at: Date.now() });
  const { ws, opened } = await line(w.target, () => [HELLO]);
  assert.deepEqual([opened, ws.saidEarly, w.dials.length], [true, null, 2]);
  assert.equal(relayHint(w.target)!.early, undefined);
  ws.close();
});

test("a hint read from the device is taken only when it is one", () => {
  for (const bad of [null, 1, "x", {}, { at: "1" }, { at: Number.NaN }]) assert.equal(readRelayHint(bad), null);
  assert.deepEqual(readRelayHint({ at: 1, region: "a&b=c", hello: "yes", early: 1, more: 2 }), { at: 1 });
  assert.deepEqual(readRelayHint({ at: 1, region: "weur", hello: true, early: true }), { at: 1, region: "weur", hello: true, early: true });
});

test("a welcome that comes before anyone listens waits for them", async (t) => {
  const w = await world(t, { relay: "carries", hub: "reads" }, (dial) => void dial.say({ t: "welcome" }));
  rememberRelayHint(w.target, { hello: true, early: true, at: Date.now() });
  const { ws } = await line(w.target, () => [HELLO]);
  await new Promise((r) => setTimeout(r, 30));
  const got = await new Promise<ArrayBuffer>((done) => (ws.onmessage = (e: MessageEvent) => done(e.data as ArrayBuffer)));
  assert.deepEqual(unpacked(new Uint8Array(got)), { t: "welcome" });
  ws.close();
});

// ------------------------------------------------------------------ the engine

const PROJECT = "prj_01JD0000000000000000000002";
const OTHER = "prj_01JD0000000000000000000003";
const welcome = (features: string[] = [RELAY_EARLY_HELLO]) => ({ t: "welcome", member: "m", rev: 5, batch_ms: 1, screenful: 1, warm_most: 1, version: 1, features });
const greeted = (dial: Dial) => void dial.say(welcome()).then(() => dial.say({ t: "caught_up", rev: 5 }));
const quick = { waitFirst: 20, waitMost: 50, dialMost: 5_000 };

for (const routes of [undefined, []]) {
  test(`the engine's hello goes early once its hub takes one there, and is said once (${routes ? "many ways" : "one way"})`, async (t) => {
    const w = await world(t, { relay: "carries", hub: "reads" }, greeted);
    const { pill, engine, close } = await startLocal({ url: `${RELAY}/pair/hub`, token: "tok", project: PROJECT, relay: w.target, ...(routes ? { routes } : {}), ...quick });
    try {
      await until(() => pill.status.caughtUp, 5_000, "caught up");
      assert.deepEqual([w.dials[0]!.version, w.dials[0]!.heard[0]!.t], [2, "hello"]);
      await until(() => relayHint(w.target)?.hello === true && relayHint(w.target)?.early === true, 5_000, "what the relay and the hub can do");

      w.dials[0]!.shut(1006);
      await until(() => engine.welcomes === 2 && pill.status.caughtUp, 5_000, "caught up again");
      const [, again] = w.dials;
      assert.deepEqual([again!.version, again!.sentHello, again!.early], [3, false, 1]);
      assert.partialDeepStrictEqual(again!.heard[0], { t: "hello", token: "tok", project: PROJECT });
      await until(() => again!.heard.some((f) => f.t === "ping"), 5_000, "a ping, to time the line by");
      assert.equal(again!.heard.filter((f) => f.t === "hello").length, 1);
      assert.equal(w.dials.length, 2);
    } finally {
      await close();
    }
  });
}

test("what changed while the line was dialled is said when it opens", async (t) => {
  const w = await world(t, { relay: "carries", hub: "reads" }, greeted);
  rememberRelayHint(w.target, { hello: true, early: true, at: Date.now() });
  const { pill, engine, close } = await startLocal({ url: `${RELAY}/pair/hub`, token: "tok", project: PROJECT, relay: w.target, ...quick });
  try {
    // Dialled as the engine started: its hello is on its way with the project it had.
    engine.handle({ op: "view", project: OTHER } as never);
    await until(() => pill.status.caughtUp, 5_000, "caught up");
    await until(() => w.dials[0]!.heard.length >= 2, 5_000, "the rest");
    const [hello, ...rest] = w.dials[0]!.heard;
    if (hello!.project === PROJECT) assert.deepEqual(rest[0], { t: "view", project: OTHER });
    else assert.equal(hello!.project, OTHER);
    assert.equal(w.dials.length, 1);
  } finally {
    await close();
  }
});

test("an early hello that no longer says what the device holds is never built on: the line is dialled again", async (t) => {
  let held = 0;
  const w = await world(t, { relay: "carries", hub: "reads" }, greeted);
  rememberRelayHint(w.target, { hello: true, early: true, at: Date.now() });
  const { engine, pill, close } = await startLocal({ url: `${RELAY}/pair/hub`, token: "tok", relay: w.target, ...quick, offline: true } as never);
  try {
    const copy = (engine as unknown as { copy: { have: { core: number } } }).copy;
    held = copy.have.core;
    const line = (engine as unknown as { line: { dial(): void } }).line;
    line.dial();
    await until(() => w.dials.length === 1, 5_000, "dialled");
    copy.have.core = held + 7;
    await until(() => pill.status.caughtUp, 5_000, "caught up");
    assert.equal(w.dials.length, 2);
    assert.equal((w.dials[0]!.heard[0]!.have as { core: number }).core, held);
    assert.equal(w.dials[1]!.version, 2, "nothing early this once");
    assert.equal((w.dials[1]!.heard[0]!.have as { core: number }).core, held + 7);
    assert.equal(engine.welcomes, 1, "the first welcome was not taken");
  } finally {
    await close();
  }
});

// ------------------------------------------------------------------ many ways

/** Two relays to one hub, the first of them the way that answered last. */
async function race(t: TestContext, fastWait: number) {
  const w = await world(t, { relay: "carries", hub: "reads" });
  const route = relayRoute(RELAY, w.hubKey);
  const won: LastRoute[] = [];
  const lines: Array<[string, boolean]> = [];
  const m = new MultiLine({
    primary: { url: route.url, relay: w.target },
    routes: [relayRoute("https://second.test", w.hubKey)],
    lastRoute: { id: route.id, kind: "relay", url: route.url, hubKey: null, at: 1, relay: { region: "me", hello: true, early: true, at: 1 } },
    fastWait,
    early: () => [HELLO],
    relaySocket: (target, _options, line) => {
      lines.push([target.relayUrl, Boolean(line?.early)]);
      return relaySocket(target, {}, line);
    },
    won: (r) => won.push(r),
  });
  t.after(() => m.stop());
  const ws = new (m.socketClass())("x") as WebSocket & { saidEarly: unknown };
  await new Promise((done) => (ws.onopen = done));
  return { ...w, m, ws, won, lines, route };
}

test("only the first way of a race may say anything early", async (t) => {
  const { lines, ws } = await race(t, 0);
  assert.deepEqual(lines, [[RELAY, true], ["https://second.test", false]]);
  ws.close();
});

test("what the device kept of a relay is gone by, and what the relay says since is kept", async (t) => {
  const { dials, m, ws, won, route, target } = await race(t, 5_000);
  assert.equal(dials.length, 1);
  assert.match(dials[0]!.url, /^wss:\/\/relay\.test\/.*\?r=me$/);
  assert.ok(ws.saidEarly);
  await until(() => won.at(-1)?.relay?.region === "weur", 5_000, "what the relay said since, kept");
  assert.partialDeepStrictEqual(won.at(-1), { id: route.id, relay: { region: "weur", hello: true, early: true } });
  const before = won.length;
  m.stop();
  hubTakesEarly(target, false);
  assert.equal(won.length, before, "a line stopped keeps nothing more");
  ws.close();
});

test("whoever watches is told of a change, and of nothing else", async (t) => {
  const w = await world(t, { relay: "carries", hub: "reads" });
  let told = 0;
  const stop = watchRelayHints(() => told++);
  hubTakesEarly(w.target, false);
  assert.equal(told, 0, "a hub that never took one");
  hubTakesEarly(w.target, true);
  hubTakesEarly(w.target, true);
  assert.equal(told, 1);
  stop();
  hubTakesEarly(w.target, false);
  assert.equal(told, 1);
});
