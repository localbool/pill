// Words a harness's abandoned model request streamed, taken back by a piece
// of their own (`retract`): the run lets go of them wherever they are, keeps
// every number running on, and holds the same words however it was read:
// live, afresh from the hub's store, or back page by page.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Threads } from "../src/threads.js";
import { readHub } from "../src/frames.js";
import type { Piece } from "../src/frames.js";

const T = "thr_retract";
const start = (seq: number): Piece => ({ seq, at: seq, block: 0, turn: { mark: "started" } });
const end = (seq: number): Piece => ({ seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } });
const words = (seq: number, block: number, text: string, open = false): Piece => ({ seq, at: seq, block, ...(open ? { open } : {}), entry: { kind: "text", text } });
const think = (seq: number, block: number, text: string, open = false): Piece => ({ seq, at: seq, block, ...(open ? { open } : {}), entry: { kind: "thinking", text } });
const act = (seq: number, block: number): Piece => ({ seq, at: seq, block, entry: { kind: "action", label: "Read the ledger", state: "done" } });
const retract = (seq: number, block: number, first?: number): Piece => ({ seq, at: seq, block, retract: true, ...(first ? { first } : {}) });

/** The stored pieces as the node sent them: words before a call that stand, then a request abandoned and sent again. */
const stored: Piece[] = [
  start(1),
  words(2, 1, "Reading the ledger.\n"),
  act(3, 2),
  think(4, 3, "hmm", true),
  think(5, 3, ""),
  words(6, 4, "PARTIAL-", true),
  words(7, 4, ""),
  retract(8, 3),
  retract(9, 4),
  think(10, 5, "again"),
  words(11, 6, "1241"),
  end(12),
];
/** The same thread as the hub's store keeps it once taken back (and as a page or a fresh open reads it): joined. */
const kept: Piece[] = [start(1), words(2, 1, "Reading the ledger.\n"), act(3, 2), retract(5, 3, 4), retract(7, 4, 6), retract(8, 3), retract(9, 4), think(10, 5, "again"), words(11, 6, "1241"), end(12)];

/** What a run draws: its words and what else it holds, never the pieces that take back. */
const drawn = (threads: Threads) =>
  threads
    .run(T)!
    .pieces.filter((p) => !p.retract)
    .map((p) => (p.turn ? `${(p.turn as { mark: string }).mark}` : `${p.block}:${p.entry!.kind}:${(p.entry!.text as string) ?? (p.entry!.label as string)}`));
const WANTED = ["started", "1:text:Reading the ledger.\n", "2:action:Read the ledger", "5:thinking:again", "6:text:1241", "ended"];

test("a retract read off the wire keeps its flag", () => {
  const frame = readHub(JSON.parse(`{"t":"piece","thread":"${T}","p":{"seq":9,"at":9,"block":4,"retract":true,"later":1}}`)) as unknown as { p: Piece };
  assert.deepEqual(frame.p, { seq: 9, at: 9, block: 4, retract: true });
});

test("live: the words taken back go the moment the piece comes, the numbers run on, and nothing else goes", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [], live: true });
  for (const p of stored.slice(0, 7)) assert.equal(threads.takePiece(T, p), "appended");
  assert.ok(drawn(threads).includes("4:text:PARTIAL-"), "the abandoned words, until they are taken back");
  const bytes = threads.run(T)!.bytes;
  for (const p of stored.slice(7, 9)) assert.equal(threads.takePiece(T, p), "appended");
  assert.ok(threads.run(T)!.bytes < bytes, "what was taken back is counted no longer");
  for (const p of stored.slice(9)) assert.equal(threads.takePiece(T, p), "appended");
  const run = threads.run(T)!;
  assert.deepEqual(drawn(threads), WANTED);
  assert.equal(run.last, 12);
  assert.deepEqual(threads.tails(), { [T]: 12 }, "a hello says the last piece, taken back or not");
  // Said again of a block already taken back: the next number, nothing more goes.
  assert.equal(threads.takePiece(T, retract(13, 4)), "appended");
  assert.deepEqual(drawn(threads), WANTED);
  assert.equal(threads.run(T)!.last, 13);
  // A retract of the block of a call, or of block 0 (turn marks), takes nothing.
  threads.takePiece(T, retract(14, 2));
  threads.takePiece(T, retract(15, 0));
  assert.deepEqual(drawn(threads), WANTED);
});

test("afresh from the store, and kept on the device and loaded again: the same words", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: kept, live: true });
  assert.deepEqual(drawn(threads), WANTED);
  assert.equal(threads.run(T)!.last, 12);
  const again = new Threads();
  again.load([JSON.parse(JSON.stringify(threads.forDisk(threads.run(T)!)))]);
  assert.deepEqual(drawn(again), WANTED);
});

test("back page by page: words taken back in the run never come back from an older page, whichever has them", () => {
  for (const page of [stored.slice(0, 8), kept.slice(0, 6), stored.slice(0, 7)]) {
    const threads = new Threads();
    // The last screenful: from the piece that takes the words back on.
    threads.takePieces({ t: "pieces", thread: T, after: 8, pieces: [retract(9, 4), think(10, 5, "again"), words(11, 6, "1241"), end(12)], live: true });
    const older = page[page.length - 1]!.seq === 8 ? page : [...page, retract(8, 3)];
    assert.equal(threads.takeOlder({ t: "pieces", thread: T, after: 0, pieces: older, req: 1 }), "older");
    assert.deepEqual(drawn(threads), WANTED, JSON.stringify(older.map((p) => p.seq)));
    assert.equal(threads.run(T)!.after, 0);
    assert.equal(threads.run(T)!.last, 12);
  }
  // Both in the same page: the page's own retract takes its words.
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 9, pieces: stored.slice(9), live: true });
  threads.takeOlder({ t: "pieces", thread: T, after: 0, pieces: stored.slice(0, 9), req: 2 });
  assert.deepEqual(drawn(threads), WANTED);
});

test("one retract after another of the same block is held once", () => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [start(1), words(2, 4, "x", true), retract(3, 4), retract(4, 4)], live: true });
  const marks = threads.run(T)!.pieces.filter((p) => p.retract);
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.first, 3);
  assert.equal(marks[0]!.seq, 4);
});
