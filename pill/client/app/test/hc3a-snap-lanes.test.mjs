// The Pill Pal stills (board/pillPal/snap.ts), with a stand-in renderer that takes 50ms a picture: a picture asked for
// is never held behind the pictures drawn ahead (`prefetch`), nor behind the still moment they wait for; one drawn
// ahead and then asked for moves to the front; one whose avatar went is let go; a hidden page draws nothing ahead;
// and a reader who never stops (a thread streaming and following its end) never keeps the renderer past RETIRE_MS. A drag
// (a button held while the pointer moves, a touch moving) holds the twins as a wheel does; a pointer merely passing over
// does not; a button held with no move reaching the page (a scrollbar's thumb dragged) holds them until let go. A twin
// is never the reason a renderer is made, nor drawn on a context lost while it waited. Two avatars wanting one twin each hold it: one going lets it
// go only once the other has gone too, and a twin kept past its picture never lets another avatar's go.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { setMaxListeners } from "node:events";
import { load } from "./ts.mjs";

const DRAW_MS = 50;
const RETIRE_MS = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page: its events, its visibility, and the renderer snap.ts makes (`createEngine`).
const win = new EventTarget();
// Each fresh snap.ts listens on the one page: more than Node's warning's ten, and no leak.
setMaxListeners(0, win);
globalThis.addEventListener = win.addEventListener.bind(win);
globalThis.document = { visibilityState: "visible" };
const fire = (type, init = {}) => win.dispatchEvent(Object.assign(new Event(type), init));
// Each test's own record: a renderer keeps the record of the test that made it, so a module of an earlier test still
// drawing its twins once that test's scrolling stopped never counts here.
let world = { drawn: [], made: 0, given: 0 };
globalThis.__snapEngine = () => {
  const w = world;
  w.made++;
  let lost = false;
  // The browser taking the context back (no `onLost` call: snap.ts reads `lost` itself).
  w.lose = () => (lost = true);
  return {
    get lost() {
      return lost;
    },
    render: (spec) =>
      new Promise((done) =>
        setTimeout(() => {
          w.drawn.push(spec);
          done(new Blob([JSON.stringify(spec)], { type: "image/png" }));
        }, DRAW_MS),
      ),
    info: () => ({ geometries: 0, textures: 0, programs: 0, held: 0 }),
    dispose: () => {
      lost = true;
      w.given++;
    },
  };
};

/** A fresh snap.ts: its queues, cache and renderer its own. */
const fresh = () => load("board/pillPal/snap", { "./engine.js": "const createEngine = (o) => globalThis.__snapEngine(o);" });
const pal = (n, live = false) => ({ role: "workhorse", handle: `wh-${n}`, hue: n % 10, harness: "claude-code", size: 48, dpr: 1, theme: "dark", live });
/** The reader scrolling with the wheel (or typing: `keydown`, dragging: `pointermove` with `{ buttons: 1 }`), every 100ms until stopped. */
const scrolling = (type = "wheel", init = {}) => {
  fire(type, init);
  const t = setInterval(() => fire(type, init), 100);
  return () => clearInterval(t);
};
const timed = async (p) => {
  const t0 = performance.now();
  const url = await p;
  return { url, ms: performance.now() - t0 };
};

let stops = [];
let drawn = [];
beforeEach(() => {
  world = { drawn: [], made: 0, given: 0 };
  drawn = world.drawn;
  document.visibilityState = "visible";
});
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

test("(a) a picture asked for while one drawn ahead waits for a still page is drawn at once, scroll or no scroll", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  assert.ok(snap.prefetch(pal(1, true)), "its glowing twin queued ahead");
  stops.push(scrolling());
  await sleep(200);
  const b = await timed(snap.acquire(pal(2)).url);
  assert.ok(b.url, "drawn");
  assert.ok(b.ms < 400, `asked for while the page scrolls: drawn in ${Math.round(b.ms)}ms, not once the scrolling stops`);
  assert.deepEqual(drawn.map((d) => d.live), [false, false], "the twin still waits while the reader scrolls");
  stops.pop()();
  await sleep(1300);
  assert.equal(drawn.length, 3, "and is drawn once the page is still");
  assert.equal(drawn[2].live, true);
});

test("(b) a turn that starts before its glowing picture was drawn ahead: that picture moves ahead of the others and is drawn at once", async () => {
  const snap = await fresh();
  for (let n = 1; n <= 5; n++) assert.ok(await snap.acquire(pal(n)).url);
  for (let n = 1; n <= 5; n++) assert.ok(snap.prefetch(pal(n, true)));
  stops.push(scrolling("keydown"));
  await sleep(150);
  assert.equal(snap.stats().queued, 5, "five twins wait for a still page");
  const g = await timed(snap.acquire(pal(3, true)).url);
  assert.ok(g.url, "drawn");
  assert.ok(g.ms < 400, `the glowing picture asked for: drawn in ${Math.round(g.ms)}ms`);
  assert.deepEqual(drawn.slice(5).map((d) => d.live), [true], "only it was drawn, the other twins still wait");
  assert.equal(snap.stats().queued, 4);
});

test("the page scrolling itself (a thread opening, or following a reply as it streams) is no reader's input: the twin is drawn", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  assert.ok(snap.prefetch(pal(1, true)));
  stops.push(scrolling("scroll"));
  await sleep(1500);
  assert.deepEqual(drawn.map((d) => d.live), [false, true], "drawn ahead while the page scrolls on its own");
  assert.equal(snap.stats().queued, 0);
});

test("(c) a twin whose avatar went before its draw started is let go; a hidden page draws nothing ahead", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  const key = snap.prefetch(pal(1, true));
  assert.ok(key);
  assert.equal(snap.stats().cached, 2);
  snap.cancelPrefetch(key);
  assert.equal(snap.stats().cached, 1, "out of the cache");
  assert.equal(snap.stats().queued, 0, "and out of the queue");
  await sleep(1200);
  assert.equal(drawn.length, 1, "never drawn");
  // Asked for after all: drawn then, as any picture.
  assert.ok(await snap.acquire(pal(1, true)).url);
  assert.equal(drawn.length, 2);

  // A twin held by an avatar that asked for it is never let go by another's leaving.
  assert.ok(await snap.acquire(pal(2)).url);
  stops.push(scrolling());
  const k2 = snap.prefetch(pal(2, true));
  const held = snap.acquire(pal(2, true));
  snap.cancelPrefetch(k2);
  assert.ok(await held.url, "drawn for the avatar that asked for it");
  stops.pop()();

  document.visibilityState = "hidden";
  assert.equal(snap.prefetch(pal(3, true)), null, "a hidden page draws nothing ahead");
  assert.equal(snap.stats().queued, 0);
});

test("(c) a page hidden while a twin waits lets it go, and the renderer with it", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  const key = snap.prefetch(pal(1, true));
  stops.push(scrolling());
  await sleep(300);
  document.visibilityState = "hidden";
  fire("visibilitychange");
  await sleep(50);
  assert.equal(snap.stats().queued, 0, "let go at once");
  assert.equal(snap.stats().cached, 1, `the twin out of the cache: ${key.key}`);
  await sleep(RETIRE_MS + 200);
  assert.equal(snap.stats().live, 0, "the renderer given back");
  assert.equal(drawn.length, 1);
});

test("(c) a reader who never stops: the twins are let go and the renderer given back RETIRE_MS after the last picture drawn", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  const t0 = performance.now();
  assert.ok(snap.prefetch(pal(1, true)));
  assert.ok(snap.prefetch(pal(2, true)));
  stops.push(scrolling());
  // Half way: far from RETIRE_MS on either side, so a stalled runner cannot flake it.
  await sleep(RETIRE_MS / 2);
  assert.equal(snap.stats().live, 1, "the renderer still up within RETIRE_MS");
  assert.equal(snap.stats().queued, 2, "the twins still waiting");
  await sleep(RETIRE_MS / 2 + 500);
  const s = snap.stats();
  assert.equal(s.queued, 0, `let go by ${Math.round(performance.now() - t0)}ms: ${JSON.stringify(s)}`);
  assert.equal(s.cached, 1);
  assert.equal(s.live, 0, "the renderer given back while the reader still scrolls");
  assert.equal(world.given, 1);
  assert.equal(drawn.length, 1, "no twin drawn");
  // The next picture asked for makes a fresh renderer, as ever.
  assert.ok(await snap.acquire(pal(3)).url);
  assert.equal(world.made, 2);
});

test("a drag holds the twin as a wheel does (a button held while the pointer moves, a touch moving); a pointer passing over does not", async () => {
  for (const [type, init] of [["pointermove", { buttons: 1 }], ["pointermove", { buttons: 4 }], ["touchmove", {}]]) {
    const snap = await fresh();
    drawn.length = 0;
    assert.ok(await snap.acquire(pal(1)).url);
    // The drag starts with a press, then only moves: well past QUIET_MS of moves alone.
    fire(type === "touchmove" ? "touchstart" : "pointerdown");
    stops.push(scrolling(type, init));
    assert.ok(snap.prefetch(pal(1, true)));
    await sleep(1500);
    assert.deepEqual(drawn.map((d) => d.live), [false], `${type} ${JSON.stringify(init)}: the twin waits while the drag goes on`);
    assert.equal(snap.stats().queued, 1);
    stops.pop()();
    if (type === "pointermove") fire("pointerup");
    await sleep(1300);
    assert.deepEqual(drawn.map((d) => d.live), [false, true], `${type} ${JSON.stringify(init)}: drawn once the drag ends`);
  }

  // A pointer moving with no button down (a hover, a mouse passing over) is no reason to wait.
  const snap = await fresh();
  drawn.length = 0;
  assert.ok(await snap.acquire(pal(2)).url);
  stops.push(scrolling("pointermove", { buttons: 0 }));
  assert.ok(snap.prefetch(pal(2, true)));
  await sleep(1300);
  assert.deepEqual(drawn.map((d) => d.live), [false, true], "drawn while the pointer only hovers");
});

test("no twin is the reason for a renderer: given back, or its context lost, nothing is drawn ahead; up, the twin is drawn", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  await sleep(RETIRE_MS + 300);
  assert.equal(snap.stats().live, 0, "the renderer given back");
  // From the cache: no renderer made, and none made for its twin either.
  const hit = snap.acquire(pal(1));
  assert.ok(await hit.url);
  assert.equal(snap.prefetch(pal(1, true)), null, "a picture from the cache draws no twin once the renderer is gone");
  assert.deepEqual([snap.stats().queued, snap.stats().cached, world.made], [0, 1, 1]);
  await sleep(1300);
  assert.deepEqual([drawn.length, world.made], [1, 1], "nothing drawn, no renderer made");

  // A new picture makes a renderer, and its twin is drawn while that renderer is up.
  assert.ok(await snap.acquire(pal(2)).url);
  assert.equal(world.made, 2);
  assert.ok(snap.prefetch(pal(2, true)), "the renderer up: drawn ahead");
  await sleep(1300);
  assert.deepEqual(drawn.map((d) => d.live), [false, false, true]);

  // Its context lost: nothing drawn ahead until a picture asked for makes the renderer again.
  world.lose();
  assert.equal(snap.prefetch(pal(3, true)), null, "a lost context draws no twin");
  assert.equal(snap.stats().queued, 0);
  await sleep(1300);
  assert.deepEqual([drawn.length, world.made], [3, 2], "nothing drawn, no renderer made for it");
  assert.ok(await snap.acquire(pal(3)).url);
  assert.equal(world.made, 3, "a picture asked for makes the renderer again");
  assert.ok(snap.prefetch(pal(3, true)));
});

test("two avatars wanting one twin each hold it: the first going leaves it for the second; the last going lets it go", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  stops.push(scrolling());
  const a = snap.prefetch(pal(1, true));
  const b = snap.prefetch(pal(1, true));
  assert.ok(a && b, "the second avatar shares the twin already waiting");
  assert.notEqual(a, b);
  assert.equal(a.key, b.key);
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [1, 2], "one twin, drawn once");
  snap.cancelPrefetch(a);
  snap.cancelPrefetch(a);
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [1, 2], "the first gone (even twice over): still wanted by the second");
  snap.cancelPrefetch(b);
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [0, 1], "the last gone: let go");
  stops.pop()();
  await sleep(1300);
  assert.equal(drawn.length, 1, "never drawn");

  // The first gone, the second staying: drawn for the second once the page is still.
  stops.push(scrolling());
  const c = snap.prefetch(pal(1, true));
  const d = snap.prefetch(pal(1, true));
  snap.cancelPrefetch(c);
  stops.pop()();
  await sleep(1300);
  assert.deepEqual(drawn.map((x) => x.live), [false, true], "drawn for the avatar still there");
  // Given back after its draw: nothing to let go, the picture stays cached.
  snap.cancelPrefetch(d);
  assert.equal(snap.stats().cached, 2);
});

test("a twin kept past its picture (let go, then drawn ahead again for another avatar) never lets the new one go", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  stops.push(scrolling());
  const old = snap.prefetch(pal(1, true));
  assert.ok(old);
  // The page hidden while it waits: let go, out of the cache.
  document.visibilityState = "hidden";
  fire("visibilitychange");
  await sleep(50);
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [0, 1]);
  document.visibilityState = "visible";
  // Another avatar wants the same picture drawn ahead: a new entry under the same key.
  const now = snap.prefetch(pal(1, true));
  assert.ok(now);
  assert.equal(now.key, old.key);
  assert.equal(snap.stats().queued, 1);
  // The first avatar goes, with its old twin: the new one stays.
  snap.cancelPrefetch(old);
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [1, 2], "the new twin still waits");
  stops.pop()();
  await sleep(1300);
  assert.deepEqual(drawn.map((x) => x.live), [false, true], "and is drawn");
});

test("a scrollbar's thumb dragged (a button held, its moves never sent to the page, only `scroll`) holds the twin until let go", async () => {
  // Let go each way the page hears of it: the button up, the press cancelled, a move seen with no button, the window's blur.
  for (const [end, init] of [["pointerup", {}], ["pointercancel", {}], ["pointermove", { buttons: 0 }], ["blur", {}]]) {
    const snap = await fresh();
    drawn.length = 0;
    assert.ok(await snap.acquire(pal(1)).url);
    fire("pointerdown", { pointerId: 1 });
    // Only the page scrolling reaches it: no wheel, no move, well past QUIET_MS.
    stops.push(scrolling("scroll"));
    assert.ok(snap.prefetch(pal(1, true)));
    await sleep(1500);
    assert.deepEqual(drawn.map((d) => d.live), [false], `${end}: the twin waits while the thumb is held`);
    assert.equal(snap.stats().queued, 1);
    fire(end, { pointerId: 1, ...init });
    await sleep(400);
    assert.equal(drawn.length, 1, `${end}: still a moment after it is let go`);
    await sleep(900);
    stops.pop()();
    assert.deepEqual(drawn.map((d) => d.live), [false, true], `${end}: drawn once let go`);
  }

  // A second pointer let go while the first is still down: still held.
  const snap = await fresh();
  drawn.length = 0;
  assert.ok(await snap.acquire(pal(2)).url);
  fire("pointerdown", { pointerId: 1 });
  fire("pointerdown", { pointerId: 2 });
  fire("pointerup", { pointerId: 2 });
  assert.ok(snap.prefetch(pal(2, true)));
  await sleep(1300);
  assert.deepEqual(drawn.map((d) => d.live), [false], "one pointer still down: the twin waits");
  fire("pointerup", { pointerId: 1 });
  await sleep(1300);
  assert.deepEqual(drawn.map((d) => d.live), [false, true], "the last let go: drawn");
});

test("a context lost while a twin waits: the twin is let go at its turn, and no renderer is made for it", async () => {
  const snap = await fresh();
  assert.ok(await snap.acquire(pal(1)).url);
  stops.push(scrolling());
  assert.ok(snap.prefetch(pal(1, true)), "the renderer up: queued ahead");
  await sleep(300);
  world.lose();
  stops.pop()();
  await sleep(1300);
  assert.deepEqual([drawn.length, world.made], [1, 1], "not drawn, no renderer made for it");
  assert.deepEqual([snap.stats().queued, snap.stats().cached], [0, 1], "out of the queue and the cache");
  // Asked for after all: a renderer made again, as for any picture asked for.
  assert.ok(await snap.acquire(pal(1, true)).url);
  assert.equal(world.made, 2);
});
