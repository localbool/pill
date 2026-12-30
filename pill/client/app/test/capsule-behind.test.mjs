// A graphics chip that is behind with capsules (src/craft/engine.ts, `behind` and `lags`). What it is asked for then waits
// its turn, and some of that holds the page up meanwhile: a yes to a proposed project once waited 20 s and more for its
// capsule's first picture, in a Chrome that draws in software and does not say so. The real engine, stage and flight on a
// clock and a chip of the test's own: how long the chip takes over a picture is what each test says. No browser, no hub.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const NAMES = "performance, setTimeout, requestAnimationFrame, cancelAnimationFrame, document, OffscreenCanvas, MutationObserver, IntersectionObserver, getComputedStyle";
class Watcher {
  observe() {}
  disconnect() {}
}

/** A page just loaded, on a chip that takes `per` ms over a picture. */
async function page(per) {
  let now = 1000;
  let frames = [];
  let timers = [];
  const w = (globalThis.__world = { per, drawn: 0, most: 0, held: 0, looks: [] });
  /** When the chip is done with each picture asked for. */
  const ends = [];
  const free = () => Math.max(now, ends.at(-1) ?? 0);
  const kept = { SIGNALED: "SIGNALED", UNSIGNALED: "UNSIGNALED", isContextLost: () => false, getProgramParameter: () => true, getExtension: () => null };
  const own = {
    ...kept,
    drawArrays: () => {
      ends.push(free() + w.per);
      w.drawn++;
      w.looks.push(now);
      w.most = Math.max(w.most, ends.filter((at) => at > now).length);
    },
    fenceSync: () => ({ at: free() }),
    getSyncParameter: (s) => (now >= s.at ? "SIGNALED" : "UNSIGNALED"),
  };
  const gl = new Proxy(own, { get: (o, k) => (k in o ? o[k] : /^[A-Z]/.test(String(k)) ? k : () => ({})) });
  const pen = new Proxy({}, { get: () => () => ({ width: 100 }), set: () => true });
  // As Chrome has it: a canvas of the chip's is given another size once the chip is done with all it was asked for.
  const sized = (v) => {
    w.held += free() - now;
    now = free();
    return v;
  };
  w.OffscreenCanvas = class {
    constructor(x, y) { [this.x, this.y] = [x, y]; }
    get width() { return this.x; }
    set width(v) { this.x = sized(v); }
    get height() { return this.y; }
    set height(v) { this.y = sized(v); }
    getContext() { return (w.cv = this), gl; }
  };
  w.performance = { now: () => now };
  w.setTimeout = (f, ms = 0) => void timers.push({ f, at: now + ms });
  w.requestAnimationFrame = (f) => frames.push(f);
  w.cancelAnimationFrame = () => {};
  w.MutationObserver = w.IntersectionObserver = Watcher;
  w.getComputedStyle = () => ({ backgroundColor: "", getPropertyValue: () => "#121311" });
  w.document = {
    documentElement: { dataset: {} },
    visibilityState: "visible",
    body: { append() {} },
    createElement: () => ({ width: 0, height: 0, style: {}, setAttribute() {}, remove() {}, getContext: () => pen }),
    addEventListener() {},
    removeEventListener() {},
  };
  const [engine, stage, flight, finishes] = await loadMany(["craft/engine", "craft/stage", "craft/flight", "craft/finishes"], { "../appearance/motion": "const lessMotion = () => false;" }, `const { ${NAMES} } = globalThis.__world;`);
  /** So long goes by (ms), a frame every 16. */
  const pass = (ms) => {
    for (const end = now + ms; now < end; ) {
      now += 16;
      const due = timers.filter((x) => x.at <= now);
      timers = timers.filter((x) => x.at > now);
      for (const x of due) x.f();
      const f = frames;
      frames = [];
      for (const x of f) x(now);
    }
  };
  /** A capsule on the page, in motion for `secs`. */
  const shown = (secs) => {
    let t = 0;
    const it = { get t() { return t; } };
    it.stage = new stage.Stage(w.document.createElement(), 560, 200, (dt) => ((t += dt), { moving: t < secs, scene: { caps: [] } }));
    return it;
  };
  /** A tap sends one, as a yes to a proposed project does. */
  const tap = () => {
    const [at, drawn, held] = [now, w.drawn, w.held];
    const it = { landed: 0 };
    it.fly = flight.sendCapsule({ finish: finishes.finishOf("porcelain"), print: "Harbour", from: { x: 400, y: 300, len: 200 }, to: () => ({ x: 20, y: 200, len: 24 }), landed: () => it.landed++ });
    return Object.assign(it, { took: now - at, drew: w.drawn - drawn, held: w.held - held });
  };
  /** The page answers nothing for so long (ms). */
  const heldUp = (ms) => void (now += ms);
  return { w, engine, pass, heldUp, shown, tap, idle: () => !frames.length };
}

test("sent while the chip is on the capsule on the card: it lands at once, nothing is drawn, and the tap waits for nothing", async () => {
  const p = await page(20_000);
  p.shown(1);
  p.pass(400);
  assert.equal(p.w.drawn, 1, "the card's");
  const it = p.tap();
  assert.deepEqual([it.landed, it.fly.over(), it.drew, it.took, it.held], [1, true, 0, 0, 0]);
});

test("nor is one sent where the last picture came far too late, however long ago", async () => {
  const p = await page(3_000);
  p.shown(0.3);
  p.pass(120_000);
  assert.ok(p.idle(), "all is still");
  const it = p.tap();
  assert.deepEqual([it.landed, it.drew, it.took], [1, 0, 0]);
});

test("nor after a picture that held the page up until it was done: that one was not in time", async () => {
  const p = await page(3_000);
  p.shown(1);
  p.pass(16);
  assert.equal(p.w.drawn, 1, "the card's");
  p.heldUp(4_000);
  p.pass(16);
  assert.equal(p.w.drawn, 2, "its next one");
  const it = p.tap();
  assert.deepEqual([it.landed, it.drew, it.took], [1, 0, 0]);
});

test("a chip that was slow once, and is in time with a single picture, is quick again", async () => {
  const p = await page(3_000);
  p.shown(0.3);
  p.pass(120_000);
  assert.equal(p.engine.lags(), true);
  p.w.per = 90;
  // (by itself, so that nobody asks after it)
  assert.ok(p.engine.draw(Object.assign(p.w.document.createElement(), { width: 16, height: 16 }), { caps: [] }, { ground: "#1d1e1c", dark: true }, 1));
  p.pass(400);
  assert.equal(p.engine.lags(), false);
});

test("where the chip keeps up it flies, as it always has: a picture in the tap, and one every frame", async () => {
  const p = await page(5);
  p.shown(0.5);
  p.pass(120_000);
  assert.ok(p.idle(), "all is still");
  const it = p.tap();
  assert.deepEqual([it.landed, it.fly.over(), it.drew], [0, false, 1]);
  const n = p.w.drawn;
  p.pass(480);
  assert.equal(p.w.drawn - n, 30);
  p.pass(3_000);
  assert.deepEqual([it.landed, it.fly.over()], [1, true]);
});

test("one picture far too late, and those after it in time: it flies again", async () => {
  const p = await page(5);
  p.shown(2);
  p.pass(400);
  p.w.per = 700;
  p.pass(16);
  p.w.per = 5;
  p.pass(200);
  assert.equal(p.tap().drew, 0, "not meanwhile");
  p.pass(5_000);
  assert.equal(p.tap().drew, 1);
});

test("where the chip is slow, one picture is asked for at a time: the page is held up by none, and time goes on", async () => {
  const p = await page(900);
  const it = p.shown(4);
  p.pass(3_000);
  assert.ok(it.t > 2.8, `the scene has gone on: ${it.t}`);
  assert.deepEqual([p.w.most, p.w.held], [1, 0]);
  assert.ok(p.w.drawn >= 3 && p.w.drawn <= 4, `${p.w.drawn} drawn`);
  // and what it comes to is drawn all the same
  const from = p.w.drawn;
  p.pass(600_000);
  assert.ok(p.idle(), "it comes to rest");
  assert.ok(p.w.drawn > from);
  assert.equal(p.w.held, 0);
});

test("where it keeps up, every frame is drawn", async () => {
  const p = await page(5);
  p.shown(1);
  p.pass(800);
  assert.equal(p.w.drawn, 50);
});

test("what takes the place of another picture in the same frame is drawn then, whatever is under way", async () => {
  const p = await page(900);
  p.shown(1);
  p.pass(200);
  const it = p.shown(1);
  const n = p.w.drawn;
  it.stage.now();
  assert.equal(p.w.drawn, n + 1);
});

test("what was drawn on is let go of once the chip is done with it, and the page does not wait for that", async () => {
  const p = await page(900);
  const it = p.shown(9);
  p.pass(50);
  it.stage.dispose();
  p.engine.shrink();
  assert.deepEqual([p.w.held, p.w.cv.width > 16], [0, true]);
  p.pass(2_000);
  assert.deepEqual([p.w.held, p.w.cv.width, p.w.cv.height], [0, 16, 16]);
});
