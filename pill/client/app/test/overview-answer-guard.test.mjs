// An overview's Waiting on you answers asks from their rows as the Inbox's tick does (Step 4, P1-1): one press answers
// that row alone. A second press while its answer is on its way does nothing, and the row that moved up under the
// pointer once the first was answered and gone waits a moment (`HOLD`) before a press on it counts, so a double click
// never answers the next ask blindly. The guard is shared with the Menu Bar popover (`asks/rowShift.ts`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const [S, F, T] = await loadMany(["asks/rowShift", "asks/focusQueue", "tray/trayModel"]);
const sig = (rows) => new Map(rows.map(([id, i, label]) => [id, S.rowSignature(i, label)]));

test("a second press on the overview within the hold, on the row that moved up, never answers it", () => {
  assert.equal(F.HOLD, 400);
  let placed = null;
  // As WaitingOnYou's effect: each draw's rows against the last, the moved ones held from `t`.
  const draw = (rows, t) => {
    const keys = S.shiftedRows(placed, rows);
    placed = rows;
    if (keys.length) F.moved(keys, () => t);
  };
  const none = new Set();
  draw(sig([["ask_a", 0, "Approve"], ["ask_b", 1, "Approve"]]), 1_000);
  assert.equal(S.rowPressGoes("ask_a", 1_200, none), false, "a list just drawn takes no press yet");
  assert.equal(S.rowPressGoes("ask_a", 1_500, none), true, "the first row, settled, answers");
  // Its answer on its way (`answering`): the same row's second press does nothing.
  assert.equal(S.rowPressGoes("ask_a", 1_550, new Set(["ask_a"])), false, "never twice while on its way");
  // Answered and gone: the next ask takes its place, under the pointer.
  draw(sig([["ask_b", 0, "Approve"]]), 1_560);
  for (const at of [1_600, 1_800, 1_959]) assert.equal(S.rowPressGoes("ask_b", at, none), false, `${at - 1_560}ms after it moved up: held`);
  assert.equal(S.rowPressGoes("ask_b", 1_961, none), true, "once it has stood for the hold, it answers");
  // Its button saying another answer in place (a page's notes since: "Send 2 notes"): held again.
  draw(sig([["ask_b", 0, "Send 2 notes"]]), 3_000);
  assert.equal(S.rowPressGoes("ask_b", 3_100, none), false, "a row whose answer changed waits as one that moved");
  // Nothing moved: no hold.
  draw(sig([["ask_b", 0, "Send 2 notes"]]), 5_000);
  assert.equal(S.rowPressGoes("ask_b", 5_001, none), true);
});

test("the popover reads the same guard", () => {
  assert.equal(T.shiftedRows, S.shiftedRows);
  assert.equal(T.rowSignature, S.rowSignature);
});

test("Glance's row: guarded press, disabled while on its way, its pages read again and its rewrites marked", () => {
  const g = read("glance/Glance.tsx");
  assert.match(g, /if \(!rowPressGoes\(id\(\), clickStart\(e\), answering\(\)\)\) return;\s*void answerRows\(\[props\.ask\]\);/);
  assert.match(g, /disabled=\{answering\(\)\.has\(id\(\)\)\} onClick=\{press\}/);
  assert.doesNotMatch(g, /onClick=\{\(\) => void answerRows/, "never an unguarded answer");
  assert.match(g, /\(\[pages, rev\]\) => revalidatePages\(pages, rev\)/);
  assert.match(g, /\(\[a\]\) => rowRewrites\(a\)/);
  assert.match(g, /const keys = shiftedRows\(placed, now\);\s*placed = now;\s*if \(keys\.length\) moved\(keys\);/);
  assert.match(g, /<For each=\{shown\(\)\}/, "the rows guarded are the rows drawn");
});
