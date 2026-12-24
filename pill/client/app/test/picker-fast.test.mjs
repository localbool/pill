// The model picker kept fast and the page behind it still (B7), with no page: a search filters the rows it has and
// works none out again; a row whose model, face and state hold is the same object, so the list redraws only what
// changed; the row a choice lights; and the page hold lets a scroll through only where the open picker has room.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const M = await load("thread/modelHarnesses");
const S = await load("thread/scrollHold");
const H = await load("settings/harnessAuth");

const model = (name, harnesses = ["claude-code"]) => ({ name, names: { harnesses: harnesses.map((h) => ({ harness: h, name })), providers: [] }, accounts: [] });
const own = { mode: "own", account: null, provider: null };
const authOf = () => own;
const stateOf = (m) => (m.state === "down" ? "Down" : "");

test("rows are faced once, and a row that did not change is the same object next time", () => {
  const a = model("Opus 5.5");
  const b = model("Sonnet 5.5");
  const first = M.faceRows([{ harness: "claude-code", model: a }, { harness: "claude-code", model: b }], [], authOf, stateOf, new Map());
  assert.deepEqual(first.map((r) => [r.key, r.name, r.lower, r.face.name, r.state]), [
    ["claude-code\u0001Opus 5.5", "Opus 5.5", "opus 5.5", "Claude Code", ""],
    ["claude-code\u0001Sonnet 5.5", "Sonnet 5.5", "sonnet 5.5", "Claude Code", ""],
  ]);
  const kept = new Map(first.map((r) => [r.key, r]));
  // The same models again: the very same rows.
  const again = M.faceRows([{ harness: "claude-code", model: a }, { harness: "claude-code", model: b }], [], authOf, stateOf, kept);
  assert.equal(again[0], first[0]);
  assert.equal(again[1], first[1]);
  // One model's row changed (it went down): only that row is new.
  const down = { ...b, state: "down" };
  const moved = M.faceRows([{ harness: "claude-code", model: a }, { harness: "claude-code", model: down }], [], authOf, stateOf, kept);
  assert.equal(moved[0], first[0]);
  assert.notEqual(moved[1], first[1]);
  assert.equal(moved[1].state, "Down");
});

test("a search filters the rows by the model's name in any case, and nothing typed is the same list", () => {
  const rows = M.faceRows(["Opus 5.5", "Sonnet 5.5", "GPT-6 Sol"].map((n) => ({ harness: "claude-code", model: model(n) })), [], authOf, stateOf, new Map());
  assert.equal(M.findRows(rows, ""), rows, "nothing typed: the list itself, no copy");
  assert.equal(M.findRows(rows, "   "), rows);
  assert.deepEqual(M.findRows(rows, "5.5").map((r) => r.name), ["Opus 5.5", "Sonnet 5.5"]);
  assert.deepEqual(M.findRows(rows, " gpt ").map((r) => r.name), ["GPT-6 Sol"]);
  // A found row is the row itself: the list keeps its drawn rows.
  assert.equal(M.findRows(rows, "sonnet")[0], rows[1]);
});

test("the row a choice lights: its harness's, else the first of its model when it names none", () => {
  const rows = M.faceRows([
    { harness: "claude-code", model: model("shared") },
    { harness: "opencode", model: model("shared") },
    { harness: "codex", model: model("gpt") },
  ], [], authOf, stateOf, new Map());
  assert.equal(M.pickedRow(rows, "shared", "opencode"), "opencode\u0001shared");
  assert.equal(M.pickedRow(rows, "shared", null), "claude-code\u0001shared");
  assert.equal(M.pickedRow(rows, "shared", "pi"), undefined, "a harness that does not run it lights nothing");
  assert.equal(M.pickedRow(rows, "missing", null), undefined);
});

/** A stand-in element: its overflow and how far it has to scroll, and its parent. */
function el({ top = 0, height = 100, client = 100, left = 0, width = 100, clientW = 100, ox = "visible", oy = "visible", parent = null } = {}) {
  const e = { scrollTop: top, scrollHeight: height, clientHeight: client, scrollLeft: left, scrollWidth: width, clientWidth: clientW, parentElement: parent, ox, oy };
  e.contains = (other) => {
    for (let n = other; n; n = n.parentElement) if (n === e) return true;
    return false;
  };
  return e;
}
const style = (e) => ({ overflowX: e.ox, overflowY: e.oy });

test("a scroller has room only in the direction it can still go", () => {
  const list = el({ top: 0, height: 400, client: 100, oy: "auto" });
  assert.equal(S.canScroll(list, "visible", "auto", 0, 40), true, "down from the top");
  assert.equal(S.canScroll(list, "visible", "auto", 0, -40), false, "up from the top: no room");
  list.scrollTop = 300;
  assert.equal(S.canScroll(list, "visible", "auto", 0, 40), false, "down at the end: no room");
  assert.equal(S.canScroll(list, "visible", "auto", 0, -40), true);
  assert.equal(S.canScroll(el({ height: 400, client: 100 }), "visible", "hidden", 0, 40), false, "overflow hidden never scrolls");
  assert.equal(S.canScroll(el({ height: 100, client: 100 }), "visible", "auto", 0, 40), false, "nothing to scroll");
  const wide = el({ width: 400, clientW: 100, ox: "auto" });
  assert.equal(S.canScroll(wide, "auto", "visible", 40, 0), true);
  assert.equal(S.canScroll(wide, "auto", "visible", -40, 0), false);
});

test("the page hold lets a scroll through only inside the open picker, where it has room", () => {
  const page = el({ height: 3000, client: 800, oy: "auto" });
  const dialog = el({ parent: page });
  const body = el({ height: 600, client: 300, oy: "auto", parent: dialog });
  const row = el({ parent: body });
  const head = el({ parent: dialog });
  const behind = el({ parent: page });
  assert.equal(S.movesInside(row, dialog, 0, 40, style), true, "the list scrolls down");
  assert.equal(S.movesInside(row, dialog, 0, -40, style), false, "at its top, up is stopped: never handed to the page");
  body.scrollTop = 300;
  assert.equal(S.movesInside(row, dialog, 0, 40, style), false, "at its end, down is stopped");
  assert.equal(S.movesInside(head, dialog, 0, 40, style), false, "the title scrolls nothing");
  assert.equal(S.movesInside(behind, dialog, 0, 40, style), false, "a drag on the page behind (or the scrim) is stopped though the page could scroll");
  assert.equal(S.movesInside(null, dialog, 0, 40, style), false);
});

test("the page hold listens only while held, and letting go twice is harmless", () => {
  const on = new Map();
  const doc = {
    defaultView: { getComputedStyle: style },
    addEventListener: (type, fn) => on.set(type, fn),
    removeEventListener: (type, fn) => on.get(type) === fn && on.delete(type),
  };
  const dialog = el({});
  const go = S.holdPage(() => dialog, doc);
  assert.deepEqual([...on.keys()].sort(), ["touchcancel", "touchend", "touchmove", "touchstart", "wheel"]);
  let stopped = 0;
  const wheel = (target, extra = {}) => on.get("wheel")({ target, deltaX: 0, deltaY: 50, ctrlKey: false, cancelable: true, preventDefault: () => stopped++, ...extra });
  wheel(el({}));
  assert.equal(stopped, 1, "a wheel outside the picker is stopped");
  wheel(el({}), { ctrlKey: true });
  assert.equal(stopped, 1, "ctrl and the wheel zoom: the browser's");
  // A drag: one finger stopped, two (a pinch) left alone.
  on.get("touchstart")({ touches: [{ clientX: 10, clientY: 300 }] });
  on.get("touchmove")({ target: el({}), cancelable: true, touches: [{ clientX: 10, clientY: 260 }], preventDefault: () => stopped++ });
  assert.equal(stopped, 2, "a drag outside is stopped");
  on.get("touchmove")({ target: el({}), cancelable: true, touches: [{ clientX: 10, clientY: 200 }, { clientX: 50, clientY: 200 }], preventDefault: () => stopped++ });
  assert.equal(stopped, 2, "a pinch is the browser's");
  go();
  go();
  assert.equal(on.size, 0, "let go: no listener left");
});

/** A stand-in document the hold listens on: its listeners by type, and how far the page is zoomed. */
function fakeDoc(scale = 1) {
  const on = new Map();
  const doc = {
    defaultView: { getComputedStyle: style, visualViewport: { scale } },
    addEventListener: (type, fn) => on.set(type, fn),
    removeEventListener: (type, fn) => on.get(type) === fn && on.delete(type),
  };
  return { on, doc };
}
const fire = (on, type, e) => on.get(type)({ cancelable: true, ctrlKey: false, deltaX: 0, ...e });

test("the hold fails open: with no picker panel on the page (gone while still counted open) nothing is stopped", () => {
  const { on, doc } = fakeDoc();
  const go = S.holdPage(() => null, doc);
  let stopped = 0;
  const page = el({ height: 3000, client: 800, oy: "auto" });
  fire(on, "wheel", { target: page, deltaY: 120, preventDefault: () => stopped++ });
  fire(on, "touchstart", { touches: [{ clientX: 10, clientY: 300 }] });
  fire(on, "touchmove", { target: page, touches: [{ clientX: 10, clientY: 200 }], preventDefault: () => stopped++ });
  assert.equal(stopped, 0, "the page scrolls: a hold with no panel never freezes it");
  go();
});

test("a page zoomed in pans under one finger while the picker is open, even over the scrim", () => {
  const { on, doc } = fakeDoc(2);
  const go = S.holdPage(() => el({}), doc);
  let stopped = 0;
  fire(on, "touchstart", { touches: [{ clientX: 10, clientY: 300 }] });
  fire(on, "touchmove", { target: el({}), touches: [{ clientX: 10, clientY: 200 }], preventDefault: () => stopped++ });
  assert.equal(stopped, 0, "zoomed in: the drag pans the page to Close or OK");
  // The wheel is not a pan: still held.
  fire(on, "wheel", { target: el({}), deltaY: 120, preventDefault: () => stopped++ });
  assert.equal(stopped, 1);
  go();
});

test("after a pinch, the finger left on drags from where it is, not from where the pinch began", () => {
  const { on, doc } = fakeDoc();
  // The list at its top: it scrolls down (a finger moving up), never up.
  const dialog = el({});
  const list = el({ top: 0, height: 600, client: 300, oy: "auto", parent: dialog });
  const row = el({ parent: list });
  const go = S.holdPage(() => dialog, doc);
  let stopped = 0;
  // A pinch begins at y 50; one finger lifts, the other is at y 100.
  fire(on, "touchstart", { touches: [{ clientX: 10, clientY: 50 }, { clientX: 60, clientY: 120 }] });
  fire(on, "touchend", { touches: [{ clientX: 10, clientY: 100 }] });
  // It moves up 5 (the list scrolls down 5). From the pinch's start it would read as a move down 45: stopped.
  fire(on, "touchmove", { target: row, touches: [{ clientX: 10, clientY: 95 }], preventDefault: () => stopped++ });
  assert.equal(stopped, 0, "the list scrolls with the finger left on");
  go();
});

test("a row's key comes apart into its harness and its model", () => {
  assert.deepEqual(M.splitKey(M.rowKey("opencode", "acme/large")), ["opencode", "acme/large"]);
  assert.deepEqual(M.splitKey("no-model"), ["no-model", null]);
});

test("the hub's answers are kept per set of rows: a late answer never replaces a newer one", () => {
  let kept = new Map();
  // A read again with no key (n 1, for the rows A) is overtaken by a read for the new rows B (n 2), which answers first.
  kept = H.keptAnswers(kept, "B", "b2", 2, false);
  kept = H.keptAnswers(kept, "A", "a1", 1, true);
  assert.deepEqual(kept.get("B"), { got: "b2", n: 2 }, "the late keyless answer leaves the newer one for B");
  assert.deepEqual(kept.get("A"), { got: "a1", n: 1 });
  // An older answer for the same rows, late: dropped.
  kept = H.keptAnswers(kept, "B", "b0", 0, false);
  assert.equal(kept.get("B").got, "b2");
  // A read again with no key outdates every answer asked before it, for any rows.
  kept = H.keptAnswers(kept, "A", "a3", 3, true);
  assert.deepEqual([...kept.keys()], ["A"], "B's answer, older than the read again, is gone");
  // At most the cap, the newest kept.
  for (let i = 0; i < 10; i++) kept = H.keptAnswers(kept, `K${i}`, i, 10 + i, false, 4);
  assert.deepEqual([...kept.keys()].sort(), ["K6", "K7", "K8", "K9"]);
});
