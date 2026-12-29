// A wiki picture going up through a pill.link relay (Spec Wiki S4, Review 1 P1-1), against the same model of the
// Cloudflare Durable Objects relay `relay-upload-pacing.test.mjs` uses (pill/vendor/pill-link/docs/protocol.md): the
// device sees no credit, the relay holds at most 1 MiB of a stream and closes the line (4029) past it, the hub grants
// 64 KiB a round trip, every frame costs its sealed bytes plus 128. Each message is sealed with the vendored tunnel's
// own `sealMessage`. The editor's upload (`wiki/assetUpload.ts`) sends the bytes as the composer does (`uploadFile`
// in relay pieces, its turn through `inTurn`) and only then `wiki.asset_upload` with the kept `attachment`. Every
// command goes out as the engine sends it through a relay, paced by its own pacer (`@pill/sync`, `pace.ts`): several
// multi-MiB pictures at once never pass the 1 MiB and never close the line, where the same picture whole as
// `data_base64` does. Stopped (the editor gone), nothing more of it is sent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

// `sync.ts` starts the engine: the upload's own `send` is given here, and the line always may cross a relay, in base64,
// to a hub that takes pieces one at a time, with no way straight to it.
const A = await load("wiki/assetUpload", {
  "../sync": "const send = null; const mayCrossRelay = () => true; const isSlowRelay = () => false; const lineTakesBytes = () => false;",
  "../files/stream": "const directUpload = () => undefined; const hubPipelinesUploads = () => false; const relayFragment = () => 0;",
});
const T = await load("attach/transfer");
const P = await load("../../sync/src/pace");
const Tn = await load("../../sync/src/pill_link/tunnel");

const KiB = 1024;
const MiB = 1024 * KiB;
const DO_STREAM_MOST = 1 * MiB;
const WINDOW = 64 * KiB;
const FRAME_FLAT = 128;

/**
 * A device's line through the relay to a hub that keeps uploads and wiki pictures. `peak`: the most the relay held of
 * the stream; `biggest`: the largest one message cost it; `closed`: 4029 once it held more than 1 MiB; `sent`: each
 * command's name, in order; `stopAfter(n, flag)`: the flag set once `n` pieces were answered.
 */
function relayLine() {
  const sealer = new Tn.Sealer(new Uint8Array(32).fill(5));
  const held = [];
  let heldBytes = 0;
  let peak = 0;
  let biggest = 0;
  let closed = 0;
  let ticking = false;
  const pieces = new Map();
  const files = new Map();
  const assets = new Map();
  const waiting = [];
  const sent = [];
  let seq = 0;
  let answered = 0;
  const hooks = [];

  const answer = (name, args) => {
    if (name === "wiki.asset_upload") {
      assert.equal(args.data_base64, undefined, "no picture whole in one message");
      const bytes = files.get(args.attachment);
      if (!bytes) return { ok: false, reason: "no file is kept under that id for you to use" };
      const id = `was_${String(assets.size + 1).padStart(26, "0")}`;
      assets.set(id, { bytes, filename: args.filename, alt: args.alt, project: args.project });
      return { ok: true, output: { id, uri: `pill-wiki-asset://${id}` } };
    }
    assert.equal(name, "attachment.upload");
    answered++;
    for (const h of hooks) h(answered);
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
      sent.push(name);
      const message = new TextEncoder().encode(JSON.stringify({ op: "command", id: `c${sent.length}`, name, args }));
      const frames = Tn.sealMessage(sealer, message);
      let cost = 0;
      frames.forEach((frame, i) => {
        const c = frame.length + FRAME_FLAT;
        cost += c;
        held.push({ cost: c, ends: i === frames.length - 1 ? { name, args, done } : null });
        heldBytes += c;
      });
      biggest = Math.max(biggest, cost);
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
    assets,
    sent,
    onAnswered: (h) => hooks.push(h),
    get peak() {
      return peak;
    },
    get biggest() {
      return biggest;
    },
    get closed() {
      return closed;
    },
  };
}

/**
 * `send` as the engine sends through a relay: each command counted at what the relay holds of it (as `wire.encode`
 * makes it) until its answer, waiting its turn in the engine's own pacer (`pace.ts`). `mostWaiting`: the most that
 * ever waited their turn at once.
 */
function pacedAsTheEngine(send) {
  const pacer = new P.Pacer((turn) => (turn.item(), true));
  pacer.reset(true);
  let n = 0;
  let mostWaiting = 0;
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
      mostWaiting = Math.max(mostWaiting, pacer.waiting);
    });
  return {
    send: paced,
    pacer,
    get mostWaiting() {
      return mostWaiting;
    },
  };
}

/** A PNG-typed picture of `size` bytes, each its own of a pattern seeded by `seed`. */
function picture(name, size, seed) {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 8; i < size; i++) bytes[i] = (i * 31 + seed) % 251;
  return { f: new File([bytes], name, { type: "image/png" }), bytes };
}

test("a 4 MiB wiki picture through the relay: relay pieces under the engine's budget, then wiki.asset_upload with the attachment", async () => {
  const line = relayLine();
  const engine = pacedAsTheEngine(line.send);
  const { f, bytes } = picture("release-flow.png", 4 * MiB, 3);
  const got = await A.uploadWikiImage("prj_1", f, f.name, {}, { send: engine.send });
  assert.equal(line.closed, 0, "never closed");
  assert.ok(line.peak <= P.RELAY_IN_FLIGHT, `held at most ${line.peak}`);
  assert.equal(engine.pacer.inFlight, 0, "nothing left held");
  assert.ok(line.biggest < DO_STREAM_MOST, `no message near 1 MiB: ${line.biggest}`);
  assert.ok(line.biggest <= T.relayCost(T.RELAY_CHUNK_BYTES), `each at most a relay piece: ${line.biggest}`);
  // Eight relay pieces, then one small command making it the wiki's own.
  assert.deepEqual(line.sent, [...Array(8).fill("attachment.upload"), "wiki.asset_upload"]);
  assert.match(got.asset, /^was_[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(got.alt, "release flow");
  const kept = line.assets.get(got.asset);
  assert.ok(kept.bytes.equals(Buffer.from(bytes)), "the picture arrives whole");
  assert.deepEqual([kept.filename, kept.alt, kept.project], ["release-flow.png", "release flow", "prj_1"]);
});

test("three multi-MiB wiki pictures at once, paced by the engine and taking turns: never past 1 MiB held", async () => {
  const line = relayLine();
  const engine = pacedAsTheEngine(line.send);
  const ups = [picture("a.png", 3 * MiB + 11, 1), picture("b.png", 4 * MiB - 7, 2), picture("c.png", 3.5 * MiB, 4), picture("d.png", 200 * KiB, 5)];
  const got = await Promise.all(ups.map(({ f }) => A.uploadWikiImage("prj_1", f, f.name, {}, { send: engine.send })));
  assert.equal(line.closed, 0, "never closed");
  // A piece, and at most a last small one beside it in the engine's reserve.
  assert.ok(line.peak <= P.RELAY_MESSAGE_MOST, `held at most ${line.peak}`);
  assert.ok(line.peak < DO_STREAM_MOST, `under the relay's 1 MiB: ${line.peak}`);
  assert.ok(line.biggest < DO_STREAM_MOST);
  assert.ok(engine.mostWaiting > 0, "pieces waited their turn in the engine's pacer");
  assert.equal(engine.pacer.inFlight, 0, "nothing left held");
  assert.equal(engine.pacer.waiting, 0, "nothing left waiting");
  got.forEach((g, i) => assert.ok(line.assets.get(g.asset).bytes.equals(Buffer.from(ups[i].bytes)), `${ups[i].f.name} arrives whole`));
  assert.equal(new Set(got.map((g) => g.asset)).size, 4);
});

test("the model bites: the same pictures at once, unpaced, close the line with 4029 and say it as a lost connection", async () => {
  const line = relayLine();
  const ups = [picture("a.png", 3 * MiB + 11, 1), picture("b.png", 4 * MiB - 7, 2), picture("c.png", 3.5 * MiB, 4)];
  const all = await Promise.allSettled(ups.map(({ f }) => A.uploadWikiImage("prj_1", f, f.name, {}, { send: line.send })));
  assert.equal(line.closed, 4029);
  assert.ok(all.every((r) => r.status === "rejected" && r.reason instanceof A.UploadError && /Check your connection/.test(r.reason.message)), "every picture said as a lost connection");
  assert.equal(line.sent.includes("wiki.asset_upload"), false, "never made the wiki's");
});

test("the model bites: the same 3 MiB picture whole as data_base64, as before, closes the line with 4029", async () => {
  const line = relayLine();
  const { bytes } = picture("big.png", 3 * MiB, 9);
  await assert.rejects(line.send("wiki.asset_upload", { project: "prj_1", data_base64: Buffer.from(bytes).toString("base64"), filename: "big.png", alt: "big" }), /4029/);
  assert.equal(line.closed, 4029);
});

test("stopped (the editor gone): no piece more is sent, nothing is made the wiki's, and it says nothing", async () => {
  const line = relayLine();
  const engine = pacedAsTheEngine(line.send);
  const { f } = picture("abandoned.png", 4 * MiB, 6);
  let gone = false;
  line.onAnswered((n) => {
    if (n === 2) gone = true;
  });
  await assert.rejects(A.uploadWikiImage("prj_1", f, f.name, { stopped: () => gone }, { send: engine.send }), (e) => e instanceof A.UploadStopped && !(e instanceof A.UploadError));
  const pieces = line.sent.filter((n) => n === "attachment.upload").length;
  assert.ok(pieces >= 2 && pieces < 8, `stopped after ${pieces} of 8 pieces`);
  assert.equal(line.sent.includes("wiki.asset_upload"), false, "never made the wiki's");
  assert.equal(line.assets.size, 0);
  assert.equal(line.closed, 0);
  assert.equal(engine.pacer.inFlight, 0, "nothing left held");
  // Gone before it starts: nothing at all is sent.
  const quiet = relayLine();
  await assert.rejects(A.uploadWikiImage("prj_1", picture("x.png", 2 * MiB, 1).f, "x.png", { stopped: () => true }, { send: pacedAsTheEngine(quiet.send).send }), (e) => e instanceof A.UploadStopped);
  assert.deepEqual(quiet.sent, []);
});

test("refused or lost: said in everyday words, never the hub's", async () => {
  // Not a picture the wiki keeps: refused before anything is sent.
  const line = relayLine();
  await assert.rejects(A.uploadWikiImage("prj_1", new File(["x"], "notes.txt", { type: "text/plain" }), "notes.txt", {}, { send: line.send }), (e) => e instanceof A.UploadError && /Only PNG, JPEG, WebP, GIF, AVIF or SVG/.test(e.message));
  assert.deepEqual(line.sent, []);
  // The wiki refuses it (full): its words, plainly.
  const engine = pacedAsTheEngine(line.send);
  const full = (name, args) => (name === "wiki.asset_upload" ? Promise.resolve({ ok: false, reason: "the Example wiki keeps at most 2000 pictures: reuse one `wiki_asset_list` gives" }) : engine.send(name, args));
  await assert.rejects(A.uploadWikiImage("prj_1", picture("y.png", 600 * KiB, 2).f, "y.png", {}, { send: full }), (e) => e instanceof A.UploadError && e.message === "This wiki has no room for more pictures");
  // The line drops mid-upload: said as a connection problem.
  const lost = () => Promise.reject(new Error("line closed (4029)"));
  await assert.rejects(A.uploadWikiImage("prj_1", picture("z.png", 2 * MiB, 3).f, "z.png", {}, { send: lost }), (e) => e instanceof A.UploadError && e.message === "The picture didn’t upload. Check your connection and try again.");
});

test("a file's name made one the hub keeps before anything is sent: nothing invisible, at most 255 bytes, its extension kept", async () => {
  const line = relayLine();
  const names = [];
  const noting = (name, args) => {
    // A piece between the first and the last names nothing.
    const said = name === "wiki.asset_upload" ? args.filename : args.name;
    if (said !== undefined) names.push(said);
    return line.send(name, args);
  };
  // A right-to-left mark and a joiner, as a name dropped from a chat app may carry: taken out, sent as the hub keeps it.
  const { f } = picture("team\u200F photo\u200D.png", 300 * KiB, 7);
  const got = await A.uploadWikiImage("prj_1", f, f.name, {}, { send: noting });
  assert.ok(names.length >= 2);
  assert.deepEqual([...new Set(names)], ["team photo.png"], "every message that names it names it cleaned");
  assert.deepEqual([line.assets.get(got.asset).filename, got.alt], ["team photo.png", "team photo"]);
  // Too long in a script of two bytes a letter: cut to 255 bytes, the extension kept.
  const long = picture("ж".repeat(200) + ".png", 1 * KiB, 8).f;
  const kept = await A.uploadWikiImage("prj_1", long, long.name, {}, { send: noting });
  const filename = line.assets.get(kept.asset).filename;
  assert.equal(filename, "ж".repeat(125) + ".png");
  assert.ok(new TextEncoder().encode(filename).length <= 255);
  // Nothing left of its name: a plain one of its own.
  const blank = picture("\u200B\u2066.png", 1 * KiB, 9).f;
  const plain = await A.uploadWikiImage("prj_1", blank, blank.name, {}, { send: line.send });
  assert.equal(line.assets.get(plain.asset).filename, "pasted-image.png");
  // What it refused before, it still refuses first, in the same words: nothing sent.
  const quiet = relayLine();
  await assert.rejects(A.uploadWikiImage("prj_1", new File(["x"], "notes\u200F.txt", { type: "text/plain" }), "notes\u200F.txt", {}, { send: quiet.send }), (e) => e instanceof A.UploadError && /Only PNG, JPEG, WebP, GIF, AVIF or SVG/.test(e.message));
  assert.deepEqual(quiet.sent, []);
});

test("a browser that says it is offline: a picture still goes to a hub on this computer, and none to a hub elsewhere", async () => {
  const was = ["navigator", "location", "localStorage"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true });
  const at = (origin, kept = null) => (set("location", { origin }), set("localStorage", { getItem: (k) => (k === "pill.hub" && kept ? JSON.stringify(kept) : null) }));
  const REMOTE = { url: "wss://studio.example/", device: "dev_1", token: "t" };
  const { f } = picture("a.png", 4 * KiB, 9);
  try {
    set("navigator", { onLine: false });
    for (const origin of ["http://127.0.0.1:7640", "http://localhost:7640", "http://[::1]:7640"]) {
      at(origin);
      const line = relayLine();
      assert.match((await A.uploadWikiImage("prj_1", f, f.name, {}, { send: line.send })).asset, /^was_/, origin);
      // The hub gone all the same: said as a send that failed.
      const lost = async () => Promise.reject(new Error("gone"));
      await assert.rejects(A.uploadWikiImage("prj_1", f, f.name, {}, { send: lost }), (e) => e instanceof A.UploadError && e.message === "The picture didn’t upload. Check your connection and try again.");
    }
    for (const [origin, kept] of [["https://studio.example", null], ["https://app.pill.link", REMOTE], ["https://localhost", REMOTE], ["capacitor://localhost", REMOTE], ["http://127.0.0.1:7640", REMOTE]]) {
      at(origin, kept);
      let sent = 0;
      await assert.rejects(A.uploadWikiImage("prj_1", f, f.name, {}, { send: async () => (sent++, { ok: false }) }), (e) => e instanceof A.UploadError && /^You’re offline\./.test(e.message), origin);
      assert.equal(sent, 0, `${origin}: nothing sent`);
    }
    set("navigator", { onLine: true });
    at("https://studio.example");
    assert.ok((await A.uploadWikiImage("prj_1", f, f.name, {}, { send: relayLine().send })).asset);
  } finally {
    for (const [k, d] of was) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
  }
});
