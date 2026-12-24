// Words a harness's abandoned model request streamed, taken back mid-turn (`retract`, thread/blocks.ts over the sync
// package's runs): gone from the turn the moment the piece comes, with no empty words or thought left behind and no
// live end on them; the retried words drawn as any; and the turn read live, afresh from the hub's store, or back page by
// page, drawn the same.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, liveEnd } = await load("thread/blocks", SYNC_FRAMES);
const { Threads } = await load("../../sync/src/threads");

const T = "thr_retract";
const start = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "started", harness: "claude", model: "m" } });
const end = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } });
const words = (seq, block, text, open) => ({ seq, at: seq, block, ...(open ? { open: true } : {}), entry: { kind: "text", text } });
const think = (seq, block, text, open) => ({ seq, at: seq, block, ...(open ? { open: true } : {}), entry: { kind: "thinking", text } });
const act = (seq, block) => ({ seq, at: seq, block, entry: { kind: "action", label: "Read the ledger", state: "done" } });
const retract = (seq, block, first) => ({ seq, at: seq, block, retract: true, ...(first ? { first } : {}) });

const stored = [
  start(1),
  words(2, 1, "Reading the ledger.\n"),
  act(3, 2),
  think(4, 3, "hmm", true),
  think(5, 3, ""),
  words(6, 4, "PARTIAL-", true),
  words(7, 4, ""),
  retract(8, 3),
  retract(9, 4),
  think(10, 5, "again", true),
  think(11, 5, ""),
  words(12, 6, "1241"),
  end(13),
];
/** As the hub's store keeps it once taken back, joined as a fresh open or a page reads it. */
const kept = [start(1), words(2, 1, "Reading the ledger.\n"), act(3, 2), retract(5, 3, 4), retract(7, 4, 6), retract(8, 3), retract(9, 4), { ...think(10, 5, "again"), seq: 11, first: 10 }, words(12, 6, "1241"), end(13)];

const turnsOf = (threads) => read(threads.run(T).pieces);
const live = (upto) => {
  const threads = new Threads();
  threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [], live: true });
  for (const p of stored.slice(0, upto)) threads.takePiece(T, p);
  return threads;
};
const shape = (turn) => turn.blocks.map((b) => (b.kind === "work" ? `work:${b.items.map((i) => `${i.kind}:${i.text}`).join("|")}` : `${b.kind}:${b.text ?? ""}`));

test("mid-stream, the abandoned words show until they are taken back, then nothing of them is left", () => {
  let [turn] = turnsOf(live(7));
  assert.deepEqual(shape(turn), ["text:Reading the ledger.\n", "work:action:Read the ledger|thought:hmm", "text:PARTIAL-"]);

  // Taken back: no empty words, no thought with nothing in it, nothing drawn as still being written.
  [turn] = turnsOf(live(9));
  assert.deepEqual(shape(turn), ["text:Reading the ledger.\n", "work:action:Read the ledger"]);
  assert.equal(turn.live, true);
  assert.equal(liveEnd(turn), null, "no live end on words that are gone");
  assert.ok(!turn.blocks.some((b) => b.kind === "text" && (b.open || !b.text)), "no empty or open words");

  // The retried thought streams as the live end, then the retried words.
  [turn] = turnsOf(live(10));
  assert.deepEqual(liveEnd(turn), { block: turn.blocks.at(-1).key, item: "b5" });
  [turn] = turnsOf(live(13));
  assert.deepEqual(shape(turn), ["text:Reading the ledger.\n", "work:action:Read the ledger|thought:again", "text:1241"]);
  assert.equal(turn.live, false);
  assert.equal(turn.how, "completed");
});

test("live, afresh from the store, and back page by page, the turn is drawn the same", () => {
  const drawn = turnsOf(live(stored.length));

  const fresh = new Threads();
  fresh.takePieces({ t: "pieces", thread: T, after: 0, pieces: kept, live: true });
  assert.deepEqual(turnsOf(fresh), drawn, "afresh");

  // The last screenful starts at the piece that takes the words back; the words are in the page before it, as stored
  // before they were taken back (a page read just before) or as kept since.
  for (const page of [stored.slice(0, 8), kept.slice(0, 6)]) {
    const paged = new Threads();
    paged.takePieces({ t: "pieces", thread: T, after: 8, pieces: stored.slice(8), live: true });
    paged.takeOlder({ t: "pieces", thread: T, after: 0, pieces: page, req: 1 });
    assert.deepEqual(turnsOf(paged), drawn, `paged: ${page.map((p) => p.seq)}`);
  }
});
