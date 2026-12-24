// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of the sync client's codecs: a frame read
// from JSON (`frames.ts`), a frame on the line (`wire.ts`), a list snapshot folded with its deltas (`protocol.ts`) and
// the digest of a copy's rows (`digest.ts`). Each rule holds for every input drawn: frames of every kind
// `HUB_FIELDS` and `CLIENT_FIELDS` know written read back as themselves with what the reader does not know dropped, and
// a kind it does not know (a prototype's name among them) reads as `unknown` without throwing; a message off the line
// reads as its frame or is refused with `LineError`, never anything else; folding deltas is the same as folding their
// composition, a snapshot's diff folds into it, and a member keyed `__proto__` stays a member; the digest is the same
// whatever the order of rows and fields, moves with any row, kind or key that does, and no `\u0001` or newline in a
// kind or key makes two sets of rows one. A failure
// shrinks to a minimal input and prints a `PBT_REPLAY=tpbt2_…` command that reruns it alone. No hub, no stand-in, no
// browser: `npm run test:pbt`.

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { test } from "node:test";

import { gen, property } from "@anomaly/tear/pbt";
import type { Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { deflateSync } from "fflate";

import { CLIENT_FIELDS, FLAG_BINARY, FLAG_DEFLATE, HUB_FIELDS, VERSION, readClient, readHub, writeFrame } from "../src/frames.js";
import type { ClientFrame, HubFrame, Json, Row } from "../src/frames.js";
import { LineError, base64Of, bytesOf, decodeSync } from "../src/wire.js";
import { foldPicks, isPicksDelta } from "../src/protocol.js";
import type { Picks, PicksDelta, ToPage, ToWorker } from "../src/protocol.js";
import { Engine } from "../src/engine.js";
import { Pill } from "../src/client.js";
import type { Port } from "../src/client.js";
import { placeOf } from "../src/copy.js";
import { canonical, digest } from "../src/digest.js";

const encoder = new TextEncoder();

// ------------------------------------------------------------------ helpers

/** A frame as an object: its kind and its fields. */
type Obj = { t: string } & Record<string, unknown>;

/** `o` without the fields drawn as `undefined`: what JSON would carry (and what a reader gives back). */
function defined<T extends Record<string, unknown>>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as T;
}

/** A field drawn or left out. */
function opt<T>(g: Gen<T>): Gen<T | undefined> {
  return gen.option(g, { nil: undefined });
}

/** Bytes after the two header bytes. */
function message(flags: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(2 + body.length);
  out[0] = VERSION;
  out[1] = flags;
  out.set(body, 2);
  return out;
}

/** A binary message (`FLAG_BINARY`): the JSON's length (u32, big-endian), the JSON, then `tail` as it is. */
function binaryMessage(json: Uint8Array, tail: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(6 + json.length + tail.length);
  out[0] = VERSION;
  out[1] = FLAG_BINARY;
  new DataView(out.buffer).setUint32(2, json.length);
  out.set(json, 6);
  out.set(tail, 6 + json.length);
  return out;
}

/** `length` bytes from a seed (xorshift32): long inputs without drawing each byte. */
function seeded(seed: number, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  let x = seed | 0 || 0x2545f491;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

/** Runs `read`: it reads, or it throws `LineError`. Any other throw (TypeError, RangeError, SyntaxError) fails. */
function readsOrLineError(read: () => unknown, what: string): "read" | "refused" {
  try {
    read();
    return "read";
  } catch (e) {
    assert.ok(e instanceof LineError, `${what}: threw ${(e as Error)?.constructor?.name}: ${(e as Error)?.message}, not LineError`);
    return "refused";
  }
}

// ------------------------------------------------------------------ generators

/** A field name: never one a reader knows (those are snake_case words), never a prototype's. */
const name = gen.string({ charset: "alphanumeric", maxLength: 6 });
const leaf: Gen<Json> = gen.oneOf(gen.constant(null), gen.bool(), gen.int({ min: -1_000_000, max: 1_000_000 }), gen.string({ maxLength: 8 }));
const json: Gen<Json> = gen.recursive(leaf, (self) => gen.oneOf(gen.array(self, { maxLength: 3 }), gen.dictionary(name, self, { maxLength: 3 })), { maxDepth: 3 });
const row: Gen<Row> = gen.dictionary(name, json, { maxLength: 4 });
const n = gen.int({ min: 0, max: 2 ** 31 });
const text = gen.string({ maxLength: 12 });

/** A piece with only the fields `readPiece` keeps. */
const piece: Gen<Obj> = gen
  .record({
    seq: n,
    first: opt(n),
    at: n,
    block: n,
    open: opt(gen.bool()),
    entry: opt(row),
    turn: opt(row),
    ask: opt(row),
    retract: opt(json),
    sent_seq: opt(n),
  })
  .map((p) => defined(p) as unknown as Obj);

/** A hello's `have`, with only the fields `readClient` keeps. */
const have: Gen<Record<string, unknown>> = gen.record({ core: opt(n), open: opt(n), threads: opt(n) }).map((h) => defined(h));

/**
 * The fields a reader reads into rather than keeping as they are, by kind: a `pieces` frame's pieces, a `piece` frame's
 * piece and a hello's `have` are drawn as what the reader keeps of them. Every other field of every kind is any JSON.
 */
const NESTED: Readonly<Record<string, Readonly<Record<string, Gen<unknown>>>>> = {
  pieces: { pieces: gen.array(piece, { maxLength: 3 }) },
  piece: { p: piece },
  hello: { have },
};

/** Kinds of a table (`HUB_FIELDS`, `CLIENT_FIELDS`), each frame with every known field drawn or left out. */
function framesOf(table: Readonly<Record<string, readonly string[]>>): Gen<Obj> {
  const kinds = Object.keys(table).sort();
  const branches: Gen<Record<string, unknown>>[] = kinds.map((t) =>
    gen.record({ t: gen.constant(t), ...Object.fromEntries(table[t]!.map((f) => [f, opt((NESTED[t]?.[f] as Gen<Json> | undefined) ?? json)])) }),
  );
  return gen.oneOf(branches).map((f) => defined(f) as Obj);
}

/** Hub frames of every kind `HUB_FIELDS` knows (a kind added there is drawn here at once), with only known fields. */
const hubFrame: Gen<Obj> = framesOf(HUB_FIELDS);

/** Client frames of every kind `CLIENT_FIELDS` knows, with only known fields. */
const clientFrame: Gen<Obj> = framesOf(CLIENT_FIELDS);

/** Fields no reader knows: every name starts `zz`. */
const extras: Gen<Record<string, Json>> = gen.dictionary(name.map((s) => `zz${s}`), json, { minLength: 1, maxLength: 3 });

/** `frame` with `more` added, at the top and in each nested object a reader cuts too (a piece, a hello's `have`). */
function noisy(frame: Obj, more: Record<string, Json>): Obj {
  const out: Obj = { ...frame, ...more };
  if (Array.isArray(frame.pieces)) out.pieces = (frame.pieces as Obj[]).map((p) => ({ ...p, ...more }));
  if (frame.t === "piece" && frame.p) out.p = { ...(frame.p as Obj), ...more };
  if (frame.t === "hello" && frame.have) out.have = { ...(frame.have as Record<string, unknown>), ...more };
  return out;
}

// ------------------------------------------------------------------ frames.ts

propTest(
  "readHub: a hub frame written and parsed reads back as itself, and fields it does not know are dropped (pieces' too)",
  property(hubFrame, extras, (frame, more, cx) => {
    cx.collect(frame.t);
    assert.deepEqual(readHub(JSON.parse(writeFrame(frame as unknown as HubFrame))), frame, `${frame.t} round-trips`);
    assert.deepEqual(readHub(noisy(frame, more)), frame, `${frame.t} drops fields it does not know`);
    assert.deepEqual(readHub(JSON.parse(JSON.stringify(noisy(frame, more)))), frame, `${frame.t} drops them off JSON too`);
  }),
);

propTest(
  "readClient: a client frame written and parsed reads back as itself, and fields it does not know are dropped (a hello's `have` too)",
  property(clientFrame, extras, (frame, more, cx) => {
    cx.collect(frame.t);
    assert.deepEqual(readClient(JSON.parse(writeFrame(frame as unknown as ClientFrame))), frame, `${frame.t} round-trips`);
    assert.deepEqual(readClient(noisy(frame, more)), frame, `${frame.t} drops fields it does not know`);
  }),
);

/** One frame of kind `t` with every field of `fields` set (nested ones as the reader keeps them): `i` varies values. */
function fullFrame(t: string, fields: readonly string[], i: number): Obj {
  const out: Obj = { t };
  fields.forEach((f, j) => {
    const nested = { pieces: [{ seq: i, at: j, block: 1, open: true, entry: { a: i } }], p: { seq: j, at: i, block: 2, sent_seq: 3 }, have: { core: i, open: j, threads: 1 } };
    const known = NESTED[t] && f in NESTED[t]! ? nested[f as keyof typeof nested] : undefined;
    out[f] = known ?? [{ i, j, f }, `${t}.${f}`, null, -j, true][j % 5]!;
  });
  return out;
}

test("readHub/readClient: every kind in HUB_FIELDS and CLIENT_FIELDS, every field set, round-trips and drops fields it does not know", () => {
  const tables = [
    ["hub", HUB_FIELDS, (o: unknown) => readHub(o) as unknown] as const,
    ["client", CLIENT_FIELDS, (o: unknown) => readClient(o) as unknown] as const,
  ];
  for (const [side, table, read] of tables) {
    const kinds = Object.keys(table);
    assert.ok(kinds.length >= (side === "hub" ? 48 : 14), `${side}: ${kinds.length} kinds`);
    for (const t of kinds) {
      const frame = fullFrame(t, table[t as keyof typeof table] as readonly string[], kinds.indexOf(t));
      assert.deepEqual(read(JSON.parse(writeFrame(frame as unknown as HubFrame))), frame, `${side} ${t} round-trips`);
      assert.deepEqual(read(noisy(frame, { zzone: 1, zztwo: [2] })), frame, `${side} ${t} drops fields it does not know`);
    }
  }
});

/** Names on `Object.prototype`: a lookup by kind that is not an own-key check finds them. */
const PROTOTYPE_NAMES = [
  "toString",
  "constructor",
  "__proto__",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__lookupGetter__",
] as const;

propTest(
  "readHub/readClient: a kind neither knows (any string, a prototype's name among them) reads as exactly { t: 'unknown' }, without throwing",
  property(gen.oneOf(gen.constantFrom(...PROTOTYPE_NAMES), gen.string({ maxLength: 16 })), row, (t, rest, cx) => {
    cx.collect((PROTOTYPE_NAMES as readonly string[]).includes(t) ? "prototype name" : "any string");
    const source = { ...rest, t };
    const parsed: unknown = JSON.parse(JSON.stringify(source));
    if (!Object.hasOwn(HUB_FIELDS, t)) {
      assert.deepEqual(readHub(source), { t: "unknown" }, `readHub, t = ${JSON.stringify(t)}`);
      assert.deepEqual(readHub(parsed), { t: "unknown" }, `readHub off JSON, t = ${JSON.stringify(t)}`);
    }
    if (!Object.hasOwn(CLIENT_FIELDS, t)) {
      assert.deepEqual(readClient(source), { t: "unknown" }, `readClient, t = ${JSON.stringify(t)}`);
      assert.deepEqual(readClient(parsed), { t: "unknown" }, `readClient off JSON, t = ${JSON.stringify(t)}`);
    }
  }),
);

propTest(
  "readHub/readClient: anything but an object with a string `t` (null, a number, a string, an array, a `t` not a string) reads as unknown",
  property(
    gen.oneOf(
      gen.constant(null),
      gen.constant(undefined),
      gen.bool(),
      gen.int({ min: -1_000_000, max: 1_000_000 }),
      gen.string({ maxLength: 12 }),
      gen.array(json, { maxLength: 4 }),
      gen.record({ t: gen.oneOf(gen.constant(null), gen.bool(), n, gen.array(leaf, { maxLength: 2 }), row), n }),
    ),
    (source) => {
      assert.deepEqual(readHub(source), { t: "unknown" }, `readHub(${JSON.stringify(source)})`);
      assert.deepEqual(readClient(source), { t: "unknown" }, `readClient(${JSON.stringify(source)})`);
    },
  ),
);

// ------------------------------------------------------------------ wire.ts

propTest(
  "decodeSync: a hub frame's JSON after [1, 0], or deflated after [1, FLAG_DEFLATE], reads as readHub reads it, with its sizes",
  property(hubFrame, gen.int({ min: 0, max: 9 }), gen.bool(), (frame, level, binary, cx) => {
    cx.collect(frame.t);
    const body = encoder.encode(writeFrame(frame as unknown as HubFrame));
    const plain = decodeSync(message(0, body), undefined, binary);
    assert.deepEqual(plain.frame, frame, "plain");
    assert.equal(plain.wire, body.length + 2, "plain: wire bytes");
    assert.equal(plain.json, body.length, "plain: JSON bytes");

    const deflated = message(FLAG_DEFLATE, deflateSync(body, { level: level as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }));
    const read = decodeSync(deflated, undefined, binary);
    assert.deepEqual(read.frame, frame, "deflated");
    assert.equal(read.wire, deflated.length, "deflated: wire bytes");
    assert.equal(read.json, body.length, "deflated: JSON (inflated) bytes");
    // An ArrayBuffer reads the same as its bytes.
    assert.deepEqual(decodeSync(deflated.buffer, undefined, binary).frame, frame, "from an ArrayBuffer");
  }),
);

propTest(
  "decodeSync: `most` bounds what a deflated message inflates to: its JSON's exact size reads, one byte less is LineError",
  property(hubFrame, gen.int({ min: 0, max: 9 }), (frame, level) => {
    const body = encoder.encode(writeFrame(frame as unknown as HubFrame));
    const deflated = message(FLAG_DEFLATE, deflateSync(body, { level: level as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }));
    assert.deepEqual(decodeSync(deflated, body.length).frame, frame, `most = ${body.length}, the JSON's size`);
    assert.throws(() => decodeSync(deflated, body.length - 1), LineError, `most = ${body.length - 1}`);
    assert.throws(() => decodeSync(deflated, 0), LineError, "most = 0");
  }),
);

/** A read's answer as an object: what a binary message's bytes are put in. */
const answer = gen.dictionary(name, json, { maxLength: 4 });

propTest(
  "decodeSync: a binary read_got (FLAG_BINARY) reads on a binary line with its bytes as `answer.bytes`, and is LineError on any other",
  property(n, answer, gen.int({ min: 0, max: 0x7fffffff }), gen.oneOf(gen.int({ min: 0, max: 64 }), gen.int({ min: 0, max: 8192 })), (req, ans, seed, size, cx) => {
    cx.collect(size === 0 ? "no bytes" : "bytes");
    const tail = seeded(seed, size);
    const head = encoder.encode(JSON.stringify({ t: "read_got", req, answer: ans, zzextra: 1 }));
    const bin = binaryMessage(head, tail);
    const read = decodeSync(bin, undefined, true);
    assert.deepEqual(read.frame, { t: "read_got", req, answer: { ...ans, bytes: tail } }, "the frame, its bytes in its answer");
    assert.equal(read.wire, bin.length, "wire bytes");
    assert.equal(read.json, head.length, "JSON bytes");
    assert.throws(() => decodeSync(bin), LineError, "a binary message on a line that did not say binary_bytes");
    assert.throws(() => decodeSync(bin, undefined, false), LineError, "binary = false");
  }),
);

propTest(
  "decodeSync: a binary files piece (FLAG_BINARY) reads on a binary line with its bytes as `piece.bytes`, and is LineError on any other",
  property(n, answer, gen.int({ min: 0, max: 0x7fffffff }), gen.oneOf(gen.int({ min: 0, max: 64 }), gen.int({ min: 0, max: 8192 })), (req, piece, seed, size, cx) => {
    cx.collect(size === 0 ? "no bytes" : "bytes");
    const tail = seeded(seed, size);
    const head = encoder.encode(JSON.stringify({ t: "files", req, piece }));
    const bin = binaryMessage(head, tail);
    const read = decodeSync(bin, undefined, true);
    assert.deepEqual(read.frame, { t: "files", req, piece: { ...piece, bytes: tail } }, "the frame, its bytes in its piece");
    assert.equal(read.json, head.length, "JSON bytes");
    assert.throws(() => decodeSync(bin), LineError, "a binary message on a line that did not say binary_bytes");
  }),
);

propTest(
  "decodeSync: a binary message whose JSON is not a read's answer object, or whose length runs past its end, is LineError",
  property(
    gen.oneOf(
      // A file's piece as an object takes bytes too (`files` with `piece`); a page alone, or a piece that is no object, does not.
      hubFrame.filter((f) => f.t !== "read_got" && !(f.t === "files" && typeof f.piece === "object" && f.piece !== null && !Array.isArray(f.piece))),
      gen.record({ t: gen.constant("read_got"), req: n, answer: gen.oneOf(leaf, gen.array(json, { maxLength: 3 })) }),
      gen.record({ t: gen.constant("files"), req: n }),
    ),
    gen.bytes({ maxLength: 32 }),
    gen.int({ min: 1, max: 64 }),
    (frame, tail, over) => {
      const head = encoder.encode(JSON.stringify(frame));
      assert.throws(() => decodeSync(binaryMessage(head, tail), undefined, true), LineError, `${frame.t} with bytes after it`);
      // The JSON's length says more than the message holds.
      const long = binaryMessage(head, tail);
      new DataView(long.buffer).setUint32(2, head.length + tail.length + over);
      assert.throws(() => decodeSync(long, undefined, true), LineError, "the JSON runs past the end");
      // Cut inside its header.
      assert.throws(() => decodeSync(long.subarray(0, Math.min(5, over)), undefined, true), LineError, "under 6 bytes");
    },
  ),
);

propTest(
  "decodeSync: any bytes (headers biased to the known ones) read as a frame or throw LineError, never another error",
  property(
    gen.oneOf(
      gen.tuple(gen.constant(VERSION), gen.constantFrom(0, FLAG_DEFLATE, FLAG_BINARY, FLAG_DEFLATE | FLAG_BINARY, 0x80)),
      gen.tuple(gen.int({ min: 0, max: 255 }), gen.int({ min: 0, max: 255 })),
    ),
    gen.bytes({ maxLength: 96 }),
    gen.bool(),
    gen.oneOf(gen.int({ min: 0, max: 64 }), gen.constant(16 * 1024 * 1024)),
    ([version, flags], body, binary, most, cx) => {
      const bytes = new Uint8Array(2 + body.length);
      bytes[0] = version;
      bytes[1] = flags;
      bytes.set(body, 2);
      cx.collect(readsOrLineError(() => decodeSync(bytes, most, binary), "random bytes"));
      // Cut to fewer than 2 bytes.
      assert.throws(() => decodeSync(bytes.subarray(0, Math.min(1, body.length)), most, binary), LineError, "under 2 bytes");
    },
  ),
);

propTest(
  "decodeSync: a real message cut short, with a bit flipped or with bytes added, reads as a frame or throws LineError, never another error",
  property(
    hubFrame,
    gen.constantFrom("plain", "deflate", "binary"),
    gen.constantFrom("cut", "flip", "append"),
    gen.int({ min: 0, max: 1 << 20 }),
    gen.int({ min: 0, max: 7 }),
    gen.bytes({ minLength: 1, maxLength: 16 }),
    (frame, form, fault, at, bit, garbage, cx) => {
      const body = encoder.encode(writeFrame(frame as unknown as HubFrame));
      const good =
        form === "plain"
          ? message(0, body)
          : form === "deflate"
            ? message(FLAG_DEFLATE, deflateSync(body))
            : binaryMessage(encoder.encode(JSON.stringify({ t: "read_got", req: 1, answer: { frame } })), garbage);
      let bad: Uint8Array;
      if (fault === "cut") bad = good.subarray(0, at % good.length);
      else if (fault === "flip") {
        bad = good.slice();
        const i = at % bad.length;
        bad[i] = bad[i]! ^ (1 << bit);
      } else {
        bad = new Uint8Array(good.length + garbage.length);
        bad.set(good);
        bad.set(garbage, good.length);
      }
      cx.collect(`${form} ${fault}`);
      readsOrLineError(() => decodeSync(bad, undefined, form === "binary"), `${form} ${fault}`);
    },
  ),
);

propTest(
  "base64Of: the same text as Buffer's base64, on the runtime's own path and on the piecewise one (past 32 KiB pieces too)",
  property(
    gen.oneOf(gen.int({ min: 0, max: 70 }), gen.int({ min: 0x8000 - 3, max: 0x8000 + 3 }), gen.int({ min: 0, max: 70_000 })),
    gen.int({ min: 0, max: 0x7fffffff }),
    (size, seed) => {
      const bytes = seeded(seed, size);
      const want = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("base64");
      assert.equal(base64Of(bytes), want, `${size} bytes`);
      // The piecewise path, as on a runtime without Uint8Array.prototype.toBase64.
      const bare = bytes.slice();
      Object.defineProperty(bare, "toBase64", { value: undefined });
      assert.equal(base64Of(bare), want, `${size} bytes, piecewise`);
    },
  ),
);

propTest(
  "bytesOf: a command's `data` when it is a Uint8Array (that very array), null for any other data, args or frame",
  property(
    gen.bytes({ maxLength: 64 }),
    text,
    gen.oneOf(gen.constant(undefined), leaf, gen.array(leaf, { maxLength: 2 }), row),
    clientFrame.filter((f) => f.t !== "cmd"),
    (data, id, other, notCmd) => {
      const cmd = (args: unknown) => ({ t: "cmd", id, name: "attachment.upload", args }) as unknown as ClientFrame;
      assert.equal(bytesOf(cmd({ name: id, data })), data, "the command's own bytes");
      assert.equal(bytesOf(cmd({ data: other })), null, "data that is not bytes");
      assert.equal(bytesOf(cmd(other)), null, "args that are not an object with data");
      assert.equal(bytesOf(cmd(data)), null, "args that are bytes themselves");
      assert.equal(bytesOf({ ...notCmd, args: { data } } as unknown as ClientFrame), null, `${notCmd.t} is not a command`);
    },
  ),
);

// ------------------------------------------------------------------ protocol.ts

/** A handful of member keys, so deltas often touch the same members. */
const member = gen.constantFrom("a", "b", "c", "d", "e");
const order = gen.uniqueArray(member, { maxLength: 5 });
const picked = gen.dictionary(member, row, { maxLength: 5 });
const picks: Gen<Picks> = gen.record({ keys: order, picked });
const delta: Gen<PicksDelta> = gen
  .record({ keys: opt(order), picked, gone: opt(gen.array(member, { maxLength: 3 })) })
  .map((d) => defined({ since: true as const, ...d }));
const maybePicks: Gen<Picks | undefined> = gen.option(picks, { nil: undefined });

/** Two deltas as one: the later order, every member that left either time, and the later fields over the earlier. */
function compose(d1: PicksDelta, d2: PicksDelta): PicksDelta {
  const gone2 = new Set(d2.gone ?? []);
  const kept = Object.fromEntries(Object.entries(d1.picked).filter(([k]) => !gone2.has(k)));
  return defined({ since: true as const, keys: d2.keys ?? d1.keys, picked: { ...kept, ...d2.picked }, gone: [...(d1.gone ?? []), ...(d2.gone ?? [])] });
}

/** The delta from one snapshot to another: the new order, the members whose fields differ, those that left. */
function diff(from: Picks | undefined, to: Picks): PicksDelta {
  const before = from?.picked ?? {};
  const changed: Record<string, Row> = {};
  for (const [k, r] of Object.entries(to.picked)) if (!(Object.hasOwn(before, k) && isDeepStrictEqual(before[k], r))) changed[k] = r;
  return { since: true, keys: to.keys, picked: changed, gone: Object.keys(before).filter((k) => !Object.hasOwn(to.picked, k)) };
}

propTest(
  "foldPicks: folding two deltas one after the other is folding their composition (with or without a snapshot first)",
  property(maybePicks, delta, delta, (prev, d1, d2) => {
    assert.deepEqual(foldPicks(foldPicks(prev, d1), d2), foldPicks(prev, compose(d1, d2)));
  }),
);

propTest(
  "foldPicks: idempotent (the same delta twice is the delta once), and neither the snapshot nor the delta is changed",
  property(maybePicks, delta, (prev, d) => {
    const prevBefore = structuredClone(prev);
    const dBefore = structuredClone(d);
    const once = foldPicks(prev, d);
    assert.deepEqual(foldPicks(once, d), once, "twice is once");
    assert.deepEqual(prev, prevBefore, "the snapshot is not changed");
    assert.deepEqual(d, dBefore, "the delta is not changed");
    assert.deepEqual(once.keys, d.keys ?? prev?.keys ?? [], "the delta's order, else the snapshot's");
  }),
);

propTest(
  "foldPicks: a snapshot's diff from the one before folds into it exactly (from nothing too)",
  property(maybePicks, picks, (from, to) => {
    assert.deepEqual(foldPicks(from, diff(from, to)), to);
  }),
);

propTest(
  "foldPicks: a reorder alone (no fields, none gone) keeps the snapshot's very `picked`, in the new order",
  property(picks, order, gen.bool(), (prev, keys, emptyGone) => {
    const d: PicksDelta = emptyGone ? { since: true, keys, picked: {}, gone: [] } : { since: true, keys, picked: {} };
    const folded = foldPicks(prev, d);
    assert.equal(folded.picked, prev.picked, "the same object, not a copy");
    assert.deepEqual(folded.keys, keys);
  }),
);

propTest(
  "isPicksDelta: every delta (off JSON too) is one; a whole snapshot, an array, null and plain values are not, nor is `since` not true",
  property(delta, picks, gen.oneOf(leaf, gen.array(json, { maxLength: 3 }), gen.constant(undefined)), gen.oneOf(leaf, gen.constant(undefined)), (d, snap, other, since) => {
    assert.equal(isPicksDelta(d), true, "a delta");
    assert.equal(isPicksDelta(JSON.parse(JSON.stringify(d))), true, "a delta off JSON");
    assert.equal(isPicksDelta(snap), false, "a snapshot");
    assert.equal(isPicksDelta(other), false, `${JSON.stringify(other)}`);
    assert.equal(isPicksDelta(Object.assign([], { since: true })), false, "an array with since");
    if (since !== true) assert.equal(isPicksDelta({ ...d, since }), false, `since = ${JSON.stringify(since)}`);
  }),
);

/** Member keys a plain object treats specially when set (`__proto__`) or finds on its prototype. */
const hostile = gen.constantFrom("a", "b", "__proto__", "constructor", "toString", "hasOwnProperty", "valueOf");

/**
 * An object off JSON with `entries` as its own fields, in order (a later key over an earlier), as the page gets a
 * snapshot's `picked`: JSON.parse makes `__proto__` an own field, which an object literal or `o[k] = v` would not.
 */
function fromJson(entries: [string, Row][]): Record<string, Row> {
  return JSON.parse("{" + entries.map(([k, r]) => JSON.stringify(k) + ":" + JSON.stringify(r)).join(",") + "}") as Record<string, Row>;
}

/** What folding gives, worked out in a Map: the earlier members but those gone, then the delta's over them. */
function foldModel(prev: [string, Row][] | undefined, picked: [string, Row][], gone: string[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const [k, r] of prev ?? []) out.set(k, r);
  for (const k of gone) out.delete(k);
  for (const [k, r] of picked) out.set(k, r);
  return out;
}

const entries = gen.array(gen.tuple(hostile, row), { maxLength: 5 });

propTest(
  "foldPicks: a member keyed __proto__ (or constructor, toString…) is a member like any other: its own field, never the snapshot's prototype",
  property(gen.option(entries, { nil: undefined }), entries, gen.array(hostile, { maxLength: 3 }), gen.option(gen.uniqueArray(hostile, { maxLength: 4 }), { nil: undefined }), (prevEntries, deltaEntries, gone, keys, cx) => {
    const prev: Picks | undefined = prevEntries === undefined ? undefined : { keys: [], picked: fromJson(prevEntries) };
    const d: PicksDelta = defined({ since: true as const, keys, picked: fromJson(deltaEntries), gone: gone.length ? gone : undefined });
    const touched = [...(prevEntries ?? []), ...deltaEntries].some(([k]) => k === "__proto__");
    cx.collect(touched ? "__proto__ among the members" : "no __proto__");
    const folded = foldPicks(prev, d);
    const changed = deltaEntries.length > 0 || gone.length > 0;
    const want = prev && !changed ? new Map(Object.entries(prev.picked)) : foldModel(prevEntries ? Object.entries(fromJson(prevEntries)) : undefined, Object.entries(fromJson(deltaEntries)), gone);
    assert.equal(Object.getPrototypeOf(folded.picked), Object.prototype, "the snapshot's prototype is still Object.prototype");
    assert.deepEqual(new Map(Object.entries(folded.picked)), want, "every member an own field, with its fields");
    for (const k of want.keys()) assert.ok(Object.hasOwn(folded.picked, k), `${k} is an own field`);
    assert.equal(Object.keys(folded.picked).length, want.size, "and nothing else");
    assert.equal(({} as Record<string, unknown>).polluted, undefined, "Object.prototype untouched");
    // Off JSON again (as the page's structured clone would hand it on), the same snapshot.
    assert.deepEqual(new Map(Object.entries(JSON.parse(JSON.stringify(folded.picked)) as Record<string, Row>)), want, "through JSON");
  })
    // Found by review: `Object.assign` set a delta's `__proto__` member as the snapshot's prototype, so it was no member.
    .example([undefined, [["__proto__", { polluted: 1 }]], [], undefined])
    .example([[["a", { x: 1 }]], [["__proto__", { polluted: 2 }], ["b", { y: 2 }]], ["a"], ["b", "__proto__"]])
    .example([[["__proto__", { polluted: 3 }]], [["a", { x: 1 }]], [], undefined]),
);

test("foldPicks on the production path: the worker's snapshot and delta with a member keyed __proto__ cross structuredClone (a MessageChannel) as members, Object.prototype untouched", async () => {
  // The worker builds `picked` (Engine.picksOf, Engine.picksDelta), a MessageChannel clones it to the page, and the
  // page's Pill folds the delta (foldPicks). Set with `picked[key] = p`, a `__proto__` member became the object's
  // prototype, which structuredClone drops: the page never saw it, nor any change to it.
  const until = async (ok: () => boolean, what: string) => {
    for (const end = Date.now() + 5_000; !ok(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) assert.fail(`${what} did not come`);
  };
  const channel = new MessageChannel();
  const posted: ToPage[] = [];
  const engine = new Engine({ url: "ws://127.0.0.1:9/", token: "t", offline: true, post: (m) => (posted.push(m), channel.port1.postMessage(m)) });
  channel.port1.onmessage = (e: MessageEvent) => engine.handle(e.data as ToWorker);
  const pill = new Pill(channel.port2 as unknown as Port);
  const spec = { kind: "thread", order: [{ field: "last_at", desc: true }] };
  try {
    await engine.start();
    const rows = engine.copy.kind("thread");
    rows.set("__proto__", { id: "__proto__", state: "warm", last_at: 3 });
    rows.set("a", { id: "a", state: "warm", last_at: 2 });
    let latest: Picks | undefined;
    let woke = 0;
    const stop = pill.watchPicks(spec, ["state"], (p) => {
      woke++;
      latest = p;
    });
    await until(() => latest?.keys.length === 2, "the first snapshot");
    assert.deepEqual(latest!.keys, ["__proto__", "a"]);
    assert.ok(Object.hasOwn(latest!.picked, "__proto__"), "whole: __proto__ is an own member on the page");
    assert.deepEqual(new Map(Object.entries(latest!.picked)), new Map([["__proto__", { state: "warm" }], ["a", { state: "warm" }]]), "whole: every member");
    assert.equal(Object.getPrototypeOf(latest!.picked), Object.prototype, "whole: the prototype is Object.prototype");

    const from = posted.length;
    const before = woke;
    rows.set("__proto__", { id: "__proto__", state: "asleep", last_at: 3 });
    (engine as unknown as { touched: Set<string> }).touched.add(placeOf("thread", "__proto__"));
    engine.flush();
    await until(() => woke > before, "the delta");
    const sent = posted.slice(from).flatMap((m) => (m.op === "values" ? m.values : []));
    assert.ok(sent.length > 0 && sent.every((v) => isPicksDelta(v.value)), "a delta was sent, so the page folded it with foldPicks");
    assert.ok(Object.hasOwn(latest!.picked, "__proto__"), "folded: __proto__ is still an own member");
    assert.deepEqual(new Map(Object.entries(latest!.picked)), new Map([["__proto__", { state: "asleep" }], ["a", { state: "warm" }]]), "folded: the change came");
    assert.equal(Object.getPrototypeOf(latest!.picked), Object.prototype, "folded: the prototype is Object.prototype");
    assert.equal(({} as Record<string, unknown>).state, undefined, "Object.prototype untouched");
    stop();
  } finally {
    engine.stop();
    channel.port1.close();
    channel.port2.close();
  }
});

// ------------------------------------------------------------------ digest.ts

/** `value` with every object's fields put in again in another order (rotated by `salt`, reversed when it is odd). */
function reordered(value: Json, salt: number): Json {
  if (Array.isArray(value)) return value.map((v, i) => reordered(v, salt + i));
  if (value === null || typeof value !== "object") return value;
  const keys = Object.keys(value);
  const r = keys.length > 0 ? salt % keys.length : 0;
  const fields = [...keys.slice(r), ...keys.slice(0, r)];
  if (salt & 1) fields.reverse();
  const out: { [key: string]: Json } = {};
  for (const k of fields) out[k] = reordered(value[k]!, salt >>> 1);
  return out;
}

/** Kinds and keys of letters and digits (those with `\u0001`, newlines and quotes are `awkward`, below). */
const kind = gen.oneOf(gen.constantFrom("thread", "item", "notice", "board"), gen.string({ charset: "alphanumeric", minLength: 1, maxLength: 6 }));
const key = gen.string({ charset: "alphanumeric", minLength: 1, maxLength: 6 });
const triple = gen.tuple(kind, key, row);
const salt = gen.int({ min: 0, max: 1 << 20 });

propTest(
  "digest: the same for the rows in any order, each with its fields (nested too) in any order; `rows` is how many were given",
  property(gen.array(triple, { maxLength: 8 }), gen.array(gen.int({ min: 0, max: 1000 }), { maxLength: 8 }), salt, (rows, ranks, s) => {
    const perm = rows.map((_, i) => i).sort((a, b) => (ranks[a] ?? a) - (ranks[b] ?? b) || a - b);
    const moved = perm.map((i): [string, string, Row] => {
      const [k, id, r] = rows[i]!;
      return [k, id, reordered(r, s + i) as Row];
    });
    const want = digest(rows);
    assert.equal(want.rows, rows.length, "rows counted");
    assert.deepEqual(digest(moved), want, "reordered rows and fields");
    assert.deepEqual(digest(moved.reverse()), want, "reversed");
    assert.match(want.digest, /^[0-9a-f]{16}$/, "16 hex digits");
  }),
);

propTest(
  "canonical: a JSON value's canonical text parses back to it, and does not depend on the order its fields were put in",
  property(json, salt, (value, s) => {
    const text = canonical(value);
    assert.deepEqual(JSON.parse(text), value, "parses back");
    assert.equal(canonical(reordered(value, s)), text, "field order");
  }),
);

propTest(
  "digest: changes when one row's kind, key or a field's value changes, or a row is dropped or given twice",
  property(gen.array(triple, { minLength: 1, maxLength: 6 }), gen.int({ min: 0, max: 1000 }), gen.constantFrom("kind", "key", "value", "drop", "twice"), (rows, at, change, cx) => {
    cx.collect(change);
    const i = at % rows.length;
    const [k, id, r] = rows[i]!;
    const fields = Object.keys(r);
    const f = fields[at % Math.max(1, fields.length)];
    const replaced = (t: [string, string, Row]) => rows.map((x, j) => (j === i ? t : x));
    const changed =
      change === "kind"
        ? replaced([`${k}x`, id, r])
        : change === "key"
          ? replaced([k, `${id}x`, r])
          : change === "value"
            ? replaced([k, id, f === undefined ? { ...r, a: 0 } : { ...r, [f]: [r[f]!] }])
            : change === "drop"
              ? rows.filter((_, j) => j !== i)
              : [...rows, rows[i]!];
    const before = digest(rows);
    const after = digest(changed);
    assert.equal(after.rows, changed.length, "rows counted");
    assert.notEqual(after.digest, before.digest, `${change} of row ${i}`);
  }),
);

/** Kinds and keys from letters and the characters a line is built of: `\u0001`, a newline, a quote and a backslash. */
const awkward = gen.stringOf(gen.constantFrom("a", "b", "\u0001", "\n", '"', "\\", "{}"), { maxLength: 5 });
const awkwardRow = gen.tuple(awkward, awkward, gen.oneOf(gen.constant({}), row));

/** What a digest must tell apart: the rows as a multiset of (kind, key, canonical row), in a text of their own. */
function multiset(rows: [string, string, Row][]): string {
  return JSON.stringify(rows.map(([k, id, r]) => JSON.stringify([k, id, canonical(r)])).sort());
}

propTest(
  "digest: rows whose kinds and keys hold \\u0001, newlines and quotes digest alike exactly when they are the same rows (no delimiter collision)",
  property(gen.array(awkwardRow, { maxLength: 4 }), gen.array(awkwardRow, { maxLength: 4 }), gen.int({ min: 0, max: 8 }), (left, right, cut, cx) => {
    const a = digest(left);
    const b = digest(right);
    const same = multiset(left) === multiset(right);
    cx.collect(same ? "the same rows" : "other rows");
    assert.equal(a.digest === b.digest, same, `${JSON.stringify(left)} vs ${JSON.stringify(right)}`);
    // One row's kind and key split at another `\u0001` of `kind \u0001 key` (that one dropped): the very text a
    // framing that only joins with `\u0001` digests, so a raw-delimiter framing collides here; never the same row.
    if (left.length > 0) {
      const [k, id, r] = left[0]!;
      const joined = `${k}\u0001${id}`;
      const cuts: number[] = [];
      for (let i = 0; i < joined.length; i++) if (joined[i] === "\u0001") cuts.push(i);
      const at = cuts[cut % cuts.length]!;
      const moved: [string, string, Row] = [joined.slice(0, at), joined.slice(at + 1), r];
      if (moved[0] !== k || moved[1] !== id) {
        cx.collect("a kind and key split elsewhere");
        assert.notEqual(digest([moved, ...left.slice(1)]).digest, a.digest, `${JSON.stringify([k, id])} vs ${JSON.stringify(moved.slice(0, 2))}`);
      }
    }
  })
    // Found by review: kind "a\u0001b", key "c" and kind "a", key "b\u0001c" were one line, so one digest.
    .example([[["a\u0001b", "c", {}]], [["a", "b\u0001c", {}]], 0])
    // A key holding a newline and a whole second line was the two rows' digest.
    .example([[["t", "x\u0001{}\nt\u0001y", {}]], [["t", "x", {}], ["t", "y", {}]], 0])
    // The split clause itself: runs whose first row's kind and key split at another `\u0001`, so a change to the
    // generators can never leave it vacuous. Measured 24.8% (248/1000 nightly runs) and 18.0% (18/100 PR runs); at
    // 100 PR runs met needs 18 hits, so at 24.8% about 4% of PR runs extend to 200 (met at 27, missed about 3e-5),
    // and a failure needs it still undecided at maxRuns * 100.
    .cover("a kind and key split elsewhere", 5),
);

test("digest: the collisions review found are gone (a \\u0001 moved between kind and key; a newline making one row two)", () => {
  assert.notEqual(digest([["a\u0001b", "c", {}]]).digest, digest([["a", "b\u0001c", {}]]).digest, "\\u0001 between kind and key");
  assert.notEqual(digest([["t", "x\u0001{}\nt\u0001y", {}]]).digest, digest([["t", "x", {}], ["t", "y", {}]]).digest, "a newline in a key");
});

propTest(
  "decodeSync: a known kind whose pieces are any JSON (null, numbers, strings, arrays) reads or throws LineError, never a TypeError",
  property(
    gen.array(gen.oneOf(gen.constant(null), gen.int({ min: -2, max: 2 }), gen.string({ maxLength: 3 }), gen.constant([]), gen.constant({ seq: 1 })), { maxLength: 3 }),
    gen.constantFrom("pieces", "piece"),
    (pieces, t, cx) => {
      const frame = t === "pieces" ? { t, thread: "thr_1", after: 0, pieces } : { t, thread: "thr_1", p: pieces[0] ?? null };
      cx.collect(readsOrLineError(() => decodeSync(message(0, encoder.encode(JSON.stringify(frame)))), t));
    },
  )
    // Found by this suite: a `null` piece threw TypeError out of `readPiece`, past `Line`'s LineError handling.
    .example([[null], "pieces"]),
);
