// A start that never waits for good ("Connecting…" for good, itm_01MACRDDR8JYGK0AKM3ZZND03Z): the device's database
// that is blocked by another tab, never opens, or whose launch read aborts or never answers fails in bounded time (and
// lets its connection go), and the engine starts without the copy then, ready and dialling, so the hub's catch-up draws
// the screen. The second read (`loadRest`) is bounded alike: one that never answers has the copy taken whole from the
// hub, never "Syncing" for good. `Pill.start` fails, and ends its worker, when the worker would not load or threw, sent what cannot be
// read, said its engine could not start (`boot_error`), or was not ready in time; one that starts lets go of all of it.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { DiskTimeout, IdbDisk, LOAD_FIRST_TIMEOUT_MS, LOAD_REST_TIMEOUT_MS } from "../src/disk.js";
import type { Waiting } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import { Pill } from "../src/client.js";
import type { Port } from "../src/client.js";
import type { Status, ToPage } from "../src/protocol.js";
import { until } from "./hub.js";

// --- A database the test plays: each open and each read answers only when the test says so. ---

/** A request (`IDBOpenDBRequest`, `IDBRequest`) whose events the test fires. */
class Req {
  result: unknown = undefined;
  error: unknown = null;
  onsuccess: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onblocked: ((e: unknown) => void) | null = null;
  onupgradeneeded: ((e: unknown) => void) | null = null;
}

/** A transaction whose reads never answer, unless the test aborts it. */
class Tx {
  readonly reads: Req[] = [];
  error: unknown = null;
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  objectStore() {
    const read = () => {
      const r = new Req();
      this.reads.push(r);
      return r;
    };
    return { get: read, getAll: read, getAllKeys: read, openCursor: read };
  }
}

/** A connection: how often it was closed, and the transactions made on it. */
class Db {
  closed = 0;
  readonly txs: Tx[] = [];
  onclose: (() => void) | null = null;
  onversionchange: (() => void) | null = null;
  readonly objectStoreNames: string[] = [];
  transaction() {
    const tx = new Tx();
    this.txs.push(tx);
    return tx;
  }
  close() {
    this.closed++;
  }
}

/** A factory whose opens are held (`opens`) until the test settles them. */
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

const succeed = (r: Req, db: Db) => {
  r.result = db;
  r.onsuccess?.({});
};

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** How long `p` takes to fail, and with what. */
async function failsIn(p: Promise<unknown>): Promise<{ ms: number; error: unknown }> {
  const t0 = performance.now();
  try {
    await p;
  } catch (error) {
    return { ms: performance.now() - t0, error };
  }
  assert.fail("it did not fail");
}

test("an open another tab blocks fails at once; the open after it waits its time, and both close when they land", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("blocked", factory, { openTimeoutMs: 150, loadFirstTimeoutMs: 60_000 });
  const read = disk.loadFirst();
  // The constructor's open is blocked: given up at once. The read opens once more (`withDb`). A browser queues that
  // open behind the blocked one, so it hears no `blocked` of its own: it waits out its time (`DiskTimeout`), still
  // within the launch read's bound, and lands if the other tab steps aside first.
  const t0 = performance.now();
  opens[0]!.onblocked?.({});
  await tick();
  assert.equal(opens.length, 2, "a blocked open is tried once more");
  const { error } = await failsIn(read);
  const ms = performance.now() - t0;
  assert.ok(error instanceof DiskTimeout, `the queued open ran out of time: ${String(error)}`);
  assert.ok(ms >= 140 && ms < 1_000, `failed after one open's time (${Math.round(ms)} ms), not two`);
  assert.equal(opens.length, 2, "not opened a third time");
  // The other tab steps aside: both opens land, and both connections are closed at once.
  const late = [new Db(), new Db()];
  succeed(opens[0]!, late[0]!);
  succeed(opens[1]!, late[1]!);
  assert.deepEqual(
    late.map((db) => db.closed),
    [1, 1],
  );
});

test("an open that never answers fails once its time is up, is not tried again at once, and is closed when it lands", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("never-opens", factory, { openTimeoutMs: 80, loadFirstTimeoutMs: 5_000 });
  const { ms, error } = await failsIn(disk.loadFirst());
  assert.ok(error instanceof DiskTimeout, `a DiskTimeout, not ${String(error)}`);
  assert.ok(ms < 1_000, `failed in ${ms} ms: one open's time, not two`);
  assert.equal(opens.length, 1, "a timed-out open is not opened again at once");
  const late = new Db();
  succeed(opens[0]!, late);
  assert.equal(late.closed, 1, "the open that landed after it was given up is closed");
  // The next use opens afresh, and works.
  const again = disk.loadOutbox();
  await tick();
  assert.equal(opens.length, 2);
  const db = new Db();
  succeed(opens[1]!, db);
  await tick();
  assert.equal(db.txs.length, 1, "the next use reads on a new connection");
  void again.catch(() => {});
});

test("a launch read whose transaction aborts fails at once, even with reads that never say so", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("aborts", factory, { openTimeoutMs: 60_000, loadFirstTimeoutMs: 60_000 });
  const db = new Db();
  succeed(opens[0]!, db);
  const read = disk.loadFirst();
  await until(() => db.txs.length === 1);
  const tx = db.txs[0]!;
  assert.ok(tx.reads.length > 0);
  tx.error = Object.assign(new Error("quota"), { name: "QuotaExceededError" });
  tx.onabort?.();
  const { ms, error } = await failsIn(read);
  assert.equal((error as Error).name, "QuotaExceededError");
  assert.ok(ms < 1_000);
});

test("a launch read that never answers fails once its time is up, and its connection is let go for the next use", async () => {
  const { factory, opens } = heldFactory();
  // The opens after the first are not what this test is about: a short time, so none outlives it (`withDb` opens once
  // more after a failed open).
  const disk = new IdbDisk("hangs", factory, { openTimeoutMs: 300, loadFirstTimeoutMs: 100 });
  const db = new Db();
  succeed(opens[0]!, db);
  const { ms, error } = await failsIn(disk.loadFirst());
  assert.ok(error instanceof DiskTimeout, `a DiskTimeout, not ${String(error)}`);
  assert.ok(ms < 1_000, `failed in ${ms} ms`);
  await tick();
  assert.equal(db.closed, 1, "the wedged connection is closed");
  const next = disk.loadOutbox().catch(() => []);
  await tick();
  assert.equal(opens.length, 2, "the next use opens afresh");
  // Settled (failed, opened once more, timed out), so no open is left waiting out its time after the test.
  opens[1]!.onerror?.({});
  assert.deepEqual(await next, []);
});

test("a second read that never answers fails once its time is up, and its connection is let go for the next use", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("rest-hangs", factory, { openTimeoutMs: 300, loadFirstTimeoutMs: 60_000, loadRestTimeoutMs: 100 });
  const db = new Db();
  succeed(opens[0]!, db);
  const { ms, error } = await failsIn(disk.loadRest());
  assert.ok(error instanceof DiskTimeout, `a DiskTimeout, not ${String(error)}`);
  assert.ok(ms >= 90 && ms < 1_000, `failed in ${ms} ms`);
  await tick();
  assert.equal(db.closed, 1, "the wedged connection is closed");
  const next = disk.loadOutbox().catch(() => []);
  await tick();
  assert.equal(opens.length, 2, "the next use opens afresh");
  opens[1]!.onerror?.({});
  assert.deepEqual(await next, []);
});

test("the second read waits as long as the first by default, and its timer goes with a read that answers", async () => {
  assert.equal(LOAD_REST_TIMEOUT_MS, LOAD_FIRST_TIMEOUT_MS);
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const bounds = new Set<unknown>();
  let made = 0;
  const disk = new IdbDisk("rest-timer", indexedDB);
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const timer = set(fn, ms, ...rest);
    if (ms === LOAD_REST_TIMEOUT_MS) (made++, bounds.add(timer));
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: Parameters<typeof clearTimeout>[0]) => {
    bounds.delete(timer);
    clear(timer);
  }) as typeof clearTimeout;
  try {
    assert.deepEqual((await disk.loadRest()).rows, []);
    assert.deepEqual([made, bounds.size], [1, 0], "one timer made, none left");
  } finally {
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
    disk.close();
  }
});

test("a read of threads' runs that never answers fails once its time is up, and its connection is let go for the next use", async () => {
  const { factory, opens } = heldFactory();
  const disk = new IdbDisk("runs-hang", factory, { openTimeoutMs: 300, loadRunsTimeoutMs: 100 });
  const db = new Db();
  succeed(opens[0]!, db);
  const { ms, error } = await failsIn(disk.loadRuns(["thr_1"]));
  assert.ok(error instanceof DiskTimeout, `a DiskTimeout, not ${String(error)}`);
  assert.ok(ms < 1_000, `failed in ${ms} ms`);
  await tick();
  assert.equal(db.closed, 1, "the wedged connection is closed");
  const next = disk.loadRuns(["thr_1"]).catch(() => null);
  await tick();
  assert.equal(opens.length, 2, "the next use opens afresh");
  // Settled (failed, opened once more, timed out), so no open is left waiting out its time after the test.
  opens[1]!.onerror?.({});
  assert.equal(await next, null);
});

test("a healthy database reads and keeps as ever under the bounds", async () => {
  const disk = new IdbDisk("healthy-boot", indexedDB, { openTimeoutMs: 2_000, loadFirstTimeoutMs: 2_000, loadRestTimeoutMs: 2_000 });
  assert.equal(await disk.loadFirst(), null, "nothing kept yet");
  const command: Waiting = { n: 1, id: "cmd_1", name: "thread.rename", args: { thread: "thr_1", title: "T" }, made: Date.now() };
  await disk.putCommand(command);
  const first = await disk.loadFirst();
  assert.ok(first);
  assert.deepEqual(
    first.outbox.map((c) => c.id),
    ["cmd_1"],
  );
  disk.close();
});

// --- The engine over such a database: ready and dialling all the same. ---

class HubSocket {
  static made: HubSocket[] = [];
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
  constructor(readonly url: string) {
    HubSocket.made.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}

for (const [what, wedge] of [
  // The first open alone hears `blocked`: a browser queues the next behind it (it waits out its time).
  ["blocked by another tab", (opens: Req[]) => opens[0]?.onblocked?.({})],
  ["that never opens", () => {}],
  ["whose launch read never answers", (opens: Req[]) => succeed(opens[0]!, new Db())],
] as const) {
  test(`over a database ${what}, the engine starts without the copy: ready, said so, and dialling`, async () => {
    HubSocket.made = [];
    const { factory, opens } = heldFactory();
    const disk = new IdbDisk(`wedged-${what}`, factory, { openTimeoutMs: 100, loadFirstTimeoutMs: 200 });
    const posted: ToPage[] = [];
    const engine = new Engine({ url: "wss://hub.example.com/", token: "t", disk, post: (m) => posted.push(m), socket: HubSocket as unknown as typeof WebSocket, locks: null, waitFirst: 10_000, saveEvery: 600_000, checkpointAfter: 600_000 });
    const t0 = performance.now();
    void engine.start();
    const blocked = setInterval(() => wedge(opens), 5);
    try {
      await until(() => engine.ready, 3_000);
    } finally {
      clearInterval(blocked);
    }
    assert.ok(performance.now() - t0 < 2_000, "ready within the disk's bounds");
    assert.ok(
      posted.some((m) => m.op === "status" && m.status.ready),
      "the page is told it is ready",
    );
    await until(() => HubSocket.made.length > 0, 2_000);
    assert.equal(HubSocket.made[0]!.url.startsWith("wss://hub.example.com"), true, "the line is dialled");
    engine.handle({ op: "stop" });
  });
}

// --- `Pill.start` over a worker that does not start. ---

/** A worker the test plays: its events fired by the test, what it was sent, and whether it was ended. */
class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  terminated = 0;
  /** The listeners held now, by type: what `Pill.start` added and has not let go. */
  readonly held = new Map<string, Set<unknown>>();
  override addEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: AddEventListenerOptions | boolean) {
    if (fn) this.held.set(type, (this.held.get(type) ?? new Set()).add(fn));
    super.addEventListener(type, fn, opts);
  }
  override removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null, opts?: EventListenerOptions | boolean) {
    if (fn) this.held.get(type)?.delete(fn);
    super.removeEventListener(type, fn, opts);
  }
  /** How many listeners of each type are held, for the types that hold any. */
  listening(): Record<string, number> {
    return Object.fromEntries([...this.held].filter(([, of]) => of.size > 0).map(([type, of]) => [type, of.size]));
  }
  postMessage(message: unknown) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated++;
  }
  say(data: ToPage) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const READY: Status = { line: "offline", rttMs: null, slowLink: false, lowBandwidth: "auto", ready: true, whole: false, caughtUp: false, first: false, core: false, writer: true, rev: 0, member: null, waiting: 0, updateAvailable: null, updating: null };

const startOn = (w: FakeWorker, startTimeoutMs = 60_000) => Pill.start({ url: "wss://hub.example.com/", token: "t", worker: w as unknown as Port, startTimeoutMs });

for (const [what, fail, words] of [
  ["would not load (`error`)", (w: FakeWorker) => w.dispatchEvent(new Event("error")), /would not load or run/],
  ["threw (`error` with its message)", (w: FakeWorker) => w.dispatchEvent(Object.assign(new Event("error"), { message: "Uncaught TypeError: x is undefined" })), /x is undefined/],
  ["sent what cannot be read (`messageerror`)", (w: FakeWorker) => w.dispatchEvent(new Event("messageerror")), /could not read/],
  ["said its engine could not start (`boot_error`)", (w: FakeWorker) => w.say({ op: "boot_error", message: "no database" }), /no database/],
] as const) {
  test(`Pill.start fails at once, and ends the worker, when the worker ${what}`, async () => {
    const w = new FakeWorker();
    const started = startOn(w);
    await tick();
    assert.equal((w.posted[0] as { op: string }).op, "init");
    fail(w);
    const { ms, error } = await failsIn(started);
    assert.match((error as Error).message, words);
    assert.ok(ms < 1_000);
    assert.equal(w.terminated, 1, "the worker is ended");
    assert.deepEqual(w.listening(), {}, "nothing listened with is held: no message, error or messageerror listener");
    // A late `ready` or `boot_error` reaches no page.
    w.say({ op: "status", status: READY });
    w.say({ op: "boot_error", message: "late" });
  });
}

test("Pill.start fails, and ends the worker, when the engine is not ready in time", async () => {
  const w = new FakeWorker();
  const { ms, error } = await failsIn(startOn(w, 80));
  assert.match((error as Error).message, /not ready within 80 ms/);
  assert.ok(ms < 1_000);
  assert.equal(w.terminated, 1);
  assert.deepEqual(w.listening(), {});
});

test("Pill.start resolves once ready, and lets go of what it listened with while it waited", async () => {
  const w = new FakeWorker();
  const started = startOn(w, 200);
  await tick();
  w.say({ op: "status", status: READY });
  const pill = await started;
  assert.equal(pill.status.ready, true);
  // Only the page's own message listener stays: the start's error and messageerror listeners are let go.
  assert.deepEqual(w.listening(), { message: 1 });
  // After the start: its timer is gone (no failure past 200 ms), and the worker's errors are no longer the start's.
  await tick(300);
  w.say({ op: "boot_error", message: "after the start" });
  assert.equal(w.terminated, 0, "a worker that started is never ended by the start");
  await pill.stop();
});
