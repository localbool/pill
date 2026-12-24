// A sideways strip's fades (`hive/moreEnds`): which ends have more to scroll to, marked as it scrolls, changes size
// or gains chips, and all of it let go by the disposer it hands back. It registers no cleanup itself: the strip's
// `ref` only keeps the element and the component's effect owns the watching (test/ref-scope.test.mjs).
//
// `itm_01MADQ4AVB4013JYNZD083XEPW`: its marks read a signed `scrollLeft` as left to right only, so right to left
// (where it runs 0 down to negative) the start's fade never showed and the far one stuck on, at the wrong side.
// Its marks are now the strip's ends (`data-more-start`, `data-more-end`, read by `kit/stripBoxes` `stripEnds` in either
// direction and held to the strip's run, so a rubber-band bounce marks nothing), and `legibility.css` mirrors the
// one-ended fades right to left.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");

const { moreEnds } = await load("hive/moreEnds");

/** A strip with only what `moreEnds` reads and writes, its listeners counted; given a `dir`, it says its direction. */
function strip({ scrollLeft = 0, clientWidth = 100, scrollWidth = 100, children = [], dir } = {}) {
  const attrs = new Set();
  const listeners = new Map();
  return {
    ...(dir ? { matches: (sel) => sel === ":is([dir=rtl],[dir=rtl] *)" && dir === "rtl" } : {}),
    children,
    scrollLeft,
    clientWidth,
    scrollWidth,
    attrs,
    listeners,
    setAttribute: (k) => attrs.add(k),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => listeners.get(type) === fn && listeners.delete(type),
  };
}

/** Stands in the page's observers and frames for one test, each one made kept to be fired and checked. */
function page() {
  const saved = Object.fromEntries(["ResizeObserver", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"].map((k) => [k, globalThis[k]]));
  const made = { resize: [], mutation: [], frames: new Map(), cancelled: [] };
  let next = 1;
  class Observer {
    constructor(cb) {
      this.cb = cb;
      this.watching = [];
      this.options = new Map();
      this.off = false;
    }
    observe(el, options) {
      this.watching.push(el);
      this.options.set(el, options);
    }
    unobserve(el) {
      this.watching = this.watching.filter((w) => w !== el);
    }
    disconnect() {
      this.off = true;
    }
  }
  globalThis.ResizeObserver = class extends Observer {
    constructor(cb) {
      super(cb);
      made.resize.push(this);
    }
  };
  globalThis.MutationObserver = class extends Observer {
    constructor(cb) {
      super(cb);
      made.mutation.push(this);
    }
  };
  globalThis.requestAnimationFrame = (fn) => {
    const id = next++;
    made.frames.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    made.cancelled.push(id);
    made.frames.delete(id);
  };
  const flush = () => {
    const due = [...made.frames.values()];
    made.frames.clear();
    for (const fn of due) fn();
  };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  };
  return { made, flush, restore };
}

test("a strip is marked on its first frame, as it scrolls, as it changes size, and as its chips change", (t) => {
  const p = page();
  t.after(p.restore);
  const el = strip({ clientWidth: 100, scrollWidth: 300 });
  const stop = moreEnds(el);
  assert.equal(typeof stop, "function", "hands back what lets it go");
  assert.deepEqual([...el.attrs], [], "nothing marked before its first frame");
  p.flush();
  assert.deepEqual([...el.attrs], ["data-more-end"], "at the start: more to the right only");

  el.scrollLeft = 100;
  el.listeners.get("scroll")();
  assert.deepEqual([...el.attrs].sort(), ["data-more-end", "data-more-start"], "in the middle: both ends");

  el.scrollLeft = 200;
  el.listeners.get("scroll")();
  assert.deepEqual([...el.attrs], ["data-more-start"], "at the end: more to the left only");

  el.clientWidth = 300;
  el.scrollLeft = 0;
  assert.equal(p.made.resize.length, 1);
  assert.deepEqual(p.made.resize[0].watching, [el]);
  p.made.resize[0].cb();
  assert.deepEqual([...el.attrs], [], "every chip fits: neither end");

  el.scrollWidth = 500;
  assert.equal(p.made.mutation.length, 1);
  assert.deepEqual(p.made.mutation[0].watching, [el]);
  p.made.mutation[0].cb([{ type: "childList", target: el }]);
  p.made.mutation[0].cb([{ type: "characterData", target: {} }]);
  assert.equal(p.made.frames.size, 1, "a burst of changes waits for one frame");
  p.flush();
  assert.deepEqual([...el.attrs], ["data-more-end"], "a chip added: more to the right again");
  stop();
});

test("right to left: the strip starts at its right edge and scrolls to negative, its marks the same ends", (t) => {
  const p = page();
  t.after(p.restore);
  const el = strip({ dir: "rtl", clientWidth: 100, scrollWidth: 300 });
  const stop = moreEnds(el);
  p.flush();
  assert.deepEqual([...el.attrs], ["data-more-end"], "at the start: more past the far end only");
  el.scrollLeft = -100;
  el.listeners.get("scroll")();
  assert.deepEqual([...el.attrs].sort(), ["data-more-end", "data-more-start"], "in the middle: both ends");
  el.scrollLeft = -200;
  el.listeners.get("scroll")();
  assert.deepEqual([...el.attrs], ["data-more-start"], "at the far end: more back at the start only");
  stop();
});

test("a rubber-band bounce past either edge (WebKit's overshoot) marks no end that is not there", (t) => {
  const p = page();
  t.after(p.restore);
  for (const [dir, start, end] of [["ltr", -24, 224], ["rtl", 24, -224]]) {
    const el = strip({ dir, clientWidth: 100, scrollWidth: 300 });
    const stop = moreEnds(el);
    el.scrollLeft = start;
    el.listeners.get("scroll")();
    assert.deepEqual([...el.attrs], ["data-more-end"], `${dir}: bounced before the start, still only the far end`);
    el.scrollLeft = end;
    el.listeners.get("scroll")();
    assert.deepEqual([...el.attrs], ["data-more-start"], `${dir}: bounced past the far end, still only the start`);
    stop();
  }
});

test("its disposer lets go of the listener, both observers and a frame still waiting", (t) => {
  const p = page();
  t.after(p.restore);
  const el = strip({ clientWidth: 100, scrollWidth: 300 });
  const stop = moreEnds(el);
  const [waiting] = p.made.frames.keys();
  stop();
  assert.equal(el.listeners.has("scroll"), false, "no scroll listener left");
  assert.equal(p.made.resize[0].off, true, "the size watcher stopped");
  assert.equal(p.made.mutation[0].off, true, "the chips watcher stopped");
  assert.deepEqual(p.made.cancelled, [waiting], "the first frame's mark cancelled");
  p.flush();
  assert.deepEqual([...el.attrs], [], "nothing marked after it was let go");
});

test("a scroll or resize marking at once keeps a waiting frame known, so letting go still cancels it", (t) => {
  const p = page();
  t.after(p.restore);
  const el = strip({ clientWidth: 100, scrollWidth: 300 });
  const stop = moreEnds(el);
  const [waiting] = p.made.frames.keys();
  el.listeners.get("scroll")();
  assert.deepEqual([...el.attrs], ["data-more-end"], "the scroll marks at once");
  p.made.resize[0].cb();
  assert.equal(p.made.frames.size, 1, "the first frame still waits");
  stop();
  assert.deepEqual(p.made.cancelled, [waiting], "the waiting frame cancelled, not orphaned");
  el.attrs.clear();
  p.flush();
  assert.deepEqual([...el.attrs], [], "nothing marked after it was let go");
});

test("with no observers or frames (a test, a server render) it marks at once and still lets go", (t) => {
  const p = page();
  t.after(p.restore);
  delete globalThis.ResizeObserver;
  delete globalThis.MutationObserver;
  delete globalThis.requestAnimationFrame;
  delete globalThis.cancelAnimationFrame;
  const el = strip({ scrollLeft: 50, clientWidth: 100, scrollWidth: 150 });
  const stop = moreEnds(el);
  assert.deepEqual([...el.attrs], ["data-more-start"], "marked at once");
  stop();
  assert.equal(el.listeners.has("scroll"), false);
});

test("each chip's own border box is watched (a late web font's reflow, no words changed) and marks at once; a chip's words a frame later", (t) => {
  const p = page();
  t.after(p.restore);
  const savedStyle = globalThis.getComputedStyle;
  t.after(() => (savedStyle === undefined ? delete globalThis.getComputedStyle : (globalThis.getComputedStyle = savedStyle)));
  globalThis.getComputedStyle = (e) => ({ display: e.display ?? "block" });
  const a = { children: [] };
  const b = { children: [] };
  const wrap = { display: "contents", children: [b] };
  const el = strip({ clientWidth: 100, scrollWidth: 100, children: [a, wrap] });
  const stop = moreEnds(el);
  p.flush();
  const [ro] = p.made.resize;
  assert.deepEqual(ro.watching, [el, a, b], "the strip, each chip, and a boxless child's own chip in its place");
  assert.equal(ro.options.get(el), undefined, "the strip's own box as before");
  assert.deepEqual(ro.options.get(a), { box: "border-box" });
  assert.deepEqual(ro.options.get(b), { box: "border-box" });
  assert.deepEqual([...el.attrs], [], "every chip fits");
  // The chip's font arrives: it grows with no node added and no words changed; only its own box says so.
  el.scrollWidth = 140;
  ro.cb([{ target: a }]);
  assert.deepEqual([...el.attrs], ["data-more-end"], "marked at once, no frame waited for");
  // A chip's words changing in place: heard, marked a frame later.
  const [mo] = p.made.mutation;
  assert.equal(mo.options.get(el).characterData, true);
  el.scrollWidth = 100;
  mo.cb([{ type: "characterData", target: {} }]);
  assert.deepEqual([...el.attrs], ["data-more-end"], "not yet");
  p.flush();
  assert.deepEqual([...el.attrs], [], "a frame later");
  stop();
  assert.equal(ro.off, true);
});

test("the provenance strip keeps its element by a setter and its effect owns the watching", () => {
  const ui = source("hive/ProvenanceChips.tsx");
  assert.match(ui, /import \{ moreEnds \} from "\.\/moreEnds";/);
  assert.match(ui, /<ul class="hv-chips"[^>]*\bref=\{setStrip\}>/, "the ref only keeps the element");
  // Its fades and a keyed chip's clearance (`focusClear`, itm_01MAF2R86PJ4FM09H0FE1HN61M): both started by the effect
  // and both let go by the one disposer it returns.
  assert.match(ui, /createEffect\(\s*\(\) => \(chips\(\)\.length > 0 \? strip\(\) : undefined\),\s*\(el\) => \{\s*if \(!el\) return undefined;\s*const ends = moreEnds\(el\);\s*const clear = focusClear\(el\);\s*return \(\) => \{\s*ends\(\);\s*clear\(\);\s*\};\s*\},?\s*\)/, "watched while drawn, let go when the strip goes");
  assert.doesNotMatch(source("hive/focusClear.ts"), /onCleanup|from "solid-js"/, "pure DOM too");
  assert.doesNotMatch(ui, /onCleanup/, "no cleanup registered outside the effect's own return");
  assert.doesNotMatch(source("hive/moreEnds.ts"), /onCleanup|from "solid-js"/, "pure DOM: no reactive scope of its own");
});
