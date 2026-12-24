// Moving a queued message in line (`thread/queuedOrder`): where a dragged row lands, the place the hub is told among
// the whole queue (the rows the strip hides keep theirs), a keyboard step, and which rows may move.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const Q = await load("thread/queuedOrder");

/** What the hub does with a move (`queued_move`): taken out, put back at `to`, last when past the end. */
const hubMove = (all, id, to) => {
  const rest = all.filter((x) => x !== id);
  rest.splice(Math.min(to, rest.length), 0, id);
  return rest;
};

test("a dragged row lands in the slot nearest its top, never past either end", () => {
  assert.equal(Q.slotAt(0, 32, 4), 0);
  assert.equal(Q.slotAt(15, 32, 4), 0);
  assert.equal(Q.slotAt(17, 32, 4), 1);
  assert.equal(Q.slotAt(96, 32, 4), 3);
  assert.equal(Q.slotAt(500, 32, 4), 3, "below the last");
  assert.equal(Q.slotAt(-40, 32, 4), 0, "above the first");
  assert.equal(Q.slotAt(60, 44, 3), 1, "a phone's 44px rows");
  assert.equal(Q.slotAt(60, 0, 3), 0, "no height measured");
  assert.equal(Q.slotAt(60, 32, 1), 0, "alone");
  assert.equal(Q.clampTop(-5, 32, 4), 0);
  assert.equal(Q.clampTop(200, 32, 4), 96);
  assert.equal(Q.clampTop(40, 32, 4), 40);
  assert.equal(Q.clampTop(Number.NaN, 32, 4), 0);
});

test("the shown order with a row moved", () => {
  assert.deepEqual(Q.reorder(["a", "b", "c", "d"], "a", 2), ["b", "c", "a", "d"]);
  assert.deepEqual(Q.reorder(["a", "b", "c", "d"], "d", 0), ["d", "a", "b", "c"]);
  assert.deepEqual(Q.reorder(["a", "b", "c"], "c", 9), ["a", "b", "c"]);
  assert.deepEqual(Q.reorder(["a", "b"], "x", 0), ["a", "b"], "not shown: unchanged");
});

test("the hub is told the place that draws the shown order, every shown row and hidden one where it was", () => {
  const all = ["a", "b", "c", "d"];
  for (const id of all)
    for (let to = 0; to < all.length; to++) {
      const place = Q.hubPlace(all, all, id, to);
      const want = Q.reorder(all, id, to);
      if (want.join() === all.join()) assert.equal(place, null, `${id}→${to} moves nothing`);
      else assert.deepEqual(hubMove(all, id, place), want, `${id}→${to}`);
    }
});

test("a row the strip hides (drawn as sent, at the head) keeps its place whatever is moved round it", () => {
  // `h` is drawn as sent: the queue's head, not in the strip.
  const all = ["h", "a", "b", "c"];
  const shown = ["a", "b", "c"];
  const cases = [
    ["c", 0, ["h", "c", "a", "b"]],
    ["a", 2, ["h", "b", "c", "a"]],
    ["b", 0, ["h", "b", "a", "c"]],
    ["a", 1, ["h", "b", "a", "c"]],
  ];
  for (const [id, to, want] of cases) assert.deepEqual(hubMove(all, id, Q.hubPlace(all, shown, id, to)), want, `${id}→${to}`);
  // A hidden row in the middle (the transcript a beat ahead): the moved row goes right after the shown row it follows.
  const mid = ["a", "x", "b", "c"];
  assert.deepEqual(hubMove(mid, "c", Q.hubPlace(mid, ["a", "b", "c"], "c", 1)), ["a", "c", "x", "b"]);
  assert.deepEqual(hubMove(mid, "a", Q.hubPlace(mid, ["a", "b", "c"], "a", 2)), ["x", "b", "c", "a"]);
});

test("a move after the device's own copy (not yet the hub's) is told past it, which the hub clamps to last", () => {
  // `cmd_1` is drawn last until the hub's copy takes its place, last too: the same place.
  const all = ["a", "b", "cmd_1"];
  assert.equal(Q.hubPlace(all, all, "a", 2), 2);
  assert.deepEqual(hubMove(["a", "b", "01HUB"], "a", 2), ["b", "01HUB", "a"]);
});

test("nothing moves for a row alone, one not shown or not in the queue, or one put back where it was", () => {
  assert.equal(Q.hubPlace(["a"], ["a"], "a", 0), null);
  assert.equal(Q.hubPlace(["a", "b"], ["a", "b"], "x", 0), null);
  assert.equal(Q.hubPlace(["a"], ["a", "b"], "b", 0), null, "shown but gone from the queue");
  assert.equal(Q.hubPlace(["a", "b", "c"], ["a", "b", "c"], "b", 1), null);
});

test("a keyboard step goes one up or down, never past either end", () => {
  assert.equal(Q.stepTo(0, -1, 3), null);
  assert.equal(Q.stepTo(0, 1, 3), 1);
  assert.equal(Q.stepTo(2, 1, 3), null);
  assert.equal(Q.stepTo(2, -1, 3), 1);
  assert.equal(Q.stepTo(-1, 1, 3), null, "a row not shown");
  assert.equal(Q.stepTo(0, 1, 1), null, "alone");
});

test("the device's own copy, not yet the hub's, and the row being edited do not move", () => {
  assert.equal(Q.movable({ id: "01A" }, null), true);
  assert.equal(Q.movable({ id: "cmd_1", local: true }, null), false);
  assert.equal(Q.movable({ id: "01A" }, "01A"), false, "being edited");
  assert.equal(Q.movable({ id: "01B" }, "01A"), true, "another being edited");
  assert.equal(Q.movable({ id: "" }, null), false);
  assert.equal(Q.movable({}, null), false);
});
