// Switching between threads: what is let go of is kept a moment, on the page and in the worker, so a thread switched
// back to is drawn at once and nothing is asked of the hub; a long thread's first window comes newest pieces first; a
// thread's own tail from the hub never waits for its device; and the last threads touched are read ahead once caught up.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Pill, THREAD_CACHE_MAX, THREAD_CACHE_OFFLINE } from "../src/client.js";
import type { Port, Retention } from "../src/client.js";
import { NoDisk } from "../src/disk.js";
import type { Disk, First, Rest } from "../src/disk.js";
import { Engine, FIRST_PAINT, FIRST_PAINT_OVER, WORKER_CLOSE_GRACE_MAX, turnCut } from "../src/engine.js";
import type { EngineOptions } from "../src/engine.js";
import type { ClientFrame, HubFrame, Page, Piece, Row } from "../src/frames.js";
import { Grace } from "../src/grace.js";
import type { List } from "../src/lists.js";
import { startLocal } from "../src/local.js";
import type { Status, ToPage, ToWorker, Value, Window } from "../src/protocol.js";
import { BOUNDS } from "../src/threads.js";
import type { Run } from "../src/threads.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

const thr = (n: number) => `thr_01MAV2SW00000000000000${String(n).padStart(4, "0")}`;
const [A, B] = [thr(1), thr(2)];
const SIZE = { wire: 0, json: 0, heard: 0, readMs: 0 };
/** A piece of its own block: no two join, so one stored piece is one joined piece. */
const piece = (seq: number): Piece => ({ seq, at: seq, block: seq, entry: { kind: "text", text: `p${seq}` } as never });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => piece(from + i));
/** Turns of ten pieces: a message, the turn's start, seven pieces of words and its end, from piece 1 on. */
const turnPiece = (seq: number): Piece => {
  const at = (seq - 1) % 10;
  if (at === 0) return { seq, at: seq, block: seq, entry: { kind: "message", text: `m${seq}` } as never };
  if (at === 1) return { seq, at: seq, block: 0, turn: { mark: "started" } };
  if (at === 9) return { seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } };
  return piece(seq);
};
const turns = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => turnPiece(from + i));
const tick = () => new Promise<void>((r) => setImmediate(r));

test("Grace: each key goes once, in the order held, at its time or when there are too many; one taken back or forgotten never does", async () => {
  const gone: string[] = [];
  const g = new Grace({ ms: 40, most: 3 }, (k) => gone.push(k));
  for (const k of ["a", "b", "c"]) g.hold(k);
  g.hold("a"); // held again: the newest now
  g.hold("d");
  assert.deepEqual(gone, ["b"], "past the most, the one held longest");
  assert.equal(g.take("c"), true);
  assert.equal(g.take("c"), false);
  await until(() => g.size === 0, 2_000, "their time up");
  assert.deepEqual(gone, ["b", "a", "d"]);
  g.hold("e");
  assert.deepEqual(g.clear(), ["e"]);
  await sleep(60);
  assert.deepEqual(gone, ["b", "a", "d"], "forgotten: not told");
  const off = new Grace({ ms: 0, most: 3 }, (k) => gone.push(k));
  off.hold("f");
  assert.equal(gone.at(-1), "f", "nothing held: gone at once");
});

// ------------------------------------------------------------------ the page

function page(retention?: Partial<Retention>) {
  const sent: ToWorker[] = [];
  let listener: ((e: MessageEvent) => void) | null = null;
  const port: Port = { postMessage: (m) => sent.push(m as ToWorker), addEventListener: (_t, fn) => (listener = fn) };
  const pill = new Pill(port, retention);
  const deliver = (m: ToPage) => listener?.({ data: m } as MessageEvent);
  const subs = () => sent.flatMap((m) => (m.op === "sub" ? [m] : m.op === "subs" ? m.subs : []));
  const unsubs = () => sent.flatMap((m) => (m.op === "unsub" ? [m.sub] : m.op === "subs" ? m.unsubs : []));
  const give = (sub: number, value: unknown, gen?: number) => deliver({ op: "values", values: [{ sub, value, ...(gen !== undefined ? { gen } : {}) } as Value], rev: 1 });
  /** What the worker was told since the first `from` messages, but what is subscribed. */
  const told = (from = 0) => sent.slice(from).filter((m) => m.op !== "sub" && m.op !== "unsub" && m.op !== "subs");
  /** Watches a thread, its window come. */
  const open = async (thread: string, last = 3) => {
    const seen: Window[] = [];
    const watch = pill.watchThread(thread, (w) => seen.push(w));
    await tick();
    const sub = subs().at(-1)!.sub;
    give(sub, win(thread, last));
    return { watch, sub, seen };
  };
  const status = (s: Partial<Status>) => deliver({ op: "status", status: { ...pill.status, ready: true, ...s } });
  return { pill, sent, subs, unsubs, give, told, open, status, deliver };
}
const win = (thread: string, last: number, more: Partial<Window> = {}): Window => ({ thread, after: 0, last, pieces: range(1, last), more: false, live: true, loading: false, ...more });

test("page: a thread switched away from is held as fresh as on screen, and switched back to it is drawn at once; the worker is told alone that it rests, and is shown", async () => {
  const p = page();
  const a = await p.open(A);
  a.watch.stop();
  const b = await p.open(B);
  assert.deepEqual(p.unsubs(), []);
  assert.equal(p.pill.thread(A)?.last, 3, "held though nothing watches it");
  p.give(a.sub, win(A, 4));
  assert.equal(p.pill.thread(A)?.last, 4, "a piece that came meanwhile is in it");
  assert.equal(a.seen.length, 1, "told to nobody");
  b.watch.stop();
  const before = p.sent.length;
  const again: Window[] = [];
  const back = p.pill.watchThread(A, (w) => again.push(w));
  assert.deepEqual(again.map((w) => w.last), [4], "drawn in the same tick");
  await tick();
  assert.deepEqual(p.sent.slice(before), [{ op: "wake", sub: a.sub }]);
  assert.deepEqual(p.told(), [{ op: "rest", sub: a.sub }, { op: "rest", sub: b.sub }, { op: "wake", sub: a.sub }]);
  // The stale stop again takes nothing with it.
  a.watch.stop();
  p.give(a.sub, win(A, 5));
  assert.equal(again.at(-1)?.last, 5);
  back.stop();
  void p.pill.stop();
});

test("page: a thread only kept rests, its view as it is, until something shows it, and again once nothing does", async () => {
  const p = page();
  const rest = (sub: number) => ({ op: "rest", sub });
  const wake = (sub: number) => ({ op: "wake", sub });
  // Read ahead of being opened: at rest from the first, its window come all the same.
  const got: Window[] = [];
  const warm = p.pill.watchThread(A, (w) => got.push(w), 200, { resting: true });
  const sub = p.subs().at(-1)!.sub;
  assert.deepEqual([p.sent[0]!.op, ...p.told()], ["sub", rest(sub)], "subscribed, then at rest");
  p.give(sub, win(A, 3));
  assert.equal(got.at(-1)?.last, 3);
  // Shown by one pane, then by two: told once.
  const seen: Window[] = [];
  const pane = p.pill.watchThread(A, (w) => seen.push(w));
  const other = p.pill.watchThread(A, () => {});
  assert.deepEqual(p.told(1), [rest(sub), wake(sub)]);
  assert.equal(seen.at(-1)?.last, 3, "what was read ahead is drawn in the same tick");
  // The reader up in it, older pieces read in. Out of sight, one pane still shows it; then none does.
  pane.more(100);
  pane.reading(2);
  let at = p.sent.length;
  pane.rest(true);
  pane.rest(true);
  assert.deepEqual(p.told(at), [], "the other pane shows it still");
  other.stop();
  assert.deepEqual(p.told(at), [rest(sub)], "never with `gen`: the view stays where its reader left it");
  assert.equal(p.pill.thread(A)?.last, 3, "and is held");
  p.give(sub, win(A, 4, { after: 7 }));
  assert.deepEqual([seen.at(-1)?.last, seen.at(-1)?.after], [4, 7], "its listener is told still");
  // Back on screen, then away again: the same subscription all along.
  at = p.sent.length;
  pane.rest(false);
  pane.rest(false);
  pane.rest(true);
  assert.deepEqual(p.sent.slice(at), [wake(sub), rest(sub)]);
  assert.deepEqual([p.subs().length, p.unsubs()], [1, []]);
  // The pane let go of while the reading ahead goes on: the view it moved is no one's now, so it is put back at once, as
  // any thread left is. Nothing is said by a watch stopped.
  at = p.sent.length;
  pane.stop();
  pane.rest(false);
  assert.deepEqual(p.told(at), [{ op: "rest", sub, gen: 1 }]);
  // The last of them: put back already, nothing said again.
  warm.stop();
  assert.deepEqual(p.told(at), [{ op: "rest", sub, gen: 1 }]);
  // Read ahead again while kept: it rests already. Opened: shown. Closed: at rest, for the one that reads ahead.
  at = p.sent.length;
  const again = p.pill.watchThread(A, () => {}, 200, { resting: true });
  assert.deepEqual(p.told(at), []);
  const back = p.pill.watchThread(A, () => {});
  back.rest(true);
  back.rest(false);
  back.stop();
  assert.deepEqual(p.told(at), [wake(sub), rest(sub), wake(sub), rest(sub)]);
  // One made at rest and shown since counts as shown until it stops, whatever else keeps the thread.
  at = p.sent.length;
  const turned = p.pill.watchThread(A, () => {}, 200, { resting: true });
  turned.rest(false);
  turned.stop();
  assert.deepEqual(p.told(at), [wake(sub), rest(sub)]);
  // Never moved, let go of by the last: at rest already, nothing more to say.
  again.stop();
  assert.equal(p.told(at).length, 2);
  assert.deepEqual(p.unsubs(), []);
  void p.pill.stop();
});

test("page: past the most, the thread left longest ago is let go of; past its time, each is", async () => {
  const p = page();
  const subs: number[] = [];
  for (let n = 0; n <= THREAD_CACHE_MAX; n++) {
    const t = await p.open(thr(n));
    t.watch.stop();
    subs.push(t.sub);
  }
  await tick();
  assert.deepEqual(p.unsubs(), [subs[0]]);
  assert.equal(p.pill.thread(thr(0)), undefined);
  assert.equal(p.pill.thread(thr(1))?.last, 3);
  void p.pill.stop();

  const q = page({ threads: { ms: 30, most: 32 } });
  const a = await q.open(A);
  a.watch.stop();
  await until(() => q.unsubs().length === 1, 2_000, "let go of");
  assert.equal(q.pill.thread(A), undefined);
});

test("page: the reader gone is said at once, a thread kept too; a stale watch moves nothing else", async () => {
  const p = page();
  const a = await p.open(A);
  a.watch.reading(2);
  // As `useThread` lets go of a pane, and as one that says it late.
  a.watch.reading(null);
  a.watch.stop();
  assert.deepEqual(p.sent.slice(-3), [{ op: "reading", sub: a.sub, seq: 2 }, { op: "reading", sub: a.sub, seq: null }, { op: "rest", sub: a.sub, gen: 1 }]);
  a.watch.reading(null);
  assert.deepEqual(p.sent.at(-1), { op: "reading", sub: a.sub, seq: null });
  const before = p.sent.length;
  a.watch.reading(2);
  a.watch.more();
  a.watch.jumpTo(1);
  a.watch.moreNewer();
  a.watch.jumpToLatest();
  assert.equal(p.sent.length, before);
  void p.pill.stop();
});

test("page: a verification said of a thread read ahead waits for the first screen that listens, and no longer than it stands", async () => {
  const said = (thread: string, more: object = {}) => ({ op: "verification_required", frame: { thread, harness: "antigravity", reason: "Verify your account to continue.", verification_url: "https://accounts.google.com/v3/signin/continue?plt=one-time", expires_at: Date.now() + 60_000, ...more } }) as ToPage;
  const p = page();
  p.pill.watchThread(A, () => {}, 200, { resting: true });
  // Said before anything listens: the last of each thread's, never one that is over or ran out.
  p.deliver(said(A));
  p.deliver(said(A, { reason: "Once more." }));
  p.deliver(said(B));
  p.deliver({ op: "verification_cleared", thread: B });
  p.deliver(said(thr(3), { expires_at: Date.now() - 1 }));
  p.deliver(said(thr(4), { expires_at: Date.now() + 20 }));
  await sleep(60);
  const got: string[] = [];
  const stop = p.pill.onVerificationRequired((v) => got.push(`${v.thread} ${v.reason}`));
  assert.deepEqual(got, [`${A} Once more.`]);
  // Heard as it is said from then on, and held no more: one who listens later is told of nothing past.
  p.deliver(said(B));
  assert.deepEqual(got.slice(1), [`${B} Verify your account to continue.`]);
  const late: string[] = [];
  p.pill.onVerificationRequired((v) => late.push(v.thread))();
  assert.equal(late.length, 0);
  stop();
  // Its thread closed on the hub, which no longer says whether it is over: gone, and said again if it is opened.
  p.deliver(said(A));
  p.deliver({ op: "thread_closed", thread: A });
  // Run out by the clock, its timer late as a page put away has it.
  const { now } = Date;
  p.deliver(said(B, { expires_at: now() + 60_000 }));
  try {
    Date.now = () => now() + 61_000;
    p.pill.onVerificationRequired((v) => late.push(v.thread))();
  } finally {
    Date.now = now;
  }
  assert.equal(late.length, 0);
  // Of the last threads alone, however many are read ahead.
  for (let n = 1; n <= 80; n++) p.deliver(said(thr(n)));
  const most: string[] = [];
  p.pill.onVerificationRequired((v) => most.push(v.thread))();
  assert.deepEqual([most.length, most[0], most.at(-1)], [64, thr(17), thr(80)]);
  // Signed out, or stopped: gone.
  p.deliver(said(A));
  p.status({ signedOut: "revoked" });
  p.deliver(said(B));
  const other = page();
  other.deliver(said(A));
  void other.pill.stop();
  for (const { pill } of [p, other]) pill.onVerificationRequired((v) => late.push(v.thread));
  assert.equal(late.length, 0);
});

test("page: a thread left away from its live tail is put back there, and not drawn where it was left", async () => {
  const p = page();
  const a = await p.open(A);
  a.watch.jumpTo(1);
  p.give(a.sub, win(A, 2, { detached: true, jumped: 1 }));
  a.watch.stop();
  assert.deepEqual(p.sent.at(-1), { op: "rest", sub: a.sub, gen: 1 });
  assert.equal(p.pill.thread(A), undefined);
  // Still on its way from before the worker heard: where it was left, whether anything shows the thread by then or not.
  p.give(a.sub, win(A, 2, { detached: true, jumped: 1 }));
  assert.equal(p.pill.thread(A), undefined);
  const again: Window[] = [];
  const back = p.pill.watchThread(A, (w) => again.push(w));
  p.give(a.sub, win(A, 2, { detached: true, jumped: 1 }));
  assert.deepEqual(again, []);
  p.give(a.sub, win(A, 9), 1);
  assert.equal(p.pill.thread(A)?.last, 9, "the live tail, as the worker sends it");
  // Jumped again, and left again: each put back is told apart.
  back.jumpTo(1);
  p.give(a.sub, win(A, 2, { detached: true, jumped: 1 }), 1);
  assert.equal((again.at(-1) as Window | undefined)?.detached, true, "a jump of its own is drawn");
  back.stop();
  p.give(a.sub, win(A, 2, { detached: true, jumped: 1 }), 1);
  assert.equal(p.pill.thread(A), undefined);
  p.give(a.sub, win(A, 9), 2);
  assert.equal(p.pill.thread(A)?.last, 9);
  void p.pill.stop();
});

test("page: a thread left at an old piece is put back at its live tail though it is still read ahead; one only out of sight stays where it is", async () => {
  const old = () => win(A, 2, { detached: true, jumped: 1 });
  for (const how of ["gone while shown", "gone while out of sight"] as const) {
    const p = page();
    const ahead = p.pill.watchThread(A, () => {}, 200, { resting: true });
    const a = await p.open(A);
    a.watch.jumpTo(1);
    p.give(a.sub, old());
    const before = p.sent.length;
    // Its pane out of sight still has it as its view: kept where the reader left it, and there again as it comes back.
    a.watch.rest(true);
    assert.deepEqual(p.sent.slice(before), [{ op: "rest", sub: a.sub }], how);
    assert.equal(p.pill.thread(A)?.detached, true, how);
    a.watch.rest(false);
    if (how === "gone while out of sight") a.watch.rest(true);
    a.watch.stop();
    assert.deepEqual(p.sent.at(-1), { op: "rest", sub: a.sub, gen: 1 }, `${how}: put back`);
    assert.equal(p.pill.thread(A), undefined, how);
    // A stale call of the pane that went moves nothing.
    const told = p.sent.length;
    a.watch.jumpTo(1);
    a.watch.more();
    a.watch.reading(2);
    assert.equal(p.sent.length, told, how);
    // Opened again: never the old window, one still on its way neither, only the live tail.
    const again: Window[] = [];
    const back = p.pill.watchThread(A, (w) => again.push(w));
    p.give(a.sub, old());
    assert.equal(again.length, 0, how);
    p.give(a.sub, win(A, 9), 1);
    assert.deepEqual(again.map((w) => [w.last, w.detached]), [[9, undefined]], how);
    // Left where it was not moved, it only rests; what reads it ahead alone puts nothing back.
    back.stop();
    assert.deepEqual(p.sent.at(-1), { op: "rest", sub: a.sub }, how);
    ahead.stop();
    assert.equal(p.sent.filter((m) => m.op === "rest" && m.gen !== undefined).length, 1, how);
    assert.deepEqual(p.unsubs(), [], how);
    void p.pill.stop();
  }
});

test("page: a thread read ahead for fewer pieces than its screen asks for is asked for as many; a listener that throws leaves nothing behind", async () => {
  const p = page();
  p.pill.watchThread(A, () => {}, 100, { resting: true });
  await tick();
  const { sub } = p.subs()[0]!;
  p.give(sub, win(A, 3));
  assert.throws(() => p.pill.watchThread(A, () => assert.fail("no screen")), /no screen/);
  assert.deepEqual(p.sent.at(-1), { op: "rest", sub }, "it rests again, with nothing that shows it");
  p.give(sub, win(A, 4));
  p.pill.watchThread(A, () => {}, 300);
  await tick();
  assert.deepEqual(p.subs().filter((s) => s.sub === sub).map((s) => (s.what as { limit?: number }).limit), [100, 200, 300]);
  assert.deepEqual(p.sent.filter((m) => m.op === "rest" || m.op === "wake").map((m) => m.op), ["rest", "wake", "rest", "wake"]);
  void p.pill.stop();
});

test("page: watched again for more pieces than it was kept for, the same subscription is asked for as many", async () => {
  const p = page();
  const a = await p.open(A);
  a.watch.stop();
  p.pill.watchThread(A, () => {}, 100).stop();
  await tick();
  assert.equal(p.subs().length, 1, "fewer: nothing to ask");
  p.pill.watchThread(A, () => {}, 500);
  await tick();
  assert.deepEqual(p.subs().at(-1), { op: "sub", sub: a.sub, what: { thread: A, limit: 500 } });
  assert.deepEqual(p.unsubs(), []);
  void p.pill.stop();
});

test("page: a watch asked for more pieces and let go of before that was sent is let go of in the worker, once, and never asked for again", async () => {
  type P = ReturnType<typeof page>;
  // Each ends what a kept thread's watch asked again for, in the tick it was asked: `bumps` times, each for more.
  const ends: Array<[string, Partial<Retention> | undefined, (p: P) => void]> = [
    ["signed out", undefined, (p) => p.status({ signedOut: "revoked" })],
    ["let go of at once", undefined, (p) => p.give(p.subs()[0]!.sub, win(A, 0, { failed: "no" }))],
    ["pushed out by another", { threads: { ms: 60_000, most: 1 } }, (p) => p.pill.watchThread(B, () => {}).stop()],
  ];
  for (const [how, retention, end] of ends) {
    for (const bumps of [1, 2]) {
      const p = page(retention);
      const a = await p.open(A);
      const b = await p.open(B);
      a.watch.stop();
      await tick();
      const before = p.sent.length;
      // The page's own `rest` and `wake` send what is owed as they go: held back here, as nothing else sends it.
      const inside = p.pill as unknown as { post(m: ToWorker): void };
      const { post } = inside;
      inside.post = (m) => void p.sent.push(m);
      for (let n = 1; n <= bumps; n++) p.pill.watchThread(A, () => {}, 200 + n * 100).stop();
      if (how === "pushed out by another") b.watch.stop();
      else end(p);
      inside.post = post;
      await tick();
      const at = `${how}, asked again ${bumps} times`;
      const after = p.sent.slice(before).flatMap((m) => (m.op === "unsub" ? [m.sub] : m.op === "subs" ? m.unsubs : []));
      assert.deepEqual(after.filter((s) => s === a.sub), [a.sub], `${at}: let go of, once`);
      assert.equal(p.subs().filter((s) => s.sub === a.sub).length, 1, `${at}: not asked for again`);
      assert.equal(p.pill.thread(A), undefined, at);
      void p.pill.stop();
    }
  }
  // Still wanted: asked for once, as last asked.
  const p = page();
  const a = await p.open(A);
  a.watch.stop();
  (p.pill as unknown as { post(m: ToWorker): void }).post = () => {};
  p.pill.watchThread(A, () => {}, 300).stop();
  p.pill.watchThread(A, () => {}, 400);
  await tick();
  assert.deepEqual(p.subs().slice(1).map((s) => s.what), [{ thread: A, limit: 400 }]);
});

test("page: nothing is kept of a thread the hub refused, of one no value came of, after a sign-out, or once stopped", async () => {
  const p = page();
  const a = await p.open(A);
  p.give(a.sub, win(A, 0, { failed: "no" }));
  a.watch.stop();
  await tick();
  assert.deepEqual(p.unsubs(), [a.sub], "refused: opened again, it is asked for again");
  // Refused while only kept.
  const b = await p.open(B);
  b.watch.stop();
  p.give(b.sub, win(B, 0, { failed: "no" }));
  await tick();
  assert.deepEqual(p.unsubs(), [a.sub, b.sub]);
  assert.equal(p.pill.thread(B), undefined);
  const bare = p.pill.watchThread(thr(3), () => {});
  await tick();
  bare.stop();
  await tick();
  assert.equal(p.unsubs().length, 3, "no value came");
  const c = await p.open(thr(4));
  c.watch.stop();
  p.status({ signedOut: "revoked" });
  await tick();
  assert.equal(p.unsubs().at(-1), c.sub);
  assert.equal(p.pill.thread(thr(4)), undefined);
  const d = await p.open(thr(5));
  d.watch.stop();
  void p.pill.stop();
  assert.equal(p.pill.thread(thr(5)), undefined);
});

test("page: when the line drops the last few threads left are kept, not every one: each is opened again on the next", async () => {
  const p = page();
  p.status({ line: "open", caughtUp: true });
  for (let n = 0; n < THREAD_CACHE_OFFLINE + 4; n++) (await p.open(thr(n))).watch.stop();
  p.status({ line: "offline" });
  await tick();
  assert.equal(p.unsubs().length, 4);
  assert.equal(p.pill.thread(thr(3)), undefined);
  assert.equal(p.pill.thread(thr(4))?.last, 3, "drawn offline too");
  void p.pill.stop();
});

test("page: rows and lists are kept a shorter while, apart: many rows let go of never push a list out; a row held whole is not kept", async () => {
  const p = page();
  const spec = { kind: "thread" };
  const stopList = p.pill.watchList(spec, () => {});
  const stopPicks = p.pill.watchPicks(spec, ["title"], () => {});
  const stopWhole = p.pill.keepThreadWhole(A);
  const stopRows = p.pill.subMany(Array.from({ length: 300 }, (_, n) => ({ kind: "thread", key: thr(n) })), () => {});
  await tick();
  const [list, picks, whole] = p.subs().map((s) => s.sub);
  for (const s of p.subs()) p.give(s.sub, s.sub === list ? ["x"] : s.sub === picks ? { keys: ["x"], picked: { x: { title: "X" } } } : { id: "r" });
  stopList();
  stopPicks();
  stopWhole();
  stopRows();
  await tick();
  assert.equal(p.unsubs().length, 1 + 300 - 64);
  assert.ok(p.unsubs().includes(whole!));
  assert.deepEqual(p.pill.list(spec), ["x"]);
  // A snapshot's change is folded into the one kept.
  p.give(picks!, { since: true, picked: { x: { title: "Y" } } });
  assert.deepEqual(p.pill.picks(spec, ["title"])?.picked.x, { title: "Y" });
  void p.pill.stop();
});

// ---------------------------------------------------------------- the worker

function rig(extra: Partial<EngineOptions> = {}) {
  const sent: ClientFrame[] = [];
  const posted: Array<{ sub: number; value: unknown }> = [];
  const ops: string[] = [];
  const post = (m: ToPage) => {
    ops.push(m.op);
    if (m.op === "values") posted.push(...m.values);
  };
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post, offline: true, locks: null, saveEvery: 60_000, ...extra });
  const line = { up: true };
  Object.defineProperty(engine.line, "open", { get: () => line.up });
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => line.up && sent.push(f) > 0;
  engine.ready = true;
  engine.windows = true;
  const inside = engine as unknown as {
    frame(f: HubFrame, s: typeof SIZE): void;
    lineState(s: string): void;
    greet(moved: boolean): ClientFrame[];
    signOut(why: string): void;
    letGo(partial: boolean): void;
    lists: Map<string, { list: List }>;
    listsByKind: Map<string, Set<string>>;
    closing: Grace;
    idleLists: Grace;
    preloadTimer: unknown;
  };
  const read = (f: HubFrame) => inside.frame(f, SIZE);
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    engine.flush();
  };
  const said = (t: string) => sent.filter((f) => f.t === t).map((f) => (f as { thread: string }).thread);
  const windows = (sub: number) => posted.filter((v) => v.sub === sub).map((v) => v.value as Window);
  let next = 1;
  const watch = (thread: string, limit = 200) => {
    const sub = next++;
    engine.handle({ op: "sub", sub, what: { thread, limit } });
    return sub;
  };
  const live = (thread: string, after: number, count: number, of = range) => read({ t: "pieces", thread, after, pieces: of(after + 1, after + count), live: true } as HubFrame);
  const unsub = (sub: number) => engine.handle({ op: "unsub", sub });
  return { engine, inside, sent, ops, line, read, settle, said, windows, watch, live, unsub, pages: () => sent.filter((f): f is Page => f.t === "page") };
}

test("worker: A, B, A again: the hub is asked to open each once and to close neither, and what came meanwhile is held", async () => {
  const r = rig({ hydrateAfter: 0 });
  try {
    const a = r.watch(A);
    r.live(A, 0, 10);
    await r.settle();
    r.unsub(a);
    const b = r.watch(B);
    r.live(B, 0, 5);
    r.read({ t: "piece", thread: A, p: piece(11) } as HubFrame);
    r.unsub(b);
    const again = r.watch(A);
    assert.deepEqual(r.said("open"), [A, B]);
    assert.deepEqual(r.said("close"), []);
    const w = r.windows(again).at(-1)!;
    assert.deepEqual([w.last, w.live, w.pieces.length], [11, true, 11], "drawn at once, live");
  } finally {
    r.engine.stop();
  }
});

test("worker: past the most, the thread left longest ago is closed; past its time, each is, and its run is off the screen", async () => {
  const r = rig();
  try {
    for (let n = 0; n <= WORKER_CLOSE_GRACE_MAX; n++) r.unsub(r.watch(thr(n)));
    assert.deepEqual(r.said("close"), [thr(0)]);
    assert.equal(r.ops.filter((op) => op === "thread_closed").length, 1, "the page is told that nothing more is said of it");
    assert.equal(r.engine.threads.onScreen.size, WORKER_CLOSE_GRACE_MAX);
  } finally {
    r.engine.stop();
  }
  const q = rig({ closeGrace: { ms: 30, most: 24 } });
  try {
    const a = q.watch(A);
    q.live(A, 0, 3);
    q.unsub(a);
    assert.deepEqual(q.said("close"), []);
    await until(() => q.said("close").length === 1, 2_000, "closed");
    assert.equal(q.engine.threads.onScreen.has(A), false);
    assert.equal(q.engine.threads.run(A)!.live, false);
    q.watch(A);
    assert.deepEqual(q.said("open"), [A, A], "opened afresh");
  } finally {
    q.engine.stop();
  }
});

test("worker: a line gone, or moved from, takes the threads left with it: not closed, nor opened on the next", async () => {
  for (const how of ["dropped", "moved"] as const) {
    const r = rig();
    try {
      const a = r.watch(A);
      r.live(A, 0, 3);
      r.unsub(a);
      r.watch(B);
      if (how === "dropped") {
        r.line.up = false;
        r.inside.lineState("offline");
        assert.equal(r.inside.closing.size, 0);
        r.line.up = true;
      }
      const hello = r.inside.greet(how === "moved");
      assert.deepEqual(hello.filter((f) => f.t === "open").map((f) => (f as { thread: string }).thread), [B], how);
      assert.equal(r.inside.closing.size, 0);
      assert.deepEqual(r.said("close"), []);
      r.watch(A);
      assert.deepEqual(r.said("open"), [A, B, A], "asked for again on the new line");
    } finally {
      r.engine.stop();
    }
  }
});

test("worker: a thread the hub refused is closed at once, refused before it was left or after", async () => {
  const r = rig();
  try {
    const refuse = () => r.read({ t: "failed", req: 0, thread: A, reason: "no" } as HubFrame);
    const a = r.watch(A);
    refuse();
    r.unsub(a);
    assert.equal(r.inside.closing.size, 0);
    const again = r.watch(A);
    assert.deepEqual(r.said("open"), [A, A]);
    r.unsub(again);
    refuse();
    assert.equal(r.inside.closing.size, 0);
    r.watch(A);
    assert.deepEqual(r.said("open"), [A, A, A]);
  } finally {
    r.engine.stop();
  }
});

test("worker: a thread the hub refused is asked for again as it is shown again, out of sight or only read ahead till then", async () => {
  for (const how of ["its pane back", "opened over what read it ahead"] as const) {
    const r = rig();
    try {
      const a = r.watch(A);
      if (how === "its pane back") r.live(A, 0, 3);
      else r.engine.handle({ op: "rest", sub: a });
      r.read({ t: "failed", req: 0, thread: A, reason: "busy" } as HubFrame);
      await r.settle();
      assert.equal(r.windows(a).at(-1)!.failed, "busy", how);
      if (how === "its pane back") r.engine.handle({ op: "rest", sub: a });
      assert.deepEqual(r.said("open"), [A], how);
      r.engine.handle({ op: "wake", sub: a });
      await r.settle();
      assert.deepEqual(r.said("open"), [A, A], how);
      assert.equal(r.windows(a).at(-1)!.failed, undefined, `${how}: no longer said to have failed`);
      // Shown again with nothing refused since: nothing to ask.
      r.live(A, 0, 4);
      await r.settle();
      assert.equal(r.windows(a).at(-1)!.last, 4, how);
      r.engine.handle({ op: "rest", sub: a });
      r.engine.handle({ op: "wake", sub: a });
      assert.deepEqual(r.said("open"), [A, A], how);
      assert.deepEqual(r.said("close"), [], how);
    } finally {
      r.engine.stop();
    }
  }
});

test("worker: a thread left in a window jumped to, or with older pieces read in, is at its live tail again: let go of, or resting", async () => {
  for (const how of ["unsub", "rest"] as const) {
    const r = rig({ hydrateAfter: 0 });
    try {
      let sub = r.watch(A, 60);
      r.live(A, 1_000, 100);
      r.engine.handle({ op: "more", sub, count: 30 });
      await r.settle();
      assert.equal(r.windows(sub).at(-1)!.pieces.length, 90);
      r.engine.handle({ op: "jump", thread: A, seq: 200 });
      r.read({ t: "pieces", req: r.pages().at(-1)!.req, thread: A, after: 150, pieces: range(151, 250), window: true, has_older: true, has_newer: true } as HubFrame);
      await r.settle();
      assert.equal(r.windows(sub).at(-1)!.detached, true);
      r.engine.handle({ op: "reading", sub, seq: 210 });
      if (how === "unsub") {
        r.unsub(sub);
        sub = r.watch(A, 60);
      } else r.engine.handle({ op: "rest", sub, gen: 1 });
      await r.settle();
      const w = r.windows(sub).at(-1)!;
      assert.deepEqual([w.detached, w.jumped, w.last, w.pieces.length], [undefined, undefined, 1_100, 60], how);
      assert.deepEqual(r.said("open"), [A]);
    } finally {
      r.engine.stop();
    }
  }
});

test("worker: a list nothing watches goes on taking its rows' changes, and is taken up again as it is; too many, let go or signed out, it goes", async () => {
  const r = rig({ listGrace: { ms: 60_000, most: 2 } });
  const listSub = (sub: number, kind = "outcome") => r.engine.handle({ op: "sub", sub, what: { list: { kind } } });
  const put = (id: string) => {
    r.engine.copy.kind("outcome").set(id, { id } as Row);
    (r.engine as unknown as { touched: Set<string> }).touched.add(`outcome\u0001${id}`);
  };
  const keyOf = (kind: string) => [...(r.inside.listsByKind.get(kind) ?? [])][0]!;
  try {
    put("o1");
    listSub(1);
    const held = r.inside.lists.get(keyOf("outcome"))!.list;
    r.unsub(1);
    put("o2");
    r.engine.flush();
    listSub(2);
    assert.equal(r.inside.lists.get(keyOf("outcome"))!.list, held, "not made again");
    assert.deepEqual(r.windows(2).at(-1), ["o1", "o2"]);
    r.unsub(2);
    for (const [n, kind] of ["ask", "notice"].entries()) {
      listSub(10 + n, kind);
      r.unsub(10 + n);
    }
    assert.equal(r.inside.lists.size, 2);
    assert.equal(r.inside.listsByKind.get("outcome")!.size, 0, "the one left longest ago went");
    r.inside.letGo(false);
    assert.equal(r.inside.lists.size, 0);
    listSub(20);
    r.unsub(20);
    r.inside.signOut("revoked");
    assert.equal(r.inside.lists.size, 0);
  } finally {
    r.engine.stop();
  }
  assert.equal(r.inside.idleLists.size, 0);
});

test("worker: a long thread's first window is its newest turns, the whole one a moment later, never cut again", async () => {
  const r = rig();
  try {
    const a = r.watch(A);
    r.live(A, 0, 250, turns);
    await r.settle();
    const w = r.windows(a).at(-1)!;
    assert.deepEqual([w.pieces.length, w.after, w.last, w.more, w.loading, w.hydrating], [FIRST_PAINT, 210, 250, true, false, true]);
    // One that comes meanwhile is added at its foot; its first piece stays.
    r.read({ t: "piece", thread: A, p: turnPiece(251) } as HubFrame);
    await r.settle();
    assert.deepEqual([r.windows(a).at(-1)!.after, r.windows(a).at(-1)!.last], [210, 251]);
    const n = r.windows(a).length;
    await until(() => r.windows(a).length > n, 2_000, "the rest");
    const whole = r.windows(a).at(-1)!;
    assert.deepEqual([whole.pieces.length, whole.after, whole.loading, whole.more, whole.hydrating], [201, 50, false, true, undefined]);
    assert.deepEqual(r.pages(), [], "nothing asked of the hub");
    r.read({ t: "piece", thread: A, p: turnPiece(252) } as HubFrame);
    await r.settle();
    assert.equal(r.windows(a).at(-1)!.pieces.length, 202);
  } finally {
    r.engine.stop();
  }
});

test("worker: a first window never starts in the middle of a turn: with the messages that started it, or whole", async () => {
  const mark = (seq: number, what: string): Piece => ({ seq, at: seq, block: 0, turn: { mark: what } });
  const say = (seq: number): Piece => ({ seq, at: seq, block: seq, entry: { kind: "message", text: "m" } as never });
  const cutOf = async (pieces: Piece[]) => {
    const r = rig();
    try {
      const a = r.watch(A);
      r.read({ t: "pieces", thread: A, after: 0, pieces, live: true } as HubFrame);
      await r.settle();
      const w = r.windows(a).at(-1)!;
      return w.hydrating ? w.pieces[0]!.seq : null;
    } finally {
      r.engine.stop();
    }
  };
  // A running turn of 60 pieces at the end of 150, two messages before its start: it is there from its first message.
  const running = [...range(1, 86), mark(87, "ended"), say(88), say(89), mark(90, "started"), ...range(91, 150)];
  assert.equal(await cutOf(running), 88);
  // The turn before it lost, its end never said: the next one's start ends it all the same.
  assert.equal(await cutOf([mark(1, "started"), ...range(2, 87), say(88), say(89), mark(90, "started"), ...range(91, 150)]), 88);
  // A message in the middle of a turn starts none.
  assert.equal(await cutOf([mark(1, "started"), ...range(2, 109), say(110), ...range(111, 150)]), null, "one running turn: whole");
  // The only seam spares too little to be worth two windows.
  assert.equal(await cutOf([...range(1, 28), mark(29, "ended"), say(30), mark(31, "started"), ...range(32, 150)]), null);
  assert.equal(turnCut([mark(1, "ended"), say(2), { ...piece(3), entry: undefined, retract: true }, mark(4, "started"), piece(5)], 4), 1, "words taken back part nothing");
  assert.equal(turnCut([], 5), 0);
});

test("worker: a short thread, or a watch of few pieces, is sent whole at once", async () => {
  const r = rig();
  try {
    const a = r.watch(A);
    r.live(A, 0, FIRST_PAINT_OVER, turns);
    const b = r.watch(B, 59);
    r.live(B, 0, 100, turns);
    await r.settle();
    await sleep(40);
    assert.deepEqual(r.windows(a).filter((w) => w.pieces.length).map((w) => [w.pieces.length, w.hydrating]), [[FIRST_PAINT_OVER, undefined]]);
    assert.deepEqual(r.windows(b).filter((w) => w.pieces.length).map((w) => [w.pieces.length, w.hydrating]), [[59, undefined]]);
  } finally {
    r.engine.stop();
  }
});

test("worker: a jump, older pieces or the latest asked for in that moment are sent whole at once, older ones off what is held; let go of, nothing follows", async () => {
  const asks: Array<[string, (r: ReturnType<typeof rig>, sub: number) => void]> = [
    ["jump", (r) => r.engine.handle({ op: "jump", thread: A, seq: 1_100 })],
    ["more", (r, sub) => r.engine.handle({ op: "more", sub, count: 200 })],
    ["latest", (r) => r.engine.handle({ op: "latest", thread: A })],
  ];
  for (const [what, ask] of asks) {
    const r = rig({ hydrateAfter: 30 });
    try {
      const a = r.watch(A);
      r.live(A, 1_000, 250, turns);
      await r.settle();
      assert.equal(r.windows(a).at(-1)!.pieces.length, FIRST_PAINT);
      ask(r, a);
      await r.settle();
      const n = r.windows(a).length;
      const w = r.windows(a).at(-1)!;
      assert.deepEqual([w.pieces.length, w.loading, w.hydrating], [200, false, undefined], what);
      await sleep(50);
      assert.equal(r.windows(a).length, n, `${what}: and not again`);
      assert.deepEqual(r.pages(), [], `${what}: nothing asked of the hub`);
      // Asked again once whole, older pieces are the hub's to send.
      if (what === "more") {
        ask(r, a);
        assert.equal(r.pages().length, 1);
      }
    } finally {
      r.engine.stop();
    }
  }
  const r = rig({ hydrateAfter: 30 });
  try {
    const a = r.watch(A);
    r.live(A, 0, 250, turns);
    await r.settle();
    const n = r.windows(a).length;
    r.unsub(a);
    await sleep(50);
    assert.equal(r.windows(a).length, n);
  } finally {
    r.engine.stop();
  }
});

test("worker: the same watch asking for more pieces lets go of nothing on the way, the line up or down", async () => {
  for (const up of [true, false]) {
    const r = rig({ hydrateAfter: 0, closeGrace: { ms: 0, most: 0 } });
    try {
      const long = (seq: number): Piece => ({ seq, at: seq, block: seq, entry: { kind: "text", text: "x".repeat(1_000) } as never });
      const a = r.watch(A);
      r.read({ t: "pieces", thread: A, after: 100, pieces: Array.from({ length: 300 }, (_, i) => long(101 + i)), live: true } as HubFrame);
      r.read({ t: "piece", thread: A, p: long(401) } as HubFrame);
      await r.settle();
      const { bytes } = r.engine.threads.run(A)!;
      assert.ok(bytes > BOUNDS.screenful, "more than is kept of a thread off the screen");
      const known = r.engine as unknown as { heard: Map<string, number>; pageFailed: Map<string, number> };
      known.pageFailed.set(A, 100);
      if (!up) {
        r.line.up = false;
        r.inside.lineState("offline");
      }
      r.engine.handle({ op: "sub", sub: a, what: { thread: A, limit: 280 } });
      await r.settle();
      assert.equal(r.windows(a).at(-1)!.pieces.length, 280, `up ${up}`);
      assert.equal(r.engine.threads.run(A)!.bytes, bytes, "none of the run trimmed");
      assert.deepEqual([known.heard.has(A), known.pageFailed.get(A)], [true, 100]);
      assert.deepEqual([r.said("open"), r.said("close")], [[A], []]);
    } finally {
      r.engine.stop();
    }
  }
});

test("worker: a thread at rest is sent once in a while, whatever comes; shown again, what moved goes at once", async () => {
  const r = rig({ hydrateAfter: 0, restEvery: 60 });
  try {
    const a = r.watch(A);
    r.live(A, 0, 250);
    await r.settle();
    r.engine.handle({ op: "rest", sub: a });
    let n = r.windows(a).length;
    const stream = async (from: number, to: number) => {
      for (let seq = from; seq <= to; seq++) {
        r.read({ t: "piece", thread: A, p: piece(seq) } as HubFrame);
        await r.settle();
      }
    };
    await stream(251, 270);
    assert.equal(r.windows(a).length, n, "none as they came");
    await until(() => r.windows(a).length > n, 2_000, "sent in its turn");
    assert.equal(r.windows(a).length, n + 1);
    assert.equal(r.windows(a).at(-1)!.last, 270);
    n = r.windows(a).length;
    await sleep(80);
    assert.equal(r.windows(a).length, n, "nothing moved: nothing sent");
    await stream(271, 280);
    r.engine.handle({ op: "wake", sub: a });
    assert.deepEqual([r.windows(a).length, r.windows(a).at(-1)!.last], [n + 1, 280], "in the same tick");
    await stream(281, 282);
    assert.equal(r.windows(a).length, n + 3, "each as it comes again");
    await sleep(80);
    assert.equal(r.windows(a).length, n + 3, "none left over");
    // Shown again with nothing new: nothing sent.
    r.engine.handle({ op: "rest", sub: a });
    r.engine.handle({ op: "wake", sub: a });
    await r.settle();
    assert.equal(r.windows(a).length, n + 3);
  } finally {
    r.engine.stop();
  }
  // Let go of, signed out or stopped with one owed: it never goes.
  for (const how of ["unsub", "signOut", "stop"] as const) {
    const r = rig({ hydrateAfter: 0 });
    try {
      const sub = r.watch(A);
      r.live(A, 0, 5);
      await r.settle();
      r.engine.handle({ op: "rest", sub });
      r.read({ t: "piece", thread: A, p: piece(6) } as HubFrame);
      await r.settle();
      const s = (r.engine as unknown as { subs: Map<number, { restTimer?: unknown }> }).subs.get(sub)!;
      assert.ok(s.restTimer, how);
      if (how === "unsub") r.unsub(sub);
      else if (how === "signOut") r.inside.signOut("revoked");
      else r.engine.stop();
      assert.equal(s.restTimer, undefined, how);
    } finally {
      r.engine.stop();
    }
  }
});

test("worker: a thread at rest from the first is sent whole as it comes, older pieces asked for, and only then once in a while", async () => {
  const r = rig({ restEvery: 60_000 });
  try {
    const a = r.watch(A);
    r.engine.handle({ op: "rest", sub: a });
    // The hub's tail is shorter than the watch asks for, and is cut for a first paint.
    r.live(A, 900, 100);
    await r.settle();
    assert.equal(r.windows(a).at(-1)!.last, 1_000, "its first window at once, at rest or not");
    assert.equal(r.pages().length, 1, "the older pieces asked for");
    r.read({ t: "pieces", req: r.pages()[0]!.req, thread: A, after: 780, pieces: range(781, 900) } as HubFrame);
    await r.settle();
    await until(() => !r.windows(a).at(-1)!.hydrating, 2_000, "the whole window");
    const whole = r.windows(a).at(-1)!;
    assert.deepEqual([whole.live, whole.loading, whole.pieces.length >= 200, whole.last], [true, false, true, 1_000]);
    const n = r.windows(a).length;
    r.read({ t: "piece", thread: A, p: piece(1_001) } as HubFrame);
    await r.settle();
    assert.equal(r.windows(a).length, n, "there now: what moves waits its turn");
    r.engine.handle({ op: "wake", sub: a });
    assert.deepEqual([r.windows(a).length, r.windows(a).at(-1)!.last], [n + 1, 1_001]);
  } finally {
    r.engine.stop();
  }
});

test("page: a thread shown again says its window is fresh only once the worker answered the last wake; one never at rest is from the first", async () => {
  const p = page();
  const said: boolean[] = [];
  const pane = p.pill.watchThread(A, () => {}, 200, { fresh: (f) => said.push(f) });
  await tick();
  const sub = p.subs().at(-1)!.sub;
  p.give(sub, win(A, 3));
  assert.deepEqual(said, [true]);
  const woken = () => p.deliver({ op: "woken", sub });
  pane.rest(true);
  pane.rest(false);
  assert.deepEqual(said, [true, false, false]);
  // What it was sent at rest, on its way as it was shown again, answers nothing.
  p.give(sub, win(A, 4));
  assert.equal(said.at(-1), false);
  // Away and back again before the first answer: that one is not the last wake's.
  pane.rest(true);
  pane.rest(false);
  woken();
  assert.equal(said.at(-1), false);
  woken();
  assert.equal(said.at(-1), true);
  // One more than was asked for changes nothing.
  const n = said.length;
  woken();
  assert.equal(said.length, n);
  // Answered only once it is at rest again: not fresh.
  pane.rest(true);
  pane.rest(false);
  pane.rest(true);
  woken();
  assert.equal(said.at(-1), false);
  // Let go of, it is told nothing. Kept and opened again: not until the worker answers.
  pane.stop();
  const m = said.length;
  const opened: boolean[] = [];
  p.pill.watchThread(A, () => {}, 200, { fresh: (f) => opened.push(f) });
  assert.deepEqual(opened, [false]);
  woken();
  assert.deepEqual([opened, said.length], [[false, true], m]);
});

test("worker: each wake is answered after the window it owed; a thread the hub was told is closed says it is not live until the hub has caught it up", async () => {
  const r = rig({ hydrateAfter: 0, restEvery: 60_000 });
  try {
    const a = r.watch(A);
    r.live(A, 0, 100);
    await r.settle();
    r.engine.handle({ op: "rest", sub: a });
    r.live(A, 100, 1);
    await r.settle();
    assert.equal(r.windows(a).at(-1)!.last, 100, "held back at rest");
    let at = r.ops.length;
    r.engine.handle({ op: "wake", sub: a });
    assert.deepEqual(r.ops.slice(at), ["values", "woken"]);
    assert.equal(r.windows(a).at(-1)!.last, 101);
    // Nothing owed: answered all the same, and nothing sent again.
    r.engine.handle({ op: "rest", sub: a });
    at = r.ops.length;
    r.engine.handle({ op: "wake", sub: a });
    assert.deepEqual(r.ops.slice(at), ["woken"]);
    r.engine.handle({ op: "rest", sub: a });
    r.read({ t: "cua_pip", thread_id: A, seq: 1 } as unknown as HubFrame);
    assert.deepEqual(r.said("close"), [A]);
    at = r.ops.length;
    r.engine.handle({ op: "wake", sub: a });
    assert.deepEqual(r.ops.slice(at), ["values", "woken"]);
    assert.equal(r.windows(a).at(-1)!.live, false, "what came since it was closed is not in yet");
    r.live(A, 101, 1);
    await r.settle();
    assert.deepEqual([r.windows(a).at(-1)!.live, r.windows(a).at(-1)!.last], [true, 102]);
  } finally {
    r.engine.stop();
  }
});

test("worker: a new line opens the threads at rest as those shown, but not one the hub was told nobody sees; none is shown by it", async () => {
  const r = rig({ hydrateAfter: 0, restEvery: 20 });
  const pip = (thread: string) => r.read({ t: "cua_pip", thread_id: thread, seq: 1 } as unknown as HubFrame);
  const pips = () => r.ops.filter((o) => o === "cua_pip").length;
  try {
    const [a, b] = [r.watch(A), r.watch(B)];
    const c = r.watch(thr(3));
    for (const t of [A, B, thr(3)]) r.live(t, 0, 300);
    await r.settle();
    r.engine.handle({ op: "rest", sub: a });
    r.engine.handle({ op: "rest", sub: b });
    pip(A);
    assert.deepEqual(r.said("close"), [A]);
    r.line.up = false;
    r.inside.lineState("offline");
    await r.settle();
    r.line.up = true;
    r.sent.length = 0;
    const opened = r.inside.greet(false).filter((f) => f.t === "open").map((f) => (f as { thread: string }).thread);
    assert.deepEqual(opened, [B, thr(3)]);
    // Still at rest on the new line: a picture of it is seen by nobody.
    pip(B);
    assert.deepEqual([pips(), r.said("close")], [0, [B]]);
    pip(thr(3));
    assert.equal(pips(), 1, "the one shown is shown still");
    assert.ok(c);
    // The hub's own tail since, shorter than the view: shown again, what its view lacks is asked for.
    r.engine.handle({ op: "wake", sub: b });
    r.engine.handle({ op: "rest", sub: b });
    r.live(B, 5_000, 50);
    await until(() => r.windows(b).at(-1)!.last === 5_050, 2_000, "sent in its turn");
    assert.deepEqual(r.pages(), [], "nothing older is asked for at rest");
    r.engine.handle({ op: "wake", sub: b });
    assert.deepEqual(r.pages().map((f) => [f.thread, f.before]), [[B, 5_001]]);
  } finally {
    r.engine.stop();
  }
});

test("worker: a live picture of a screen for a thread nobody sees is dropped and closes the thread on the hub; shown again, it is opened from where it was", async () => {
  const kinds: Array<[string, object]> = [
    ["cua_pip", { t: "cua_pip", thread_id: A, seq: 1 }],
    ["integration_pip", { t: "integration_pip", thread_id: A, session_id: "s", seq: 1 }],
    ["integration_live_url", { t: "integration_session_live_url", thread_id: A, session_id: "s", seq: 1, live_url: "https://example.com" }],
  ];
  for (const [op, frame] of kinds) {
    const r = rig({ hydrateAfter: 0 });
    const got = () => r.ops.filter((o) => o === op).length;
    try {
      // On screen: handed on.
      let a = r.watch(A);
      r.live(A, 0, 100);
      await r.settle();
      r.read(frame as HubFrame);
      assert.deepEqual([got(), r.said("close")], [1, []], op);
      // At rest: closed, once, its run and window kept.
      r.engine.handle({ op: "rest", sub: a });
      r.read(frame as HubFrame);
      r.read(frame as HubFrame);
      assert.deepEqual([got(), r.said("close")], [1, [A]], op);
      assert.equal(r.engine.threads.run(A)!.pieces.length, 100);
      // A new line does not open it.
      assert.deepEqual(r.inside.greet(true).filter((f) => f.t === "open"), []);
      r.engine.handle({ op: "wake", sub: a });
      assert.deepEqual(r.sent.at(-1), { t: "open", thread: A, have: 100 });
      r.read(frame as HubFrame);
      assert.equal(got(), 2, "seen again");
      // At rest again, closed, and let go of: not closed twice.
      r.engine.handle({ op: "rest", sub: a });
      r.read(frame as HubFrame);
      r.unsub(a);
      assert.deepEqual(r.said("close"), [A, A]);
      assert.equal(r.engine.threads.onScreen.has(A), false);
      // Let go of, still open on the hub: closed at once.
      a = r.watch(A);
      r.unsub(a);
      assert.equal(r.inside.closing.size, 1);
      r.read(frame as HubFrame);
      assert.deepEqual([got(), r.said("close"), r.inside.closing.size], [2, [A, A, A], 0]);
      // Another view of it still up: seen.
      a = r.watch(A);
      r.watch(A);
      r.engine.handle({ op: "rest", sub: a });
      r.read(frame as HubFrame);
      assert.deepEqual([got(), r.said("close").length], [3, 3]);
    } finally {
      r.engine.stop();
    }
  }
});

// ---------------------------------------------------------------- the device

/** An engine started over a device that holds `tails`, on a line the test plays. */
async function onDevice(tails: Record<string, number>, loadRuns: (threads: string[]) => Promise<Run[]>, extra: Partial<EngineOptions> = {}) {
  const first: First = { member: "mem_1", have: { core: 5, open: 5, threads: 5 }, tails, rows: [], outbox: [], deltas: new Map(), slim: [] };
  const disk: Disk = Object.assign(new NoDisk(), { loadFirst: async () => first, loadRest: async () => ({ rows: [], deltas: new Map() }) satisfies Rest, loadRuns });
  const r = rig({ disk, slowRead: 600_000, ...extra });
  await r.engine.start();
  return r;
}
const kept = (thread: string, last: number): Run => ({ thread, after: 0, last, pieces: range(1, last), bytes: 60 * last, live: false, touched: 1 });

test("a tail of the hub's own is drawn while the device is still read; one that goes on from the device's run is once it fills a screen", async () => {
  let release!: (runs: Run[]) => void;
  const over = () => onDevice({ [A]: 20 }, () => new Promise((ok) => (release = ok)), { hydrateAfter: 0 });
  // Too much was missed: the hub sends its last pieces, and the device's run is of no use.
  let r = await over();
  try {
    const a = r.watch(A);
    r.live(A, 500, 5);
    await r.settle();
    const w = r.windows(a).at(-1)!;
    assert.deepEqual([w.after, w.pieces.length, w.live], [500, 5, true]);
    assert.equal(r.pages().length, 1, "and older pieces are asked of the hub");
    release([kept(A, 20)]);
    await tick();
    await r.settle();
    assert.equal(r.windows(a).at(-1)!.after, 500);
  } finally {
    r.engine.stop();
  }
  r = await over();
  try {
    const a = r.watch(A);
    r.live(A, 20, FIRST_PAINT - 1);
    await r.settle();
    assert.equal(r.windows(a).length, 0, "short of a screen: the device's is a moment away");
    r.read({ t: "piece", thread: A, p: piece(20 + FIRST_PAINT) } as HubFrame);
    await r.settle();
    const w = r.windows(a).at(-1)!;
    assert.deepEqual([w.pieces.length, w.loading, w.more], [FIRST_PAINT, true, true]);
    assert.equal(r.pages().length, 0, "what the device holds is not asked of the hub");
    release([kept(A, 20)]);
    await tick();
    await r.settle();
    const whole = r.windows(a).at(-1)!;
    assert.deepEqual([whole.after, whole.pieces.length, whole.loading, whole.more], [0, 20 + FIRST_PAINT, false, false]);
  } finally {
    r.engine.stop();
  }
});

test("signed out, nothing is read ahead", async () => {
  const reads: string[][] = [];
  const r = await onDevice({ [A]: 3 }, async (threads) => (reads.push(threads), []), { preload: { threads: 16, batch: 4, wait: 10 } });
  try {
    caughtUp(r);
    assert.ok(r.inside.preloadTimer);
    r.inside.signOut("revoked");
    assert.equal(r.inside.preloadTimer, null);
    await sleep(30);
    assert.deepEqual(reads, []);
  } finally {
    r.engine.stop();
  }
});

const caughtUp = (r: ReturnType<typeof rig>) => r.read({ t: "caught_up", rev: 5 } as HubFrame);

test("once caught up, the runs of the last threads touched are read ahead, a few at a time and so many in all; opened, one is drawn at once", async () => {
  const tails = Object.fromEntries(Array.from({ length: 20 }, (_, n) => [thr(n), 3]));
  const reads: string[][] = [];
  const r = await onDevice(tails, async (threads) => (reads.push(threads), threads.map((t) => kept(t, 3))), { preload: { threads: 16, batch: 4, wait: 5 } });
  try {
    await sleep(30);
    assert.deepEqual(reads, [], "not before");
    // The clock this reads starts with the process: nothing was put on screen lately.
    (r.engine as unknown as { lastLoad: number }).lastLoad = -10_000;
    caughtUp(r);
    await until(() => r.engine.threads.runs.size === 16, 2_000, "read ahead");
    assert.deepEqual(reads, [0, 4, 8, 12].map((at) => Array.from({ length: 4 }, (_, n) => thr(at + n))));
    const a = r.watch(thr(5));
    assert.equal(r.windows(a).at(-1)?.pieces.length, 3, "in the same tick");
    assert.deepEqual(r.sent.at(-1), { t: "open", thread: thr(5), have: 3 });
    caughtUp(r);
    await sleep(40);
    assert.equal(reads.length, 4, "a later catch-up reads no more");
  } finally {
    r.engine.stop();
  }
});

test("nothing is read ahead just after a thread was opened, past the runs memory holds, off a device that fails, or once stopped", async () => {
  const tails = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [thr(n), 3]));
  const preload = { threads: 16, batch: 4, wait: 5 };
  const start = async (loadRuns: (threads: string[]) => Promise<Run[]>, extra: Partial<EngineOptions> = {}) => {
    const reads: string[][] = [];
    const r = await onDevice(tails, (threads) => (reads.push(threads), loadRuns(threads)), { preload, ...extra });
    (r.engine as unknown as { lastLoad: number }).lastLoad = -10_000;
    return { r, reads };
  };
  const good = async (threads: string[]) => threads.map((t) => kept(t, 3));

  const opened = await start(good);
  opened.r.watch(thr(7));
  caughtUp(opened.r);
  await sleep(60);
  assert.deepEqual(opened.reads, [[thr(7)]], "only the one opened");
  opened.r.engine.stop();
  assert.equal(opened.r.inside.preloadTimer, null);

  const small = await start(good, { bounds: { ...BOUNDS, runs: 6 } });
  caughtUp(small.r);
  await sleep(60);
  assert.equal(small.r.engine.threads.runs.size, 6);
  small.r.engine.stop();

  const broken = await start(() => Promise.reject(new Error("no")));
  caughtUp(broken.r);
  await sleep(60);
  assert.equal(broken.reads.length, 1);
  broken.r.engine.stop();
});

// ------------------------------------------------------------------- together

test("page and worker together: switched back to, a thread is there in the same tick with what came meanwhile, the hub asked nothing", async () => {
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:1/", token: "t", offline: true, locks: null });
  const sent: ClientFrame[] = [];
  Object.defineProperty(engine.line, "open", { get: () => true });
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => sent.push(f) > 0;
  const read = (f: object) => (engine as unknown as { frame(f: object, s: typeof SIZE): void }).frame(f, SIZE);
  try {
    const watched = async (thread: string) => {
      const w = pill.watchThread(thread, () => {});
      await until(() => sent.some((f) => f.t === "open" && f.thread === thread), 2_000, "the open");
      read({ t: "pieces", thread, after: 0, pieces: range(1, 300), live: true });
      await until(() => pill.thread(thread)?.pieces.length === 200, 2_000, "its window whole");
      return w;
    };
    const a = await watched(A);
    a.stop();
    (await watched(B)).stop();
    read({ t: "piece", thread: A, p: piece(301) });
    await until(() => pill.thread(A)?.last === 301, 2_000, "kept fresh");
    let drawn: Window | undefined;
    pill.watchThread(A, (w) => (drawn = w));
    assert.equal(drawn?.last, 301);
    await sleep(30);
    assert.deepEqual(sent.map((f) => f.t), ["open", "open"]);
  } finally {
    await close();
  }
});

test("page and worker together: a pane out of sight beside a reading ahead is closed on the hub at the first picture, and back it is where its reader was", async () => {
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:1/", token: "t", offline: true, locks: null });
  const sent: ClientFrame[] = [];
  Object.defineProperty(engine.line, "open", { get: () => true });
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => sent.push(f) > 0;
  const read = (f: object) => (engine as unknown as { frame(f: object, s: typeof SIZE): void }).frame(f, SIZE);
  const picture = () => read({ t: "cua_pip", thread_id: A, seq: 1 });
  let pictures = 0;
  pill.onCuaPip(() => pictures++);
  try {
    const pane = pill.watchThread(A, () => {});
    await until(() => sent.length > 0, 2_000, "the open");
    read({ t: "pieces", thread: A, after: 0, pieces: range(1, 900), live: true });
    await until(() => pill.thread(A)?.pieces.length === 200, 2_000, "its window whole");
    pane.more(200);
    await until(() => pill.thread(A)?.pieces.length === 400, 2_000, "older pieces");
    pane.reading(510);
    pill.watchThread(A, () => {}, 200, { resting: true });
    await sleep(20);
    picture();
    await until(() => pictures === 1, 2_000, "seen on screen");
    pane.rest(true);
    await sleep(20);
    picture();
    picture();
    await sleep(20);
    assert.deepEqual([pictures, sent.map((f) => f.t)], [1, ["open", "close"]], "nobody sees it: closed on the hub, once");
    const w = pill.thread(A)!;
    assert.deepEqual([w.after, w.pieces.length, w.detached], [500, 400, undefined], "its view as its reader left it");
    pane.rest(false);
    await until(() => sent.length === 3, 2_000, "opened again");
    assert.deepEqual(sent[2], { t: "open", thread: A, have: 900 });
    read({ t: "pieces", thread: A, after: 900, pieces: range(901, 905), live: true });
    await until(() => pill.thread(A)?.last === 905, 2_000, "what came meanwhile");
    assert.equal(pill.thread(A)!.after, 500, "and still where its reader was");
    picture();
    await until(() => pictures === 2, 2_000, "seen again");
  } finally {
    await close();
  }
});
