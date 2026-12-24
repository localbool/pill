// Uploads through a pill.link relay (attach/transfer.ts), against a model of the Cloudflare Durable Objects relay
// (pill/vendor/pill-link/docs/protocol.md, "Relays on Cloudflare Durable Objects"):
// - the device sees no credit: what it sends past the hub's credit waits in the object's memory, at most 1 MiB a
//   stream, and past that the device's whole line is closed (4029);
// - the hub grants 64 KiB of credit back once per round trip, as it reads;
// - every frame costs its sealed bytes plus a flat 128.
// Each message is sealed with the vendored tunnel's own `sealMessage`, so the frames counted are the frames sent.
// Through the relay a file goes up in 512 KiB pieces; the engine paces every command on the line (`@pill/sync`,
// `pace.ts`), so at most one piece is unanswered at once across every upload on the page, and several multi-MiB
// uploads at once never pass the 1 MiB. The same uploads in 4 MiB pieces, unpaced, do (the model bites). Whether a
// line crosses a relay (`crossesRelay`) is asked again before each piece, so a line that moves is followed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const T = await load("attach/transfer");
const P = await load("../../sync/src/pace");
const L = await load("../../sync/src/pill_link/tunnel");
// `sync.ts` starts the engine through `@pill/sync`; only its pure `crossesRelay` is tested here.
const Y = await load("sync", { "@pill/sync": "const Pill = null;" });

const KiB = 1024;
const MiB = 1024 * KiB;
/** What the Cloudflare relay holds of one stream toward the hub before it closes the line. */
const DO_STREAM_MOST = 1 * MiB;
/** The credit the hub grants per round trip (`limits.window`). */
const WINDOW = 64 * KiB;
const FRAME_FLAT = 128;

/**
 * A device's line through the Cloudflare relay to a hub that keeps uploads. `send` seals each command as the tunnel
 * does and hands its frames to the relay at once (the device cannot see credit); the relay forwards one window per
 * tick, and the hub answers a command once it has read all of it. `peak`: the most the relay held of the stream;
 * `closed`: 4029 once it held more than 1 MiB, after which every send and answer fails.
 */
function relayLine() {
  const sealer = new L.Sealer(new Uint8Array(32).fill(9));
  /** Frames waiting in the relay, in order: each its cost, and the command it ends (on its last frame). */
  const held = [];
  let heldBytes = 0;
  let peak = 0;
  let closed = 0;
  let ticking = false;
  const pieces = new Map();
  const files = new Map();
  const waiting = [];
  let seq = 0;

  const answer = (name, args) => {
    if (args.upload_id === undefined) {
      const id = `att_${++seq}`;
      files.set(id, Buffer.from(args.data, "base64"));
      return { ok: true, output: { id, name: args.name, mime: args.mime } };
    }
    const got = pieces.get(args.upload_id) ?? [];
    assert.equal(args.offset, got.reduce((n, b) => n + b.length, 0), "pieces in order");
    got.push(Buffer.from(args.data, "base64"));
    pieces.set(args.upload_id, got);
    if (!args.done) return { ok: true, output: { kind: "done" } };
    const id = `att_${++seq}`;
    files.set(id, Buffer.concat(got));
    return { ok: true, output: { id, name: args.name, mime: args.mime } };
  };

  const tick = () => {
    if (closed) return;
    // One round trip to the hub: a window of credit, spent on whole frames in order.
    let credit = WINDOW;
    while (held.length && held[0].cost <= credit) {
      const f = held.shift();
      credit -= f.cost;
      heldBytes -= f.cost;
      if (f.ends) {
        const { name, args, done } = f.ends;
        setImmediate(() => done(answer(name, args)));
      }
    }
    if (held.length) setImmediate(tick);
    else ticking = false;
  };

  const send = (name, args) =>
    new Promise((done, fail) => {
      if (closed) return fail(new Error(`line closed (${closed})`));
      const message = new TextEncoder().encode(JSON.stringify({ op: "command", id: `c${seq}`, name, args }));
      const frames = L.sealMessage(sealer, message);
      frames.forEach((frame, i) => {
        const cost = frame.length + FRAME_FLAT;
        held.push({ cost, ends: i === frames.length - 1 ? { name, args, done } : null });
        heldBytes += cost;
      });
      peak = Math.max(peak, heldBytes);
      if (heldBytes > DO_STREAM_MOST) {
        closed = 4029;
        held.length = 0;
        for (const w of waiting.splice(0)) w(new Error("line closed (4029)"));
        return fail(new Error("line closed (4029)"));
      }
      waiting.push(fail);
      if (!ticking) {
        ticking = true;
        setImmediate(tick);
      }
    });

  return {
    send,
    files,
    get peak() {
      return peak;
    },
    get closed() {
      return closed;
    },
  };
}

/**
 * `send` as the engine sends through a relay: each command counted at what the relay holds of it (as `wire.encode`
 * makes it) until its answer, waiting its turn in the engine's own pacer (`pace.ts`).
 */
function pacedAsTheEngine(send) {
  const pacer = new P.Pacer((turn) => (turn.item(), true));
  pacer.reset(true);
  let n = 0;
  const paced = (name, args) =>
    new Promise((done, fail) => {
      const key = `c${++n}`;
      const bytes = 2 + new TextEncoder().encode(JSON.stringify({ t: "cmd", id: key, name, args })).length;
      const go = () =>
        send(name, args).then(
          (a) => (pacer.answered(key), done(a)),
          (e) => (pacer.answered(key), fail(e)),
        );
      const r = pacer.offer(key, P.relayCost(bytes), go);
      if (r === "go") go();
      else if (r === "too_large") done({ ok: false, reason: P.TOO_LARGE_FOR_RELAY });
    });
  return { send: paced, pacer };
}

/** A file of `size` bytes, each byte its own of a pattern seeded by `seed`. */
function file(name, size, seed) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed) % 251;
  return { f: new File([bytes], name, { type: "application/octet-stream" }), bytes };
}

test("a relay piece costs the relay under 1 MiB with room to spare, and only one fits in flight at once", () => {
  assert.equal(T.RELAY_CHUNK_BYTES, 512 * KiB);
  assert.equal(T.pieceBytes(true), T.RELAY_CHUNK_BYTES);
  assert.equal(T.pieceBytes(false), T.CHUNK_BYTES);
  const cost = T.relayCost(T.RELAY_CHUNK_BYTES);
  assert.ok(cost < 700 * KiB, `a relay piece costs ${cost}`);
  assert.equal(cost, P.base64Cost(T.RELAY_CHUNK_BYTES), "as the engine counts it");
  assert.ok(cost <= P.RELAY_IN_FLIGHT, "one piece fits the engine's budget");
  assert.ok(2 * cost > P.RELAY_IN_FLIGHT, "two pieces do not");
  // A full budget still leaves the relay four windows (256 KiB) for the rest of the line, and a full piece more.
  assert.ok(DO_STREAM_MOST - P.RELAY_IN_FLIGHT >= 4 * WINDOW, "the budget leaves room for the rest of the line");
  assert.ok(DO_STREAM_MOST - cost > 4 * WINDOW, "a piece in flight leaves more");
  // What it says is at least what the tunnel really seals, envelope and all.
  const sealer = new L.Sealer(new Uint8Array(32));
  const data = Buffer.alloc(T.RELAY_CHUNK_BYTES, 1).toString("base64");
  const message = new TextEncoder().encode(
    JSON.stringify({ op: "command", id: "c1", name: "attachment.upload", args: { upload_id: `ul_${"f".repeat(32)}`, offset: 123456789, done: true, name: "a".repeat(200), mime: "application/octet-stream", data } }),
  );
  const sealed = L.sealMessage(sealer, message).reduce((n, f) => n + f.length + FRAME_FLAT, 0);
  assert.ok(sealed <= cost, `sealed ${sealed} <= said ${cost}`);
});

test("through the relay, three multi-MiB uploads at once never pass 1 MiB held, and every file arrives whole", async () => {
  const line = relayLine();
  const engine = pacedAsTheEngine(line.send);
  const run = T.queue(T.UPLOADS_AT_ONCE);
  const ups = [file("a.mov", 8 * MiB, 1), file("b.zip", 3 * MiB + 17, 2), file("c.png", 5 * MiB - 3, 3), file("d.txt", 200 * KiB, 4)];
  const sent = [];
  const kept = await Promise.all(
    ups.map(({ f }) => run(() => T.uploadFile(engine.send, f, f.name, f.type, { relay: true, onProgress: (n) => sent.push([f.name, n]) }))),
  );
  assert.equal(line.closed, 0, "never closed");
  // A piece, and at most a last small one beside it in the engine's reserve.
  assert.ok(line.peak <= P.RELAY_MESSAGE_MOST, `held at most ${line.peak}`);
  assert.equal(engine.pacer.inFlight, 0, "nothing left held");
  kept.forEach((k, i) => assert.ok(line.files.get(k.id).equals(Buffer.from(ups[i].bytes)), `${ups[i].f.name} arrives whole`));
  // Each large one said how far it was, a relay piece at a time.
  const aSteps = sent.filter(([n]) => n === "a.mov").map(([, n]) => n);
  assert.equal(aSteps.length, 16);
  assert.equal(aSteps[0], T.RELAY_CHUNK_BYTES);
});

test("the model bites: the same uploads in 4 MiB pieces, unpaced, close the line with 4029", async () => {
  const line = relayLine();
  const run = T.queue(T.UPLOADS_AT_ONCE);
  const ups = [file("a.mov", 8 * MiB, 1), file("b.zip", 3 * MiB + 17, 2)];
  const results = await Promise.allSettled(ups.map(({ f }) => run(() => T.uploadFile(line.send, f, f.name, f.type))));
  assert.equal(line.closed, 4029);
  assert.ok(results.every((r) => r.status === "rejected"));
});

test("a single 8 MiB upload alone also stays under the relay's 1 MiB through the relay", async () => {
  // Several pieces are on their way at once (RELAY_UPLOAD_PIECES_AHEAD): the engine's pacer holds back what this
  // relay could not hold, as for every command on the line.
  const line = relayLine();
  const engine = pacedAsTheEngine(line.send);
  const { f, bytes } = file("big.bin", 8 * MiB, 7);
  const kept = await T.uploadFile(engine.send, f, f.name, f.type, { relay: true });
  assert.equal(line.closed, 0);
  assert.ok(line.peak < 700 * KiB, `held at most ${line.peak}`);
  assert.ok(line.files.get(kept.id).equals(Buffer.from(bytes)));
});

test("through the relay: up to 512 KiB goes whole, one byte more in two pieces; an old hub is told in KB", async () => {
  const calls = [];
  const send = async (name, args) => {
    calls.push({ ...args, data: undefined, bytes: Buffer.from(args.data, "base64").length });
    if (args.upload_id === undefined) return { ok: true, output: { id: "att_whole", name: args.name, mime: args.mime } };
    return args.done ? { ok: true, output: { id: "att_big", name: args.name, mime: args.mime } } : { ok: true, output: { kind: "done" } };
  };
  const edge = new File([new Uint8Array(T.RELAY_CHUNK_BYTES)], "edge.bin");
  assert.equal((await T.uploadFile(send, edge, edge.name, "", { relay: true })).id, "att_whole");
  assert.equal(calls.length, 1);
  const over = new File([new Uint8Array(T.RELAY_CHUNK_BYTES + 1)], "over.bin");
  assert.equal((await T.uploadFile(send, over, over.name, "", { relay: true })).id, "att_big");
  assert.deepEqual(
    calls.slice(1).map((c) => [c.offset, c.done, c.bytes]),
    [
      [0, false, T.RELAY_CHUNK_BYTES],
      [T.RELAY_CHUNK_BYTES, true, 1],
    ],
  );
  // Not through a relay, the same file goes whole, as before.
  calls.length = 0;
  await T.uploadFile(send, over, over.name, "");
  assert.equal(calls.length, 1);
  // A hub that keeps the first piece as a file of its own.
  const old = async () => ({ ok: true, output: { kind: "attachment", id: "att_piece" } });
  await assert.rejects(T.uploadFile(old, over, over.name, "", { relay: true }), /update the hub to send files over 512 KB/);
});

test("an upload taken off between pieces sends nothing more", async () => {
  const calls = [];
  let gone = false;
  const send = async (name, args) => {
    calls.push(args.offset);
    gone = true;
    return { ok: true, output: { kind: "done" } };
  };
  const big = new File([new Uint8Array(3 * T.RELAY_CHUNK_BYTES)], "big.bin");
  await assert.rejects(T.uploadFile(send, big, big.name, "", { relay: true, stopped: () => gone }), T.UploadStopped);
  assert.deepEqual(calls, [0], "the first piece only");
});

test("a line crosses a relay when paired through one, on one now, or with one among its ways; never on direct ways alone", () => {
  assert.equal(Y.crossesRelay(true, null), true, "paired through a relay, before any status");
  assert.equal(Y.crossesRelay(true, { activeRouteKind: "lan", routes: [{ kind: "lan" }] }), true, "paired through one, on the LAN now");
  assert.equal(Y.crossesRelay(false, { activeRouteKind: "relay" }), true, "on a relay now");
  assert.equal(Y.crossesRelay(false, { activeRouteKind: "lan", routes: [{ kind: "lan" }, { kind: "relay" }] }), true, "may move to one");
  assert.equal(Y.crossesRelay(false, { activeRouteKind: "lan", routes: [{ kind: "local" }, { kind: "lan" }, { kind: "tailscale" }] }), false, "direct ways only");
  assert.equal(Y.crossesRelay(false, { activeRouteKind: null, routes: [] }), false, "no ways said");
  assert.equal(Y.crossesRelay(false, undefined), false, "no status yet");
  assert.equal(typeof Y.mayCrossRelay, "function");
});

test("a line that moves onto a relay mid-upload sends the rest in relay pieces, paced; one that moves off goes back to 4 MiB", async () => {
  const MB = 1024 * 1024;
  const run = async (relayAt) => {
    const calls = [];
    const got = [];
    let asked = 0;
    const relay = () => relayAt(asked++);
    const send = async (name, args) => {
      const bytes = Buffer.from(args.data, "base64");
      calls.push({ offset: args.offset, done: args.done, bytes: bytes.length });
      assert.equal(args.offset, got.reduce((n, b) => n + b.length, 0), "each piece where the last ended");
      got.push(bytes);
      return args.done ? { ok: true, output: { id: "att_moved", name: args.name, mime: args.mime } } : { ok: true, output: { kind: "done" } };
    };
    const { f, bytes } = file("moved.bin", 6 * MB + 5, 11);
    const kept = await T.uploadFile(send, f, f.name, f.type, { relay });
    assert.equal(kept.id, "att_moved");
    assert.ok(Buffer.concat(got).equals(Buffer.from(bytes)), "put together, the file");
    return calls;
  };
  // Direct for the whole-or-pieces choice and the first piece, then on a relay.
  const onto = await run((n) => n >= 2);
  assert.deepEqual(onto[0], { offset: 0, done: false, bytes: 4 * MB }, "a direct piece");
  assert.ok(onto.slice(1).every((c) => c.bytes <= T.RELAY_CHUNK_BYTES), "every later piece is a relay piece");
  assert.equal(onto.length, 1 + Math.ceil((2 * MB + 5) / T.RELAY_CHUNK_BYTES));
  // On a relay for the first two pieces, then off it.
  const off = await run((n) => n < 3);
  assert.deepEqual(
    off.map((c) => c.bytes),
    [T.RELAY_CHUNK_BYTES, T.RELAY_CHUNK_BYTES, 4 * MB, 6 * MB + 5 - 2 * T.RELAY_CHUNK_BYTES - 4 * MB],
  );
});
