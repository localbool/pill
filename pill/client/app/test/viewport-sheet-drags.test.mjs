// The drags of the sheets the kit does not draw (kit/sheetDrag.ts `wireSheetDrags`: a `MutationObserver` over the
// body's subtree, a capture `toggle` listener) are wired by the shell (shell/viewport.ts) only where a finger can pull
// them (itm_01MA5VY7PV0YMF07E4EFJAN3RH P3-3):
// - a desktop with a mouse wires nothing;
// - a touch screen (`maxTouchPoints`) is wired as the shell starts;
// - a window that comes to have a coarse pointer (`(any-pointer: coarse)` changing, a test's emulation) is wired then,
//   and let go of when it goes; a first touch wires it for good;
// - the shell's stop lets go of whatever it wired.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const drags = { wired: 0, unwired: 0 };
globalThis.__drags = drags;

/** Listeners by type, on a stand-in target. */
function target() {
  const ls = new Map();
  return {
    ls,
    addEventListener: (t, f) => ls.set(t, [...(ls.get(t) ?? []), f]),
    removeEventListener: (t, f) => ls.set(t, (ls.get(t) ?? []).filter((g) => g !== f)),
    fire: (t, e = { type: t }) => (ls.get(t) ?? []).forEach((f) => f(e)),
  };
}

const rootStyle = new Map();
const root = {
  dataset: {},
  clientHeight: 900,
  style: { getPropertyValue: (n) => rootStyle.get(n) ?? "", setProperty: (n, v) => rootStyle.set(n, v), removeProperty: (n) => rootStyle.delete(n) },
  hasAttribute: (a) => (a === "data-u-kb" && "uKb" in root.dataset) || (a === "data-u-kb-bar" && "uKbBar" in root.dataset),
};
const body = { matches: () => false, closest: () => null };
const doc = Object.assign(target(), { documentElement: root, body, activeElement: body, visibilityState: "visible", querySelector: () => null, querySelectorAll: () => [] });
const vv = Object.assign(target(), { height: 900, offsetTop: 0, scale: 1 });
const win = Object.assign(target(), { innerHeight: 900, innerWidth: 1440, visualViewport: vv, scrollX: 0, scrollY: 0, scrollTo: () => undefined });
globalThis.window = win;
globalThis.document = doc;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => undefined;
globalThis.KeyboardEvent ??= class KeyboardEvent {};
let touchPoints = 0;
Object.defineProperty(globalThis, "navigator", { configurable: true, get: () => ({ maxTouchPoints: touchPoints }) });
/** `(any-pointer: coarse)`, said as it changes. */
const coarse = Object.assign(target(), { matches: false });
globalThis.matchMedia = (q) => (q === "(any-pointer: coarse)" ? coarse : { matches: false, addEventListener() {}, removeEventListener() {} });
const pointer = (on) => {
  coarse.matches = on;
  coarse.fire("change");
};

const { startViewport } = await load("shell/viewport", {
  "./dock": "const KEYBOARD_UP_PX = 80;",
  "../platform": 'const getPlatform = () => ({ kind: "web" });',
  "../kit/sheetDrag": "const wireSheetDrags = () => (globalThis.__drags.wired++, () => globalThis.__drags.unwired++);",
});

const reset = () => {
  drags.wired = 0;
  drags.unwired = 0;
  touchPoints = 0;
  coarse.matches = false;
};

test("a desktop with a mouse wires no sheet drags, and its stop has nothing to let go of", () => {
  reset();
  const stop = startViewport();
  assert.equal(drags.wired, 0, "no observer, no toggle listener on a desktop");
  stop();
  assert.equal(drags.unwired, 0);
  assert.equal((doc.ls.get("touchstart") ?? []).length, 0, "the first-touch listener is taken off with the rest");
});

test("a touch screen is wired as the shell starts, and let go of by its stop", () => {
  reset();
  touchPoints = 5;
  const stop = startViewport();
  assert.equal(drags.wired, 1, "wired at once");
  stop();
  assert.equal(drags.unwired, 1, "let go of");
});

test("a coarse pointer coming and going wires the drags and lets go of them, once each", () => {
  reset();
  const stop = startViewport();
  assert.equal(drags.wired, 0);
  pointer(true);
  assert.equal(drags.wired, 1, "a finger said: wired");
  pointer(true);
  assert.equal(drags.wired, 1, "said again: wired once");
  pointer(false);
  assert.equal(drags.unwired, 1, "the finger gone: let go of");
  pointer(true);
  assert.equal(drags.wired, 2, "back again: wired again");
  stop();
  assert.equal(drags.unwired, 2, "the stop lets go of the second wiring");
  pointer(false);
  pointer(true);
  assert.equal(drags.wired, 2, "after the stop nothing is heard");
});

test("a first touch on a window that never said it had a finger wires the drags for good", () => {
  reset();
  const stop = startViewport();
  assert.equal(drags.wired, 0);
  doc.fire("touchstart");
  assert.equal(drags.wired, 1, "the first touch wires them");
  doc.fire("touchstart");
  assert.equal(drags.wired, 1, "once");
  pointer(false);
  assert.equal(drags.unwired, 0, "kept: a finger has touched this screen");
  stop();
  assert.equal(drags.unwired, 1);
});

test("a screen wired for its coarse pointer and then touched stays wired when that pointer goes", () => {
  reset();
  const stop = startViewport();
  pointer(true);
  assert.equal(drags.wired, 1, "wired for the coarse pointer");
  doc.fire("touchstart");
  assert.equal(drags.wired, 1, "the touch wires nothing more");
  pointer(false);
  assert.equal(drags.unwired, 0, "kept: a finger has touched this screen");
  stop();
  assert.equal(drags.unwired, 1);
});
