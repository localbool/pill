// The thread's follow (thread/follow.ts) as a code block in it changes height: cut again by its Show less (it says so,
// md/Words.tsx `foldCode`), pressed from deep in it, its top is brought just under what covers the thread's own and the end let go
// of; one whose top stays on screen moves nothing. And a box resized below the top of the screen as a prompt is still
// held (Prompt-to-Top) has the room under it looked at again, where a reader scrolled up costs no such look; so has a
// scroll the end clamped, at once, under a reply parked past the fold too. The follow
// as Thread.tsx runs it, over a scroller with no page. In the real app: test/code-fold-show-less-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot } = await import(SOLID);
const { createThreadFollow } = await load("thread/follow", {
  "solid-js": `import { onCleanup } from ${J(SOLID)};`,
  "../shell/scrollPassThrough": "const isPassedThroughWheel = () => false;",
});

const VIEW = 700;
/** Where a block's top is brought: clear of the question answered, which lies over the thread's top (follow.ts `COVER`). */
const ROOM = 72;
/** From where down a block's top is in sight: the fade under that question, over no more than its header's edge (`CLEAR`). */
const CLEAR = 48;

/** `run` over a mounted thread `tall` px high, its scroll at `top`; `stuck`: held at its end. */
function over({ tall = 5000, top = 2000, stuck = false }, run) {
  const names = ["performance", "requestAnimationFrame", "cancelAnimationFrame", "Element", "Node", "ResizeObserver", "MutationObserver", "document", "addEventListener", "removeEventListener", "getComputedStyle"];
  const was = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
  const put = (n, value) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value });
  const heard = new Map();
  const listen = {
    addEventListener: (type, f) => heard.set(type, (heard.get(type) ?? new Set()).add(f)),
    removeEventListener: (type, f) => heard.get(type)?.delete(f),
  };
  class El {}
  let resize;
  put("performance", { now: () => 10_000 });
  put("requestAnimationFrame", () => 1);
  put("cancelAnimationFrame", () => {});
  put("Element", El);
  put("Node", El);
  put("ResizeObserver", class { constructor(f) { resize = f; } observe() {} unobserve() {} disconnect() {} });
  put("MutationObserver", class { observe() {} disconnect() {} });
  put("document", listen);
  for (const n of ["addEventListener", "removeEventListener"]) put(n, listen[n]);
  put("getComputedStyle", () => ({ paddingTop: "10px" }));
  let dispose;
  try {
    let raw = top;
    const told = { capture: 0, resized: 0, measure: 0, onResize: 0, stuck: [] };
    const el = Object.assign(new El(), { clientHeight: VIEW, clientTop: 0, scrollHeight: tall, isConnected: true, children: [], getBoundingClientRect: () => ({ top: 60 }), ...listen });
    const end = () => Math.max(0, el.scrollHeight - el.clientHeight);
    Object.defineProperty(el, "scrollTop", { get: () => Math.min(raw, end()), set: (v) => (raw = Math.max(0, Math.min(v, end()))) });
    const t = { held: false, parked: false, told, el };
    let f;
    dispose = createRoot((d) => {
      f = createThreadFollow({
        scroller: () => el,
        list: () => ({ capture: () => told.capture++, scrolled() {}, resized: () => told.resized++, measure: () => told.measure++ }),
        held: () => t.held,
        parked: () => t.parked,
        onResize: () => told.onResize++,
        onStuckChange: (s) => told.stuck.push(s),
      });
      return d;
    });
    f.opened(-1);
    f.noteTop(top, tall, VIEW);
    f.stuck = stuck;
    const unmount = f.mount({ end: false });
    Object.assign(t, {
      f,
      /** The block whose top is `at` px down the thread cut `by` px shorter by its Show less. */
      fold: (at, by) => {
        el.scrollHeight -= by;
        const block = Object.assign(new El(), { getBoundingClientRect: () => ({ top: 60 + at - el.scrollTop }) });
        for (const h of heard.get("pill:folded")) h({ type: "pill:folded", target: block });
        return Math.round(at - el.scrollTop);
      },
      /** A turn `at` px down the thread told as resized. */
      resize: (at) => resize([{ target: Object.assign(new El(), { offsetTop: at, offsetParent: el }), contentRect: { width: 700, height: 40 } }]),
      heard: () => heard.get("pill:folded")?.size ?? 0,
    });
    run(t);
    unmount();
    assert.equal(t.heard(), 0, "heard no more once the thread is gone");
  } finally {
    dispose?.();
    names.forEach((n, i) => (was[i] ? Object.defineProperty(globalThis, n, was[i]) : delete globalThis[n]));
  }
}

test("Show less from deep in a block, scrolled up: its top just under what covers the thread's own, and the next scroll is no reader's", () => {
  over({}, (t) => {
    assert.equal(t.fold(1400, 900), ROOM);
    assert.equal(t.told.resized, 1, "what the shorter block moved is made up for first");
    assert.equal(t.told.capture, 1, "and the screen held from where it was put");
    t.f.onScroll();
    assert.deepEqual([t.f.stuck, Math.round(1400 - t.el.scrollTop)], [false, ROOM], "its scroll heard: left there");
  });
});

test("a block whose top is on screen is left where it is, however near the thread's top", () => {
  for (const at of [CLEAR, ROOM - 2, ROOM, ROOM + 1, 300]) {
    over({}, (t) => {
      assert.equal(t.fold(2000 + at, 900), at);
      assert.equal(t.el.scrollTop, 2000);
      assert.deepEqual([t.told.capture, t.told.stuck], [0, []]);
    });
  }
  // Part of its header above the thread's top, or under the question that lies there: brought clear.
  for (const at of [-42, 0, 18, CLEAR - 1]) over({}, (t) => assert.equal(t.fold(2000 + at, 900), ROOM));
});

test("what the thread takes for covered is what the question docked over it paints: solid down to `CLEAR`, faded out at `COVER`", () => {
  const read = (f) => readFileSync(new URL(`../src/thread/${f}`, import.meta.url), "utf8");
  const [, tall, solid] = read("discussions.css").match(/\.rdk\[data-on\]>\.rdk-in::before\{[^}]*height:(\d+)px;background:linear-gradient\(to bottom,var\(--ground\) (\d+)%,transparent\)/);
  assert.equal(Number(tall), ROOM);
  assert.ok(Math.abs((Number(tall) * Number(solid)) / 100 - CLEAR) <= 1, `solid for ${solid}% of ${tall}px`);
  const follow = read("follow.ts");
  assert.deepEqual(["COVER", "CLEAR"].map((n) => Number(follow.match(new RegExp(`^const ${n} = (\\d+);`, "m"))[1])), [ROOM, CLEAR]);
});

test("at the thread's very start nothing is above to bring down: the end is still followed", () => {
  over({ tall: 1200, top: 0, stuck: true }, (t) => {
    assert.equal(t.fold(40, 600), 40);
    assert.deepEqual([t.el.scrollTop, t.f.stuck, t.told.stuck], [0, true, []]);
  });
});

test("held at its end: the end is followed where the cut block shows whole above it, and let go of where it does not", () => {
  // The block 1000 above the end, cut by 700: 300 under the end's own screen's foot, its top on screen.
  over({ top: 4300, stuck: true }, (t) => {
    t.fold(4000, 700);
    assert.equal(t.el.scrollTop, 3600, "at the new end");
    assert.deepEqual([t.f.stuck, t.told.stuck], [true, []]);
  });
  // Cut by 200 alone, its top is still above the screen at the new end.
  over({ top: 4300, stuck: true }, (t) => {
    assert.equal(t.fold(4000, 200), ROOM);
    assert.deepEqual([t.f.stuck, t.told.stuck], [false, [false]], "Jump to latest is offered");
    t.f.toEnd();
    assert.equal(t.f.follows(), false, "and nothing takes the screen back down");
  });
  // Its top in the fade at the new end: in sight, so the end is kept for the few pixels it would take to clear it.
  for (const at of [CLEAR, ROOM - 2]) {
    over({ top: 4300, stuck: true }, (t) => {
      assert.equal(t.fold(4000, 300 + at), at);
      assert.deepEqual([t.f.stuck, t.told.stuck, t.el.scrollTop], [true, [], 4000 - at], "still followed, no Jump to latest");
    });
  }
  over({ top: 4300, stuck: true }, (t) => {
    assert.equal(t.fold(4000, 300 + CLEAR - 1), ROOM, "under the question's own line: brought clear");
    assert.deepEqual([t.f.stuck, t.told.stuck], [false, [false]]);
  });
});

test("a box resized below the top of the screen: the room under a held prompt is looked at again; a reader scrolled up costs no look", () => {
  over({}, (t) => {
    t.resize(2400);
    assert.deepEqual([t.told.measure, t.told.onResize, t.told.resized], [1, 0, 0], "scrolled up, nothing held: measured in the list's next look alone");
    t.held = true;
    t.resize(2400);
    assert.deepEqual([t.told.measure, t.told.onResize, t.told.resized], [2, 1, 0], "a prompt held: its room looked at");
    t.held = false;
    t.resize(1500);
    assert.deepEqual([t.told.onResize, t.told.resized], [2, 1], "above the top of the screen: as ever");
  });
});

test("a box resized below the top of the screen, a reply parked: looked at only where the end pulled the scroll up, before its scroll is heard", () => {
  over({ top: 4300 }, (t) => {
    t.parked = true;
    t.resize(4400);
    assert.equal(t.told.onResize, 0, "streaming on below the fold: no look");
    t.el.scrollHeight -= 5;
    t.resize(4400);
    assert.deepEqual([t.el.scrollTop, t.told.onResize], [4295, 1], "in the frame it is clamped in");
  });
});

test("the end clamping the scroll under a held prompt: its room looked at as the scroll is heard, never for a scroll of the reader's", () => {
  over({ top: 4300 }, (t) => {
    t.held = true;
    t.el.scrollHeight -= 28;
    t.f.onScroll();
    assert.deepEqual([t.el.scrollTop, t.told.onResize], [4272, 1], "a live row gone from under a parked reply");
    t.el.scrollTop -= 9;
    t.f.onScroll();
    assert.equal(t.told.onResize, 1, "the end as it was: scrolled up");
  });
  // Shorter, and the screen well above the end it left: no clamp.
  over({ top: 4300 }, (t) => {
    t.held = true;
    t.el.scrollHeight -= 28;
    t.el.scrollTop = 4200;
    t.f.onScroll();
    assert.equal(t.told.onResize, 0);
  });
  // A reply parked just past the fold, a line of it gone: as under a held prompt.
  over({ top: 4300 }, (t) => {
    t.parked = true;
    t.el.scrollHeight -= 5;
    t.f.onScroll();
    assert.deepEqual([t.el.scrollTop, t.told.onResize], [4295, 1], "clamped under a parked reply");
    t.el.scrollTop -= 9;
    t.f.onScroll();
    assert.equal(t.told.onResize, 1, "the end as it was: scrolled up");
  });
  // Nothing held: nothing to look at.
  over({ top: 4300 }, (t) => {
    t.el.scrollHeight -= 28;
    t.f.onScroll();
    assert.equal(t.told.onResize, 0);
  });
});
