// A job's output (jobs/Output.tsx: the job sheet's "A command", the terminal's, a Play's) follows its end as it streams
// (jobs/outputFollow.ts): put at its end the moment it is drawn, however much it already printed; kept there through
// every piece, large or small, past the most it keeps; let go of by the reader's own scroll up at once, and then never
// written to as pieces come; held again once the reader comes back down to its end, however slowly, even as a piece
// lands in that same frame. A tap's wobble never lets go of it, a WebKit rubber band past the end neither, and a finger
// lifted lets go of a press. Scrolled up, the oldest output is kept rather than let go of from under the reader (up to a
// bound, the screen held in place across it), and trimmed back once they are at the end again.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

/** A wheel the page handed on to the thread (shell/scrollPassThrough.ts), marked as its own marks it. */
const PASSED = "const isPassedThroughWheel = (e) => !!e.passedThrough;";
const { createOutputFollow, NEAR_END } = await load("jobs/outputFollow", { "../shell/scrollPassThrough": PASSED });

// Window-level listeners (a pointer or a finger let go of anywhere), as a page has them.
const win = new EventTarget();
globalThis.addEventListener = win.addEventListener.bind(win);
globalThis.removeEventListener = win.removeEventListener.bind(win);

/** `<pre class="jop">` as laid out: `height` of output in a box `view` tall; every write to its scroll counted. */
function box({ height = 300, view = 300, top = 0 } = {}) {
  const t = new EventTarget();
  let raw = top;
  const el = {
    clientHeight: view,
    scrollHeight: height,
    isConnected: true,
    bounce: false,
    writes: 0,
    last: { offsetTop: 0, isConnected: true },
    get lastElementChild() {
      return el.last;
    },
    addEventListener: t.addEventListener.bind(t),
    removeEventListener: t.removeEventListener.bind(t),
    dispatchEvent: t.dispatchEvent.bind(t),
  };
  const clamp = (v) => Math.max(0, Math.min(v, el.scrollHeight - el.clientHeight));
  Object.defineProperty(el, "scrollTop", {
    get: () => (el.bounce ? raw : (raw = clamp(raw))),
    set: (v) => {
      el.writes++;
      raw = el.bounce ? v : clamp(v);
    },
  });
  /** The reader's (or the browser's) own scroll: not a write of the app's. */
  el.scrollBy = (dy) => {
    raw = el.bounce ? raw + dy : clamp(raw + dy);
    el.dispatchEvent(new Event("scroll"));
  };
  el.scrollTo = (v) => el.scrollBy(v - el.scrollTop);
  el.gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
  return el;
}

/** The follow over `el`, its frames and clock in the test's hands. */
function follow(el, more = {}) {
  let clock = 1000;
  const frames = [];
  const f = createOutputFollow({ now: () => clock, frame: (fn) => frames.push(fn), cancelFrame: () => {}, ...more });
  f.attach(el);
  return {
    f,
    /** Runs the frames asked for, as the browser does before it draws. */
    frame() {
      const all = frames.splice(0);
      for (const fn of all) fn();
    },
    later(ms) {
      clock += ms;
    },
  };
}

const wheel = (deltaY, ctrlKey = false) => Object.assign(new Event("wheel"), { deltaY, ctrlKey });
const key = (k, shiftKey = false) => Object.assign(new Event("keydown"), { key: k, shiftKey });
const finger = (type, y, identifier = 1) => Object.assign(new Event(type), { touches: y === undefined ? [] : [{ clientX: 100, clientY: y, identifier }] });
const pointer = (type, button = 0) => Object.assign(new Event(type), { button, buttons: type === "pointerdown" ? 1 : 0 });

test("drawn with a backlog far taller than the box (a job opened mid-run): at its end at once, not left at the top", () => {
  const el = box({ height: 6000, view: 300 });
  const { f } = follow(el);
  assert.equal(f.stuck, true);
  assert.equal(el.gap(), 0, `at the end as it is drawn: ${el.scrollTop}`);
});

test("pieces of any size (50 to 500px, past the old 48px check) are followed, a frame at a time", () => {
  const el = box({ height: 300, view: 300 });
  const t = follow(el);
  for (const grow of [50, 120, 500, 64, 49, 480, 300]) {
    el.scrollHeight += grow;
    t.f.appended();
    t.frame();
    assert.equal(el.gap(), 0, `at the end after ${grow}px came`);
  }
  // Many pieces before a frame: one write in it.
  const writes = el.writes;
  for (let i = 0; i < 20; i++) (el.scrollHeight += 40), t.f.appended();
  t.frame();
  assert.equal(el.writes - writes, 1, "one write a frame");
  assert.equal(el.gap(), 0);
});

test("a scroll up by the reader (a wheel's 3px, a key, the scrollbar) lets go at once, and nothing is written to the box after", () => {
  for (const how of ["wheel", "key", "scrollbar"]) {
    const el = box({ height: 3000, view: 300 });
    const t = follow(el);
    if (how === "wheel") t.f.reader(wheel(-3)), el.scrollBy(-3);
    if (how === "key") t.f.reader(key("PageUp")), el.scrollBy(-280);
    if (how === "scrollbar") el.dispatchEvent(pointer("pointerdown")), el.scrollBy(-90), win.dispatchEvent(pointer("pointerup"));
    assert.equal(t.f.stuck, false, `${how}: let go`);
    const at = el.scrollTop;
    const writes = el.writes;
    for (const grow of [60, 400, 900, 30]) {
      el.scrollHeight += grow;
      t.f.appended();
      t.frame();
      t.later(500);
    }
    assert.equal(el.writes, writes, `${how}: never written to while scrolled up`);
    assert.equal(el.scrollTop, at, `${how}: the line read stays`);
    t.f.detach();
  }
});

test("a WebKit rubber band past the end, springing back, never lets go of it", () => {
  const el = box({ height: 2000, view: 300 });
  const t = follow(el);
  el.bounce = true;
  for (const top of [1730, 1760, 1745, 1718, 1703, 1700]) el.scrollTo(top);
  el.bounce = false;
  assert.equal(t.f.stuck, true);
  el.scrollHeight += 200;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 0, "still followed");
});

test("scrolling back down to the end, however slowly (a fling's last subpixel frames), holds it again", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(wheel(-100));
  el.scrollBy(-400);
  assert.equal(t.f.stuck, false);
  t.later(1500);
  // A fling down coasting into the end: its last frames each less than a pixel (never more than one at a time).
  for (const dy of [200, 120, 60, 10.5]) el.scrollBy(dy);
  assert.equal(t.f.stuck, false, `not yet: gap ${el.gap()}`);
  for (const dy of [0.6, 0.5, 0.4, 0.3, 0.3, 0.2]) el.scrollBy(dy);
  assert.equal(t.f.stuck, true, `held again near the end: gap ${el.gap()}`);
  el.scrollHeight += 250;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 0, "and followed again");
});

test("down to the end as a piece lands in that same frame (the end moved 300px further): held again, never left short", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(wheel(-100));
  el.scrollBy(-600);
  t.later(1500);
  el.scrollBy(300);
  // The reader reaches the end as it stood, and a 300px piece arrived before the scroll was heard.
  el.scrollHeight += 300;
  el.scrollBy(el.scrollHeight - 300 - el.clientHeight - el.scrollTop);
  assert.equal(t.f.stuck, true);
  t.frame();
  assert.equal(el.gap(), 0, "put at the new end");
});

test("End, or a wheel down, at or within a few pixels of the end holds it again at once, before the next frame", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(wheel(-5));
  el.scrollBy(-5);
  assert.equal(t.f.stuck, false);
  t.f.reader(key("End"));
  assert.equal(t.f.stuck, true, "End: held now");
  el.scrollBy(el.gap());
  t.f.reader(wheel(-5));
  el.scrollBy(-3);
  assert.equal(t.f.stuck, false);
  // A piece lands before the wheel's frame: still held, read before it.
  t.f.reader(wheel(4));
  el.scrollHeight += 400;
  assert.equal(t.f.stuck, true, "wheel down near the end: held now");
  t.frame();
  assert.equal(el.gap(), 0);
});

test("a tap's wobble never lets go of the end; a real drag up does at once", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(finger("touchstart", 200));
  for (const y of [201, 202, 203, 205, 202]) t.f.reader(finger("touchmove", y));
  win.dispatchEvent(finger("touchend"));
  assert.equal(t.f.stuck, true, "a tap: still held");
  el.scrollHeight += 100;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 0);
  t.f.reader(finger("touchstart", 200));
  t.f.reader(finger("touchmove", 204));
  t.f.reader(finger("touchmove", 212));
  assert.equal(t.f.stuck, false, "a drag down the screen (scrolling up): let go");
});

test("a held finger drifting as far as its menu allows (10px, straight or across) never lets go of the end; a hair further does", () => {
  for (const [dx, dy, held] of [[0, 9, true], [0, 10, true], [6, 8, true], [0, 10.5, false], [7, 7.5, false]]) {
    const t = follow(box({ height: 3000, view: 300 }));
    t.f.reader(finger("touchstart", 200));
    t.f.reader(Object.assign(new Event("touchmove"), { touches: [{ clientX: 100 + dx, clientY: 200 + dy, identifier: 1 }] }));
    assert.equal(t.f.stuck, held, `${dx}, ${dy}`);
  }
});

/** How far the finger drifted (across, down the screen) as its pointer was cancelled, by whom, and whether the end holds. */
const CANCELS = [
  ["the browser's pan, straight", 0, 9, true, false],
  ["the browser's pan, 40 degrees across", 6, 7.2, true, false],
  ["the menu's own cancel as it opens", 0, 9, false, true],
  ["the system's, the finger still", 0, 0, true, true],
  ["the system's, a tap's wobble", 1, 3, true, true],
  ["a pan down to the end", 0, -9, true, true],
  ["a pan across", 9, 2, true, true],
  ["a pan as much across as up", 6.5, 6.5, true, true],
];

test("a finger the browser takes to scroll up with, inside a tap's wobble (Android, from 8px), lets go before its press does: never pulled down; any other cancel holds the end", () => {
  // `isTrusted` can't be set on an event made here: the box's own listener is told instead.
  const add = globalThis.addEventListener;
  for (const [what, dx, dy, isTrusted, held] of [...CANCELS, ["a box with nowhere to go up to", 0, 9, true, true]]) {
    const short = what.startsWith("a box");
    const el = box({ height: short ? 200 : 3000, view: 300 });
    let cancel;
    globalThis.addEventListener = (type, f, opts) => (type === "pointercancel" && (cancel = f), add(type, f, opts));
    const t = follow(el);
    globalThis.addEventListener = add;
    const at = (type, x, y) => t.f.reader(Object.assign(new Event(type), { touches: [{ clientX: x, clientY: y, identifier: 1 }] }));
    t.frame();
    el.dispatchEvent(pointer("pointerdown"));
    at("touchstart", 100, 200);
    if (!short) el.scrollHeight += 90;
    t.f.appended();
    t.frame();
    at("touchmove", 100 + dx, 200 + dy);
    const top = el.scrollTop;
    cancel({ type: "pointercancel", isTrusted });
    t.frame();
    assert.equal(t.f.stuck, held, what);
    if (held) assert.ok(el.gap() <= 0, `${what}: caught up with`);
    else assert.equal(el.scrollTop, top, `${what}: left where it was`);
    t.f.detach();
  }
});

test("a finger lifted lets go of a press (a touch-only iPad or iPhone never left holding the box)", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  el.dispatchEvent(pointer("pointerdown"));
  el.scrollHeight += 200;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 200, "held by the press: not moved under it");
  // No pointerup is told (a sheet opened over it, the gesture cancelled): the finger lifted is.
  win.dispatchEvent(finger("touchend"));
  t.frame();
  assert.equal(el.gap(), 0, "let go of: caught up at once");
  el.dispatchEvent(pointer("pointerdown"));
  win.dispatchEvent(finger("touchcancel"));
  el.scrollHeight += 90;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 0, "touchcancel too");
});

test("scrolled up, the oldest output let go of above the reader moves nothing they read: the scroll is put back by exactly what went", () => {
  const el = box({ height: 9000, view: 300 });
  const repinned = [];
  const t = follow(el, { onRepin: () => repinned.push(1) });
  t.f.reader(wheel(-100));
  el.scrollBy(-3000);
  const at = el.scrollTop;
  el.last = { offsetTop: 8800, isConnected: true };
  t.f.trimming();
  // The page drawn: 1200px let go of above, 400px more below.
  el.last.offsetTop -= 1200;
  el.scrollHeight += 400 - 1200;
  const writes = el.writes;
  t.f.appended();
  t.frame();
  assert.equal(el.writes - writes, 1, "one write, the trim's");
  assert.equal(el.scrollTop, at - 1200, "the line read in the same place");
  assert.equal(t.f.stuck, false);
  // Back down to the end: held, and told (the output trimmed back to what is kept).
  t.later(1500);
  el.scrollBy(el.gap());
  assert.equal(t.f.stuck, true);
  assert.equal(repinned.length, 1);
});

test("another job drawn in the same box: held at its end again", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(wheel(-100));
  el.scrollBy(-1000);
  assert.equal(t.f.stuck, false);
  t.f.reset();
  assert.equal(t.f.stuck, true);
  assert.equal(el.gap(), 0);
});

test("a wheel handed on to the thread over the box (the thread swept past a Play's output), or one taken already, never lets go of its end", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(Object.assign(wheel(-120), { passedThrough: true }));
  assert.equal(t.f.stuck, true, "handed on: still held");
  const taken = new Event("wheel", { cancelable: true });
  Object.assign(taken, { deltaY: -120, ctrlKey: false });
  taken.preventDefault();
  assert.equal(taken.defaultPrevented, true);
  t.f.reader(taken);
  assert.equal(t.f.stuck, true, "taken: still held");
  el.scrollHeight += 200;
  t.f.appended();
  t.frame();
  assert.equal(el.gap(), 0, "and still followed");
  t.f.reader(wheel(-120));
  assert.equal(t.f.stuck, false, "the reader's own wheel up still lets go");
});

test("two fingers: one lifted, the other's moves are read from where it is, never across the two", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(finger("touchstart", 200, 1));
  t.f.reader(finger("touchmove", 202, 1));
  // The first finger lifted; the second, 60px lower on the screen, moves a pixel.
  t.f.reader(finger("touchmove", 262, 2));
  t.f.reader(finger("touchmove", 263, 2));
  assert.equal(t.f.stuck, true, "no 60px drag read across two fingers");
  t.f.reader(finger("touchmove", 280, 2));
  assert.equal(t.f.stuck, false, "that finger's own drag down the screen lets go");
});

test("a pointer held on the box at its end: the oldest kept while held (no line moves under it), trimmed back once let go", () => {
  const el = box({ height: 3000, view: 300 });
  const repinned = [];
  const t = follow(el, { onRepin: () => repinned.push(1) });
  el.dispatchEvent(pointer("pointerdown"));
  assert.equal(t.f.pressed, true);
  win.dispatchEvent(pointer("pointerup"));
  assert.equal(t.f.pressed, false);
  assert.equal(repinned.length, 1, "let go of at its end: told, to trim back");
});

test("a pinch (a wheel with Ctrl) says nothing", () => {
  const el = box({ height: 3000, view: 300 });
  const t = follow(el);
  t.f.reader(wheel(-40, true));
  assert.equal(t.f.stuck, true);
});

// --- What is kept: useOutput's trim, held while the reader is scrolled up -------------------------------------------

const read = [];
globalThis.__outputRead = async () => read.shift() ?? { chunks: [], next: 0 };
const { useOutput, trim, SHOWN_MOST, HELD_MOST } = await load("jobs/Output", {
  "solid-js":
    "const createSignal = (v) => { let x = v; return [() => x, (n) => (x = typeof n === 'function' ? n(x) : n)]; }; const createEffect = (c, e) => e(c()); const createMemo = (f) => f; const onCleanup = () => {}; const onSettled = () => {}; const untrack = (f) => f(); const For = 0; const Show = 0;",
  "../sync": "const read = (...a) => globalThis.__outputRead(...a); const send = () => {}; const useRow = () => () => ({ state: 'done' });",
  "../ui": "const Ic = () => null; const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../shell/scrollPassThrough": PASSED,
});

const chunk = (n, ch = "x") => ({ chunks: [{ stream: "stdout", text: `${ch.repeat(n - 1)}\n` }], next: 1 });
const size = (runs) => runs.reduce((n, r) => n + r.text.length, 0);
const drain = async () => {
  for (let i = 0; i < 400 && read.length; i++) await new Promise((r) => setTimeout(r, 60));
  await new Promise((r) => setTimeout(r, 120));
};

test("trim keeps the newest runs within the bound, the same array when nothing goes", () => {
  const runs = [{ text: "a".repeat(10) }, { text: "b".repeat(10) }, { text: "c".repeat(10) }];
  assert.equal(trim(runs, 30), runs);
  assert.deepEqual(trim(runs, 25).map((r) => r.text[0]), ["b", "c"]);
  assert.equal(HELD_MOST, 4 * SHOWN_MOST);
});

test("scrolled up, output past the most shown is kept (up to the bound, told before it goes), and trimmed back once at the end", async () => {
  let held = true;
  let told = 0;
  const big = 256 * 1024;
  for (let i = 0; i < 10; i++) read.push(chunk(big, String(i)));
  const out = useOutput(() => "job_1", { holdTrim: () => held, trimming: () => told++ });
  await drain();
  const kept = size(out.text());
  assert.ok(kept > SHOWN_MOST && kept <= HELD_MOST, `kept past the most shown while scrolled up: ${kept}`);
  assert.ok(told > 0, "told before the oldest went (the screen held across it)");
  held = false;
  out.retrim();
  assert.ok(size(out.text()) <= SHOWN_MOST, "trimmed back at the end");
  // Following the end, trimmed as before and nothing told.
  const before = told;
  for (let i = 0; i < 4; i++) read.push(chunk(big));
  const again = useOutput(() => "job_2", { holdTrim: () => held, trimming: () => told++ });
  await drain();
  assert.ok(size(again.text()) <= SHOWN_MOST);
  assert.equal(told, before);
});

test("Output draws its box with the follow, the oldest kept while scrolled up, and never reads the gap after a piece", () => {
  const src = readFileSync(new URL("../src/jobs/Output.tsx", import.meta.url), "utf8");
  assert.match(src, /createOutputFollow\(/);
  assert.match(src, /ref=\{\(el\) => follow\.attach\(el\)\}/);
  assert.match(src, /holdTrim: \(\) => !follow\.stuck \|\| follow\.pressed/);
  assert.doesNotMatch(src, /scrollHeight - pre\.scrollTop - pre\.clientHeight < 48/);
  assert.doesNotMatch(src, /\(\) => out\.text\(\)\.length,/);
  const css = readFileSync(new URL("../src/design/canvas.css", import.meta.url), "utf8");
  assert.match(css, /\.jop\{[^}]*overflow-anchor:none/);
});
