// A page brought back (iOS Safari or a home-screen app over Tailscale) finds
// its line again in seconds: a line still said open is checked the moment the
// page is shown, or the moment its timers find they were frozen, and one a
// sleep left half-open is dialled again at once, not after the keepalive's dead
// time. A large upload or read on a slow link is never cut by it: bytes still
// leaving count as the line being alive, the keepalive keeps its 25 s / 45 s,
// and a window switched back to while it was shown is no wake. The page says
// it is shown on a back-forward restore (`pageshow` persisted) and on `focus`
// after being put away, once for a burst, and never before the engine read the
// device's copy. The device's database, closed by the browser under the page,
// is opened again; one made afresh under it is saved whole, not by a delta.
//
// The line's clock is node's mock: `setTime` moves the time without running
// a timer, as a frozen page does; `tick` moves it and runs what fell due, all
// with the clock at the tick's end, so `step` moves it one keepalive check at
// a time.

import "fake-indexeddb/auto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";

import { Line } from "../src/line.js";
import type { LineOptions, LineState } from "../src/line.js";
import { BACKGROUND_EXPIRING_EVENT, Pill, RESUME_QUIET_MS, RETURN_CHECK_MS, SYNC_WAKE_EVENT, WAKE_RACE_MS } from "../src/client.js";
import type { Port } from "../src/client.js";
import { IdbDisk, NoDisk, connectionLost } from "../src/disk.js";
import type { Delta } from "../src/disk.js";
import { VERSION } from "../src/frames.js";
import { Engine, HIDDEN_SAVE_GRACE_MS, HIDDEN_SAVE_MS, saveWait } from "../src/engine.js";
import type { Status, ToPage } from "../src/protocol.js";
import { directRoute } from "../src/routes.js";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

interface Fake {
  url: string;
  readyState: number;
  /** Bytes still to go out, as the test says. */
  bufferedAmount: number;
  sent: Array<{ t: string; n?: number }>;
  closed: { code?: number; reason?: string } | null;
  /** `send` throws, as on a socket the platform already let go. */
  failSend: boolean;
  /** What is sent waits in `bufferedAmount` until the next turn of the clock, as a browser's socket holds it. */
  drains: boolean;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  open(): void;
  hear(frame: { t: string; n?: number }): void;
}

/** Made-up WebSockets that open, hear and close only when told: every one made is kept. */
function sockets() {
  const made: Fake[] = [];
  class Made implements Fake {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    binaryType = "blob";
    sent: Array<{ t: string; n?: number }> = [];
    closed: { code?: number; reason?: string } | null = null;
    failSend = false;
    drains = false;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    constructor(readonly url: string) {
      made.push(this);
    }
    send(data: Uint8Array) {
      if (this.readyState !== 1 || this.failSend) throw new Error("the socket is not open");
      this.sent.push(JSON.parse(decoder.decode(data.subarray(2))));
      if (this.drains) {
        this.bufferedAmount += data.byteLength;
        setTimeout(() => (this.bufferedAmount = Math.max(0, this.bufferedAmount - data.byteLength)), 0);
      }
    }
    close(code?: number, reason?: string) {
      this.closed = { code, reason };
      this.readyState = 3;
    }
    open() {
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }
    hear(frame: { t: string; n?: number }) {
      const body = encoder.encode(JSON.stringify(frame));
      const bytes = new Uint8Array(body.length + 2);
      bytes[0] = VERSION;
      bytes[1] = 0;
      bytes.set(body, 2);
      this.onmessage?.({ data: bytes.buffer });
    }
  }
  return { made, Socket: Made as unknown as typeof WebSocket };
}

/** A line on made-up sockets, open, with the clock mocked from 0. Defaults: ping after 25 s, dead after 45 s, checked every 2.5 s. */
function openLine(t: TestContext, extra: Partial<LineOptions> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const { made, Socket } = sockets();
  const states: Array<[LineState, string | undefined]> = [];
  const heard: string[] = [];
  const line = new Line({
    url: "ws://hub.tail/feed",
    socket: Socket,
    greet: () => [],
    frame: (frame) => heard.push(frame.t),
    state: (s, why) => states.push([s, why]),
    // A redial after the wait would take a second: one at once is seen at once.
    waitFirst: 1_000,
    waitMost: 1_000,
    ...extra,
  });
  line.dial();
  assert.equal(made.length, 1);
  made[0]!.open();
  assert.equal(line.state, "open");
  return { line, made, states, heard, first: made[0]! };
}

/** Moves the mocked clock `ms` on, stopping at every keepalive check (each 2.5 s from 0), so each runs at its own time. `each` runs after every stop. */
function step(t: TestContext, ms: number, each?: () => void) {
  while (ms > 0) {
    const now = Date.now();
    const d = Math.min(ms, 2_500 - (now % 2_500));
    t.mock.timers.tick(d);
    ms -= d;
    each?.();
  }
}

const pings = (ws: Fake) => ws.sent.filter((f) => f.t === "ping");
const offlineWhy = (states: Array<[LineState, string | undefined]>) => states.filter(([s]) => s === "offline").map(([, why]) => why);
/** Lets the line read what it heard (its reads run on promises). */
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve)).then(() => Promise.resolve());

// The wake check.

test("woken on a line said open but silent past the dead time, it is closed and dialled again at once", (t) => {
  const { line, made, states, first } = openLine(t);
  // The page froze: no timer ran, the time moved on.
  t.mock.timers.setTime(50_000);
  line.nudge();
  assert.ok(first.closed, "the zombie socket is closed");
  assert.equal(made.length, 2, "dialled again at once, not after the wait");
  assert.equal(line.state, "dialling");
  assert.deepEqual(offlineWhy(states), ["nothing heard while away"]);
  assert.equal(pings(first).length, 0, "no ping is sent on a line taken as dead");
  made[1]!.open();
  assert.equal(line.state, "open");
  line.stop("done");
});

test("woken on a line said open whose socket closed with no word, it is dialled again at once", (t) => {
  const { line, made, states, first } = openLine(t);
  t.mock.timers.setTime(800);
  // Closed by the platform while away, its close event never came.
  first.readyState = 3;
  line.nudge();
  assert.equal(made.length, 2, "dialled again at once");
  assert.equal(line.state, "dialling");
  assert.deepEqual(offlineWhy(states), ["the line closed while away"]);
  line.stop("done");
});

test("woken on a half-open line, a ping goes; with no answer within probeMost it is dialled again at once", (t) => {
  const { line, made, states, first } = openLine(t);
  t.mock.timers.setTime(5_000);
  line.nudge();
  assert.equal(pings(first).length, 1, "a ping checks the line");
  assert.equal(made.length, 1, "the line is not dropped yet");
  // A second wake while the check is out sends no second ping.
  line.nudge();
  assert.equal(pings(first).length, 1);
  t.mock.timers.tick(3_999);
  assert.equal(line.state, "open", "still waiting for the answer");
  assert.equal(made.length, 1);
  t.mock.timers.tick(1);
  assert.ok(first.closed, "the silent socket is closed");
  assert.equal(made.length, 2, "dialled again at once");
  assert.deepEqual(offlineWhy(states), ["the hub did not answer the wake check"]);
  line.stop("done");
});

test("woken on a healthy line, the ping's answer keeps it open and nothing is dialled", async (t) => {
  const { line, made, states, heard, first } = openLine(t);
  t.mock.timers.setTime(5_000);
  line.nudge();
  const ping = pings(first)[0]!;
  t.mock.timers.tick(400);
  first.hear({ t: "pong", n: ping.n! });
  await settle();
  assert.deepEqual(heard, ["pong"]);
  step(t, 5_000);
  assert.equal(line.state, "open");
  assert.equal(made.length, 1, "no reconnect");
  assert.equal(first.closed, null);
  assert.deepEqual(offlineWhy(states), []);
  line.stop("done");
});

test("any frame heard answers the check, not only the pong", (t) => {
  const { line, made, first } = openLine(t);
  t.mock.timers.setTime(5_000);
  line.nudge();
  first.hear({ t: "unknown_to_this_client" });
  // The page's own overdue tick, at the wake (the mock runs it only when told).
  t.mock.timers.tick(1);
  step(t, 10_000);
  assert.equal(line.state, "open");
  assert.equal(made.length, 1);
  line.stop("done");
});

test("woken on a line heard just now, no ping is sent", (t) => {
  const { line, made, first } = openLine(t);
  t.mock.timers.setTime(1_000);
  line.nudge();
  line.nudge();
  assert.equal(pings(first).length, 0, "a line heard from 1 s ago needs no check");
  step(t, 5_000);
  assert.equal(made.length, 1);
  assert.equal(line.state, "open");
  line.stop("done");
});

test("woken on a line that cannot send, it is dialled again at once", (t) => {
  const { line, made, states, first } = openLine(t);
  t.mock.timers.setTime(5_000);
  first.failSend = true;
  line.nudge();
  assert.equal(made.length, 2);
  assert.deepEqual(offlineWhy(states), ["the line could not send"]);
  line.stop("done");
});

test("a check waits 6 s when a dial is given more than 10 s (a relay, or ways raced), and as long as told otherwise", (t) => {
  {
    const { line, made } = openLine(t, { dialMost: 35_000 });
    t.mock.timers.setTime(5_000);
    line.nudge();
    t.mock.timers.tick(5_999);
    assert.equal(made.length, 1, "the check waits 6 s");
    t.mock.timers.tick(1);
    assert.equal(made.length, 2);
    line.stop("done");
    t.mock.timers.reset();
  }
  {
    const { line, made } = openLine(t, { probeMost: 800 });
    t.mock.timers.setTime(5_000);
    line.nudge();
    t.mock.timers.tick(799);
    assert.equal(made.length, 1);
    t.mock.timers.tick(1);
    assert.equal(made.length, 2, "probeMost as told");
    line.stop("done");
  }
});

// A page frozen with no word (no visibilitychange, no pageshow): its timers find out.

test("a keepalive tick long after the last (the page was frozen) checks the line as a wake does", (t) => {
  const { line, made, states, first } = openLine(t);
  step(t, 5_000);
  // Frozen 15 s: no timer ran. The overdue tick runs on thaw.
  t.mock.timers.setTime(20_000);
  t.mock.timers.tick(1);
  assert.equal(pings(first).length, 1, "the thawed tick checks the line with a ping");
  assert.equal(made.length, 1);
  t.mock.timers.tick(4_000);
  assert.equal(made.length, 2, "no answer: dialled again at once");
  assert.deepEqual(offlineWhy(states), ["the hub did not answer the wake check"]);
  line.stop("done");
});

test("frozen past the dead time, the thawed tick dials again at once", (t) => {
  const { line, made, states } = openLine(t);
  t.mock.timers.setTime(60_000);
  t.mock.timers.tick(1);
  assert.equal(made.length, 2);
  assert.deepEqual(offlineWhy(states), ["nothing heard while away"]);
  line.stop("done");
});

test("frozen, the line answering keeps it", async (t) => {
  const { line, made, first } = openLine(t);
  t.mock.timers.setTime(20_000);
  t.mock.timers.tick(1);
  first.hear({ t: "pong", n: pings(first)[0]!.n! });
  await settle();
  step(t, 10_000);
  assert.equal(made.length, 1);
  assert.equal(line.state, "open");
  line.stop("done");
});

// The keepalive: 25 s / 45 s, no short check of its own.

test("the keepalive pings after 25 s of silence and drops the line only past 45 s, not 5 s after its ping", (t) => {
  const { line, made, states, first } = openLine(t);
  step(t, 25_000);
  assert.equal(pings(first).length, 0, "nothing yet at 25 s");
  step(t, 2_500);
  assert.equal(pings(first).length, 1, "a ping at the first check past 25 s");
  step(t, 17_500);
  assert.equal(made.length, 1, "still up at 45 s: a slow link has its headroom");
  assert.equal(line.state, "open");
  step(t, 2_500);
  assert.equal(made.length, 1, "the drop waits its wait");
  assert.deepEqual(offlineWhy(states), ["nothing heard from the hub"]);
  line.stop("done");
});

test("a keepalive ping answered keeps the line open", async (t) => {
  const { line, made, first } = openLine(t);
  step(t, 27_500);
  first.hear({ t: "pong", n: pings(first)[0]!.n! });
  await settle();
  step(t, 30_000);
  assert.equal(made.length, 1);
  assert.equal(line.state, "open");
  line.stop("done");
});

test("a keepalive ping that cannot be sent closes the line", (t) => {
  const { line, states, first } = openLine(t);
  first.failSend = true;
  step(t, 27_500);
  assert.ok(first.closed);
  assert.deepEqual(offlineWhy(states), ["the line could not send"]);
  line.stop("done");
});

test("a large read arriving for 10 s, with nothing heard meanwhile and no wake, keeps the line", (t) => {
  const { line, made, first } = openLine(t);
  step(t, 2_000);
  // The 4 MiB piece is on its way: nothing is heard until it is all in.
  step(t, 10_000);
  first.hear({ t: "unknown_to_this_client" });
  assert.equal(made.length, 1);
  assert.equal(line.state, "open");
  assert.equal(pings(first).length, 0);
  line.stop("done");
});

// Bytes leaving count as the line being alive; bytes stuck do not.

test("an upload draining for 50 s with nothing heard keeps the line; once its bytes stop moving it drops after the dead time", (t) => {
  const { line, made, states, first } = openLine(t);
  first.bufferedAmount = 6_000_000;
  // 120 KB leave at every check: 50 s of a 5.6 MB piece on a slow uplink.
  step(t, 50_000, () => (first.bufferedAmount = Math.max(1, first.bufferedAmount - 120_000)));
  assert.equal(made.length, 1, "no drop while bytes leave, past the 45 s dead time");
  assert.equal(line.state, "open");
  // Stuck from 52.5 s (the last check that saw fewer bytes): the socket is gone under it.
  step(t, 45_000);
  assert.equal(line.state, "open", "the dead time counts from the last bytes that left");
  step(t, 5_000);
  assert.deepEqual(offlineWhy(states), ["nothing heard from the hub"]);
  line.stop("done");
});

test("woken during an upload, the check waits while its bytes leave, then dials again once they stop", (t) => {
  const { line, made, states, first } = openLine(t);
  step(t, 5_000);
  first.bufferedAmount = 3_000_000;
  // A wake past the dead time, but bytes are waiting: no redial at once; a check instead.
  t.mock.timers.setTime(50_000);
  line.nudge();
  assert.equal(made.length, 1);
  assert.equal(pings(first).length, 1);
  for (let i = 0; i < 5; i++) {
    first.bufferedAmount -= 500_000;
    t.mock.timers.tick(4_000);
    assert.equal(made.length, 1, "bytes left since the last look: still waiting");
  }
  // The bytes stop leaving.
  t.mock.timers.tick(4_000);
  assert.equal(made.length, 2, "nothing left and nothing heard: dialled again");
  assert.deepEqual(offlineWhy(states), ["the hub did not answer the wake check"]);
  line.stop("done");
});

test("woken on a half-open direct socket, the check's own ping leaving the send buffer is no sign of life: dialled again at 4 s, not 8 s", (t) => {
  const { line, made, states, first } = openLine(t);
  // A browser's socket: the ping sits in bufferedAmount as it is sent and leaves on the next turn, into a kernel that
  // takes it from a half-open TCP connection all the same.
  first.drains = true;
  t.mock.timers.setTime(5_000);
  line.nudge();
  assert.equal(pings(first).length, 1);
  assert.ok(first.bufferedAmount > 0, "the ping waits to go");
  t.mock.timers.tick(1);
  assert.equal(first.bufferedAmount, 0, "and leaves on the next turn");
  t.mock.timers.tick(3_998);
  assert.equal(made.length, 1, "still waiting for the answer");
  t.mock.timers.tick(1);
  assert.equal(made.length, 2, "no answer in 4 s: dialled again then, the ping's leaving not taken as bytes moving");
  assert.deepEqual(offlineWhy(states), ["the hub did not answer the wake check"]);
  line.stop("done");
});

test("woken during an upload on a socket whose sends wait in its buffer, the upload's bytes leaving still keep the check waiting", (t) => {
  const { line, made, first } = openLine(t);
  first.drains = true;
  first.bufferedAmount = 2_000_000;
  t.mock.timers.setTime(5_000);
  line.nudge();
  first.bufferedAmount -= 500_000;
  t.mock.timers.tick(4_000);
  assert.equal(made.length, 1, "the upload's bytes left: waiting another 4 s");
  t.mock.timers.tick(4_000);
  assert.equal(made.length, 2, "then nothing left and nothing heard: dialled again");
  line.stop("done");
});

test("woken on a half-open socket whose bytes sit unsent, it is still dialled again (a stuck buffer is not a live line)", (t) => {
  const { line, made, first } = openLine(t);
  first.bufferedAmount = 4_096;
  t.mock.timers.setTime(50_000);
  line.nudge();
  assert.equal(made.length, 1);
  t.mock.timers.tick(4_000);
  assert.equal(made.length, 2);
  line.stop("done");
});

// The gentle check: the app in front again after something lay over it (Notification Center), never put away.

test("a gentle check of a line silent past the dead time pings it first; answered, the socket is kept", async (t) => {
  const { line, made, states, first } = openLine(t);
  t.mock.timers.setTime(50_000);
  line.nudge("gentle");
  assert.equal(first.closed, null, "never dropped unasked");
  assert.equal(pings(first).length, 1);
  // The page's own overdue tick finds its timers late: the gentle check out decides, not the dead time.
  t.mock.timers.tick(1);
  assert.equal(first.closed, null);
  assert.equal(made.length, 1);
  t.mock.timers.tick(1_500);
  first.hear({ t: "pong", n: pings(first)[0]!.n! });
  await settle();
  step(t, 20_000);
  assert.equal(line.state, "open");
  assert.equal(made.length, 1, "the live socket was kept all along");
  assert.deepEqual(offlineWhy(states), []);
  line.stop("done");
});

test("a gentle check unanswered is dialled again as any check is; a real wake meanwhile past the dead time dials at once", (t) => {
  {
    const { line, made, states } = openLine(t);
    t.mock.timers.setTime(50_000);
    line.nudge("gentle");
    t.mock.timers.tick(3_999);
    assert.equal(made.length, 1, "still waiting for the answer");
    t.mock.timers.tick(1);
    assert.equal(made.length, 2);
    assert.deepEqual(offlineWhy(states), ["the hub did not answer the wake check"]);
    line.stop("done");
    t.mock.timers.reset();
  }
  {
    const { line, made, states } = openLine(t);
    t.mock.timers.setTime(50_000);
    line.nudge("gentle");
    line.nudge();
    assert.equal(made.length, 2);
    assert.deepEqual(offlineWhy(states), ["nothing heard while away"]);
    line.stop("done");
  }
});

test("a gentle check of a line heard just now sends nothing; one whose socket closed with no word, or that is down, is dialled at once", (t) => {
  {
    const { line, made, first } = openLine(t);
    t.mock.timers.setTime(1_000);
    line.nudge("gentle");
    assert.equal(pings(first).length, 0);
    first.readyState = 3;
    line.nudge("gentle");
    assert.equal(made.length, 2);
    line.stop("done");
    t.mock.timers.reset();
  }
  {
    const { line, made, first } = openLine(t, { waitFirst: 30_000, waitMost: 30_000 });
    first.readyState = 3;
    first.onclose!({ code: 1006, reason: "" });
    assert.equal(line.state, "offline");
    line.nudge("gentle");
    assert.equal(made.length, 2, "not after the wait");
    line.stop("done");
  }
});

test("woken in the back by the OS, an open line is asked before it is dropped; a page that was suspended dials a dead one at once", async (t) => {
  {
    // Awake in the back (its timers ran on time), only silent long: asked.
    const { line, made, first } = openLine(t, { pingAfter: 100_000, deadAfter: 45_000 });
    step(t, 40_000);
    t.mock.timers.setTime(45_500);
    line.nudge("back");
    assert.equal(first.closed, null, "never dropped unasked");
    assert.equal(pings(first).length, 1);
    first.hear({ t: "pong", n: pings(first)[0]!.n! });
    await settle();
    t.mock.timers.tick(1);
    step(t, 10_000);
    assert.equal(made.length, 1);
    line.stop("done");
    t.mock.timers.reset();
  }
  {
    // Suspended a minute: the page's own overdue tick says so, and the push's few seconds are not spent on the ping.
    const { line, made, states, first } = openLine(t);
    t.mock.timers.setTime(60_000);
    line.nudge("back");
    assert.equal(first.closed, null);
    t.mock.timers.tick(1);
    assert.equal(made.length, 2, "dialled at once by the frozen check");
    assert.deepEqual(offlineWhy(states), ["nothing heard while away"]);
    line.stop("done");
    t.mock.timers.reset();
  }
  {
    // Not open: as `online`, a dial begun with no network is begun again.
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
    const { made, Socket } = sockets();
    let onLine = false;
    const line = new Line({ url: "ws://hub.tail/feed", socket: Socket, greet: () => [], frame: () => {}, waitFirst: 1_000, waitMost: 1_000, onLine: () => onLine });
    line.dial();
    onLine = true;
    line.nudge("back");
    assert.equal(made.length, 2);
    line.stop("done");
  }
});

// Probes let go.

test("a check out when the line stops never dials", (t) => {
  const { line, made } = openLine(t);
  t.mock.timers.setTime(5_000);
  line.nudge();
  line.stop("done");
  t.mock.timers.tick(10_000);
  assert.equal(made.length, 1);
  assert.equal(line.state, "stopped");
});

test("a check out when the line moves to another socket is let go", (t) => {
  const { line, made } = openLine(t);
  t.mock.timers.setTime(5_000);
  line.nudge();
  const { Socket } = sockets();
  const better = new (Socket as unknown as new (url: string) => Fake)("ws://lan/feed");
  better.readyState = 1;
  assert.equal(line.swap(better as unknown as WebSocket), true);
  step(t, 5_000);
  assert.equal(line.state, "open");
  assert.equal(line.socket, better as unknown as WebSocket);
  assert.equal(made.length, 1);
  line.stop("done");
});

// Bursts of wakes.

test("wakes right after a wake's redial leave the fresh dial alone: one socket", (t) => {
  const { line, made } = openLine(t);
  t.mock.timers.setTime(50_000);
  line.nudge();
  assert.equal(made.length, 2, "the wake's own redial");
  assert.equal(line.state, "dialling");
  // visibilitychange, focus, pageshow, online, all at once.
  line.nudge();
  line.nudge();
  t.mock.timers.tick(1_000);
  line.nudge();
  assert.equal(made.length, 2, "one socket, not one a wake");
  assert.equal(made[1]!.closed, null, "the fresh dial is not thrown away");
  made[1]!.open();
  assert.equal(line.state, "open");
  line.stop("done");
});

test("a dial hanging past the check's wait is begun again on a wake", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const { made, Socket } = sockets();
  const line = new Line({ url: "ws://hub.tail/feed", socket: Socket, greet: () => [], frame: () => {}, waitFirst: 1_000, waitMost: 1_000 });
  line.dial();
  line.nudge();
  assert.equal(made.length, 1, "a dial just begun is left alone");
  // Frozen in the background mid-dial: its timer never ran.
  t.mock.timers.setTime(4_000);
  line.nudge();
  assert.ok(made[0]!.closed);
  assert.equal(made.length, 2);
  line.stop("done");
});

test("a dial begun with no network is begun again when the device is back online, however young; one begun since is left", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const { made, Socket } = sockets();
  let onLine = false;
  const line = new Line({ url: "ws://hub.tail/feed", socket: Socket, greet: () => [], frame: () => {}, waitFirst: 1_000, waitMost: 1_000, onLine: () => onLine });
  // The redial after a drop went while the device had no network: it cannot open.
  line.dial();
  t.mock.timers.tick(500);
  line.nudge();
  assert.equal(made.length, 1, "a wake still leaves a young dial alone");
  onLine = true;
  line.nudge("online");
  assert.ok(made[0]!.closed, "the dial begun with no network is given up");
  assert.equal(made.length, 2, "and begun again at once, on the network now there");
  // The rest of the burst (shown, focus, online again) leaves the fresh one to finish.
  t.mock.timers.tick(500);
  line.nudge("online");
  line.nudge();
  assert.equal(made.length, 2, "one socket");
  assert.equal(made[1]!.closed, null);
  made[1]!.open();
  assert.equal(line.state, "open");
  line.stop("done");
});

test("a way chosen begins a young dial again at once; a wake would leave it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const { made, Socket } = sockets();
  const line = new Line({ url: "ws://hub.tail/feed", socket: Socket, greet: () => [], frame: () => {}, waitFirst: 1_000, waitMost: 1_000, onLine: () => true });
  line.dial();
  t.mock.timers.tick(1_000);
  line.nudge();
  line.nudge("online");
  assert.equal(made.length, 1, "a wake, or online with a network all along, leaves the dial begun 1 s ago");
  line.nudge("chosen");
  assert.ok(made[0]!.closed);
  assert.equal(made.length, 2, "dialled again at once, for the way chosen");
  assert.equal(line.state, "dialling");
  line.stop("done");
});

test("a way chosen on an open line only checks it, as a wake does", (t) => {
  const { line, made, first } = openLine(t);
  t.mock.timers.setTime(1_000);
  line.nudge("chosen");
  assert.equal(made.length, 1);
  assert.equal(first.closed, null);
  assert.equal(line.state, "open");
  line.stop("done");
});

test("a wake on an open line keeps the wait a hub said goodbye with", (t) => {
  const { line, made, first } = openLine(t);
  line.bye("stopping", "the hub is stopping");
  t.mock.timers.setTime(1_000);
  // A wake heard 1 s after the last frame: no check, and the wait (2 s at least) is kept.
  line.nudge();
  first.readyState = 3;
  first.onclose!({ code: 1001, reason: "" });
  t.mock.timers.tick(1_400);
  assert.equal(made.length, 1, "not redialled after the first wait (0.75–1.25 s)");
  t.mock.timers.tick(1_200);
  assert.equal(made.length, 2, "redialled after the hub's wait (1.5–2.5 s)");
  line.stop("done");
});

// The page.

/** A page made up for `Pill.watchPage`: its `document`, the listeners on the global scope and on it, and a port. */
function withPage(fn: (page: { fire(type: string, event?: object): void; doc: { visibilityState: DocumentVisibilityState }; posted: unknown[]; pill: Pill; ready(): void; say(status: Partial<Status>): void; listening(): number }) => void) {
  const g = globalThis as unknown as Record<string, unknown>;
  const before = { document: Object.getOwnPropertyDescriptor(g, "document"), add: Object.getOwnPropertyDescriptor(g, "addEventListener"), remove: Object.getOwnPropertyDescriptor(g, "removeEventListener") };
  type L = (event?: object) => void;
  const listeners = new Map<string, Set<L>>();
  const docListeners = new Map<string, Set<L>>();
  const adder = (to: Map<string, Set<L>>) => (type: string, f: L) => {
    if (!to.has(type)) to.set(type, new Set());
    to.get(type)!.add(f);
  };
  const remover = (from: Map<string, Set<L>>) => (type: string, f: L) => from.get(type)?.delete(f);
  const doc = { visibilityState: "visible" as DocumentVisibilityState, addEventListener: adder(docListeners), removeEventListener: remover(docListeners) };
  Object.defineProperty(g, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(g, "addEventListener", { value: adder(listeners), configurable: true, writable: true });
  Object.defineProperty(g, "removeEventListener", { value: remover(listeners), configurable: true, writable: true });
  const posted: unknown[] = [];
  let receive: ((event: MessageEvent) => void) | null = null;
  const port: Port = { postMessage: (m) => posted.push(m), addEventListener: (_type, l) => (receive = l) };
  try {
    const pill = new Pill(port);
    (pill as unknown as { watchPage(): void }).watchPage();
    fn({
      fire(type, event) {
        for (const f of listeners.get(type) ?? []) f(event);
        for (const f of docListeners.get(type) ?? []) f(event);
      },
      doc,
      posted,
      pill,
      ready() {
        const status = { ...pill.status, ready: true } as Status;
        receive!({ data: { op: "status", status } satisfies ToPage } as MessageEvent);
      },
      say(change) {
        const status = { ...pill.status, ...change } as Status;
        receive!({ data: { op: "status", status } satisfies ToPage } as MessageEvent);
      },
      listening: () => [...listeners.values(), ...docListeners.values()].reduce((n, s) => n + s.size, 0),
    });
  } finally {
    for (const [key, d] of Object.entries(before)) {
      const name = key === "document" ? "document" : key === "add" ? "addEventListener" : "removeEventListener";
      if (d) Object.defineProperty(g, name, d);
      else delete g[name];
    }
  }
}

const SHOWN = { op: "shown", visible: true };
const HIDDEN = { op: "shown", visible: false };

test("before the engine read the device's copy, no wake is said: the engine dials by itself", () => {
  withPage(({ fire, posted, ready }) => {
    fire("pageshow", { persisted: true });
    fire("visibilitychange");
    fire("online");
    fire("focus");
    assert.deepEqual(posted, [], "nothing before ready");
    ready();
    fire("online");
    assert.deepEqual(posted, [{ op: "online" }], "online after ready is said");
  });
});

test("a pageshow is a wake only when the page came back from the back-forward cache", () => {
  withPage(({ fire, posted, ready }) => {
    ready();
    fire("pageshow", { persisted: false });
    fire("pageshow");
    assert.deepEqual(posted, [], "a page's own load says nothing");
    fire("pageshow", { persisted: true });
    assert.deepEqual(posted, [SHOWN]);
  });
});

test("a focus is a wake only after the page was put away: switching back to a window shown all along says nothing", () => {
  withPage(({ fire, doc, posted, ready }) => {
    ready();
    fire("focus");
    fire("focus");
    assert.deepEqual(posted, [], "a desktop window switched back to says nothing");
    // iOS: put away, then brought back saying only `focus`.
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("focus");
    fire("focus");
    assert.deepEqual(posted, [HIDDEN, SHOWN], "once, after being put away");
    // After pagehide too.
    posted.length = 0;
    fire("pagehide");
    fire("focus");
    assert.deepEqual(posted, [HIDDEN, SHOWN]);
  });
});

test("a burst of wakes is said once; put away and shown again at once, it is said again", () => {
  withPage(({ fire, doc, posted, ready }) => {
    ready();
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    fire("pageshow", { persisted: true });
    fire("focus");
    assert.deepEqual(posted, [HIDDEN, SHOWN], "visibilitychange + pageshow + focus: one shown");
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    assert.deepEqual(posted, [HIDDEN, SHOWN, HIDDEN, SHOWN], "a hide between lets the next show through at once");
    // While hidden, nothing says shown.
    posted.length = 0;
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    fire("focus");
    fire("pageshow", { persisted: true });
    assert.deepEqual(posted, [HIDDEN]);
  });
});

test("put away and shown again before the engine was ready, the show is said once it is", () => {
  withPage(({ fire, doc, posted, ready }) => {
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    assert.deepEqual(posted, [HIDDEN]);
    ready();
    assert.deepEqual(posted, [HIDDEN, SHOWN], "owed, said at ready");
    ready();
    assert.deepEqual(posted, [HIDDEN, SHOWN], "once");
  });
});

test("Pill.stop lets go of the page's listeners", () => {
  withPage(({ fire, posted, pill, ready, listening }) => {
    ready();
    assert.equal(listening(), 7);
    pill.stop();
    assert.equal(listening(), 0);
    posted.length = 0;
    fire("pagehide");
    fire("online");
    fire("pageshow", { persisted: true });
    assert.deepEqual(posted, []);
  });
});

// The native shell's own word (Mobile M7A): the app back in front, woken in the back, or its grace in the back ending.

test("the native shell's resume is a wake even when the web view never said it was hidden; with the page's own, said once", () => {
  withPage(({ fire, doc, posted, pill, ready }) => {
    pill.resumed();
    assert.deepEqual(posted, [], "before ready: owed, not said");
    ready();
    assert.deepEqual(posted, [SHOWN], "said once the engine is ready");
    posted.length = 0;
    // An app switch the web view said nothing of: the native resume alone wakes the line.
    pill.resumed();
    assert.deepEqual(posted, [], "a burst with the show just said is said once");
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    pill.resumed();
    assert.deepEqual(posted, [HIDDEN, SHOWN], "the page's show and the native resume together: one wake");
  });
});

test("the app's word that its page is shown, said before the page's own events reach the client, is the one show of that return", () => {
  withPage(({ fire, doc, posted, pill, ready }) => {
    ready();
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    pill.shown();
    assert.deepEqual(posted, [HIDDEN, SHOWN], "at once");
    fire("visibilitychange");
    fire("focus");
    pill.resumed();
    assert.deepEqual(posted, [HIDDEN, SHOWN], "once");
  });
});

test("woken in the back by the OS, the line is checked with the page still hidden; the grace ending saves the copy", () => {
  withPage(({ fire, doc, posted, ready }) => {
    fire(SYNC_WAKE_EVENT);
    assert.deepEqual(posted, [], "nothing before the copy is read");
    ready();
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    fire(SYNC_WAKE_EVENT);
    assert.deepEqual(posted, [HIDDEN, { op: "online", back: true }], "a check of the line, never a show");
    posted.length = 0;
    fire(BACKGROUND_EXPIRING_EVENT);
    assert.deepEqual(posted, [HIDDEN], "said hidden again: the engine saves now");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    assert.deepEqual(posted, [HIDDEN, SHOWN]);
  });
});

test("the native shell's word that the app was put away is a hide, said once, even with the page hidden all along", () => {
  withPage(({ fire, doc, posted, pill, ready }) => {
    ready();
    // Hidden, back as the app alone says it, and put away again: the page has nothing new to say.
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    pill.resumed({ fromBackground: true });
    assert.deepEqual(posted, [HIDDEN, SHOWN]);
    pill.backgrounded();
    assert.deepEqual(posted, [HIDDEN, SHOWN, HIDDEN], "said at once");
    pill.backgrounded();
    assert.deepEqual(posted, [HIDDEN, SHOWN, HIDDEN], "once");
    fire(BACKGROUND_EXPIRING_EVENT);
    assert.deepEqual(posted, [HIDDEN, SHOWN, HIDDEN, HIDDEN], "the grace ending still saves the copy");
    pill.resumed({ fromBackground: false });
    assert.deepEqual(posted.at(-1), SHOWN, "put away since: back all the same");
    // The page's own word first: the shell's adds nothing.
    posted.length = 0;
    fire("pagehide");
    pill.backgrounded();
    assert.deepEqual(posted, [HIDDEN]);
  });
});

test("put away again before the engine was ready, a show owed is not said once it is", () => {
  withPage(({ posted, pill, ready }) => {
    pill.resumed();
    pill.backgrounded();
    assert.deepEqual(posted, [HIDDEN]);
    ready();
    assert.deepEqual(posted, [HIDDEN], "nobody is there to be shown anything");
  });
});

test("just after the app comes back, a quick redial and catch-up are not said to the page; one that takes longer is", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ fire, doc, pill, ready, say }) => {
    ready();
    say({ line: "open", caughtUp: true });
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    const seen: Status[] = [];
    void pill.until((s) => (seen.push(s), false));
    const opened: number[] = [];
    pill.onLineOpen(() => opened.push(1));
    const caught: number[] = [];
    pill.onCaughtUp(() => caught.push(1));
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    // The half-open socket dialled again, welcomed, caught up: all within the quiet.
    say({ line: "dialling", caughtUp: false });
    say({ line: "open", caughtUp: false });
    t.mock.timers.tick(400);
    say({ line: "open", caughtUp: true, rev: 7 });
    assert.deepEqual(
      told.map((s) => [s.line, s.caughtUp, s.rev]),
      [[ "open", true, 7 ]],
      "the page saw only the settled copy",
    );
    assert.equal(seen.length, 1 + 3, "until() is told every status as it comes (after the one it was asked at)");
    assert.deepEqual(opened, [1], "the redial's open is told as it happens, though the page's status never left open");
    assert.deepEqual(caught, [1], "and its catch-up");
    assert.equal(pill.status.line, "open");
    // Still within the quiet: another dip is held too.
    say({ line: "dialling", caughtUp: false });
    assert.equal(told.length, 1);
    // Past it, the page is told the line as it is.
    t.mock.timers.tick(RESUME_QUIET_MS);
    assert.deepEqual(told.map((s) => s.line), ["open", "dialling"], "a slow reconnect is said once the quiet ends");
    // A dip long after the app came back is said at once.
    say({ line: "open", caughtUp: true });
    say({ line: "dialling", caughtUp: false });
    assert.deepEqual(told.map((s) => s.line), ["open", "dialling", "open", "dialling"]);
  });
});

test("a line that opens again and a copy caught up again are told as they happen, outside any quiet; let go, nothing more", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    const opened: string[] = [];
    const off = pill.onLineOpen(() => opened.push(pill.status.line));
    const caught: number[] = [];
    pill.onCaughtUp(() => caught.push(pill.status.rev));
    say({ line: "dialling" });
    say({ line: "open" });
    say({ line: "open", rev: 3 });
    say({ line: "open", caughtUp: true, rev: 4 });
    say({ line: "open", caughtUp: true, rev: 5 });
    assert.deepEqual(opened, ["open"], "one open, once");
    assert.deepEqual(caught, [4], "one catch-up, once");
    off();
    say({ line: "offline", caughtUp: false });
    say({ line: "open", caughtUp: true, rev: 6 });
    assert.deepEqual(opened, ["open"], "let go: not told again");
    assert.deepEqual(caught, [4, 6]);
  });
});

test("hidden, changes are saved within HIDDEN_SAVE_MS for the first HIDDEN_SAVE_GRACE_MS only; then at the usual pace", () => {
  assert.equal(saveWait(1_000, null), 1_000, "shown: as usual");
  assert.equal(saveWait(1_000, 0), HIDDEN_SAVE_MS, "just hidden: at once, near enough");
  assert.equal(saveWait(1_000, HIDDEN_SAVE_GRACE_MS - 1), HIDDEN_SAVE_MS);
  assert.equal(saveWait(1_000, HIDDEN_SAVE_GRACE_MS), 1_000, "a tab or window in the back for long: as usual");
  assert.equal(saveWait(1_000, 3_600_000), 1_000);
  assert.equal(saveWait(50, 0), 50, "never slower than asked");
  assert.equal(HIDDEN_SAVE_GRACE_MS, 30_000);
});

test("within the quiet after a resume, signed out, a hub key changed or the hub updating are said at once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    say({ line: "open", caughtUp: true });
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    pill.resumed();
    say({ line: "offline", caughtUp: false, signedOut: "revoked" });
    assert.equal(told.length, 1, "signed out: told at once");
    say({ line: "open", caughtUp: true, signedOut: undefined });
    pill.resumed();
    t.mock.timers.tick(300);
    pill.resumed();
    say({ line: "dialling", caughtUp: false, updating: { to: "1.2.3" } });
    assert.equal(told.at(-1)?.updating?.to, "1.2.3", "the hub updating: told at once");
  });
});

// Quiet through the time away, and the worker's word before the page's.

const DOWN = { line: "offline", caughtUp: false } as const;
const UP = { line: "open", caughtUp: true } as const;

test("hidden, a drop and a catch-up are not said to the page, however long; back, only what outlasts the quiet is", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ fire, doc, pill, ready, say }) => {
    ready();
    say(UP);
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    const seen: string[] = [];
    void pill.until((s) => (seen.push(s.line), false));
    let opened = 0;
    let caught = 0;
    pill.onLineOpen(() => opened++);
    pill.onCaughtUp(() => caught++);
    const hide = () => ((doc.visibilityState = "hidden"), fire("visibilitychange"));
    const show = () => ((doc.visibilityState = "visible"), fire("visibilitychange"));
    hide();
    say(DOWN);
    t.mock.timers.tick(60_000);
    say({ line: "dialling" });
    t.mock.timers.tick(60_000);
    assert.equal(told.length, 0, "nothing while hidden");
    assert.deepEqual(seen, ["open", "offline", "dialling"], "until() reads the line as it is");
    assert.equal(pill.status.line, "dialling");
    // Back up while hidden: settled statuses are told as they come.
    say({ line: "open" });
    say({ ...UP, rev: 9 });
    assert.deepEqual([opened, caught], [1, 1], "the line's own edges, as they come");
    assert.deepEqual(told.map((s) => s.rev), [9]);
    // Down again, and shown while down: held from the show for the quiet, then said.
    say(DOWN);
    show();
    t.mock.timers.tick(RESUME_QUIET_MS - 1);
    assert.equal(told.length, 1, "quiet from the return, not from the drop");
    t.mock.timers.tick(1);
    assert.deepEqual(told.map((s) => s.line), ["open", "offline"], "a line that does not come back is said");
    // Down, hidden and shown, back within the quiet: never said.
    say(UP);
    told.length = 0;
    hide();
    say(DOWN);
    show();
    t.mock.timers.tick(2_000);
    say({ ...UP, rev: 12 });
    t.mock.timers.tick(RESUME_QUIET_MS * 2);
    assert.deepEqual(told.map((s) => [s.line, s.rev]), [["open", 12]]);
  });
});

test("hidden, signed out, a hub key changed, the hub updating or the line stopped are said at once all the same", (t) => {
  const changed = { key: "hub_key", pinned: "a", said: "b", routeId: null, primary: true } as const;
  for (const end of [{ ...DOWN, signedOut: "revoked" }, { ...DOWN, hubKeyChanged: changed }, { ...DOWN, updating: { to: "1.2.3" } }, { line: "stopped", caughtUp: false }] as Array<Partial<Status>>) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    withPage(({ fire, doc, pill, ready, say }) => {
      ready();
      say(UP);
      const told: Status[] = [];
      pill.onStatus((s) => told.push(s));
      doc.visibilityState = "hidden";
      fire("visibilitychange");
      say(end);
      assert.equal(told.length, 1, JSON.stringify(end));
      // Nor taken back by the return.
      doc.visibilityState = "visible";
      fire("visibilitychange");
      assert.equal(told.length, 1, JSON.stringify(end));
      pill.stop();
    });
    t.mock.timers.reset();
  }
});

test("two returns in a row: the quiet runs from the last", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    say(UP);
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    pill.resumed();
    say(DOWN);
    t.mock.timers.tick(3_000);
    pill.resumed();
    t.mock.timers.tick(RESUME_QUIET_MS - 1);
    assert.equal(told.length, 0);
    t.mock.timers.tick(1);
    assert.deepEqual(told.map((s) => s.line), ["offline"]);
  });
});

test("the worker finds its line dead before the page hears it is back: the drop just told is taken back, and said again only past the quiet", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    say({ ...UP, rev: 5 });
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    const words = () => told.map((s) => [s.line, s.caughtUp]);
    // Asleep for an hour, the web view never having said it was hidden; the worker thaws first.
    t.mock.timers.tick(3_600_000);
    say(DOWN);
    t.mock.timers.tick(20);
    say({ line: "dialling" });
    assert.deepEqual(words(), [["offline", false], ["dialling", false]]);
    t.mock.timers.tick(200);
    pill.resumed();
    assert.deepEqual(words().at(-1), ["open", true], "the page is told what it had");
    assert.equal(told.at(-1)!.rev, 5);
    assert.equal(pill.status.line, "dialling", "the line itself is as it is");
    say({ line: "open" });
    t.mock.timers.tick(1_000);
    say({ ...UP, rev: 8 });
    t.mock.timers.tick(RESUME_QUIET_MS * 2);
    assert.equal(told.length, 4, "then only the settled copy");
    assert.equal(told.at(-1)!.rev, 8);
    // The same, and the line does not come back: said once the quiet ends, and not taken back by a return after that.
    say(DOWN);
    pill.resumed();
    assert.deepEqual(words().at(-1), ["open", true]);
    t.mock.timers.tick(RESUME_QUIET_MS);
    assert.deepEqual(words().at(-1), ["offline", false]);
    const n = told.length;
    t.mock.timers.tick(500);
    pill.resumed();
    assert.equal(told.length, n, "an outage said is not hidden again by coming back");
  });
});

test("a drop told well before the return is an outage: never taken back", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    say(UP);
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    say(DOWN);
    t.mock.timers.tick(WAKE_RACE_MS + 1);
    pill.resumed();
    assert.deepEqual(told.map((s) => s.line), ["offline"]);
  });
});

test("a line that looked well at the return and is found dead by its ping has one quiet from its drop; the next drop is said at once", (t) => {
  for (const [how, back] of [["return", (p: Pill) => p.resumed()], ["glance", (p: Pill) => p.resumed({ fromBackground: false })]] as Array<[string, (p: Pill) => void]>) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    withPage(({ pill, ready, say }) => {
      ready();
      say(UP);
      const told: Status[] = [];
      pill.onStatus((s) => told.push(s));
      back(pill);
      // Past the return's own quiet; the ping through a relay is given up at 6 s.
      t.mock.timers.tick(6_050);
      say(DOWN);
      say({ line: "dialling" });
      assert.equal(told.length, 0, `${how}: found dead by the return's own ping: not said`);
      t.mock.timers.tick(RESUME_QUIET_MS - 1);
      assert.equal(told.length, 0, how);
      t.mock.timers.tick(1);
      assert.deepEqual(told.map((s) => s.line), ["dialling"], `${how}: about 10 s after it at worst`);
      // Found dead, back within its quiet: never said; and once a return only.
      say(UP);
      back(pill);
      t.mock.timers.tick(6_050);
      told.length = 0;
      say(DOWN);
      t.mock.timers.tick(1_000);
      say({ ...UP, rev: 4 });
      assert.deepEqual(told.map((s) => [s.line, s.rev]), [["open", 4]], how);
      t.mock.timers.tick(RESUME_QUIET_MS);
      say(DOWN);
      assert.equal(told.at(-1)!.line, "offline", `${how}: a drop after that is an outage, said at once`);
      // Past the check, a drop is no return's.
      say(UP);
      back(pill);
      t.mock.timers.tick(RETURN_CHECK_MS + 1);
      say(DOWN);
      assert.equal(told.at(-1)!.line, "offline", how);
      pill.stop();
    });
    t.mock.timers.reset();
  }
});

test("a line known down at the return has the return's quiet alone, though it comes up and drops again within the check", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ fire, doc, pill, ready, say }) => {
    ready();
    say(UP);
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    say(DOWN);
    doc.visibilityState = "visible";
    fire("visibilitychange");
    t.mock.timers.tick(RESUME_QUIET_MS);
    assert.deepEqual(told.map((s) => s.line), ["offline"], "said at 4 s, as before");
    say(UP);
    t.mock.timers.tick(1_000);
    say(DOWN);
    assert.deepEqual(told.map((s) => s.line), ["offline", "open", "offline"]);
  });
});

test("a page on screen whose return was never said is told its line is down: the hold is for a page put away alone", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ fire, doc, pill, ready, say }) => {
    ready();
    say(UP);
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    say(DOWN);
    t.mock.timers.tick(600_000);
    assert.equal(told.length, 0, "put away: held");
    // On screen, with no event to say so: the line's next word gets through.
    doc.visibilityState = "visible";
    say({ line: "dialling" });
    assert.deepEqual(told.map((s) => s.line), ["dialling"]);
  });
});

// Back from under Notification Center: never put away.

const GENTLE = { op: "nudge", mode: "gentle" };

test("back from under something over the app (fromBackground false), the line is only asked: no show, nothing owed, a drop it finds kept quiet", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ fire, doc, posted, pill, ready, say }) => {
    pill.resumed({ fromBackground: false });
    ready();
    assert.deepEqual(posted, [], "before ready: nothing said, nothing owed");
    say(UP);
    pill.resumed({ fromBackground: false });
    assert.deepEqual(posted, [GENTLE], "never `shown`");
    fire("focus");
    assert.deepEqual(posted, [GENTLE], "nor was it put away: a focus after says nothing");
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    say(DOWN);
    t.mock.timers.tick(1_000);
    say({ ...UP, rev: 3 });
    assert.deepEqual(told.map((s) => [s.line, s.rev]), [["open", 3]]);
    // Down for good: said past the quiet, and pulling the shade again and again does not hold it back longer.
    say(DOWN);
    t.mock.timers.tick(2_000);
    pill.resumed({ fromBackground: false });
    t.mock.timers.tick(1_000);
    assert.equal(told.at(-1)!.line, "offline", "4 s from the glance the line was well at");
    // A page itself said hidden is back, whatever the app says of it.
    posted.length = 0;
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    pill.resumed({ fromBackground: false });
    assert.deepEqual(posted, [HIDDEN, SHOWN]);
    // And one just shown is being checked already.
    pill.resumed({ fromBackground: false });
    assert.deepEqual(posted, [HIDDEN, SHOWN]);
    posted.length = 0;
    t.mock.timers.tick(1_000);
    pill.resumed({ fromBackground: true });
    assert.deepEqual(posted, [SHOWN], "a real return, as with nothing said");
  });
});

test("Pill.stop lets go of a status held for a resume", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  withPage(({ pill, ready, say }) => {
    ready();
    say({ line: "open", caughtUp: true });
    const told: Status[] = [];
    pill.onStatus((s) => told.push(s));
    pill.resumed();
    say({ line: "dialling", caughtUp: false });
    pill.stop();
    t.mock.timers.tick(RESUME_QUIET_MS * 2);
    assert.deepEqual(told, [], "nothing told after stop");
  });
});

// The engine before it has read the device's copy.

/** A disk whose first read waits until `load` is called: a cold start on a slow database. */
function slowDisk() {
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  const saves: Delta[] = [];
  class Slow extends NoDisk {
    override async loadFirst() {
      await loaded;
      return null;
    }
    // `NoDisk.save` takes nothing: the delta comes as the rest of its arguments.
    override async save(...args: unknown[]) {
      saves.push(args[0] as Delta);
    }
  }
  return { disk: new Slow(), load, saves };
}

/** Sockets that never answer, counted. */
function silentSockets() {
  const made: string[] = [];
  class Silent {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "blob";
    bufferedAmount = 0;
    onopen = null;
    onmessage = null;
    onclose = null;
    onerror = null;
    constructor(url: string) {
      made.push(url);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }
  return { made, Socket: Silent as unknown as typeof WebSocket };
}

test("before the engine read the device's copy, a shown or online heard (the worker's own online listener) dials nothing; it dials once, when ready", async () => {
  const { disk, load, saves } = slowDisk();
  const { made, Socket } = silentSockets();
  const engine = new Engine({ url: "ws://hub.tail/feed", token: "t", disk, socket: Socket, post: () => {}, locks: null, saveEvery: 60_000, dialMost: 60_000 });
  const started = engine.start();
  // The worker's `online` listener, and a page's show, while the database is still being read.
  engine.handle({ op: "online" });
  engine.handle({ op: "shown", visible: false });
  engine.handle({ op: "shown", visible: true });
  engine.handle({ op: "online" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(engine.ready, false);
  assert.deepEqual(made, [], "no dial before the copy is read");
  assert.equal(engine.line.state, "offline");
  load();
  await started;
  assert.equal(engine.ready, true);
  assert.equal(made.length, 1, "the engine dials by itself once ready: one socket");
  assert.equal(saves.length, 0, "a hide before ready saved nothing (there was nothing yet to save)");
  // Ready: wakes reach the line again (a dial begun a moment ago is left to finish).
  engine.handle({ op: "online" });
  engine.handle({ op: "shown", visible: true });
  assert.equal(made.length, 1);
  engine.stop();
});

test("an engine told to stay offline that hears online before it is ready dials once it is", async () => {
  const { disk, load } = slowDisk();
  const { made, Socket } = silentSockets();
  const engine = new Engine({ url: "ws://hub.tail/feed", token: "t", disk, socket: Socket, post: () => {}, locks: null, saveEvery: 60_000, dialMost: 60_000, offline: true });
  const started = engine.start();
  engine.handle({ op: "online" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(made, []);
  load();
  await started;
  assert.equal(made.length, 1, "the online owed dials at ready");
  engine.stop();
});

test("an engine told to stay offline that hears no online (only a page shown) stays offline when ready", async () => {
  const { disk, load } = slowDisk();
  const { made, Socket } = silentSockets();
  const engine = new Engine({ url: "ws://hub.tail/feed", token: "t", disk, socket: Socket, post: () => {}, locks: null, saveEvery: 60_000, offline: true });
  const started = engine.start();
  engine.handle({ op: "shown", visible: true });
  load();
  await started;
  assert.deepEqual(made, []);
  assert.equal(engine.line.state, "offline");
  engine.stop();
});

test("a way chosen before the engine read the device's copy is kept, not dialled: the first dial races it alone; chosen again, that dial is left to finish", async () => {
  const { disk, load } = slowDisk();
  const { made, Socket } = silentSockets();
  const fetched: string[] = [];
  // A secure way, proved by its /pill.json against the paired hub's key (a plain-ws LAN way would wait for the E2E key).
  const way = directRoute("tailscale", "wss://mbp.tail1234.ts.net/");
  const engine = new Engine({
    url: "ws://hub.tail/feed",
    token: "t",
    disk,
    socket: Socket,
    post: () => {},
    locks: null,
    saveEvery: 60_000,
    dialMost: 60_000,
    // The paired hub's key, known: a way other than the paired one can be proved (`MultiLine.unusable`).
    hubKey: "hpk_0123456789abcdef0123",
    routes: [way],
    multi: {
      pageSecure: false,
      stagger: 5,
      dialMost: 60_000,
      verifyMost: 60_000,
      upgradeEvery: 0,
      // The way's /pill.json never answers: its dial stays young and in flight.
      fetchJson: (url, _ms, signal) => {
        fetched.push(url);
        return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    },
  });
  try {
    const started = engine.start();
    engine.handle({ op: "select_route", id: way.id });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(engine.ready, false);
    assert.equal(made.length, 0, "no socket before the copy is read");
    assert.equal(fetched.length, 0, "no way checked before the copy is read");
    load();
    await started;
    await new Promise((resolve) => setTimeout(resolve, 30));
    const tried = [...made, ...fetched];
    assert.ok(tried.length >= 1, "the engine dials by itself once ready");
    assert.ok(tried.every((url) => url.includes("mbp.tail1234.ts.net")), `only the chosen way is raced: ${tried.join(", ")}`);
    // The same way chosen again (a choice put back) while its dial is young: nothing begun again.
    engine.handle({ op: "select_route", id: way.id });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual([...made, ...fetched], tried);
  } finally {
    load();
    engine.stop();
  }
});

// The device's database.

/** A save of nothing but the revisions. */
function saveOf(core: number, wholes: Delta["wholes"] = []): Delta {
  return { wholes, emptied: [], rows: new Map(), have: { core, open: core, threads: core }, runs: [], runsGone: [] };
}

/** The connection the disk holds now. */
const connectionOf = (disk: IdbDisk) => (disk as unknown as { db: Promise<IDBDatabase> | null }).db;

/** The browser's databases, counting the opens. */
function counting() {
  const counts = { opens: 0 };
  const factory = {
    open: (name: string, version?: number) => {
      counts.opens++;
      return indexedDB.open(name, version);
    },
  } as unknown as IDBFactory;
  return { counts, factory };
}

test("a database closed by the browser (its close event) is opened again, and saves go on", async () => {
  const disk = new IdbDisk("resume-onclose");
  await disk.save(saveOf(1));
  const db = await connectionOf(disk)!;
  // iOS put the page away: the connection closed under it, and said so.
  db.close();
  db.onclose!(new Event("close"));
  assert.equal(connectionOf(disk), null, "the closed connection is let go");
  await disk.save(saveOf(2));
  assert.notEqual(await connectionOf(disk)!, db, "a new connection");
  assert.deepEqual((await disk.loadFirst())!.have, { core: 2, open: 2, threads: 2 });
  disk.close();
  const again = new IdbDisk("resume-onclose");
  assert.deepEqual((await again.loadFirst())!.have, { core: 2, open: 2, threads: 2 }, "the save reached the device");
  again.close();
});

test("a save or read that meets a closed connection (InvalidStateError) is tried again on a new one", async () => {
  const disk = new IdbDisk("resume-invalid-state");
  await disk.save(saveOf(1));
  // Closed with no close event: the next transaction throws InvalidStateError.
  let db = await connectionOf(disk)!;
  db.close();
  assert.throws(() => db.transaction("meta", "readonly"), (e: unknown) => connectionLost(e));
  await disk.save(saveOf(3));
  assert.deepEqual((await disk.loadFirst())!.have, { core: 3, open: 3, threads: 3 });
  db = await connectionOf(disk)!;
  db.close();
  assert.deepEqual((await disk.loadFirst())!.have, { core: 3, open: 3, threads: 3 }, "a read is tried again too");
  db = await connectionOf(disk)!;
  db.close();
  await disk.putCommand({ n: 1, id: "c1", name: "thread.rename", args: { thread: "t", title: "x" }, made: 0 });
  db = await connectionOf(disk)!;
  db.close();
  assert.deepEqual((await disk.loadOutbox()).map((c) => c.id), ["c1"]);
  db = await connectionOf(disk)!;
  db.close();
  await disk.dropCommand(1);
  assert.deepEqual(await disk.loadOutbox(), []);
  db = await connectionOf(disk)!;
  db.close();
  await disk.clear();
  assert.equal(await disk.loadFirst(), null);
  disk.close();
});

test("callers that meet the same closed connection at once share one new one", async () => {
  const { counts, factory } = counting();
  const disk = new IdbDisk("resume-shared-reopen", factory);
  await disk.save(saveOf(1));
  assert.equal(counts.opens, 1);
  (await connectionOf(disk)!).close();
  await Promise.all([disk.save(saveOf(2)), disk.loadFirst(), disk.loadOutbox(), disk.save(saveOf(2))]);
  assert.equal(counts.opens, 2, "one open for all of them");
  assert.deepEqual((await disk.loadFirst())!.have, { core: 2, open: 2, threads: 2 });
  disk.close();
});

test("another tab opening a newer layout makes the disk step aside, and it opens again when next used", async () => {
  const disk = new IdbDisk("resume-versionchange");
  await disk.save(saveOf(4));
  const db = await connectionOf(disk)!;
  db.onversionchange!(new Event("versionchange") as IDBVersionChangeEvent);
  assert.equal(connectionOf(disk), null);
  assert.deepEqual((await disk.loadFirst())!.have, { core: 4, open: 4, threads: 4 });
  disk.close();
});

test("a database deleted under the page: the next delta is refused, so the copy is saved whole, never a have over missing rows", async () => {
  const disk = new IdbDisk("resume-wiped");
  const projects = [{ id: "p1", name: "One" }];
  await disk.save(saveOf(5, [["project", projects]]));
  assert.equal((await disk.loadFirst())!.rows.length, 1);
  // Site data cleared, or evicted: the database is deleted while the page holds it open.
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase("pill-sync:resume-wiped");
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
  assert.equal(connectionOf(disk), null, "the deleted database's connection is let go");
  // The engine's next save is a delta: only what changed, and the revisions.
  await assert.rejects(disk.save(saveOf(6)), /made afresh/);
  assert.equal(await disk.loadFirst(), null, "nothing written: a cold load starts from nothing, not from have 6 with no rows");
  // The engine, refused, saves whole next.
  await disk.save(saveOf(6, [["project", projects]]));
  const first = (await disk.loadFirst())!;
  assert.deepEqual(first.have, { core: 6, open: 6, threads: 6 });
  assert.equal(first.rows.length, 1, "the revisions and the rows they cover");
  await disk.save(saveOf(7));
  assert.deepEqual((await disk.loadFirst())!.have, { core: 7, open: 7, threads: 7 }, "refused once only");
  disk.close();
});

test("a database made afresh under the disk and then cleared on purpose takes the next save as it comes", async () => {
  const disk = new IdbDisk("resume-wiped-cleared");
  await disk.save(saveOf(1));
  await new Promise<void>((resolve) => (indexedDB.deleteDatabase("pill-sync:resume-wiped-cleared").onsuccess = () => resolve()));
  await disk.clear();
  await disk.save(saveOf(2));
  assert.deepEqual((await disk.loadFirst())!.have, { core: 2, open: 2, threads: 2 });
  disk.close();
});

test("a database new to the device is no wipe: its first save goes through", async () => {
  const disk = new IdbDisk("resume-brand-new");
  await disk.save(saveOf(1));
  assert.deepEqual((await disk.loadFirst())!.have, { core: 1, open: 1, threads: 1 });
  disk.close();
});

test("a database that failed to open is opened once more by the call that meets the failure", async () => {
  let opens = 0;
  const factory = {
    open(name: string, version?: number) {
      opens++;
      if (opens > 2) return indexedDB.open(name, version);
      const failing = { error: new DOMException("Connection to Indexed Database server lost", "UnknownError"), onerror: null as null | (() => void) } as unknown as IDBOpenDBRequest;
      setTimeout(() => (failing as unknown as { onerror: () => void }).onerror(), 0);
      return failing;
    },
  } as unknown as IDBFactory;
  const disk = new IdbDisk("resume-failed-open", factory);
  // The eager open and the read's own retry both fail: the read says so.
  await assert.rejects(disk.loadFirst(), /server lost/);
  assert.equal(opens, 2);
  // The next call opens again, and goes through.
  assert.equal(await disk.loadFirst(), null);
  await disk.save(saveOf(5));
  assert.deepEqual((await disk.loadFirst())!.have, { core: 5, open: 5, threads: 5 });
  assert.equal(opens, 3);
  disk.close();
});

test("an eager open that failed once is retried by the first read, which goes through", async () => {
  let opens = 0;
  const factory = {
    open(name: string, version?: number) {
      opens++;
      if (opens > 1) return indexedDB.open(name, version);
      const failing = { error: new DOMException("busy", "UnknownError"), onerror: null as null | (() => void) } as unknown as IDBOpenDBRequest;
      setTimeout(() => (failing as unknown as { onerror: () => void }).onerror(), 0);
      return failing;
    },
  } as unknown as IDBFactory;
  const disk = new IdbDisk("resume-eager-retry", factory);
  assert.equal(await disk.loadFirst(), null, "the first read opens again and reads");
  assert.equal(opens, 2);
  disk.close();
});

test("after close, the disk opens nothing again", async () => {
  const { counts, factory } = counting();
  const disk = new IdbDisk("resume-closed", factory);
  await disk.save(saveOf(1));
  disk.close();
  await assert.rejects(disk.loadFirst(), /closed/);
  await assert.rejects(disk.save(saveOf(2)), /closed/);
  assert.equal(counts.opens, 1);
});

test("only a closed connection is taken as one", () => {
  assert.equal(connectionLost(new DOMException("closed", "InvalidStateError")), true);
  assert.equal(connectionLost(new DOMException("Connection to Indexed Database server lost. Refresh the page to try again", "UnknownError")), true);
  assert.equal(connectionLost(new DOMException("the disk is full", "QuotaExceededError")), false);
  assert.equal(connectionLost(new DOMException("something else", "UnknownError")), false);
  assert.equal(connectionLost(new Error("plain")), false);
  assert.equal(connectionLost(null), false);
});
