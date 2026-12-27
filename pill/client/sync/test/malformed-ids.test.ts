// An id the hub cannot read (a stale draft's `thr_bad`, a route's garbage) never goes on the line: reads by id send
// only the good ones (none at all is answered on the device), a thread that is no thread is never opened, and a project
// that is no project is Home. A hub that closes a line for breaking the frames anyway is dialled again after a wait
// that grows, never four times a second.

import "fake-indexeddb/auto";
import { mock, test } from "node:test";
import assert from "node:assert/strict";

import { IdbDisk } from "../src/disk.js";
import { VERSION } from "../src/frames.js";
import { badIdOf } from "../src/engine.js";
import { isItemId, isProjectId, isThreadId, isTypedId, rowId, ulid } from "../src/ids.js";
import { Line, PROTOCOL_STABLE, PROTOCOL_WAIT_FIRST } from "../src/line.js";
import { startLocal } from "../src/local.js";
import { until } from "./hub.js";
import { AT_ONCE, KEEP_NOTHING, sleep } from "./util.js";

const THREAD = "thr_01M9D36J8FN91HZWKXSJH465TX";
const THREAD_2 = "thr_01MA9QHWDY5C135SNKBC0J2TW6";
const ITEM = "itm_01MA9QYG0ZQX9EN0B8BH1K8783";
const PROJECT = "prj_01M97EWDP5QCEZDEZM20FGYDE0";

test("a typed id is its prefix and a ULID the hub reads", () => {
  assert.ok(isThreadId(THREAD));
  assert.ok(isThreadId(`thr_${THREAD.slice(4).toLowerCase()}`), "lower case reads, as the hub reads it");
  assert.ok(isItemId(ITEM));
  assert.ok(isProjectId(PROJECT));
  assert.ok(isThreadId(rowId("thr_")), "an id made on the device reads");
  assert.ok(isTypedId("thr_", `thr_${ulid()}`));
  for (const bad of [
    "thr_bad",
    "thr_",
    "",
    "thr_01M9D36J8FN91HZWKXSJH465T", // 25
    "thr_01M9D36J8FN91HZWKXSJH465TXX", // 27
    "thr_01M9D36J8FN91HZWKXSJH465TI", // I is no Crockford digit
    "thr_01M9D36J8FN91HZWKXSJH465TL",
    "thr_01M9D36J8FN91HZWKXSJH465TO",
    "thr_01M9D36J8FN91HZWKXSJH465TU",
    "thr_81M9D36J8FN91HZWKXSJH465TX", // past 128 bits
    "thr_ZZZZZZZZZZZZZZZZZZZZZZZZZZ",
    "THR_01M9D36J8FN91HZWKXSJH465TX",
    " thr_01M9D36J8FN91HZWKXSJH465TX",
    ITEM, // another kind's
    "thr_sent_ref",
  ]) {
    assert.equal(isThreadId(bad), false, bad);
  }
  assert.ok(isTypedId("thr_", "thr_7ZZZZZZZZZZZZZZZZZZZZZZZZZ"), "the largest ULID");
  for (const v of [null, undefined, 7, {}, [THREAD]]) assert.equal(isThreadId(v), false, String(v));
  assert.equal(isItemId(THREAD), false);
});

test("a read naming an id the hub cannot read is found before it goes", () => {
  assert.equal(badIdOf({ t: "get", req: 1, what: "threads", threads: [THREAD, "thr_bad"] }), "threads");
  assert.equal(badIdOf({ t: "get", req: 1, what: "threads", threads: [THREAD] }), null);
  assert.equal(badIdOf({ t: "get", req: 1, what: "closed_items", project: "prj_bad" }), "project");
  assert.equal(badIdOf({ t: "get", req: 1, what: "closed_items", project: PROJECT }), null);
  assert.equal(badIdOf({ t: "get", req: 1, what: "changes", thread: "thr_x", scope: "turn" } as never), "thread");
  assert.equal(badIdOf({ t: "get", req: 1, what: "threads_page", project: PROJECT, outcome: "out_nope" } as never), "outcome");
  assert.equal(badIdOf({ t: "get", req: 1, what: "threads_page", project: null } as never), null, "null is no id");
  assert.equal(badIdOf({ t: "get", req: 1, what: "folder", path: "~", node: "nod_bad" } as never), "node");
  assert.equal(badIdOf({ t: "get", req: 1, what: "settings" } as never), null);
  assert.equal(badIdOf({ t: "get", req: 1, what: "read", name: "x", args: { thread: "thr_bad" } } as never), null, "a read's args are the hub's to judge");
});

type Said = { t: string; [k: string]: unknown };

/**
 * The hub as a socket: welcomes, answers a read by id with no rows, and notes every frame sent after the hello. With
 * `protocol`, it closes each line it welcomes as a hub that cannot read a frame does.
 */
function fakeHub(opts: { protocol?: boolean } = {}) {
  const hub = { said: [] as Said[], hellos: [] as Said[], dials: [] as number[], protocol: opts.protocol ?? false };
  const frame = (body: object) => {
    const json = new TextEncoder().encode(JSON.stringify(body));
    const out = new Uint8Array(json.length + 2);
    out[0] = VERSION;
    out.set(json, 2);
    return out.buffer;
  };
  class Socket {
    binaryType = "arraybuffer";
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      hub.dials.push(Date.now());
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(data: Uint8Array) {
      if (data[1] !== 0) return; // deflated: nothing here is large
      const said = JSON.parse(new TextDecoder().decode(data.subarray(2))) as Said;
      if (said.t === "hello") {
        hub.hellos.push(said);
        const welcome = frame({ t: "welcome", member: "m", rev: 0, batch_ms: 10, screenful: 10, warm_most: 1, version: VERSION });
        setTimeout(() => {
          this.onmessage?.({ data: welcome });
          if (hub.protocol) {
            this.onmessage?.({ data: frame({ t: "bye", why: "protocol", reason: "the body is not a frame" }) });
            this.close(1002, "the body is not a frame");
          }
        }, 0);
        return;
      }
      hub.said.push(said);
      if (said.t === "get" && (said.what === "threads" || said.what === "items")) {
        setTimeout(() => this.onmessage?.({ data: frame({ t: "got", req: said.req, rev: 0, rows: [] }) }), 0);
      }
    }
    close(code = 1000, reason = "") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
  }
  return { hub, socket: Socket as unknown as typeof WebSocket };
}

const kinds = (said: Said[]) => said.filter((f) => f.t !== "ping").map((f) => (f.t === "get" ? `get:${String(f.what)}` : f.t));

test("reads by id send only ids the hub reads; none at all is answered on the device", async () => {
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, healthz: null });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 5_000, "the welcome");
    await sleep(50);
    hub.said.length = 0;

    assert.deepEqual(await pill.fetchThreads(["thr_bad", "thr_ZZZZZZZZZZZZZZZZZZZZZZZZZZ"]), []);
    assert.deepEqual(await pill.fetchItems(["itm_bad"]), []);
    assert.deepEqual(kinds(hub.said), [], "nothing went for reads of bad ids alone");

    assert.deepEqual(await pill.fetchThreads(["thr_bad", THREAD, "thr_sent_ref", THREAD_2]), []);
    assert.deepEqual(await pill.fetchItems([ITEM, "itm_bad"]), []);
    const gets = hub.said.filter((f) => f.t === "get");
    assert.deepEqual(gets.map((f) => f.threads ?? f.items), [[THREAD, THREAD_2], [ITEM]], "only the good ids went");

    hub.said.length = 0;
    await assert.rejects(pill.detail("thr_bad", 3), /invalid id/);
    await assert.rejects(pill.closedItems("prj_bad"), /invalid id/);
    assert.deepEqual(kinds(hub.said), [], "a detail or read naming a bad id never went");
    assert.equal(pill.status.line, "open");
    assert.equal(engine.welcomes, 1, "no line dropped");
  } finally {
    await close();
  }
});

test("a thread that is no thread is never opened, and its window says so; a project that is no project is Home", async () => {
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, healthz: null, closeGrace: AT_ONCE }, KEEP_NOTHING);
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 5_000, "the welcome");
    await sleep(50);
    hub.said.length = 0;

    let window: { failed?: string; loading: boolean } | undefined;
    const watch = pill.watchThread("thr_bad", (w) => (window = w));
    await until(() => window !== undefined, 2_000, "the window");
    assert.equal(window!.failed, "invalid id");
    assert.equal(window!.loading, false);
    watch.more();
    watch.jumpTo(5);
    await sleep(30);
    watch.stop();

    pill.view("prj_bad");
    const stopBoard = pill.watchBoard("prj_bad", () => {});
    await sleep(50);
    stopBoard();
    const said = hub.said.filter((f) => f.t !== "ping");
    assert.ok(!said.some((f) => f.t === "open" || f.t === "close" || f.t === "page" || f.t === "get"), JSON.stringify(said));
    assert.ok(!JSON.stringify(said).includes("_bad"), `a bad id went: ${JSON.stringify(said)}`);
    assert.deepEqual(said.find((f) => f.t === "view"), { t: "view", project: null });

    // A good one still opens, and goes again on a new line; the bad one never does.
    hub.said.length = 0;
    const good = pill.watchThread(THREAD, () => {});
    const bad = pill.watchThread("thr_bad", () => {});
    await until(() => hub.said.some((f) => f.t === "open"), 2_000, "the open");
    assert.deepEqual(hub.said.filter((f) => f.t === "open").map((f) => f.thread), [THREAD]);
    good.stop();
    bad.stop();
    await sleep(30);
    assert.deepEqual(hub.said.filter((f) => f.t === "close").map((f) => f.thread), [THREAD]);
    assert.equal(engine.welcomes, 1, "no line dropped");
  } finally {
    await close();
  }
});

test("a hub that closes every line for breaking the frames is dialled again after a growing wait", async () => {
  const { hub, socket } = fakeHub({ protocol: true });
  const { engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 60_000, dialMost: 1_000, healthz: null });
  try {
    await until(() => engine.welcomes >= 1, 5_000, "the first welcome");
    // Before: a welcome reset the wait to `waitFirst`, and the line was dialled again every few tens of ms.
    await sleep(1_200);
    assert.equal(hub.dials.length, 1, `dialled ${hub.dials.length} times in 1.2 s after a protocol close`);
    await until(() => hub.dials.length >= 2, PROTOCOL_WAIT_FIRST * 2, "the dial after the wait");
    const gap = hub.dials[1]! - hub.dials[0]!;
    assert.ok(gap >= PROTOCOL_WAIT_FIRST - 50, `${gap} ms between dials`);
  } finally {
    await close();
  }
});

test("the wait a protocol close begins doubles, outlives a welcome, and ends once a line stays up", () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    class NoSocket {
      constructor() {
        throw new Error("not dialled here");
      }
    }
    const line = new Line({ url: "ws://x/feed", socket: NoSocket as unknown as typeof WebSocket, greet: () => [], frame: () => {}, waitFirst: 20, waitMost: 30_000 });
    assert.equal(line.protocolBackoff, 0);
    line.bye("protocol", "x");
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST);
    // Welcomed and closed again at once: doubled, the welcome notwithstanding.
    line.welcomed();
    mock.timers.tick(100);
    line.bye("protocol", "x");
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST * 2);
    for (let i = 0; i < 10; i++) {
      line.welcomed();
      line.bye("protocol", "x");
    }
    assert.equal(line.protocolBackoff, 30_000, "at most the longest wait");
    // A line that stays up long enough lets it go; the next protocol close begins afresh.
    line.welcomed();
    mock.timers.tick(PROTOCOL_STABLE);
    line.bye("protocol", "x");
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST);
    // Other goodbyes leave it as it is.
    line.bye("stopping", "x");
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST);
  } finally {
    mock.timers.reset();
  }
});

test("a project or a kept tail the hub cannot read never goes in the hello: the line is welcomed", async () => {
  const name = `malformed-hello-${Date.now()}`;
  const disk = new IdbDisk(name);
  await disk.save({
    wholes: [],
    emptied: [],
    rows: new Map(),
    have: { core: 4, open: 4, threads: 4 },
    member: "m",
    tails: { thr_bad: 3, [THREAD]: 2, thr_ZZZZZZZZZZZZZZZZZZZZZZZZZZ: 9 },
    runs: [],
    runsGone: [],
  });
  disk.close();
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, project: "prj_bad", disk: new IdbDisk(name), waitFirst: 20, waitMost: 200, dialMost: 1_000, healthz: null });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 5_000, "the welcome");
    const hello = hub.hellos[0]!;
    assert.equal(hello.project, null, "a project the hub cannot read is Home");
    assert.deepEqual(hello.tails, { [THREAD]: 2 }, "only tails of threads the hub reads");
    // A good project is said as it is.
    pill.view(PROJECT);
    await until(() => hub.said.some((f) => f.t === "view"), 2_000, "the view");
    assert.deepEqual(hub.said.find((f) => f.t === "view"), { t: "view", project: PROJECT });
    assert.equal(engine.welcomes, 1, "no line dropped");
  } finally {
    await close();
  }
});

test("a plain drop after a welcomed line stayed up lets a protocol close's wait go; one sooner keeps it", () => {
  mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  try {
    type Fake = { readyState: number; onopen: (() => void) | null; onclose: ((e: { code: number; reason: string }) => void) | null };
    const made: Fake[] = [];
    class FakeSocket {
      binaryType = "arraybuffer";
      readyState = 0;
      onopen: (() => void) | null = null;
      onclose: ((e: { code: number; reason: string }) => void) | null = null;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        made.push(this);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    const open = (ws: Fake) => {
      ws.readyState = 1;
      ws.onopen?.();
    };
    const drop = (ws: Fake, code: number) => {
      ws.readyState = 3;
      ws.onclose?.({ code, reason: "gone" });
    };
    const line = new Line({ url: "ws://x/feed", socket: FakeSocket as unknown as typeof WebSocket, greet: () => [], frame: () => {}, waitFirst: 20, waitMost: 30_000, pingAfter: 600_000, deadAfter: 600_000, dialMost: 600_000, onLine: () => true });
    line.dial();
    open(made[0]!);
    line.welcomed();
    // Closed for breaking the frames: the next dial waits at least the protocol wait.
    line.bye("protocol", "the body is not a frame");
    drop(made[0]!, 1002);
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST);
    mock.timers.tick(PROTOCOL_WAIT_FIRST - 1);
    assert.equal(made.length, 1, "dialled again before the protocol wait");
    mock.timers.tick(PROTOCOL_WAIT_FIRST);
    assert.equal(made.length, 2);
    // Welcomed, then a plain drop a second later: still within the window, the wait holds.
    open(made[1]!);
    line.welcomed();
    mock.timers.tick(1_000);
    drop(made[1]!, 1006);
    assert.equal(line.protocolBackoff, PROTOCOL_WAIT_FIRST, "a drop soon after a welcome keeps the wait");
    mock.timers.tick(PROTOCOL_WAIT_FIRST - 1);
    assert.equal(made.length, 2, "dialled again before the protocol wait");
    mock.timers.tick(PROTOCOL_WAIT_FIRST);
    assert.equal(made.length, 3);
    // Welcomed and up past the window, then a plain drop: the wait is let go, and the next dial is quick again.
    open(made[2]!);
    line.welcomed();
    mock.timers.tick(PROTOCOL_STABLE);
    drop(made[2]!, 1006);
    assert.equal(line.protocolBackoff, 0);
    mock.timers.tick(25);
    assert.equal(made.length, 4, "dialled again within waitFirst");
    line.stop("done");
  } finally {
    mock.timers.reset();
  }
});
