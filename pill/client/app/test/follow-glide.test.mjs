// The glide (thread/follow.ts `glide`): the reader's own Send or Jump to latest taken where it goes in one eased move,
// where it goes read again each frame. Until it is there nothing else puts the thread at its end; the reader's own input
// calls it off where it is; a flick still coasting under it, or one told late, does not; less motion asked for puts it
// there at once. The follow as Thread.tsx runs it, over a scroller with no page, its clock and frames told by hand.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot } = await import(SOLID);
const { createThreadFollow, glideShare, GLIDE_MS, GLIDE_MAX_MS } = await load("thread/follow", {
  "solid-js": `import { onCleanup } from ${J(SOLID)};`,
  "../shell/scrollPassThrough": "const isPassedThroughWheel = () => false;",
});
const FRAME = 16;

/** `run` over a thread 5000 tall in a pane of 800, read at 1000; `still`: less motion asked for. */
function over(run, { still = false } = {}) {
  const names = ["performance", "requestAnimationFrame", "cancelAnimationFrame", "Element"];
  const was = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
  let now = 10_000;
  let frames = new Map();
  let id = 0;
  const put = (n, value) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value });
  put("performance", { now: () => now });
  put("requestAnimationFrame", (f) => (frames.set(++id, f), id));
  put("cancelAnimationFrame", (h) => frames.delete(h));
  put("Element", class {});
  let dispose;
  try {
    let top = 1000;
    const told = { capture: 0, scrolled: 0, stuck: [] };
    const el = { clientHeight: 800, scrollHeight: 5000, isConnected: true };
    Object.defineProperty(el, "scrollTop", { get: () => top, set: (v) => (top = Math.max(0, Math.min(v, el.scrollHeight - el.clientHeight))) });
    let f;
    let t = { held: false };
    dispose = createRoot((d) => {
      f = createThreadFollow({ scroller: () => el, list: () => ({ capture: () => told.capture++, scrolled: () => told.scrolled++, resized() {} }), still: () => still, held: () => t.held, onStuckChange: (s) => told.stuck.push(s) });
      return d;
    });
    f.opened(0);
    f.noteTop(1000, 5000, 800);
    f.stuck = false;
    t = {
      /** A message held at the top (promptAnchor.ts): where it goes is no end to follow from there. */
      held: false,
      f,
      el,
      told,
      now: () => now,
      /** The clock moved on with no frame drawn: a long task. */
      busy: (ms) => (now += ms),
      end: () => el.scrollHeight - el.clientHeight,
      gap: () => el.scrollHeight - el.clientHeight - top,
      /** The reader's own say, as Thread.tsx's `toTheEnd` and `onJump`. */
      go: (g = {}) => ((f.stuck = true), (f.upAt = f.intent = -Infinity), f.glide({ to: t.end, ...g })),
      input: (type, more = {}) => f.reader({ type, ctrlKey: false, target: null, timeStamp: now, touches: [], ...more }),
      /** One frame: the last one's scroll heard first, then what waits on the frame. Where the scroll is after it. */
      frame: (ms = FRAME) => {
        now += ms;
        f.onScroll();
        const due = [...frames.values()];
        frames = new Map();
        for (const g of due) g(now);
        return top;
      },
      /** Frames until it is there (or it was called off): each one's scroll. */
      ride: (each = () => {}) => {
        const at = [];
        for (let i = 0; f.gliding() && i < 200; i++) each(i), at.push(t.frame());
        return at;
      },
    };
    run(t);
  } finally {
    dispose?.();
    names.forEach((n, i) => (was[i] ? Object.defineProperty(globalThis, n, was[i]) : delete globalThis[n]));
  }
}

test("eased out: every step a share of what is left, all of it by its end", () => {
  let left = 1;
  const steps = [];
  for (let gone = 0; gone < GLIDE_MS; gone += FRAME) {
    const go = left * glideShare(gone, FRAME, GLIDE_MS);
    steps.push(go);
    left -= go;
  }
  assert.ok(Math.abs(left) < 1e-9, `${left} left`);
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] < steps[i - 1], `slower each frame: ${steps[i - 1]} then ${steps[i]}`);
});

test("one move down to the end: many frames, never back, held there and followed again", () => {
  over((t) => {
    let done = 0;
    t.go({ done: () => done++ });
    const at = t.ride();
    assert.ok(at.length >= 12 && at.length <= 22, `${at.length} frames`);
    assert.ok(at[0] > 1000 && at[0] < 2000, `sets off at once, never there at once: ${at[0]}`);
    at.reduce((a, b) => (assert.ok(b >= a, `never back: ${a} then ${b}`), b));
    assert.equal(at.at(-1), 4200);
    assert.deepEqual([done, t.f.stuck, t.f.follows(), t.told.stuck.at(-1)], [1, true, true, true]);
  });
});

test("on its way the thread does not follow its end: nothing else puts it there", () => {
  over((t) => {
    t.go();
    t.frame();
    const at = t.el.scrollTop;
    assert.deepEqual([t.f.gliding(), t.f.follows(), t.f.atEnd()], [true, false, true]);
    // A piece streamed in asks for the end, and the opening's own hold: neither jumps it.
    t.f.toEnd(true);
    t.frame();
    assert.ok(t.gap() > 1000, `still on its way: ${at} then ${t.el.scrollTop}`);
  });
});

test("where it goes moves: a reply streaming in is caught, a keyboard put away is no second jump", () => {
  over((t) => {
    t.go();
    const at = t.ride((i) => i % 2 && (t.el.scrollHeight += 20));
    at.reduce((a, b) => (assert.ok(b >= a), b));
    assert.ok(t.gap() <= 1, `${t.gap()} short`);
  });
  over((t) => {
    // A target of its own (a message held at the top), moved 300 further with the ease nearly over.
    let to = 3000;
    t.held = true;
    t.go({ to: () => to });
    const at = t.ride((i) => i === 14 && (to = 3300));
    const steps = at.slice(13).map((v, i) => v - at[12 + i]);
    assert.ok(Math.max(...steps) < 110, `eased to again, never made up in a frame: ${J(steps)}`);
    assert.equal(at.at(-1), 3300);
  });
  over((t) => {
    // The pane taller: the end comes up. Never past it, never back down.
    t.go();
    t.ride((i) => i === 8 && (t.el.clientHeight += 336));
    assert.ok(t.gap() <= 1);
    assert.equal(t.f.stuck, true, "the clamp is never read as the reader's");
  });
});

test("an end that keeps running away is caught in the end, not chased for ever", () => {
  over((t) => {
    t.go();
    const from = t.now();
    t.ride(() => (t.el.scrollHeight += 60));
    assert.ok(t.now() - from <= GLIDE_MAX_MS + 100, `${t.now() - from} ms`);
    assert.ok(t.gap() <= 60);
  });
});

test("any input of the reader's calls it off where it is, the end let go of", () => {
  for (const [type, more] of [
    ["wheel", { deltaY: -120 }],
    ["touchstart", { touches: [{ identifier: 1, clientX: 5, clientY: 5 }] }],
    ["pointerdown", {}],
    ["keydown", { key: "PageUp" }],
  ])
    over((t) => {
      let done = 0;
      t.go({ done: () => done++ });
      for (let i = 0; i < 4; i++) t.frame();
      const at = t.el.scrollTop;
      const held = t.told.capture;
      t.input(type, more);
      assert.deepEqual([t.f.gliding(), t.f.stuck, t.told.stuck.at(-1)], [false, false, false], `${type}: let go of`);
      assert.ok(t.told.capture > held, `${type}: what is on screen held from here`);
      for (let i = 0; i < 30; i++) t.frame();
      assert.deepEqual([t.el.scrollTop, done], [at, 0], `${type}: left where it was`);
    });
});

test("a wheel going its own way, or no way, never stops it: a flick down still coasting after the press ends where it was asked to", () => {
  over((t) => {
    // The scroll the wheels make on the compositor too, as well as their events: more each frame than is left at the last.
    t.go();
    const at = t.ride((i) => {
      t.el.scrollTop += Math.max(0, 160 - i * 8);
      t.input("wheel", { deltaY: 160 });
      t.input("wheel", { deltaY: 0, deltaX: 40 });
    });
    at.reduce((a, b) => (assert.ok(b >= a, `never drawn back against it: ${a} then ${b}`), b));
    assert.deepEqual([t.gap(), t.f.stuck, t.f.gliding()], [0, true, false]);
    // And on past the end, as before the glide: held there.
    for (let i = 0; i < 20; i++) t.input("wheel", { deltaY: 60 }), t.frame();
    assert.deepEqual([t.gap(), t.f.stuck], [0, true]);
  });
  over((t) => {
    // Turned back up under it: theirs at once.
    t.go();
    for (let i = 0; i < 4; i++) t.input("wheel", { deltaY: 120 }), t.frame();
    t.input("wheel", { deltaY: -120 });
    assert.deepEqual([t.f.gliding(), t.f.stuck], [false, false]);
  });
  over((t) => {
    // One going up (a prompt above where the screen is): a wheel down is against it.
    t.held = true;
    t.go({ to: () => 200 });
    t.frame();
    t.input("wheel", { deltaY: -120 });
    assert.equal(t.f.gliding(), true);
    t.input("wheel", { deltaY: 120 });
    assert.equal(t.f.gliding(), false);
  });
});

test("taken from it as good as there: what waits on its getting there is told, once; further off it is not", () => {
  over((t) => {
    let done = 0;
    t.held = true;
    t.go({ to: () => 3000, done: () => done++ });
    while (3000 - t.el.scrollTop > 8) t.frame();
    assert.ok(t.f.gliding(), "not there yet");
    t.input("pointerdown");
    assert.deepEqual([done, t.f.gliding(), t.f.stuck], [1, false, true]);
    t.frame();
    assert.equal(done, 1);
  });
});

test("a pinch, a wheel told late, and a flick still coasting under it do not", () => {
  over((t) => {
    const before = t.now() - 30;
    t.go();
    t.frame();
    t.input("wheel", { deltaY: -120, ctrlKey: true });
    t.input("wheel", { deltaY: -600, timeStamp: before });
    assert.equal(t.f.gliding(), true);
    // The compositor's own scroll, no input behind it: put right by the next step.
    t.el.scrollTop -= 600;
    t.ride((i) => i === 2 && (t.el.scrollTop -= 400));
    assert.deepEqual([t.gap(), t.f.stuck], [0, true]);
  });
});

test("less motion asked for, or nearly there: put there in the first frame", () => {
  over((t) => (t.go(), t.frame(), assert.deepEqual([t.gap(), t.f.gliding(), t.f.follows()], [0, false, true])), { still: true });
  over((t) => (t.go({ now: true }), assert.deepEqual([t.gap(), t.f.gliding()], [0, false], "in the press itself")), { still: true });
  over((t) => ((t.el.scrollTop = 4199), t.go(), t.frame(), assert.deepEqual([t.gap(), t.f.gliding()], [0, false])));
});

test("the turns it ends on slow to draw: it is still seen to go there, however long they took, from a press or a Send", () => {
  for (const now of [true, false])
    over((t) => {
      t.go({ now, ready: () => (t.el.scrollTop = 2900, t.busy(2_000)) });
      const at = t.ride();
      assert.ok(at.length >= 12, `${at.length} frames: ${J(at)}`);
      assert.ok(at[0] < 3700, `never there at once: ${at[0]}`);
      assert.equal(at.at(-1), 4200);
    });
});

test("where it goes not drawn yet: it waits where it is, then goes; made ready first; the page's own let-go ends it", () => {
  over((t) => {
    let to = null;
    t.held = true;
    const order = [];
    t.go({ ready: () => (order.push("ready"), (t.el.scrollTop = 2000)), to: () => (order.push("to"), to) });
    for (let i = 0; i < 5; i++) assert.equal(t.frame(), 2000);
    assert.deepEqual(order.slice(0, 2), ["ready", "to"]);
    assert.equal(order.filter((o) => o === "ready").length, 1);
    to = 3000;
    const at = t.ride();
    assert.ok(at[0] < 2500 && at.at(-1) === 3000, J(at));
  });
  over((t) => {
    t.go();
    t.frame();
    const at = t.el.scrollTop;
    t.f.stuck = false;
    assert.equal(t.f.gliding(), false);
    assert.equal(t.frame(), at);
  });
});

test("to a turn's own place: what changes above it never moves it back on screen, whoever makes up for it, and before the frame is drawn", () => {
  // On screen, how far the turn still has to come: `place` less where the scroll is.
  for (const by of ["nobody", "the list", "the watch"])
    over((t) => {
      let place = 3000;
      t.held = true;
      t.go({ to: () => place, withTurn: () => true });
      let was = place - t.el.scrollTop;
      for (let i = 0; t.f.gliding(); i++) {
        // Just before it lands, 40 more above it, then 88 less (its copy come in its place: WebKit, a tablet).
        const shift = i === 13 ? 40 : i === 14 ? -88 : i === 5 ? 300 : 0;
        place += shift;
        t.el.scrollHeight += shift;
        if (shift && by === "the list") (t.el.scrollTop += shift), t.f.noteTop(t.el.scrollTop, t.el.scrollHeight, 800);
        if (shift && by === "the watch") {
          t.f.regrip();
          assert.ok(Math.abs(place - t.el.scrollTop - was) <= 1, `${by}: as far as it was, in the same frame`);
        }
        t.frame();
        const now = place - t.el.scrollTop;
        assert.ok(now <= was + 0.01, `${by}, frame ${i}: ${was} then ${now}`);
        was = now;
      }
      assert.equal(t.el.scrollTop, place, by);
    });
});

test("the list keeping the turn read in place moves the glide with it", () => {
  over((t) => {
    t.go({ to: () => t.end() });
    for (let i = 0; i < 4; i++) t.frame();
    const at = t.el.scrollTop;
    // 500 more measured above: the page and the scroll both that much further.
    t.el.scrollHeight += 500;
    t.el.scrollTop += 500;
    t.f.noteTop(t.el.scrollTop, 5500, 800);
    const next = t.frame();
    assert.ok(next > at + 500 && next < at + 500 + 900, `on from there: ${at + 500} then ${next}`);
    t.ride();
    assert.equal(t.gap(), 0);
  });
});
