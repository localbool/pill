// Jump to latest tapped while a flick is still coasting (desk-band-status, a phone on its side): the wheel's scroll
// already sent ends on the compositor after the tap. Thread.tsx's onJump holds the end as a thread opening does
// (`follow.reopen()`, then `opened(250)`), so that late scroll, with no input of the reader's behind it, is put back at
// the end; any new input of the reader's (a wheel, a finger, a key) lets go of it at once, as ever. The follow
// (thread/follow.ts) as Thread.tsx runs it, over a scroller with no page.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const { createThreadFollow } = await load("thread/follow", {
  "solid-js": `import { onCleanup } from ${J(SOLID)};`,
  "../shell/scrollPassThrough": "const isPassedThroughWheel = () => false;",
});
// A wheel's target is read for a scroller inside the thread (`inner`): none here. The reader's input is read again a
// frame later (`reader`): a frame here is a task.
globalThis.Element ??= class {};
globalThis.requestAnimationFrame ??= (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame ??= (h) => clearTimeout(h);

const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = new Set();
afterEach(() => {
  for (const d of [...live]) d();
});

/** The thread's scroller at the size the failing case had it: 2947 tall, 96 in view, at its end. */
function scroller({ height = 2947, view = 96 } = {}) {
  let raw = height - view;
  const el = { clientHeight: view, scrollHeight: height, isConnected: true };
  Object.defineProperty(el, "scrollTop", { get: () => raw, set: (v) => (raw = Math.max(0, Math.min(v, el.scrollHeight - el.clientHeight))) });
  return el;
}
const gap = (el) => el.scrollHeight - el.scrollTop - el.clientHeight;
const wheel = (deltaY) => Object.assign(new Event("wheel"), { deltaY, ctrlKey: false });

/** The follow over `el`, opened a while ago. */
function followOn(el) {
  let f;
  const dispose = solid.createRoot((d) => {
    f = createThreadFollow({ scroller: () => el, list: () => ({ capture() {}, scrolled() {}, resized() {} }) });
    return d;
  });
  live.add(dispose);
  f.opened(0);
  return f;
}

/** The reader flicks up: two of three wheel steps landed by the time Jump to latest is tapped (its frame read too). */
async function flick(f, el) {
  f.onScroll();
  f.reader(wheel(-600));
  el.scrollTop -= 1200;
  f.onScroll();
  await tick();
  assert.equal(f.stuck, false, "the flick let go of the end");
}

/** Thread.tsx's Desk `onJump`, step for step (the band's flush aside), once it got there; `hold`: with the fix. */
async function jump(f, el, hold, during = () => {}) {
  f.stuck = true;
  f.upAt = -Infinity;
  f.intent = -Infinity;
  f.glide({
    now: true,
    to: () => el.scrollHeight - el.clientHeight,
    done: () => {
      if (!hold) return;
      f.reopen();
      f.opened(250);
    },
  });
  f.watchEnd();
  during();
  while (f.gliding()) await tick();
}

test("without the hold: the flick's last step, landing after the tap, lets go of the end (the race the fix closes)", async () => {
  await tick();
  const el = scroller();
  const f = followOn(el);
  await flick(f, el);
  await jump(f, el, false);
  assert.ok(gap(el) <= 1, "at the end once tapped");
  el.scrollTop -= 600;
  f.onScroll();
  assert.equal(f.stuck, false, "the late step read as the screen going up");
  assert.equal(gap(el), 600);
});

test("with the hold: the late step, no input of the reader's behind it, is put back at the end and the end stays held", async () => {
  await tick();
  const el = scroller();
  const f = followOn(el);
  await flick(f, el);
  await jump(f, el, true);
  assert.equal(f.opening(), true, "held as a thread opening");
  el.scrollTop -= 600;
  f.onScroll();
  assert.equal(f.stuck, true, "still held");
  assert.ok(gap(el) <= 1, `back at the end: ${gap(el)} short`);
});

test("the late step landing while the thread still glides to its end: it goes on, and the end stays held", async () => {
  await tick();
  const el = scroller();
  const f = followOn(el);
  await flick(f, el);
  await jump(f, el, true, () => {
    assert.ok(f.gliding() && gap(el) > 1, "on its way");
    el.scrollTop -= 600;
    f.onScroll();
    assert.equal(f.gliding(), true, "no input of the reader's behind it");
  });
  assert.deepEqual([f.stuck, gap(el) <= 1], [true, true]);
});

test("with the hold: the reader's own wheel up lets go at once, with no wait", async () => {
  await tick();
  const el = scroller();
  const f = followOn(el);
  await flick(f, el);
  await jump(f, el, true);
  f.reader(wheel(-120));
  assert.equal(f.opening(), false, "their input ends the hold");
  el.scrollTop -= 120;
  f.onScroll();
  assert.equal(f.stuck, false, "let go");
  assert.equal(gap(el), 120, "left where the reader took it");
});

test("the hold is brief: 250ms on, a scroll up with no input behind it lets go as it did before", async () => {
  await tick();
  const el = scroller();
  const f = followOn(el);
  await flick(f, el);
  await jump(f, el, true);
  await sleep(300);
  assert.equal(f.opening(), false);
  el.scrollTop -= 600;
  f.onScroll();
  assert.equal(f.stuck, false);
});

test("Thread.tsx's onJump holds the end so, after reading it", () => {
  const th = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/thread/Thread.tsx"), "utf8");
  const body = th.match(/\n( *)onJump=\{\(\) => \{([\s\S]*?)\n\1\}\}/)?.[2] ?? "";
  assert.match(body, /^\s*glideToEnd\(\{\s*now: true,\s*(?:\/\/.*\s*)*done: \(\) => \{\s*follow\.reopen\(\);\s*follow\.opened\(250\);\s*\},\s*\}\);\s*follow\.watchEnd\(\);/m, body);
});
