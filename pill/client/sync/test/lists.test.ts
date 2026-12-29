// The thread lists keep the member's own order: pinned first, then the order
// the member put them in (`rank`), the unplaced above, the last one bumped
// first (`bumped_rev`: made, moved here or written in by a member). An
// agent's message or a turn never moves a thread.

import { test } from "node:test";
import assert from "node:assert/strict";

import { LISTS, List, comparer } from "../src/lists.js";
import type { ListSpec } from "../src/lists.js";
import type { Row } from "../src/frames.js";

const P = "prj_1";

function thread(id: string, rev: number, more: Row = {}, project: string | null = P): [string, Row] {
  return [id, { id, project, created_rev: rev, pinned: false, last_at: rev * 1000, ...more }];
}

function both(): Array<[string, (rows: Array<[string, Row]>) => Array<[string, Row]>, ListSpec]> {
  return [
    ["discussions", (rows) => rows, LISTS.discussions(P)],
    ["threads", (rows) => rows.map(([k, r]) => [k, { ...r, project: null }] as [string, Row]), LISTS.threads()],
  ];
}

test("neither thread list orders by recency", () => {
  for (const spec of [LISTS.discussions(P), LISTS.threads()]) {
    const fields = (spec.order ?? []).map((o) => o.field);
    assert.deepEqual(fields, ["pinned", "rank", "bumped_rev", "created_rev"]);
    assert.ok(!fields.includes("last_at"));
  }
});

test("an agent's message or a turn never moves a thread", () => {
  for (const [name, rows, spec] of both()) {
    const list = new List(
      spec,
      rows([
        thread("a", 1, { rank: "b" }),
        thread("b", 2, { rank: "c" }),
        thread("c", 3, { rank: "a" }),
        thread("d", 4),
      ]),
    );
    const before = [...list.keys];
    assert.deepEqual(before, ["d", "c", "a", "b"], name);
    const b = rows([thread("b", 2, { rank: "c" })])[0]![1];
    const moved = list.update([
      ["b", { ...b, last_at: 99_000, last_line: "new", last_turn: { turn: "trn_1", how: "done", at: 99_000 } }],
    ]);
    assert.equal(moved, false, `${name}: the list did not move`);
    assert.deepEqual(list.keys, before, name);
    // An unplaced one speaking again stays where it is too.
    const d = rows([thread("d", 4)])[0]![1];
    assert.equal(list.update([["d", { ...d, last_at: 100_000, last_turn: { turn: "trn_2", how: "done", at: 100_000 } }]]), false, name);
    assert.deepEqual(list.keys, before, name);
  }
});

test("the last thread bumped is on top of the unpinned, above the ones never bumped and the ones placed", () => {
  // The same rows in the same order as the hub's pages (`a_page_lists_pinned_then_last_bumped_then_newest_then_placed`).
  for (const [name, rows, spec] of both()) {
    const list = new List(
      spec,
      rows([
        thread("1", 1, { bumped_rev: 90 }),
        thread("2", 2),
        thread("3", 3),
        thread("4", 4, { rank: "b00000", bumped_rev: 99 }),
        thread("5", 5, { rank: "a00000" }),
        thread("6", 6, { bumped_rev: 80 }),
        thread("7", 7, { pinned: true, rank: "a00000" }),
        thread("8", 8, { pinned: true }),
        thread("70", 70, { bumped_rev: 70 }),
      ]),
    );
    assert.deepEqual(list.keys, ["8", "7", "1", "6", "70", "3", "2", "5", "4"], name);
    // A member writes in a placed one: it lets go of its place and goes on top, the rest as they were.
    assert.equal(list.update(rows([thread("5", 5, { bumped_rev: 101 })])), true, name);
    assert.deepEqual(list.keys, ["8", "7", "5", "1", "6", "70", "3", "2", "4"], name);
    // Made since: above it.
    assert.equal(list.update(rows([thread("9", 102, { bumped_rev: 102 })])), true, name);
    assert.deepEqual(list.keys.slice(0, 4), ["8", "7", "9", "5"], name);
  }
});

test("pinned threads come first, in their own order", () => {
  for (const [name, rows, spec] of both()) {
    const list = new List(
      spec,
      rows([
        thread("a", 1, { rank: "a" }),
        thread("b", 2, { rank: "b", pinned: true }),
        thread("c", 3, { rank: "c" }),
        thread("d", 4, { pinned: true }),
        thread("e", 5),
      ]),
    );
    assert.deepEqual(list.keys, ["d", "b", "e", "a", "c"], name);
    // Pinning one moves it up among the pinned; unpinning moves it back by its rank.
    const c = rows([thread("c", 3, { rank: "c" })])[0]![1];
    assert.equal(list.update([["c", { ...c, pinned: true }]]), true);
    assert.deepEqual(list.keys, ["d", "b", "c", "e", "a"], name);
    assert.equal(list.update([["c", c]]), true);
    assert.deepEqual(list.keys, ["d", "b", "e", "a", "c"], name);
  }
});

test("the member's rank keeps a manual order, and a new thread shows on top of the unpinned", () => {
  for (const [name, rows, spec] of both()) {
    const list = new List(spec, rows([thread("a", 1, { rank: "m" }), thread("b", 2, { rank: "f" }), thread("c", 3, { rank: "t" })]));
    assert.deepEqual(list.keys, ["b", "a", "c"], name);
    // A reorder writes new ranks: the list follows them, not when each was made.
    const a = rows([thread("a", 1, { rank: "m" })])[0]![1];
    assert.equal(list.update([["a", { ...a, rank: "c" }]]), true);
    assert.deepEqual(list.keys, ["a", "b", "c"], name);
    // New, never placed: above the placed ones, newest first, none of those reshuffled.
    const added = rows([thread("n1", 10), thread("n2", 11)]);
    assert.equal(list.update(added), true);
    assert.deepEqual(list.keys, ["n2", "n1", "a", "b", "c"], name);
    // A pinned one stays above even the new ones.
    const c = rows([thread("c", 3, { rank: "t" })])[0]![1];
    list.update([["c", { ...c, pinned: true }]]);
    assert.deepEqual(list.keys, ["c", "n2", "n1", "a", "b"], name);
  }
});

test("a row with no pin flag sorts with the ones held off, not apart from them", () => {
  const cmp = comparer(LISTS.threads());
  const off: [string, Row] = ["a", { id: "a", project: null, pinned: false, rank: "b", created_rev: 1 }];
  const none: [string, Row] = ["b", { id: "b", project: null, rank: "a", created_rev: 2 }];
  const nul: [string, Row] = ["c", { id: "c", project: null, pinned: null, rank: "c", created_rev: 3 }];
  // Rank decides between them: `false`, missing and `null` are alike.
  assert.ok(cmp(none, off) < 0);
  assert.ok(cmp(off, nul) < 0);
  assert.ok(cmp(none, nul) < 0);
  const on: [string, Row] = ["d", { id: "d", project: null, pinned: true, rank: "z", created_rev: 4 }];
  for (const other of [off, none, nul]) assert.ok(cmp(on, other) < 0, `pinned before ${other[0]}`);
});

test("Home threads and a project's discussions are separate lists", () => {
  const rows = [thread("a", 1), thread("b", 2, {}, null), thread("c", 3, {}, "prj_2")];
  assert.deepEqual(new List(LISTS.threads(), rows).keys, ["b"]);
  assert.deepEqual(new List(LISTS.discussions(P), rows).keys, ["a"]);
});

test("the asks list puts the newest first, a tie broken by the newest made", () => {
  const spec = LISTS.asks();
  assert.deepEqual(spec.order, [
    { field: "surfaced_at", desc: true },
    { field: "raised.at", desc: true },
    { field: "created_rev", desc: true },
  ]);
  const ask = (id: string, at: number, rev: number): [string, Row] => [id, { id, raised: { at }, surfaced_at: at, created_rev: rev }];
  const list = new List(spec, [ask("old", 1_000, 1), ask("mid", 2_000, 2), ask("tieA", 3_000, 3), ask("tieB", 3_000, 4)]);
  assert.deepEqual([...list.keys], ["tieB", "tieA", "mid", "old"]);
  // One raised now goes on top.
  list.update([ask("new", 4_000, 5)]);
  assert.equal(list.keys[0], "new");
});

/** An ask as the hub keeps it: `surfaced` is when it last reached the member (absent on a row an older hub wrote). */
function surfacedAsk(id: string, raised: number, rev: number, surfaced?: number): [string, Row] {
  const row: Row = { id, raised: { at: raised }, created_rev: rev };
  if (surfaced !== undefined) row.surfaced_at = surfaced;
  return [id, row];
}

test("an ask that reached the member later goes above one raised later", () => {
  const cmp = comparer(LISTS.asks());
  // Raised long ago to Hive, passed on to the member just now: above one raised to them since.
  const passedOn = surfacedAsk("passed", 1_000, 1, 9_000);
  const newer = surfacedAsk("newer", 5_000, 2, 5_000);
  assert.ok(cmp(passedOn, newer) < 0);
  const list = new List(LISTS.asks(), [newer, passedOn]);
  assert.deepEqual([...list.keys], ["passed", "newer"]);
});

test("rows an older hub wrote, with no surfaced_at, fall back to raised.at then created_rev, below the rest", () => {
  const rows = [
    surfacedAsk("legacyOld", 1_000, 1),
    surfacedAsk("legacyTieA", 3_000, 2),
    surfacedAsk("legacyTieB", 3_000, 3),
    surfacedAsk("legacyNew", 4_000, 4),
    surfacedAsk("kept", 500, 5, 2_000),
  ];
  const list = new List(LISTS.asks(), rows);
  // A row with `surfaced_at` comes first; the legacy rows newest raised first, a tie broken by the newest made.
  assert.deepEqual([...list.keys], ["kept", "legacyNew", "legacyTieB", "legacyTieA", "legacyOld"]);
});

test("asks that reached the member at once fall back to raised.at, then the newest made", () => {
  const list = new List(LISTS.asks(), [surfacedAsk("a", 1_000, 1, 7_000), surfacedAsk("b", 2_000, 2, 7_000), surfacedAsk("c", 2_000, 3, 7_000)]);
  assert.deepEqual([...list.keys], ["c", "b", "a"]);
});

test("an ask passed on, released or opened again moves to the top as it changes", () => {
  const list = new List(LISTS.asks(), [surfacedAsk("x", 1_000, 1, 1_000), surfacedAsk("y", 2_000, 2, 2_000), surfacedAsk("z", 3_000, 3, 3_000)]);
  assert.deepEqual([...list.keys], ["z", "y", "x"]);
  // The oldest is passed on to the member: it reaches their Inbox now.
  list.update([surfacedAsk("x", 1_000, 1, 10_000)]);
  assert.deepEqual([...list.keys], ["x", "z", "y"]);
  // Then a held one released as its project resumes, first seen by this list now.
  list.update([surfacedAsk("held", 500, 4, 11_000)]);
  assert.equal(list.keys[0], "held");
});
