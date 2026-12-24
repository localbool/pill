// Docs' Insert › Table picker, with no page: its arrows move as a grid's do (`tablePickStep`), up and down a row, left
// and right a column, the other way in right to left. A key that would leave by the left or right side is the menu's
// (a submenu closes back to Insert; the menu bar moves on); the top and bottom rows are an edge. The picker's wiring
// is read from the view. The same keys are pressed in Chrome by `office-menu-bars-browser.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMany } from "./ts.mjs";

const [M] = await loadMany(["deliverables/office/docModel"]);
const view = readFileSync(new URL("../src/deliverables/office/DocumentEditor.tsx", import.meta.url), "utf8");

const { rows, cols } = M.TABLE_PICK;
const at = (r, c) => (r - 1) * cols + (c - 1);
const size = (k) => (k === null ? null : `${Math.floor(k / cols) + 1} × ${(k % cols) + 1}`);
const step = (r, c, key, rtl) => size(M.tablePickStep(at(r, c), key, rtl));

test("the arrows move a row or a column, never one size on in reading order", () => {
  assert.equal(step(3, 4, "ArrowDown"), "4 × 4");
  assert.equal(step(3, 4, "ArrowUp"), "2 × 4");
  assert.equal(step(3, 4, "ArrowRight"), "3 × 5");
  assert.equal(step(3, 4, "ArrowLeft"), "3 × 3");
  // The end of a row is not the start of the next one.
  assert.equal(step(2, cols, "ArrowDown"), `3 × ${cols}`);
});

test("right to left, the columns run the other way", () => {
  assert.equal(step(3, 4, "ArrowLeft", true), "3 × 5");
  assert.equal(step(3, 4, "ArrowRight", true), "3 × 3");
  assert.equal(step(3, 4, "ArrowDown", true), "4 × 4");
});

test("the top and bottom rows are an edge; the left and right sides are the menu's", () => {
  assert.equal(step(1, 3, "ArrowUp"), "1 × 3", "the top row stays");
  assert.equal(step(rows, 3, "ArrowDown"), `${rows} × 3`, "the bottom row stays");
  assert.equal(step(2, 1, "ArrowLeft"), null, "left off the first column: the submenu closes back to Insert");
  assert.equal(step(2, cols, "ArrowRight"), null, "right off the last column: the menu bar moves on");
  assert.equal(step(2, cols, "ArrowLeft", true), null, "right to left, the last column is on the left");
  for (const key of ["Home", "End", "Enter", " ", "a", "Tab"]) assert.equal(step(2, 2, key), null, `${key} is the menu's`);
});

test("the picker's grid holds its arrows before the menu hears them, and hands the keys to the size they land on", () => {
  assert.match(view, /<div class="dlv-docs-tablegrid" role="group" aria-label=\{DOCS_WORDS\.insertTable\} style=\{\{ "--dlv-docs-pick-cols": String\(TABLE_PICK\.cols\) \}\} onKeyDown=\{tablePickKeys\}>/);
  const keys = view.slice(view.indexOf("const tablePickKeys = "), view.indexOf("const tablePicker = "));
  assert.match(keys, /if \(e\.altKey \|\| e\.ctrlKey \|\| e\.metaKey \|\| e\.shiftKey\) return;/, "a chord is not a step");
  assert.match(keys, /tablePickStep\(at, e\.key, getComputedStyle\(grid\)\.direction === "rtl"\)/);
  assert.match(keys, /if \(to === null \|\| !cells\[to\]\) return;\s*e\.preventDefault\(\);\s*cells\[to\]\.focus\(\{ preventScroll: true \}\);/, "a step the grid takes is never the menu's too");
});
