// A line moved to a better way (`Line.swap`, make-before-break) with the copy caught up: what it missed comes in with
// `caughtUp` true all along, so no screen says "Syncing" for a move nobody asked to see; the catch-up's end is told all
// the same (`onCaughtUp`), what came with it reaches the page, and commands made meanwhile are applied. A first
// catch-up, a line dialled again after a drop, and a collection sent whole are said as they are. And a gentle check
// (`resumed({ fromBackground: false })`) through the engine: the line asked, its ways left alone.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import { RESUME_QUIET_MS } from "../src/client.js";
import { NoDisk } from "../src/disk.js";
import type { ClientFrame, Row } from "../src/frames.js";
import { startLocal } from "../src/local.js";
import type { Status } from "../src/protocol.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

const MEMBER = "mem_01JD0000000000000000000003";
const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000, saveEvery: 20, locks: null };

const threadRow = (n: number, rev: number, title = `Thread ${n}`): Row => ({
  id: `thr_01JD000000000000000${String(n).padStart(7, "0")}`,
  project: null,
  title,
  state: "asleep",
  origin: { kind: "member", member: MEMBER },
  pinned: false,
  last_at: 1_794_873_600_000 + n,
  rev,
  created_rev: 10 + n,
});

const welcome = (rev: number) => ({ t: "welcome", member: MEMBER, rev, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: ["catch_up_parts"], hub_key: "hpk_0123456789abcdef0123" });
const put = (row: Row) => ({ change: "put", row: { kind: "thread", row } });
const parts = (rev: number) => [{ t: "caught_up", rev, part: "core" }, { t: "caught_up", rev, part: "first" }, { t: "caught_up", rev, part: "threads" }];
/** A first catch-up, every collection whole. */
const whole = (rev: number, rows: Row[]) => [
  { t: "rows", reset: ["core"], changes: [{ change: "put", row: { kind: "workspace", row: { name: "Played", rev: 1 } } }] },
  { t: "rows", reset: ["threads"], changes: rows.map(put) },
  { t: "rows", reset: ["open"], changes: [] },
  ...parts(rev),
  { t: "caught_up", rev },
];

interface Wire {
  readyState: number;
  /** What it was sent, read. */
  heard: ClientFrame[];
  /** Answers the client with a frame. */
  say(...frames: object[]): void;
  drop(): void;
}

/** A hub that says only what the test tells it to: every socket made is kept. */
function hub() {
  const made: Wire[] = [];
  class Played implements Wire {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "arraybuffer";
    bufferedAmount = 0;
    heard: ClientFrame[] = [];
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    constructor(readonly url: string) {
      made.push(this);
      setImmediate(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      });
    }
    send(data: Uint8Array) {
      if (data[1] === 0) this.heard.push(JSON.parse(new TextDecoder().decode(data.subarray(2))) as ClientFrame);
    }
    say(...frames: object[]) {
      for (const frame of frames) {
        const body = new TextEncoder().encode(JSON.stringify(frame));
        const out = new Uint8Array(body.length + 2);
        out[0] = 1;
        out.set(body, 2);
        this.onmessage?.({ data: out.buffer });
      }
    }
    close() {
      this.readyState = 3;
    }
    drop() {
      this.readyState = 3;
      this.onclose?.({ type: "close", code: 1006, reason: "gone" });
    }
  }
  return { made, Socket: Played as unknown as typeof WebSocket };
}

/** A client caught up at 50 with one thread, every status its listeners and `until` are told from there on. */
async function caughtUpClient(more: { dialMost?: number } = {}) {
  const { made, Socket } = hub();
  const local = await startLocal({ url: "wss://hub.example.com/", token: "t", disk: new NoDisk(), socket: Socket, ...quick, ...more });
  const { pill, engine } = local;
  await until(() => made[0]?.heard.some((f) => f.t === "hello") ?? false, 3_000, "the hello");
  const first: boolean[] = [];
  void pill.until((s) => (first.push(s.caughtUp), s.caughtUp));
  made[0]!.say(welcome(50));
  await sleep(10);
  assert.equal(engine.caughtUp, false, "a first catch-up is said as it is");
  made[0]!.say(...whole(50, [threadRow(1, 40)]));
  await pill.until((s) => s.caughtUp && s.sync?.phase === "ready");
  assert.ok(first.includes(false));
  const told: Status[] = [];
  pill.onStatus((s) => told.push(s));
  const raw: Status[] = [];
  void pill.until((s) => (raw.push(s), false));
  raw.length = 0;
  let caught = 0;
  pill.onCaughtUp(() => caught++);
  /** Another way to the hub, open: the line moved onto it. */
  const move = async () => {
    const ws = new Socket("ws://192.168.1.20:7420/") as unknown as Wire & WebSocket;
    await until(() => ws.readyState === 1, 3_000, "the other way open");
    assert.equal(engine.line.swap(ws), true);
    await until(() => ws.heard.some((f) => f.t === "hello"), 3_000, "the hello on the other way");
    return ws as Wire;
  };
  return { ...local, made, told, raw, move, caught: () => caught };
}

test("moved to another way caught up, the copy stays caught up while what it missed comes; its end is told, its rows drawn, a command made meanwhile answered", async () => {
  const c = await caughtUpClient();
  try {
    const rows = new Map<string, Row | null>();
    const id = threadRow(2, 0).id as string;
    c.pill.watchRow("thread", id, (row) => rows.set(id, row));
    const ws = await c.move();
    const hello = ws.heard.find((f) => f.t === "hello") as Extract<ClientFrame, { t: "hello" }>;
    assert.deepEqual(hello.have, { core: 50, open: 50, threads: 50 });
    ws.say(welcome(52));
    await sleep(20);
    assert.equal(c.engine.copy.catching, true, "the catch-up goes on underneath");
    assert.equal(c.pill.status.sync?.phase, "history", "reads by page wait for its end, as on `behind`");
    // A command made mid catch-up goes on the line, and its answer comes.
    const sent = c.pill.send("thread.rename", { thread: threadRow(1, 0).id as string, title: "Renamed" });
    await until(() => ws.heard.some((f) => f.t === "cmd"), 3_000, "the command sent");
    ws.say({ t: "rows", changes: [put(threadRow(2, 52, "Missed"))] });
    await sleep(20);
    assert.equal(c.caught(), 0, "not told before its end");
    ws.say(...parts(52), { t: "caught_up", rev: 52 });
    await until(() => c.caught() === 1, 3_000, "the catch-up's end told");
    await until(() => rows.get(id)?.title === "Missed", 3_000, "what was missed reaches the page");
    const cmd = ws.heard.find((f) => f.t === "cmd") as Extract<ClientFrame, { t: "cmd" }>;
    ws.say({ t: "done", id: cmd.id, rev: 52, output: { kind: "done" } });
    assert.equal((await sent.answer).ok, true);
    await sleep(50);
    assert.ok(c.raw.length > 0 && c.raw.every((s) => s.caughtUp && s.line === "open"), JSON.stringify(c.raw.map((s) => [s.line, s.caughtUp])));
    assert.ok(c.told.every((s) => s.caughtUp && s.line === "open"), "no screen is told it is syncing");
    assert.equal(c.caught(), 1, "once");
    assert.equal(c.pill.status.rev, 52);
    assert.equal(c.pill.status.sync?.phase, "ready");
  } finally {
    await c.close();
  }
});

test("a line dialled again after a drop is not caught up until it says so, one moved before the drop too", async () => {
  const c = await caughtUpClient();
  try {
    const moved = await c.move();
    // It drops before its welcome: the next line is a reconnect.
    moved.drop();
    await until(() => c.made.length === 3 && c.made[2]!.heard.some((f) => f.t === "hello"), 3_000, "dialled again");
    c.made[2]!.say(welcome(60));
    await until(() => c.pill.status.caughtUp === false, 3_000, "said to be catching up");
    c.made[2]!.say(...parts(60), { t: "caught_up", rev: 60 });
    await until(() => c.pill.status.caughtUp, 3_000, "caught up");
    assert.equal(c.caught(), 1, "told by the status's own edge, once");
  } finally {
    await c.close();
  }
});

test("moved, and a collection comes whole: said to be syncing, as any whole catch-up, and its end told once", async () => {
  const c = await caughtUpClient();
  try {
    const ws = await c.move();
    ws.say(welcome(70));
    await sleep(20);
    assert.equal(c.pill.status.caughtUp, true);
    ws.say({ t: "rows", reset: ["threads"], changes: [put(threadRow(3, 70))] });
    await until(() => c.pill.status.caughtUp === false, 3_000, "said as it is");
    ws.say(...parts(70), { t: "caught_up", rev: 70 });
    await until(() => c.pill.status.caughtUp, 3_000, "caught up");
    await sleep(20);
    assert.equal(c.caught(), 1);
  } finally {
    await c.close();
  }
});

test("back from under Notification Center, the engine asks the line and leaves its ways alone; the page's own show still moves them on", async () => {
  const c = await caughtUpClient();
  try {
    const seen: boolean[] = [];
    (c.engine as unknown as { multi: unknown }).multi = { setVisible: (v: boolean) => seen.push(v), lineState() {}, setSlow() {}, sawRtt() {}, snapshot: () => ({}), stop() {} };
    // Heard from long enough ago to be asked.
    (c.engine.line as unknown as { heard: number }).heard = Date.now() - 60_000;
    c.pill.resumed({ fromBackground: false });
    await until(() => c.made[0]!.heard.some((f) => f.t === "ping"), 3_000, "a ping");
    assert.equal(c.made.length, 1, "past the dead time, still asked first");
    assert.equal(c.made[0]!.readyState, 1);
    assert.deepEqual(seen, [], "no show: no better way tried for it");
    c.made[0]!.say({ t: "pong", n: 1 });
    c.pill.resumed();
    await until(() => seen.length > 0, 3_000, "a real return says it is shown");
    assert.deepEqual(seen, [true]);
  } finally {
    await c.close();
  }
});

test("a socket a short app switch left half-open: the return's ping waits its 6 s, the line is dialled again and caught up, and no screen is told", async () => {
  // As through a relay or with several ways: a dial longer than 10 s has its check wait 6 s, past the return's 4 s quiet.
  const c = await caughtUpClient({ dialMost: 12_000 });
  try {
    (c.engine.line as unknown as { heard: number }).heard = Date.now() - 10_000;
    const t0 = Date.now();
    c.pill.resumed();
    await until(() => c.made[0]!.heard.some((f) => f.t === "ping"), 3_000, "the check's ping");
    // Read from every status as it came: the redial opens again within a millisecond here.
    await until(() => c.raw.some((s) => s.line !== "open"), 8_000, "no answer: the line found dead");
    const found = Date.now() - t0;
    assert.ok(found >= RESUME_QUIET_MS && found >= 5_900, `after the return's own quiet: ${found} ms`);
    await until(() => c.made.length === 2 && c.made[1]!.heard.some((f) => f.t === "hello"), 3_000, "dialled again at once");
    // Longer than the 0.8 s the app waits before it says "Reconnecting".
    await sleep(1_500);
    c.made[1]!.say(welcome(55), ...parts(55), { t: "caught_up", rev: 55 });
    await until(() => c.pill.status.caughtUp && c.pill.status.rev === 55, 3_000, "caught up");
    await sleep(50);
    assert.ok(c.raw.some((s) => s.line !== "open") && c.raw.some((s) => !s.caughtUp), "the line did drop and catch up");
    assert.ok(c.told.length > 0 && c.told.every((s) => s.line === "open" && s.caughtUp), JSON.stringify(c.told.map((s) => [s.line, s.caughtUp])));
    assert.equal(c.caught(), 1);
  } finally {
    await c.close();
  }
});
