// A thread's run holds each block once: a call said again replaces its
// earlier piece wherever that sits, out of order or across an older page,
// so a subagent said long after the blocks begun since is never held twice.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Threads } from "../src/threads.js";
import type { Piece } from "../src/frames.js";

const T = "thr_blocks";
const act = (seq: number, block: number, state: string, steps = 0): Piece => ({ seq, at: seq, block, open: state === "running" ? true : undefined, entry: { kind: "action", label: `Agent: ${block}`, state, subagent: { task: `t${block}`, steps } } });
const words = (seq: number, block: number, text: string): Piece => ({ seq, at: seq, block, entry: { kind: "text", text } });
const blocks = (threads: Threads) => threads.run(T)!.pieces.map((p) => `${p.block}:${(p.entry?.state as string) ?? ""}:${(p.entry?.subagent as { steps?: number } | undefined)?.steps ?? ""}`);

test("a block said again out of order replaces its piece, never a second copy", () => {
  const threads = new Threads();
  // Opened mid-run: the subagents of blocks 8, 7 and 9 as the tail holds them, 8 before 7.
  threads.takePieces({ t: "pieces", thread: T, after: 100, pieces: [act(101, 8, "running", 3), act(102, 7, "running", 1), act(103, 9, "running", 2)] });
  // 8 moves on, then 7, then 8 ends: each in its own place.
  threads.takePiece(T, act(104, 8, "running", 4));
  threads.takePiece(T, act(105, 7, "running", 2));
  threads.takePiece(T, act(106, 8, "done", 5));
  assert.deepEqual(blocks(threads), ["8:done:5", "7:running:2", "9:running:2"]);
  assert.equal(new Set(threads.run(T)!.pieces.map((p) => p.block)).size, 3, "each block once");
  assert.equal(threads.run(T)!.last, 106);
});

test("an older page that holds an earlier piece of a block the run has gives way to the run's", () => {
  const threads = new Threads();
  // The run: the subagent's newest progress, and text after it.
  threads.takePieces({ t: "pieces", thread: T, after: 13, pieces: [act(14, 5, "running", 40), words(15, 6, "Meanwhile")] });
  // Scrolled up: the page holds the subagent's start, and a call before it.
  const took = threads.takeOlder({ t: "pieces", thread: T, after: 10, pieces: [act(11, 4, "done"), act(12, 5, "running", 0), words(13, 3, "Hello")], req: 1 });
  assert.equal(took, "older");
  assert.deepEqual(blocks(threads), ["4:done:0", "5:running:40", "3::", "6::"]);
  assert.equal(threads.run(T)!.after, 10);
});

test("text still joins within its block, and a message never replaces a call", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [words(1, 1, "One "), words(2, 1, "two"), act(3, 2, "running")] });
  threads.takePiece(T, { seq: 4, at: 4, block: 3, entry: { kind: "message", text: "hi" } });
  threads.takePiece(T, act(5, 2, "done"));
  const pieces = threads.run(T)!.pieces;
  assert.deepEqual(pieces.map((p) => [p.block, p.entry?.kind]), [[1, "text"], [2, "action"], [3, "message"]]);
  assert.equal(pieces[0]!.entry!.text, "One two");
  assert.equal(pieces[1]!.entry!.state, "done");
});

// A block's start survives its pieces joining or replacing each other: a call that returns keeps when it began, so
// the thread can say when it started and when it finished.
const at = (p: Piece, when: number): Piece => ({ ...p, at: when });

test("a call that returns keeps when it started: firstAt is its running piece's time, at its return's", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [at(act(1, 2, "running"), 1_000)] });
  threads.takePiece(T, at(act(2, 2, "running", 3), 4_000));
  threads.takePiece(T, at(act(3, 2, "done", 5), 9_000));
  const [p] = threads.run(T)!.pieces;
  assert.equal(p!.entry!.state, "done");
  assert.equal(p!.at, 9_000);
  assert.equal(p!.firstAt, 1_000);
});

test("a single piece carries no firstAt: its at is its start", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [at(act(1, 2, "done"), 5_000)] });
  assert.equal(threads.run(T)!.pieces[0]!.firstAt, undefined);
});

test("text that joins keeps its first words' time as at, as the hub joins it (sync.md): no firstAt", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [at(words(1, 1, "One "), 2_000), at(words(2, 1, "two "), 3_000)] });
  threads.takePiece(T, at(words(3, 1, "three"), 7_000));
  const [p] = threads.run(T)!.pieces;
  assert.equal(p!.entry!.text, "One two three");
  assert.equal(p!.at, 2_000);
  assert.equal(p!.firstAt, undefined);
  // The same block as a hub's window holds it, joined there: one piece, the first one's time.
  const hub = new Threads();
  hub.takePieces({ t: "pieces", thread: T, after: 0, pieces: [{ ...at(words(3, 1, "One two three"), 2_000), first: 1 }] });
  const [q] = hub.run(T)!.pieces;
  assert.deepEqual([q!.at, q!.firstAt, q!.first, q!.seq], [p!.at, p!.firstAt, p!.first, p!.seq]);
});

test("an older page's running piece gives its start to the run's finished one", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 12, pieces: [at(act(13, 5, "done", 9), 8_000)] });
  threads.takeOlder({ t: "pieces", thread: T, after: 10, pieces: [at(act(11, 4, "done"), 500), at(act(12, 5, "running", 0), 1_500)], req: 1 });
  const p = threads.run(T)!.pieces.find((x) => x.block === 5)!;
  assert.equal(p.entry!.state, "done");
  assert.equal(p.at, 8_000);
  assert.equal(p.firstAt, 1_500);
});

test("a run kept from before firstAt was (no firstAt on its pieces) still merges, from its at", () => {
  const threads = new Threads();
  threads.load([{ thread: T, after: 0, last: 1, pieces: [at(act(1, 2, "running"), 1_000)], bytes: 64, live: false, touched: 0 }]);
  threads.takePieces({ t: "pieces", thread: T, after: 1, pieces: [at(act(2, 2, "failed"), 6_000)] });
  const [p] = threads.run(T)!.pieces;
  assert.deepEqual([p!.entry!.state, p!.firstAt, p!.at], ["failed", 1_000, 6_000]);
});
