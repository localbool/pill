// Starting from the device, fast (`docs/sync.md`, "A catch-up in parts"; `architecture/mobile-startup-sync-100x`):
// the hub's frames are applied as they come while the device's second read is still out, and that read never writes
// over a row the hub put or took, nor into a collection it sent whole; a catch-up wakes the page once its first screen
// is whole and once it ends, never frame by frame; the device reads each record once (the `FIRST` kinds' bases and
// deltas first, the rest after, the runs only when their thread is opened); a message is inflated in its own task,
// exactly as the hub's raw DEFLATE was written.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

import { FIRST, IdbDisk, NoDisk } from "../src/disk.js";
import type { Delta, Disk, First, Rest } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import type { Row } from "../src/frames.js";
import { LineError, decodeSync, inflate } from "../src/wire.js";
import type { ToPage, Value } from "../src/protocol.js";
import type { Run } from "../src/threads.js";
import { until } from "./hub.js";

const KEY = "hpk_0123456789abcdef0123";

/** A WebSocket the engine dials, the test playing the hub: every one made, what each was sent. */
class HubSocket {
  static made: HubSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {
    HubSocket.made.push(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }, 0);
  }
  send(data: Uint8Array) {
    this.sent.push(JSON.parse(new TextDecoder().decode(data.subarray(2))) as Record<string, unknown>);
  }
  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }
  /** The hub sends `frame`, raw DEFLATE as the hub's `flate2` writes it (zlib's is the same RFC 1951). */
  hub(frame: Record<string, unknown>) {
    const body = deflateRawSync(Buffer.from(JSON.stringify(frame)));
    const out = new Uint8Array(body.length + 2);
    out[0] = 1;
    out[1] = 1;
    out.set(body, 2);
    this.onmessage?.({ data: out.buffer });
  }
}

const sock = () => HubSocket.made[HubSocket.made.length - 1]!;
const put = (kind: string, row: Row) => ({ change: "put", row: { kind, row } });
const gone = (kind: string, id: string, rev: number) => ({ change: "gone", row: { kind, id }, rev });
const welcome = (rev: number) => ({ t: "welcome", member: "mem_1", rev, version: 1, features: ["catch_up_parts"], hub_key: KEY, device: "dev_1" });

function engineOver(disk: Disk, extra: Record<string, unknown> = {}) {
  const posted: ToPage[] = [];
  const engine = new Engine({ url: "wss://hub.example.com/", token: "t", disk, post: (m) => posted.push(m), socket: HubSocket as unknown as typeof WebSocket, locks: null, waitFirst: 10_000, saveEvery: 600_000, checkpointAfter: 600_000, ...extra });
  const values = () => posted.filter((m): m is Extract<ToPage, { op: "values" }> => m.op === "values");
  return { engine, posted, values };
}

test("frames apply before the second read is in; that read never writes over a row the hub put or took, nor a collection it sent whole", async () => {
  HubSocket.made = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const saves: Delta[] = [];
  const first: First = {
    member: "mem_1",
    have: { core: 5, open: 5, threads: 5 },
    tails: {},
    rows: [["thread", "thr_03100000000000000000000000", { id: "thr_03100000000000000000000000", project: "prj_03100000000000000000000000", title: "A", rev: 1 }]],
    outbox: [],
    deltas: new Map(),
    slim: [],
  };
  const rest: Rest = {
    rows: [
      ["item", "itm_A", { id: "itm_A", project: "prj_03100000000000000000000000", title: "old", rev: 3 }],
      ["item", "itm_B", { id: "itm_B", project: "prj_03100000000000000000000000", title: "closed since", rev: 3 }],
      ["notice", "ntc_C", { id: "ntc_C", rev: 2 }],
      ["outcome", "out_Y", { id: "out_Y", project: "prj_03100000000000000000000000", rev: 2 }],
    ],
    deltas: new Map([["item", new Set(["itm_A"])]]),
  };
  const disk: Disk = Object.assign(new NoDisk(), {
    loadFirst: async () => first,
    loadRest: async () => {
      await held;
      return rest;
    },
    save: async (d: Delta) => void saves.push(d),
  });
  const { engine } = engineOver(disk);
  const started = engine.start();
  try {
    await until(() => engine.ready && HubSocket.made.length === 1 && sock().readyState === 1 && sock().sent.length > 0, 2_000, "the hello");
    assert.equal(sock().sent[0]!.t, "hello");
    const s = sock();
    s.hub(welcome(6));
    s.hub({ t: "rows", reset: ["core"], changes: [put("outcome", { id: "out_X", project: "prj_03100000000000000000000000", rev: 6 })] });
    s.hub({ t: "rows", changes: [put("item", { id: "itm_A", project: "prj_03100000000000000000000000", title: "new", rev: 6 }), gone("item", "itm_B", 6)] });
    s.hub({ t: "caught_up", rev: 6 });
    // Applied at once: nothing waited for the second read.
    assert.equal(engine.whole, false);
    assert.equal(engine.caughtUp, true);
    assert.equal(engine.copy.get("item", "itm_A")?.title, "new");
    release();
    await started;
    assert.equal(engine.whole, true);
    assert.equal(engine.copy.get("item", "itm_A")?.title, "new", "a row the hub put stays the hub's");
    assert.equal(engine.copy.get("item", "itm_B"), undefined, "a row the hub took stays gone");
    assert.equal(engine.copy.get("notice", "ntc_C")?.rev, 2, "a row the hub did not touch is the device's");
    assert.deepEqual([...engine.copy.kind("outcome").keys()], ["out_X"], "a collection sent whole holds only what the hub sent");
    await engine.saveNow();
    const all = new Map<string, Row | undefined>();
    for (const d of saves) for (const [place, row] of d.rows) all.set(place, row);
    const wholes = new Set(saves.flatMap((d) => [...d.wholes.map(([k]) => k), ...d.emptied]));
    assert.ok(all.has("item\u0001itm_B") && all.get("item\u0001itm_B") === undefined, "the row the hub took is taken off the device too");
    assert.ok(wholes.has("outcome"), "the collection sent whole is written whole");
  } finally {
    release();
    engine.stop();
    await started.catch(() => {});
  }
});

test("a catch-up wakes the page once its first screen is whole and once it ends, never frame by frame; a batch after it at once", async () => {
  HubSocket.made = [];
  const { engine, values } = engineOver(new NoDisk());
  const started = engine.start();
  try {
    await until(() => engine.ready, 2_000, "ready");
    engine.handle({ op: "sub", sub: 1, what: { list: { kind: "thread", where: { project: "prj_03100000000000000000000000" } } } });
    engine.handle({ op: "sub", sub: 2, what: { list: { kind: "item" } } });
    await until(() => HubSocket.made.length === 1 && sock().sent.length > 0, 2_000, "the hello");
    const before = values().length;
    const s = sock();
    s.hub(welcome(9));
    s.hub({ t: "rows", reset: ["core"], changes: [put("project", { id: "prj_03100000000000000000000000", rev: 9 })] });
    s.hub({ t: "caught_up", rev: 9, part: "core" });
    s.hub({ t: "rows", reset: ["threads"], changes: [put("thread", { id: "thr_03100000000000000000000000", project: "prj_03100000000000000000000000", rev: 9 })], slim: true });
    s.hub({ t: "rows", reset: ["open"], changes: [put("item", { id: "itm_03100000000000000000000000", project: "prj_03100000000000000000000000", rev: 9 })] });
    s.hub({ t: "caught_up", rev: 9, part: "first" });
    const atFirst = values().length;
    assert.equal(atFirst - before, 1, "one message when the first screen is whole");
    const drawn = values().at(-1)!.values;
    assert.ok(drawn.some((v: Value) => v.sub === 1), "the first screen's threads");
    for (let n = 2; n < 200; n++) s.hub({ t: "rows", changes: [put("thread", { id: `thr_${n}`, project: "prj_03100000000000000000000000", rev: 9 })], slim: true });
    s.hub({ t: "caught_up", rev: 9, part: "threads" });
    for (let n = 2; n < 100; n++) s.hub({ t: "rows", changes: [put("item", { id: `itm_${n}`, project: "prj_03100000000000000000000000", rev: 9 })] });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(values().length, atFirst, "nothing while the rest streams");
    s.hub({ t: "caught_up", rev: 9 });
    await until(() => values().length === atFirst + 1, 1_000, "one message when it ends");
    const lists = new Map(values().at(-1)!.values.map((v: Value) => [v.sub, v.value]));
    assert.equal((lists.get(1) as string[]).length, 199);
    assert.equal((lists.get(2) as string[]).length, 99);
    // Live: a batch wakes the page at once.
    s.hub({ t: "rows", from: 9, to: 10, changes: [put("item", { id: "itm_06E65770000000000000000000", project: "prj_03100000000000000000000000", rev: 10 })] });
    await until(() => values().length === atFirst + 2, 1_000, "a batch drawn at once");
  } finally {
    engine.stop();
    await started.catch(() => {});
  }
});

for (const [hub, features] of [["a hub that sends parts, nothing but the change", ["catch_up_parts"]], ["a hub from before parts", []]] as const) {
  test(`the catch-up's end is told after what it brought, never before (${hub})`, async () => {
    HubSocket.made = [];
    const first: First = { member: "mem_1", have: { core: 5, open: 5, threads: 5 }, tails: {}, rows: [], outbox: [], deltas: new Map(), slim: [] };
    const disk: Disk = Object.assign(new NoDisk(), { loadFirst: async () => first, loadRest: async () => ({ rows: [], deltas: new Map() }) satisfies Rest });
    const { engine, posted } = engineOver(disk);
    const started = engine.start();
    try {
      engine.handle({ op: "sub", sub: 1, what: { list: { kind: "resource", order: [{ field: "name" }] } } });
      await started;
      await until(() => HubSocket.made.length === 1 && sock().sent.length > 0, 2_000, "the hello");
      const from = posted.length;
      const s = sock();
      s.hub({ ...welcome(6), features: [...features] });
      s.hub({ t: "rows", changes: [put("resource", { id: "res_1", name: "GPU box", rev: 6 })] });
      await new Promise((r) => setTimeout(r, 5));
      const lists = () => posted.slice(from).flatMap((m, at) => (m.op === "values" ? m.values.filter((v) => v.sub === 1).map((v) => ({ at, keys: v.value })) : []));
      const said = () => posted.slice(from).flatMap((m, at) => (m.op === "status" ? [{ at, caughtUp: m.status.caughtUp, phase: m.status.sync?.phase }] : []));
      assert.deepEqual(lists(), [], "held back while the catch-up streams");
      assert.ok(said().length > 0 && said().every((m) => !m.caughtUp && m.phase === "core"), `still in its first part: ${JSON.stringify(said())}`);
      s.hub({ t: "caught_up", rev: 6 });
      // Read at once, in the task of the frame that ended it: the page gets these messages in this order.
      const told = lists();
      const over = said().find((m) => m.caughtUp || m.phase !== "core");
      assert.deepEqual(told.map((v) => v.keys), [["res_1"]], "the list told with the frame that ends the catch-up");
      assert.ok(over && over.caughtUp && over.phase === "ready", `the end told: ${JSON.stringify(said())}`);
      assert.ok(told[0]!.at < over.at, `the list at ${told[0]!.at}, the end at ${over.at}`);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(lists().length, 1, "and told once");
    } finally {
      engine.stop();
      await started.catch(() => {});
    }
  });
}

test("the device is read once: the first read takes the FIRST kinds' bases and deltas, the second the rest, runs only when their thread opens", async () => {
  const name = `once-${Date.now()}`;
  const disk = new IdbDisk(name);
  const thread = (n: number): Row => ({ id: `thr_03${n}${"0".repeat(23)}`, project: "prj_03100000000000000000000000", title: `T${n}`, rev: n });
  const run: Run = { thread: "thr_03100000000000000000000000", after: 0, last: 3, pieces: [1, 2, 3].map((seq) => ({ seq, at: seq, block: seq, entry: { kind: "note", text: `p${seq}` } })), bytes: 300, live: false, touched: 1 };
  await disk.save({
    wholes: [["thread", [thread(1), thread(2)]], ["item", [{ id: "itm_03100000000000000000000000", project: "prj_03100000000000000000000000", rev: 1 }]]],
    emptied: [],
    rows: new Map<string, Row | undefined>([["thread\u0001thr_03300000000000000000000000", thread(3)], ["item\u0001itm_03200000000000000000000000", { id: "itm_03200000000000000000000000", project: "prj_03100000000000000000000000", rev: 2 }], ["item\u0001itm_03100000000000000000000000", undefined]]),
    have: { core: 4, open: 4, threads: 4 },
    member: "mem_1",
    tails: { thr_03100000000000000000000000: 3 },
    runs: [run],
    runsGone: [],
  });
  await disk.saveRoute({ id: "custom:wss://hub.example.com/", kind: "custom", url: "wss://hub.example.com/", hubKey: KEY, at: 1 });
  disk.close();

  const again = new IdbDisk(name);
  const first = (await again.loadFirst())!;
  assert.deepEqual(first.rows.map(([k, key]) => `${k}:${key}`).sort(), ["thread:thr_03100000000000000000000000", "thread:thr_03200000000000000000000000", "thread:thr_03300000000000000000000000"]);
  assert.deepEqual([...first.deltas.keys()], ["thread"], "only the FIRST kinds' deltas");
  assert.ok([...first.deltas.keys()].every((k) => FIRST.includes(k)));
  assert.deepEqual(first.tails, { thr_03100000000000000000000000: 3 });
  assert.equal(first.route?.url, "wss://hub.example.com/");
  const rest = await again.loadRest();
  assert.deepEqual(rest.rows.map(([k, key]) => `${k}:${key}`).sort(), ["item:itm_03200000000000000000000000"], "no FIRST kind read again; a row gone stays gone");
  assert.deepEqual([...(rest.deltas ?? new Map()).keys()], ["item"]);
  assert.equal(rest.runs, undefined, "no run read at the start");
  assert.deepEqual(await again.loadRuns(["thr_03100000000000000000000000", "thr_03900000000000000000000000"]), [run]);
  again.close();

  // The engine: no run in memory until its thread is opened; then the device's run is joined to pieces the hub sent
  // after the hello's tail, so none it held is lost.
  HubSocket.made = [];
  const { engine, values } = engineOver(new IdbDisk(name));
  const started = engine.start();
  try {
    await started;
    assert.equal(engine.threads.runs.size, 0);
    await until(() => HubSocket.made.length === 1 && sock().sent.length > 0, 2_000, "the hello");
    assert.deepEqual(sock().sent[0]!.tails, { thr_03100000000000000000000000: 3 }, "the hello says the tail of a run not read yet");
    engine.handle({ op: "sub", sub: 7, what: { thread: "thr_03100000000000000000000000" } });
    sock().hub({ t: "pieces", thread: "thr_03100000000000000000000000", after: 3, pieces: [{ seq: 4, at: 4, block: 4, entry: { kind: "note", text: "p4" } }], live: true });
    await until(() => (engine.threads.run("thr_03100000000000000000000000")?.pieces.length ?? 0) === 4, 2_000, "the device's run joined");
    const r = engine.threads.run("thr_03100000000000000000000000")!;
    assert.equal(r.after, 0);
    assert.equal(r.last, 4);
    await until(() => values().some((m) => m.values.some((v) => v.sub === 7 && ((v.value as { pieces?: unknown[] }).pieces?.length ?? 0) === 4)), 1_000, "the window drawn whole");
  } finally {
    engine.stop();
    await started.catch(() => {});
  }
});

test("a message inflates in its own task, as zlib's raw DEFLATE wrote it; one past the bound, cut short or not DEFLATE is refused", () => {
  const text = JSON.stringify({ t: "rows", changes: Array.from({ length: 2_000 }, (_, n) => put("item", { id: `itm_${n}`, title: "x".repeat(n % 50) })) });
  const body = deflateRawSync(Buffer.from(text));
  assert.equal(new TextDecoder().decode(inflate(body)), text);
  const message = new Uint8Array(body.length + 2);
  message[0] = 1;
  message[1] = 1;
  message.set(body, 2);
  const read = decodeSync(message);
  assert.equal(read.frame.t, "rows");
  assert.equal(read.json, text.length);
  // A bomb: a megabyte of zeros is stopped at the bound, never inflated whole.
  const bomb = deflateRawSync(Buffer.alloc(4 * 1024 * 1024));
  assert.throws(() => inflate(bomb, 1024 * 1024), LineError);
  assert.throws(() => inflate(body.subarray(0, body.length >> 1)), LineError);
  assert.throws(() => inflate(new Uint8Array([0xff, 0xff, 0xff, 0xff])), LineError);
  assert.equal(inflate(deflateRawSync(Buffer.alloc(0))).length, 0);
});

test("rows a catch-up brings while the second read is out reach the first screen's lists, whichever ends first", async () => {
  HubSocket.made = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const first: First = {
    member: "mem_1",
    have: { core: 5, open: 5, threads: 5 },
    tails: {},
    rows: [["thread", "thr_03100000000000000000000000", { id: "thr_03100000000000000000000000", project: "prj_03100000000000000000000000", title: "A", rev: 1, created_rev: 1 }]],
    outbox: [],
    deltas: new Map(),
    slim: [],
  };
  const disk: Disk = Object.assign(new NoDisk(), {
    loadFirst: async () => first,
    loadRest: async () => {
      await held;
      return { rows: [], deltas: new Map() } satisfies Rest;
    },
  });
  const { engine, values } = engineOver(disk);
  const started = engine.start();
  try {
    await until(() => engine.ready && HubSocket.made.length === 1 && sock().sent.length > 0, 2_000, "the hello");
    engine.handle({ op: "sub", sub: 1, what: { list: { kind: "thread", where: { project: "prj_03100000000000000000000000" } } } });
    const s = sock();
    s.hub(welcome(6));
    s.hub({ t: "rows", changes: [put("thread", { id: "thr_03200000000000000000000000", project: "prj_03100000000000000000000000", title: "B", rev: 6, created_rev: 6 })] });
    // The second read lands mid catch-up.
    release();
    await started;
    s.hub({ t: "caught_up", rev: 6 });
    await until(() => {
      const last = values().flatMap((m) => m.values).filter((v) => v.sub === 1).at(-1);
      return Array.isArray(last?.value) && (last.value as string[]).includes("thr_03200000000000000000000000");
    }, 1_000, "the list holds the thread the catch-up brought");
    assert.ok(engine.copy.get("thread", "thr_03200000000000000000000000"));
  } finally {
    release();
    engine.stop();
    await started.catch(() => {});
  }
});

test("a thread watched before the device's copy is read (a relaunch, a link) draws its run from the device, offline", async () => {
  const name = `early-${Date.now()}`;
  const disk = new IdbDisk(name);
  const run: Run = { thread: "thr_03100000000000000000000000", after: 0, last: 3, pieces: [1, 2, 3].map((seq) => ({ seq, at: seq, block: seq, entry: { kind: "note", text: `p${seq}` } })), bytes: 300, live: false, touched: 1 };
  await disk.save({
    wholes: [["thread", [{ id: "thr_03100000000000000000000000", project: "prj_03100000000000000000000000", rev: 1 }]]],
    emptied: [],
    rows: new Map(),
    have: { core: 4, open: 4, threads: 4 },
    member: "mem_1",
    tails: { thr_03100000000000000000000000: 3 },
    runs: [run],
    runsGone: [],
  });
  disk.close();
  HubSocket.made = [];
  const { engine, values } = engineOver(new IdbDisk(name), { offline: true });
  // Watched before `start`: the worker hands on what the page asked for at once.
  engine.handle({ op: "sub", sub: 9, what: { thread: "thr_03100000000000000000000000" } });
  const started = engine.start();
  try {
    await started;
    await until(() => values().some((m) => m.values.some((v) => v.sub === 9 && ((v.value as { pieces?: unknown[] }).pieces?.length ?? 0) === 3)), 2_000, "the device's pieces drawn");
    assert.equal(engine.line.state, "offline");
    assert.equal(HubSocket.made.length, 0);
  } finally {
    engine.stop();
    await started.catch(() => {});
  }
});

test("bytes after a message's final DEFLATE block are not read: the frame is the stream's", () => {
  const text = JSON.stringify({ t: "pong", n: 7 });
  const body = deflateRawSync(Buffer.from(text));
  const junk = new Uint8Array([...body, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(new TextDecoder().decode(inflate(junk)), text);
});
