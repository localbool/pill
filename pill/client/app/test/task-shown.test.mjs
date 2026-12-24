// The row an outcome's open task panel draws: a task closed or dropped leaves the device before the closed list, asked
// again, has it; the panel keeps the row it had across that gap (never torn down and drawn again, a menu open in it
// with it), and lets go once an ask sent after the task left is answered without it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { shownTask, closedAsks, askClosed, applyClosed } = await load("outcome/task-shown");

const open = { id: "itm_a", title: "A", state: "open" };
const closed = { id: "itm_a", title: "A", state: "closed" };

test("a held task is drawn from the device, a closed one from the closed list", () => {
  assert.deepEqual(shownTask(undefined, "itm_a", open, [], 0, 0), { id: "itm_a", row: open, since: -1 });
  assert.deepEqual(shownTask(undefined, "itm_a", null, [closed], 1, 1), { id: "itm_a", row: closed, since: -1 });
  assert.equal(shownTask(undefined, null, open, [closed], 1, 1), undefined, "no task open");
});

test("across the handoff the row it had stays, until an ask sent after it left is answered", () => {
  // Held, with one ask sent and answered before.
  let s = shownTask(undefined, "itm_a", open, [], 1, 1);
  // The device lets it go: the row stays, marked with the asks sent so far.
  s = shownTask(s, "itm_a", null, [], 1, 1);
  assert.deepEqual(s, { id: "itm_a", row: open, since: 1 });
  // The ask sent for it (the second) is out; an older one answering late does not end the keeping.
  s = shownTask(s, "itm_a", null, [], 2, 1);
  assert.deepEqual(s, { id: "itm_a", row: open, since: 1 });
  // Its answer has the closed row: drawn from the list now.
  assert.deepEqual(shownTask(s, "itm_a", null, [closed], 2, 2), { id: "itm_a", row: closed, since: -1 });
});

test("a task truly gone goes once the ask after it left is answered without it", () => {
  let s = shownTask(undefined, "itm_a", open, [], 0, 0);
  s = shownTask(s, "itm_a", null, [], 0, 0);
  assert.equal(s.since, 0);
  assert.equal(shownTask(s, "itm_a", null, [], 1, 1), undefined);
  // And, gone, nothing comes back for it.
  assert.equal(shownTask(undefined, "itm_a", null, [], 1, 1), undefined);
});

test("never one task's row for another, and nothing kept for a task never drawn", () => {
  const s = shownTask(undefined, "itm_a", open, [], 0, 0);
  assert.equal(shownTask(s, "itm_b", null, [], 0, 0), undefined, "another task opened before its row is known");
  assert.equal(shownTask(undefined, "itm_a", null, [], 0, 0), undefined, "opened with no row anywhere");
  assert.equal(shownTask(undefined, "itm_a", undefined, [], 0, 0), undefined, "before the device has answered");
});

test("held again (reopened) the device's row is drawn and the keeping ends", () => {
  let s = shownTask(undefined, "itm_a", open, [], 0, 0);
  s = shownTask(s, "itm_a", null, [], 0, 0);
  const back = { ...open, title: "A again" };
  assert.deepEqual(shownTask(s, "itm_a", back, [], 1, 0), { id: "itm_a", row: back, since: -1 });
});

test("the device's row follows a newly opened task a beat late: never taken as the new task's", () => {
  const openA = { id: "itm_a", title: "A", state: "open" };
  const closedB = { id: "itm_b", title: "B", state: "closed" };
  const s = shownTask(undefined, "itm_a", openA, [], 1, 1);
  // B opened; the device's row is still A's for this beat, and B is in neither place yet.
  assert.equal(shownTask(s, "itm_b", openA, [], 1, 1), undefined);
  // B is in the closed list: its row there, never A's.
  assert.deepEqual(shownTask(s, "itm_b", openA, [closedB], 1, 1), { id: "itm_b", row: closedB, since: -1 });
  // And the beat after, with nothing for B anywhere, nothing is kept as B's.
  assert.equal(shownTask(shownTask(s, "itm_b", openA, [], 1, 1), "itm_b", null, [], 1, 1), undefined);
});

test("while keeping, an older closed list answering without the task keeps the row; the ask after it ends it", () => {
  let s = shownTask(undefined, "itm_a", open, [], 2, 2);
  s = shownTask(s, "itm_a", null, [], 2, 2);
  assert.equal(s.since, 2);
  // Ask 3 is out for it; ask 2's list (from before the close) lands late, without the task: kept.
  assert.deepEqual(shownTask(s, "itm_a", null, [{ id: "itm_x", state: "closed" }], 3, 2), { id: "itm_a", row: open, since: 2 });
  // Ask 3 answers with its closed row: drawn from the list.
  assert.deepEqual(shownTask(s, "itm_a", null, [closed], 3, 3), { id: "itm_a", row: closed, since: -1 });
});

// The closed list's asks: when one is sent, and which answers are applied.

test("the first ask, and none again for the same line, project and owed tasks (a change to a task's fields)", () => {
  const a = closedAsks();
  assert.equal(askClosed(a, 1, "prj_a", ["itm_2", "itm_1"], -1), 1);
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1", "itm_2"], -1), 0, "the same set in another order");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1", "itm_2"], -1), 0);
  assert.equal(a.sent, 1);
});

test("a line that opens asks again: the ask before it (still dialling) came back refused", () => {
  const a = closedAsks();
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], -1), 1, "asked while dialling");
  assert.equal(askClosed(a, 2, "prj_a", ["itm_1"], -1), 2, "the line opens");
  assert.equal(askClosed(a, 2, "prj_a", ["itm_1"], -1), 0);
  assert.equal(askClosed(a, 3, "prj_a", ["itm_1"], -1), 3, "back after a drop");
});

test("with no project nothing is asked and nothing recorded: the project's arrival asks", () => {
  const a = closedAsks();
  assert.equal(askClosed(a, 1, null, ["itm_1"], -1), 0);
  assert.equal(askClosed(a, 1, undefined, ["itm_1"], 4), 0);
  assert.deepEqual(a, closedAsks(), "nothing recorded");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], -1), 1);
});

test("the owed tasks changing as a set asks again, a same-count swap too, and so does another project", () => {
  const a = closedAsks();
  askClosed(a, 1, "prj_a", ["itm_1", "itm_2"], -1);
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], -1), 2, "one closed");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1", "itm_3"], -1), 3, "one filed");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_4", "itm_3"], -1), 4, "one closed as another is filed: the same count");
  assert.equal(askClosed(a, 1, "prj_b", ["itm_4", "itm_3"], -1), 5, "another project");
});

test("keeping asks once for each since, never again while it lasts, and anew after it ends", () => {
  const a = closedAsks();
  askClosed(a, 1, "prj_a", ["itm_1"], -1);
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], 1), 2, "the panel starts keeping");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], 1), 0, "a re-run while it keeps");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], 1), 0);
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], -1), 0, "the keeping ends: no ask for that");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], 1), 3, "keeping again, even from the same since");
  assert.equal(askClosed(a, 1, "prj_a", ["itm_1"], 3), 4, "another since");
});

test("an answer older than one applied is never applied over it", () => {
  const a = closedAsks();
  const one = askClosed(a, 1, "prj_a", ["itm_1"], -1);
  const two = askClosed(a, 1, "prj_a", [], -1);
  assert.equal(applyClosed(a, two), true, "the newer answers first");
  assert.equal(applyClosed(a, one), false, "the older one, late, is not applied");
  const three = askClosed(a, 1, "prj_a", ["itm_5"], -1);
  assert.equal(applyClosed(a, three), true);
  assert.equal(applyClosed(a, three), false, "never twice");
});
