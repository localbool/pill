// The sidebar's frame right to left (itm_01MABWK50YHF71B67JRMC12ECK, waves/active #42685): the column's edge is dragged,
// stepped and pulled by the words' direction, and a swiped row's face gives up its tray's room from its own start edge.
// The pure parts (shell/sidebarResize.ts, kit/swipeRow.ts) and how the shell wires them (shell/SidebarResize.tsx). The
// frame's CSS is uux-rtl-polish.test.mjs's; the frame drawn right to left is sidebar-list-sections-shots.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = (p) => readFileSync(resolve(here, "../src", p), "utf8");

const store = new Map();
globalThis.localStorage ??= { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const R = await load("shell/sidebarResize");
const [SW] = await loadMany(["kit/swipeRow"]);

test("the open column's edge: a move toward the column's end widens it, rightward left to right and leftward right to left", () => {
  assert.equal(R.edgeDelta(340, 300), 40, "left to right: 40px right is 40px wider");
  assert.equal(R.edgeDelta(260, 300), -40, "left to right: 40px left is 40px narrower");
  assert.equal(R.edgeDelta(260, 300, true), 40, "right to left: 40px left is 40px wider");
  assert.equal(R.edgeDelta(340, 300, true), -40, "right to left: 40px right is 40px narrower");
  // Drawn through edgeDrag as the shell does: the same drag, mirrored, lands on the same width either way.
  const w = (x, rtl) => R.edgeDrag(232 + R.edgeDelta(x, 1000, rtl), 1440).width;
  assert.equal(w(1080, false), 312);
  assert.equal(w(920, true), 312);
  // Pushed in past folding either way.
  assert.equal(R.edgeDrag(232 + R.edgeDelta(1200, 1000, true), 1440).collapsed, true, "right to left: pushed right folds it");
  assert.equal(R.edgeDrag(232 + R.edgeDelta(800, 1000, false), 1440).collapsed, true, "left to right: pushed left folds it");
});

test("the splitter's arrows: the one toward the column's end widens it, mirrored right to left; the others keep their meaning", () => {
  assert.deepEqual(R.splitterKey("ArrowRight", false, 232, 1440), { width: 248 });
  assert.deepEqual(R.splitterKey("ArrowLeft", false, 232, 1440), { width: 216 });
  assert.deepEqual(R.splitterKey("ArrowLeft", false, 232, 1440, 0, true), { width: 248 }, "right to left: left widens");
  assert.deepEqual(R.splitterKey("ArrowRight", false, 232, 1440, 0, true), { width: 216 }, "right to left: right narrows");
  assert.deepEqual(R.splitterKey("ArrowLeft", true, 232, 1440, 0, true), { width: 280 }, "Shift's big step too");
  assert.deepEqual(R.splitterKey("ArrowRight", true, 200, 1440, 0, true), { width: R.MIN_COL_W }, "never under its narrowest");
  assert.deepEqual(R.splitterKey("ArrowLeft", true, 530, 1440, 0, true), { width: R.MAX_COL_W }, "never over its widest");
  for (const k of ["Home", "Enter", " "]) assert.deepEqual(R.splitterKey(k, false, 232, 1440, 0, true), { collapse: true });
  assert.deepEqual(R.splitterKey("End", false, 232, 1440, 0, true), R.splitterKey("End", false, 232, 1440));
});

test("the folded strip: a pull is measured inward from the window's start edge, its left or (right to left) its right", () => {
  // Left to right: from the strip's left, never from past the window's own left.
  assert.equal(R.pullX(150, { left: 0, right: 12 }, 1440), 150);
  assert.equal(R.pullX(150, { left: 47, right: 59 }, 1440), 103, "past a phone's notch on its left");
  assert.equal(R.pullX(150, { left: -3, right: 9 }, 1440), 150);
  // Right to left: the strip on the window's right, a pull leftward goes in.
  assert.equal(R.pullX(1290, { left: 1428, right: 1440 }, 1440, true), 150);
  assert.equal(R.pullX(1290, { left: 1381, right: 1393 }, 1440, true), 103, "past a phone's notch on its right");
  assert.equal(R.pullX(1290, { left: 1431, right: 1443 }, 1440, true), 150, "never from past the window's own right");
  // The same pull opens the column the same width either way (edgePull reads the inward distance).
  assert.deepEqual(R.edgePull(R.pullX(1040, { left: 1428, right: 1440 }, 1440, true), 1440), R.edgePull(R.pullX(400, { left: 0, right: 12 }, 1440), 1440));
  assert.deepEqual(R.edgePull(400, 1440), { open: true, width: 348 });
  // A pull outward (past the window's start edge) never reads as a pull in.
  assert.ok(R.pullX(1445, { left: 1428, right: 1440 }, 1440, true) < 0);
  assert.equal(R.pullNudge(R.pullX(1445, { left: 1428, right: 1440 }, 1440, true)), 0, "the tab never follows it out");
});

test("the shell wires the mirror: the edge's drag and keys, the strip's pull and its tab's nudge read the frame's direction", () => {
  const t = source("shell/SidebarResize.tsx");
  assert.match(t, /function rtlOf\(el: Element \| null \| undefined\): boolean \{[\s\S]*?getComputedStyle\(el\)\.direction === "rtl"/, "the frame's computed direction");
  assert.match(t, /const at = \(x: number\) => edgeDrag\(startWidth \+ edgeDelta\(x, startX, rtl\), /, "the edge's drag, mirrored");
  assert.match(t, /rtl = rtlOf\(e\.currentTarget as HTMLElement\);\s*startX = lastX = e\.clientX;/, "read as the drag begins");
  assert.match(t, /splitterKey\(e\.key, e\.shiftKey, sidebarWidth\(\), vw\(\), sides\(\), rtlOf\(e\.currentTarget as HTMLElement\)\)/, "the keys, mirrored");
  assert.match(t, /const inward = \(clientX: number\) => pullX\(clientX, box, vw\(\), rtl\);/, "the pull, inward");
  assert.doesNotMatch(t, /e\.clientX - edge/, "no pull measured from the strip's left alone");
  for (const m of ["startX = lastX = inward(e.clientX);", "const x = inward(e.clientX);", "finish(inward(e.clientX), e.timeStamp)"]) assert.ok(t.includes(m), m);
  assert.ok(t.includes('strip.style.setProperty("--pull-dx", `${rtl ? -n : n}px`)'), "the tab follows a pull leftward, right to left");
});

test("a swiped row's face gives up the tray's room from its own start edge: its left, or (right to left) its right", () => {
  assert.equal(SW.faceRoom({ left: 0, right: 390 }, { left: 20, right: 382 }), 370, "left to right: face's left to the row's right");
  assert.equal(SW.faceRoom({ left: 0, right: 390 }, { left: 8, right: 370 }, true), 370, "right to left: face's right to the row's left");
  assert.equal(SW.faceRoom({ left: 10, right: 400.4 }, { left: 30.2, right: 380 }), 370, "rounded");
  // A full-width face: the whole row either way.
  assert.equal(SW.faceRoom({ left: 0, right: 390 }, { left: 0, right: 390 }, true), 390);
  assert.equal(SW.faceRoom({ left: 0, right: 390 }, { left: 0, right: 390 }), 390);
});

/** A row made up for `swipeRow`, its face inset `inset` on its start side, read `rtl` or not. */
function fakeRow({ rtl = false, inset = 24, width = 390 } = {}) {
  const listeners = {};
  const face = { offsetHeight: 56, getBoundingClientRect: () => (rtl ? { left: 0, right: width - inset } : { left: inset, right: width }) };
  const tray = { getBoundingClientRect: () => ({ width: 120 }) };
  const el = {
    dataset: {},
    style: { props: {}, setProperty: (k, v) => (el.style.props[k] = v), removeProperty: (k) => delete el.style.props[k] },
    offsetWidth: width,
    offsetHeight: 56,
    ownerDocument: { defaultView: { innerWidth: width, getComputedStyle: () => ({ direction: rtl ? "rtl" : "ltr", overflowX: "visible" }) } },
    querySelector: (sel) => (sel.includes(".row") ? face : sel.includes(".sw-lead") ? null : sel.includes(".ra") ? tray : null),
    getBoundingClientRect: () => ({ left: 0, right: width, width }),
    setPointerCapture() {},
    addEventListener: (t, fn) => (listeners[t] ??= []).push(fn),
    removeEventListener: (t, fn) => (listeners[t] = (listeners[t] ?? []).filter((f) => f !== fn)),
    contains: () => true,
  };
  const target = { closest: () => null, parentElement: null, hasAttribute: () => false, scrollLeft: 0, scrollWidth: 0, clientWidth: 0 };
  const fire = (t, e) => [...(listeners[t] ?? [])].forEach((f) => f({ pointerId: 1, pointerType: "touch", target, clientY: 300, ...e }));
  return { el, fire };
}

test("swiped toward its start, right to left too: `--swf` is the face's room to the row's end, never the whole row's", () => {
  for (const rtl of [false, true]) {
    const { el, fire } = fakeRow({ rtl });
    SW.swipeRow(el, { haptic: () => {} });
    // Toward the row's start: leftward left to right, rightward right to left.
    const way = rtl ? 1 : -1;
    fire("pointerdown", { clientX: 200 });
    fire("pointermove", { clientX: 200 + way * 15 });
    fire("pointermove", { clientX: 200 + way * 60 });
    assert.equal(el.dataset.sw, "move", `${rtl ? "rtl" : "ltr"}: swiped`);
    assert.equal(el.dataset.swDir, "left", `${rtl ? "rtl" : "ltr"}: toward its start (its trailing tray)`);
    assert.equal(el.style.props["--swf"], "366px", `${rtl ? "rtl" : "ltr"}: from the face's start edge to the row's end`);
    fire("pointerup", { clientX: 200 + way * 60 });
    SW.closeSwiped();
  }
});
