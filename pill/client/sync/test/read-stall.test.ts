// The device's reads (`loadFirst`, `loadRest`, `loadRuns`) given up or going on: one that keeps getting somewhere is
// waited for past its bound, up to a most; one given up ends its transaction, is never tried again, and holds up no
// save after it. A second read given up with no network leaves the first screen drawn and the device's copy as it was;
// the hub, once it answers, sends everything whole.

import "fake-indexeddb/auto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

import { START_TIMEOUT_MS } from "../src/client.js";
import { SEP } from "../src/copy.js";
import { DiskTimeout, IdbDisk, LOAD_FIRST_MOST_MS, LOAD_FIRST_TIMEOUT_MS, LOAD_MOST_STALLS } from "../src/disk.js";
import type { Delta } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import type { Row } from "../src/frames.js";
import type { Status, ToPage } from "../src/protocol.js";
import { until } from "./hub.js";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const unheard: unknown[] = [];
const hear = (e: unknown) => unheard.push(e);
before(() => process.on("unhandledRejection", hear));
after(() => {
  process.off("unhandledRejection", hear);
  assert.deepEqual(unheard, [], "no rejection nobody heard");
});

async function failsIn(p: Promise<unknown>): Promise<{ ms: number; error: Error }> {
  const t0 = performance.now();
  try {
    await p;
  } catch (error) {
    return { ms: performance.now() - t0, error: error as Error };
  }
  assert.fail("it did not fail");
}

// --- A database the test plays. ---

class Req {
  result: unknown = undefined;
  error: unknown = null;
  onsuccess: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly op = "open") {}
  answer(result: unknown) {
    this.result = result;
    this.onsuccess?.({});
  }
}

class Tx {
  readonly reads: Req[] = [];
  aborted = 0;
  error: unknown = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  objectStore() {
    const read = (op: string) => () => {
      const r = new Req(op);
      this.reads.push(r);
      return r;
    };
    return { get: read("get"), getAll: read("getAll"), getAllKeys: read("getAllKeys"), openCursor: read("openCursor") };
  }
  /** As a browser: each read fails, then the transaction, in a later task. */
  abort() {
    this.aborted++;
    setTimeout(() => {
      for (const r of this.reads) {
        r.error = Object.assign(new Error("aborted"), { name: "AbortError" });
        r.onerror?.({});
      }
      this.onabort?.();
    }, 0);
  }
  /** Answers every read but the cursors (`openCursor`), as an empty database does. */
  answerPlain() {
    for (const r of this.reads) if (r.op !== "openCursor") r.answer(r.op === "get" ? undefined : []);
  }
  get cursors() {
    return this.reads.filter((r) => r.op === "openCursor");
  }
}

class Db {
  closed = 0;
  readonly txs: Tx[] = [];
  onclose: (() => void) | null = null;
  onversionchange: (() => void) | null = null;
  transaction() {
    const tx = new Tx();
    this.txs.push(tx);
    return tx;
  }
  close() {
    this.closed++;
  }
}

function heldFactory() {
  const opens: Req[] = [];
  const factory = {
    open() {
      const r = new Req();
      opens.push(r);
      return r;
    },
  } as unknown as IDBFactory;
  return { factory, opens };
}

const READS = [
  ["loadFirst", (disk: IdbDisk) => disk.loadFirst()],
  ["loadRest", (disk: IdbDisk) => disk.loadRest()],
  ["loadRuns", (disk: IdbDisk) => disk.loadRuns(["thr_1", "thr_2"])],
] as const;

const every = (ms: number, openTimeoutMs = 60_000) => ({ openTimeoutMs, loadFirstTimeoutMs: ms, loadRestTimeoutMs: ms, loadRunsTimeoutMs: ms });

for (const [name, read] of READS) {
  test(`${name} given up ends its transaction, lets its connection go, and is not tried again`, async () => {
    const { factory, opens } = heldFactory();
    const disk = new IdbDisk(`ends-${name}`, factory, every(80));
    const db = new Db();
    opens[0]!.answer(db);
    const { error } = await failsIn(read(disk));
    assert.ok(error instanceof DiskTimeout, String(error));
    assert.match(error.message, /got nowhere for 80 ms/);
    assert.deepEqual([db.txs.length, db.txs[0]!.aborted], [1, 1], "its one transaction ended");
    // The abort's own failures land now, on a connection let go: what `withDb` tries again for any read still wanted.
    await tick(20);
    assert.deepEqual([opens.length, db.txs.length, db.closed], [1, 1, 1], "nothing opened or read again");
    disk.close();
  });

  test(`${name} given up while its database opens begins nothing once it does`, async () => {
    const { factory, opens } = heldFactory();
    const disk = new IdbDisk(`late-${name}`, factory, every(50));
    const { error } = await failsIn(read(disk));
    assert.ok(error instanceof DiskTimeout, String(error));
    const db = new Db();
    opens[0]!.answer(db);
    await tick(10);
    assert.deepEqual([opens.length, db.txs.length, db.closed], [1, 0, 1], "closed as it lands, nothing read on it");
    disk.close();
  });

  test(`${name} given up while its database opens does not open again when that fails`, async () => {
    const { factory, opens } = heldFactory();
    const disk = new IdbDisk(`fails-late-${name}`, factory, every(50));
    const { error } = await failsIn(read(disk));
    assert.ok(error instanceof DiskTimeout, String(error));
    opens[0]!.onerror?.({});
    await tick(10);
    assert.equal(opens.length, 1);
    disk.close();
  });
}

/** `loadRest` on a database whose first cursor brings a record every `gap` ms, `records` of them, then (`ends`) its end. */
async function streaming(ms: number, gap: number, records: number, ends: boolean) {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("streams", factory, every(ms));
  const db = new Db();
  opens[0]!.answer(db);
  const read = disk.loadRest();
  read.catch(() => {});
  await until(() => db.txs.length === 1);
  const tx = db.txs[0]!;
  tx.answerPlain();
  const [first, ...others] = tx.cursors;
  for (const r of others) r.answer(null);
  let n = 0;
  const next = () =>
    setTimeout(() => {
      if (tx.aborted) return;
      if (n === records) return ends ? first!.answer(null) : undefined;
      const id = `itm_${++n}`;
      first!.answer({ key: `item${SEP}${String(n).padStart(4, "0")}`, value: JSON.stringify([{ id, rev: n }]), continue: next });
    }, gap);
  next();
  return { disk, read, tx, opens };
}

test("a second read that keeps bringing records is waited for past its bound", async () => {
  const t0 = performance.now();
  const { disk, read } = await streaming(200, 40, 12, true);
  const { rows } = await read;
  assert.ok(performance.now() - t0 > 400, "longer in all than it may go without a record");
  assert.equal(rows.length, 12);
  disk.close();
});

test("a second read whose records stop is given up its bound after the last", async () => {
  const { disk, read, tx, opens } = await streaming(150, 40, 4, false);
  const { error, ms } = await failsIn(read);
  assert.ok(error instanceof DiskTimeout, String(error));
  assert.match(error.message, /got nowhere/);
  assert.ok(ms >= 280, `counted from the last record, not the start (${Math.round(ms)} ms)`);
  await tick(20);
  assert.deepEqual([tx.aborted, opens.length], [1, 1]);
  disk.close();
});

test("a second read whose records never end is given up at its most in all", async () => {
  const { disk, read, tx } = await streaming(100, 15, Infinity, false);
  const { error, ms } = await failsIn(read);
  assert.ok(error instanceof DiskTimeout, String(error));
  assert.match(error.message, new RegExp(`took longer than ${100 * LOAD_MOST_STALLS} ms`));
  assert.ok(ms >= 700 && ms < 2_000, `${Math.round(ms)} ms`);
  assert.equal(tx.aborted, 1);
  disk.close();
});

test("runs read one after another, and a database slow to open, count as getting somewhere", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("steps", factory, every(200));
  const db = new Db();
  const first = disk.loadFirst();
  await tick(130);
  opens[0]!.answer(db);
  await tick(130);
  db.txs[0]!.answerPlain();
  for (const r of db.txs[0]!.cursors) r.answer(null);
  assert.equal(await first, null, "read, though opening and reading took longer than the bound together");
  const threads = ["thr_1", "thr_2", "thr_3", "thr_4"];
  const runs = disk.loadRuns(threads);
  await until(() => db.txs.length === 2);
  for (const [n, r] of db.txs[1]!.reads.entries()) {
    await tick(80);
    r.answer({ thread: threads[n] });
  }
  assert.equal((await runs).length, 4);
  disk.close();
});

test("the launch's read is given up, however steadily it gets on, before the page gives up on the worker", () => {
  assert.ok(LOAD_FIRST_TIMEOUT_MS < LOAD_FIRST_MOST_MS && LOAD_FIRST_MOST_MS < START_TIMEOUT_MS);
});

// --- The browser's own database, its second read wedged. ---

const THREAD = "thr_03100000000000000000000000";
const OTHER = "thr_03200000000000000000000000";
const ACCOUNTS: Row[] = ["Anthropic", "OpenAI"].map((name) => ({ name, rev: 5 }));
const ITEM: Row = { id: "itm_1", rev: 5 };

const kept = (): Delta => ({
  wholes: [["thread", [{ id: THREAD, rev: 1 }]], ["account", ACCOUNTS], ["item", [ITEM]]],
  emptied: [],
  rows: new Map(),
  have: { core: 5, open: 5, threads: 5 },
  member: "mem_1",
  runs: [],
  runsGone: [],
});

async function keep(name: string) {
  const disk = new IdbDisk(name, indexedDB);
  await disk.save(kept());
  disk.close();
}

/** What a healthy launch reads of the database, and closes it. */
async function onDevice(name: string) {
  const disk = new IdbDisk(name, indexedDB);
  const first = (await disk.loadFirst())!;
  const rest = await disk.loadRest();
  disk.close();
  const keys = (rows: Array<[string, string, Row]>, kind: string) => rows.filter(([k]) => k === kind).map(([, key]) => key).sort();
  return { have: first.have, threads: keys(first.rows, "thread"), accounts: keys(rest.rows, "account"), items: keys(rest.rows, "item") };
}

/**
 * Wedges every second read: its transaction stays open (it reads on and on) and tells its reader nothing, so a save
 * waits behind it until it is aborted. Undone by what it returns.
 */
function wedgeRest() {
  const real = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores, mode, ...more) {
    const tx = real.call(this, stores, mode, ...more);
    if (mode !== "readonly" || !Array.isArray(stores) || stores.join() !== "base,rows,meta") return tx;
    const on = () => {
      tx.objectStore("meta").get("have").onsuccess = on;
    };
    on();
    const read = () => ({});
    return { objectStore: () => ({ get: read, getAll: read, getAllKeys: read, openCursor: read }), abort: () => tx.abort() } as unknown as IDBTransaction;
  };
  return () => {
    IDBDatabase.prototype.transaction = real;
  };
}

test("a save after a second read given up does not wait behind it", async () => {
  await keep("save-after");
  const mend = wedgeRest();
  const disk = new IdbDisk("save-after", indexedDB, { loadRestTimeoutMs: 60 });
  try {
    const { error } = await failsIn(disk.loadRest());
    assert.ok(error instanceof DiskTimeout, String(error));
    const saved = disk.save({ ...kept(), wholes: [["thread", [{ id: OTHER, rev: 6 }]]], have: { core: 6, open: 6, threads: 6 } }).then(() => "saved");
    assert.equal(await Promise.race([saved, tick(2_000).then(() => "still waiting")]), "saved");
  } finally {
    mend();
    disk.close();
  }
  const now = await onDevice("save-after");
  assert.deepEqual([now.threads, now.have.core], [[OTHER], 6]);
});

/** A WebSocket the engine dials, the test playing the hub; none opens while `up` is false. */
class HubSocket {
  static made: HubSocket[] = [];
  static up = false;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  hello = false;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {
    HubSocket.made.push(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (!HubSocket.up) return this.close(1006, "no network");
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }, 0);
  }
  send() {
    this.hello = true;
  }
  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }
  say(...frames: object[]) {
    for (const frame of frames) {
      const body = deflateRawSync(Buffer.from(JSON.stringify(frame)));
      const out = new Uint8Array(body.length + 2);
      out[0] = out[1] = 1;
      out.set(body, 2);
      this.onmessage?.({ data: out.buffer });
    }
  }
}

const put = (kind: string, row: Row) => ({ change: "put", row: { kind, row } });
const welcome = (rev: number) => ({ t: "welcome", member: "mem_1", rev, version: 1, features: ["catch_up_parts"], hub_key: "hpk_0123456789abcdef0123", device: "dev_1" });

const THREADS = 1;
const ACCOUNT_LIST = 2;

function launch(name: string, up: boolean, loadRestTimeoutMs = 60) {
  HubSocket.made = [];
  HubSocket.up = up;
  const lists = new Map<number, unknown>();
  const drawn: unknown[] = [];
  let last!: Status;
  let watching = false;
  /** What the page watches: asked for once the engine says it is ready, as `Pill.start` hands it over only then. */
  const watch = () =>
    engine.handle({
      op: "subs",
      subs: [
        { sub: THREADS, what: { list: { kind: "thread" } } },
        { sub: ACCOUNT_LIST, what: { list: { kind: "account" } } },
      ],
      unsubs: [],
    });
  const engine = new Engine({
    url: "wss://hub.example.com/",
    token: "t",
    disk: new IdbDisk(name, indexedDB, { loadRestTimeoutMs }),
    post: (m: ToPage) => {
      if (m.op === "status") {
        last = m.status;
        if (last.ready && !watching) {
          watching = true;
          setTimeout(watch, 0);
        }
      }
      if (m.op !== "values") return;
      for (const v of m.values) {
        lists.set(v.sub, v.value);
        if (v.sub === THREADS) drawn.push(v.value);
      }
    },
    socket: HubSocket as unknown as typeof WebSocket,
    locks: null,
    waitFirst: 1,
    waitMost: 5,
    saveEvery: 600_000,
    checkpointAfter: 600_000,
  });
  void engine.start();
  /** A line of the engine's that said hello, open now. */
  const line = async () => {
    const open = () => HubSocket.made.find((ws) => ws.readyState === 1 && ws.hello);
    await until(() => open() !== undefined, 3_000, "a line's hello");
    return open()!;
  };
  /** Put away, then stopped, its last save in. */
  const end = async () => {
    engine.handle({ op: "shown", visible: false });
    engine.handle({ op: "stop" });
    await engine.saveNow();
  };
  return { engine, lists, drawn, line, end, last: () => last };
}

/** `run` with a launch over a database whose second read never answers, stopped after it whatever came of it. */
async function wedged(name: string, up: boolean, run: (w: ReturnType<typeof launch>) => Promise<void>, loadRestTimeoutMs?: number) {
  const mend = wedgeRest();
  const w = launch(name, up, loadRestTimeoutMs);
  try {
    await run(w);
  } finally {
    await w.end();
    mend();
  }
}

test("no network and a second read given up: the first screen stays, and the device's copy is as it was at the next launch", async () => {
  await keep("offline");
  for (const launched of ["first", "second"]) {
    await wedged("offline", false, async (w) => {
      await until(() => w.engine.whole, 3_000, "the second read given up");
      await tick(20);
      assert.deepEqual(w.lists.get(THREADS), [THREAD], `the ${launched} launch draws the threads`);
      assert.ok(w.drawn.length > 0);
      for (const list of w.drawn) assert.deepEqual(list, [THREAD], "never an empty list");
      assert.equal(w.last().caughtUp, false);
      assert.deepEqual(w.engine.stats().have, { core: 0, open: 0, threads: 0 }, "the hub is asked for everything");
      await w.end();
      assert.equal(w.engine.stats().counts.saves, 0, "nothing to save");
    });
  }
  assert.deepEqual(await onDevice("offline"), { have: { core: 5, open: 5, threads: 5 }, threads: [THREAD], accounts: ["Anthropic", "OpenAI"], items: ["itm_1"] });
});

test("the hub answers after a second read given up with no network: everything is taken whole, and kept so", async () => {
  await keep("back");
  await wedged("back", false, async (w) => {
    await until(() => w.engine.whole, 3_000, "the second read given up");
    assert.deepEqual(w.lists.get(THREADS), [THREAD]);
    HubSocket.up = true;
    (await w.line()).say(
      welcome(9),
      { t: "rows", reset: ["core"], changes: [put("account", { name: "OpenRouter", rev: 9 })] },
      { t: "caught_up", rev: 9, part: "core" },
      { t: "rows", reset: ["threads"], changes: [put("thread", { id: OTHER, rev: 9 })] },
      { t: "rows", reset: ["open"], changes: [put("item", { id: "itm_2", rev: 9 })] },
      { t: "caught_up", rev: 9, part: "first" },
      { t: "caught_up", rev: 9, part: "threads" },
      { t: "caught_up", rev: 9 },
    );
    assert.equal(w.last().caughtUp, true);
    assert.deepEqual([w.lists.get(THREADS), w.lists.get(ACCOUNT_LIST)], [[OTHER], ["OpenRouter"]], "the hub's rows alone");
  });
  assert.deepEqual(await onDevice("back"), { have: { core: 9, open: 9, threads: 9 }, threads: [OTHER], accounts: ["OpenRouter"], items: ["itm_2"] });
});

test("a catch-up under way when the second read is given up, then no network: what came is kept over the device's rows, none of them lost", async () => {
  await keep("under-way");
  await wedged("under-way", true, async (w) => {
    // More items than a kind's changes are folded into its base past: one not read is not folded.
    const items = Array.from({ length: 300 }, (_, n) => put("item", { id: `itm_new_${n}`, rev: 6 }));
    (await w.line()).say(welcome(6), { t: "rows", changes: [put("thread", { id: OTHER, rev: 6 }), ...items] });
    assert.equal(w.engine.whole, false, "the read still out");
    HubSocket.up = false;
    await until(() => w.engine.whole, 3_000, "the second read given up");
    await tick(20);
    assert.deepEqual([...(w.lists.get(THREADS) as string[])].sort(), [THREAD, OTHER]);
  }, 400);
  const now = await onDevice("under-way");
  assert.deepEqual([now.threads, now.accounts, now.items.length], [[THREAD, OTHER], ["Anthropic", "OpenAI"], 301]);
  assert.ok(Math.max(now.have.core, now.have.open, now.have.threads) <= 5, "no revision past what is whole");
});
