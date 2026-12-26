// A wheel over a box inside a pane (a wide table, a draft, a tool's output, a pinned file) goes on scrolling the pane
// whenever that is what the reader is doing (shell/scrollPassThrough.ts): read here against boxes that have only what
// `decide` reads, and the page-wide rules (CSS, the frame's bridge) read from the source. The real wheel, in a real
// Chrome, is test/scroll-pass-through-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");

// One copy of each, shared: the picker's hold (thread/scrollHold.ts) is the one the pass-through reads.
const [P, H] = await loadMany(["shell/scrollPassThrough", "thread/scrollHold"]);
const V = await load("viz/view");

/** A box with only what `decide` reads: its place, its scroll and its computed overflow; `feed`, `contained`, `engaged` say what the page would. */
function box(o = {}, parent = null) {
  return {
    parentElement: parent,
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 100,
    scrollWidth: 100,
    clientHeight: 100,
    clientWidth: 100,
    css: { overflowX: "visible", overflowY: "visible", overscrollBehaviorY: "auto", ...(o.css ?? {}) },
    ...o,
  };
}
/** A pane (a thread's `.msgs`): 3000 tall in 600, scrolled to 1000. */
const pane = (o = {}) => box({ feed: true, scrollTop: 1000, scrollHeight: 3000, clientHeight: 600, css: { overflowY: "auto" }, ...o });
/** A wide table in it: scrolls sideways only. */
const table = (parent) => box({ scrollWidth: 900, clientWidth: 400, css: { overflowX: "auto", overflowY: "hidden" } }, parent);
/** A tool's output in it: 400 tall in 200, scrolled to `top`. */
const output = (parent, top = 100, o = {}) => box({ scrollTop: top, scrollHeight: 400, clientHeight: 200, css: { overflowY: "auto" }, ...o }, parent);
const NOW = 10_000;
const env = (over = {}) => ({
  style: (el) => el.css,
  isFeed: (el) => !!el.feed,
  isContained: (el) => !!el.contained,
  engaged: (el) => !!el.engaged,
  activeAt: () => -Infinity,
  now: NOW,
  ...over,
});
const wheel = (target, o = {}) => ({ target, deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, shiftKey: false, defaultPrevented: false, cancelable: true, ...o });
const active = (feed) => env({ activeAt: (f) => (f === feed ? NOW - 100 : -Infinity) });

test("a wheel going down with sideways noise over a wide table is handed to the pane", () => {
  const msgs = pane();
  const cell = box({}, table(msgs));
  const d = P.decide(wheel(cell, { deltaX: 6, deltaY: 120 }), env());
  assert.deepEqual({ kind: d.kind, pass: d.pass, dy: d.dy, feed: d.feed === msgs }, { kind: "feed", pass: true, dy: 120, feed: true });
});

test("a table or code that fits takes no wheel with sideways noise either; a page's own body that fits is left alone", () => {
  const msgs = pane();
  for (const overflowY of ["hidden", "auto"]) {
    const fits = box({ scrollWidth: 400, clientWidth: 400, css: { overflowX: "auto", overflowY, overscrollBehaviorY: "auto" } }, msgs);
    const d = P.decide(wheel(box({}, fits), { deltaX: 30, deltaY: 100 }), env());
    assert.deepEqual({ kind: d.kind, pass: d.pass, dy: d.dy }, { kind: "feed", pass: true, dy: 100 }, overflowY);
    assert.equal(P.decide(wheel(box({}, fits)), env()).pass, false, "straight down is the browser's");
  }
  const body = box({ feed: true, css: { overflowX: "auto", overflowY: "auto", overscrollBehaviorY: "auto" } }, msgs);
  assert.equal(P.decide(wheel(box({}, body), { deltaX: 30, deltaY: 100 }), env()).pass, false);
});

test("a plain wheel down over a wide table is the pane's, left to the browser", () => {
  const msgs = pane();
  const d = P.decide(wheel(box({}, table(msgs)), { deltaY: 100 }), env());
  assert.equal(d.kind, "feed");
  assert.equal(d.pass, false, "nothing in the way that scrolls down: the browser scrolls the pane itself");
});

test("a sideways wheel, Shift, a pinch, or a wheel already taken are never touched", () => {
  const msgs = pane();
  const cell = box({}, table(msgs));
  assert.equal(P.decide(wheel(cell, { deltaX: 120, deltaY: 0 }), env()), null, "sideways scrolls the table");
  assert.equal(P.decide(wheel(cell, { deltaX: 60, deltaY: 60 }), env()), null, "as much sideways as down is the table's");
  assert.equal(P.decide(wheel(cell, { shiftKey: true, deltaX: 2 }), env()), null, "Shift turns a wheel sideways");
  assert.equal(P.decide(wheel(cell, { ctrlKey: true }), env()), null, "a pinch zooms");
  assert.equal(P.decide(wheel(cell, { metaKey: true, deltaX: 2 }), env()), null, "Cmd with the wheel zooms (an image pin's own)");
  assert.equal(P.decide(wheel(cell, { defaultPrevented: true }), env()), null);
  assert.equal(P.decide(wheel(cell, { deltaY: 0 }), env()), null);
});

test("resting over a box with room, the wheel scrolls the box", () => {
  const msgs = pane();
  const out = output(msgs);
  assert.deepEqual(P.decide(wheel(box({}, out)), env()), { kind: "inner" });
  assert.deepEqual(P.decide(wheel(box({}, out), { deltaY: -100 }), env()), { kind: "inner" });
});

test("sweeping the pane, a box with room is gone past: the pane takes the wheel", () => {
  const msgs = pane();
  const out = output(msgs);
  const d = P.decide(wheel(box({}, out)), active(msgs));
  assert.equal(d.kind, "feed");
  assert.equal(d.pass, true);
  assert.equal(d.feed, msgs);
  // Just past the window: a rest, the box's again.
  assert.deepEqual(P.decide(wheel(box({}, out)), env({ activeAt: () => NOW - P.ACTIVE_MS })), { kind: "inner" });
});

test("a box pressed or focused in keeps its wheel even mid-sweep", () => {
  const msgs = pane();
  const out = output(msgs, 100, { engaged: true });
  assert.deepEqual(P.decide(wheel(box({}, out)), active(msgs)), { kind: "inner" });
});

test("a box at its end hands the wheel on to the pane, either way", () => {
  const msgs = pane();
  const atEnd = output(msgs, 200);
  const down = P.decide(wheel(box({}, atEnd), { deltaY: 100 }), env());
  assert.equal(down.kind, "feed");
  assert.equal(down.pass, true);
  const atTop = output(msgs, 0);
  const up = P.decide(wheel(box({}, atTop), { deltaY: -100 }), env());
  assert.equal(up.kind, "feed");
  assert.equal(up.pass, true);
  assert.equal(up.dy, -100);
});

test("a box at its end that keeps its scroll to itself still does", () => {
  const msgs = pane();
  for (const ob of ["contain", "none"]) {
    const kept = output(msgs, 200, { css: { overflowY: "auto", overscrollBehaviorY: ob } });
    assert.deepEqual(P.decide(wheel(box({}, kept)), env()), { kind: "inner" }, ob);
  }
});

test("overlays, menus, dialogs and the like are never touched", () => {
  const msgs = pane();
  const over = box({ contained: true }, msgs);
  assert.equal(P.decide(wheel(box({}, output(over, 200))), env()), null);
  assert.equal(P.decide(wheel(box({}, table(over)), { deltaX: 5 }), env()), null);
});

test("outside any pane, or with the pane at its own end, nothing is handed on", () => {
  const loose = box({ css: { overflowY: "auto" }, scrollHeight: 900, clientHeight: 100 });
  assert.equal(P.decide(wheel(box({}, table(loose)), { deltaX: 5 }), env()), null);
  const bottom = pane({ scrollTop: 2400 });
  assert.equal(P.decide(wheel(box({}, table(bottom)), { deltaX: 5 }), env()), null, "the pane has no room down");
  const top = pane({ scrollTop: 0 });
  assert.equal(P.decide(wheel(box({}, output(top, 0)), { deltaY: -50 }), env()), null, "nor up");
  const short = pane({ scrollHeight: 600 });
  assert.equal(P.decide(wheel(box({}, table(short)), { deltaX: 5 }), env()), null, "a pane that does not scroll is no pane");
});

test("the nearest pane that scrolls is the one: a host pane that does not scroll is passed over", () => {
  const outer = pane();
  const host = box({ feed: true, css: { overflowY: "hidden" } }, outer);
  const d = P.decide(wheel(box({}, table(host)), { deltaX: 4 }), env());
  assert.equal(d.feed, outer);
});

test("a wheel the browser will not let be taken is left to it (no second scroll)", () => {
  const msgs = pane();
  const d = P.decide(wheel(box({}, table(msgs)), { deltaX: 6, cancelable: false }), env());
  assert.equal(d.kind, "feed");
  assert.equal(d.pass, false);
});

test("a wheel's delta in lines and pages is read as pixels, and never more than the most", () => {
  assert.equal(P.normalizeDelta(3, 1, 600), 3 * P.LINE_PX);
  assert.equal(P.normalizeDelta(-1, 2, 600), -600);
  assert.equal(P.normalizeDelta(57, 0, 600), 57);
  assert.equal(P.normalizeDelta(1e9, 0, 600), P.MOST_PX);
  assert.equal(P.normalizeDelta(-1e9, 0, 600), -P.MOST_PX);
  assert.equal(P.normalizeDelta(Number.NaN, 0, 600), 0);
  assert.equal(P.normalizeDelta(Infinity, 0, 600), 0);
  const msgs = pane();
  assert.equal(P.decide(wheel(box({}, table(msgs)), { deltaX: 0.1, deltaY: 3, deltaMode: 1 }), env()).dy, 120);
});

test("only a wheel handed on here is marked so", () => {
  assert.equal(P.isPassedThroughWheel({}), false);
});

// The browser's own latch (P2-1): a gesture's first wheel the page may take decides it; the rest (not cancelable) follow.
test("a gesture that started on a box never sweeps the pane, even once the box is at its end", () => {
  const latch = { kind: null, feed: null };
  const msgs = pane();
  let asked = 0;
  const inner = P.wheelStep(latch, true, () => (asked++, { kind: "inner" }));
  assert.deepEqual(inner, { sweep: null, take: null, letGoPress: false });
  assert.equal(latch.kind, "inner");
  // The box reached its end mid-gesture: the browser's wheels come uncancelable now, and are never decided again.
  const atEnd = P.wheelStep(latch, false, () => (asked++, { kind: "feed", feed: msgs, pass: false, dy: 100 }));
  assert.deepEqual(atEnd, { sweep: null, take: null, letGoPress: false }, "no sweep of a pane the browser will not move");
  assert.equal(asked, 1, "an uncancelable wheel is not decided again");
});

test("a gesture that started on the pane keeps it swept, and never takes a wheel the browser will not give", () => {
  const latch = { kind: null, feed: null };
  const msgs = Object.assign(pane(), { isConnected: true });
  const first = P.wheelStep(latch, true, () => ({ kind: "feed", feed: msgs, pass: false, dy: 100 }));
  assert.deepEqual(first, { sweep: msgs, take: null, letGoPress: true });
  const next = P.wheelStep(latch, false, () => assert.fail("not decided"));
  assert.deepEqual(next, { sweep: msgs, take: null, letGoPress: false });
  msgs.isConnected = false;
  assert.deepEqual(P.wheelStep(latch, false, () => null), { sweep: null, take: null, letGoPress: false }, "a pane gone from the page");
  const handed = P.wheelStep(latch, true, () => ({ kind: "feed", feed: msgs, pass: true, dy: -80 }));
  assert.deepEqual(handed.take, { feed: msgs, dy: -80 }, "a cancelable wheel handed on is taken");
  assert.deepEqual(P.wheelStep(latch, true, () => null), { sweep: null, take: null, letGoPress: false });
  assert.equal(latch.kind, null);
});

test("the listener goes through the latch, and a press starts it afresh", () => {
  const s = source("shell/scrollPassThrough.ts");
  assert.match(s, /const step = wheelStep<Element>\(latch, e\.cancelable, \(\) => decide<Element>\(/);
  assert.match(s, /const press = \(e: Event\) => \{\n\s+pressed = [^\n]+\n\s+latch\.kind = null;\n\s+latch\.feed = null;/);
  assert.equal(P.SCROLLING_MS, P.ACTIVE_MS, "inline frames take no wheel for as long as a sweep lasts");
  for (const dead of ['.akp-file[data-placement="mobile"]', ".dlv-pane"]) assert.ok(!P.CONTAINED.includes(dead), dead);
});

/** A page for `forwardWheel`: elements with what it reads, a window with a WheelEvent that keeps what it was given. */
function framePage() {
  class WheelEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  const doc = { defaultView: { getComputedStyle: (e) => e.css, WheelEvent } };
  const node = (o = {}, parent = null) => {
    const attrs = new Map(Object.entries(o.attrs ?? {}));
    const n = box({ ...o, attrs: undefined }, parent);
    return Object.assign(n, {
      isConnected: true,
      ownerDocument: doc,
      told: [],
      matches: (sel) => (sel === P.FEEDS && !!o.feed) || (sel === P.CONTAINED && !!o.contained),
      hasAttribute: (k) => attrs.has(k),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
      dispatchEvent(ev) {
        this.told.push(ev);
        return true;
      },
    });
  };
  const msgs = node({ feed: true, scrollTop: 1000, scrollHeight: 3000, clientHeight: 600, css: { overflowY: "auto" } });
  return { node, msgs };
}

test("a view's unused wheel scrolls the pane around it, told to the thread as a wheel handed on", () => {
  const { node, msgs } = framePage();
  const frame = node({}, node({}, msgs));
  assert.equal(P.forwardWheel(frame, 120, 0), true);
  assert.equal(msgs.scrollTop, 1120);
  assert.equal(msgs.told.length, 1);
  assert.equal(msgs.told[0].deltaY, 120);
  assert.equal(P.isPassedThroughWheel(msgs.told[0]), true, "the thread reads it as its own reader's");
  assert.equal(msgs.hasAttribute("data-feed-scrolling"), true, "a sweep under way");
});

test("a view's wheel moves nothing inside an overlay, under inert, or while a picker holds the page", () => {
  for (const [what, wrap] of [
    ["contained", { contained: true }],
    ["inert", { attrs: { inert: "" } }],
  ]) {
    const { node, msgs } = framePage();
    const frame = node({}, node(wrap, msgs));
    assert.equal(P.forwardWheel(frame, 120, 0), false, what);
    assert.equal(msgs.scrollTop, 1000, what);
    assert.equal(msgs.told.length, 0, what);
  }
  const { node, msgs } = framePage();
  const frame = node({}, msgs);
  const doc = { addEventListener() {}, removeEventListener() {}, defaultView: { getComputedStyle: () => ({}) } };
  const letGo = H.holdPage(() => null, doc);
  assert.equal(H.pageHeld(), true);
  assert.equal(P.forwardWheel(frame, 120, 0), false, "a picker holds the page");
  assert.equal(msgs.scrollTop, 1000);
  letGo();
  assert.equal(H.pageHeld(), false);
  assert.equal(P.forwardWheel(frame, 120, 0), true, "let go of, it moves again");
  assert.equal(P.forwardWheel({ ...frame, isConnected: false }, 120, 0), false, "a frame gone from the page");
});

test("a view's wheel is only ever the reader's own, and at most one a frame (P2-2)", () => {
  // In the frame: the bridge takes its own script (and the channel's token in it) off the page before the page's script
  // runs, and hands on a trusted wheel alone, never one the page dispatches itself.
  const inline = V.viewPage({ id: "v1", html: "<p>hi</p>", height: 200 }, null, "tok", false, false, true);
  assert.match(inline, /const me = document\.currentScript;\n\s+if \(me\) me\.remove\(\);\n\s+const token = /);
  assert.match(inline, /addEventListener\("wheel", \(e\) => \{\n\s+if \(!e\.isTrusted \|\| e\.defaultPrevented \|\| e\.ctrlKey \|\| e\.metaKey \|\| e\.shiftKey \|\| !e\.cancelable/);
  // In the app: at most one handed-on wheel a frame; no hover decides it (a frame in a process of its own never shows the
  // parent the pointer, and the thread's own scroll slides a view under a still pointer).
  const view = source("viz/HtmlView.tsx");
  assert.match(view, /if \(m\.t === "wheel"\) \{\n\s+if \(full\(\)\) return;\n(\s+\/\/.*\n)*\s+wheels\.push\(normalizeDelta\(m\.dy, m\.mode, window\.innerHeight\)\);/);
  assert.match(view, /const wheels = frameWheels\(\(dy\) => \{\n\s+if \(frame && !closed && !untrack\(full\)\) forwardWheel\(frame, dy, 0\);/);
  // Dropped when the view closes, when its frame is replaced (a new page, full screen), when it goes, and when its frame
  // is let go of as its page turns unreadable (#49944).
  assert.equal((view.match(/clearTimeout\(late\);\n\s+wheels\.cancel\(\);/g) ?? []).length, 4, "close, mount, settle and let-go drop the wheels held");
  assert.doesNotMatch(view, /viewHovered|onPointerEnter=\{\(\) => !inFull/);
});

test("no road from the page to the app but its own port (Review 2 P2-2, on main's MessagePort bridge)", () => {
  const inline = V.viewPage({ id: "v1", html: "<p>hi</p>", height: 200 }, null, "tok", false, false, true);
  // The token binds the bridge's one hello alone; everything after it, the wheel too, goes over a port only this page's
  // bridge holds, its postMessage taken before the page's own script runs.
  assert.match(inline, /const me = document\.currentScript;\n\s+if \(me\) me\.remove\(\);/);
  assert.match(inline, /const line = new MessageChannel\(\);\n\s+const port = line\.port1;\n\s+const post = MessagePort\.prototype\.postMessage\.bind\(port\);/);
  assert.match(inline, /window\.parent\.postMessage\(\{ pill: token, t: "hello" \}, "\*", \[line\.port2\]\);/);
  assert.match(inline, /e\.preventDefault\(\);\n\s+post\(\{ t: "wheel", dx: e\.deltaX, dy, mode: e\.deltaMode \}\);/, "the wheel goes over the port");
  assert.doesNotMatch(inline, /Object\.assign\(/);
  // The app reads only the port's messages (one-argument readMessage): a wheel posted on its window is never heard,
  // nor a second hello's port (linkView keeps the first).
  assert.equal(V.readMessage({ t: "hello" }), null, "a hello is never a port's");
  assert.deepEqual(V.readMessage(Object.assign(Object.create(null), { t: "wheel", dy: 120, mode: 0 })), { t: "wheel", dy: 120, mode: 0 }, "a clone of no prototype reads as any");
  const view = source("viz/HtmlView.tsx");
  assert.match(view, /link\?\.pick\(on\);/, "Pick goes over the port, never the window");
  assert.doesNotMatch(view, /contentWindow\?\.postMessage/);
  // The frame's address (location.hash, which the page reads) names its channel, never the hello's token.
  assert.match(view, /return \{ key, channel: token\(\), html: /);
  assert.match(view, /link = linkView\(\{\n\s+frame: el,\n\s+token: m\.key,/);
  assert.match(view, /src=\{frameSrc\(m\.channel\)\}/);
  assert.match(view, /handDoc\(el, m\.channel, m\.html, window, started\)/);
  assert.doesNotMatch(view, /frameSrc\(m\.key\)|handDoc\(el, m\.key/);
});

test("a view's wheels go on one a frame, the first at once and none lost (Step 4 Minor 1)", () => {
  const sent = [];
  const frames = new Map();
  let next = 1;
  const raf = (fn) => (frames.set(next, fn), next++);
  const caf = (id) => frames.delete(id);
  const tick = () => {
    const due = [...frames.values()];
    frames.clear();
    for (const fn of due) fn();
  };
  const w = P.frameWheels((dy) => sent.push(dy), raf, caf);
  w.push(100);
  assert.deepEqual(sent, [100], "the first at once");
  w.push(40);
  w.push(-10);
  w.push(Number.NaN);
  w.push(0);
  assert.deepEqual(sent, [100], "the rest wait for the frame");
  tick();
  assert.deepEqual(sent, [100, 30], "summed, as one, on the next frame");
  tick();
  assert.deepEqual(sent, [100, 30], "nothing held: nothing more");
  w.push(50);
  assert.deepEqual(sent, [100, 30, 50], "a frame after the last: at once again");
  for (let i = 0; i < 10; i++) w.push(P.MOST_PX);
  tick();
  assert.deepEqual(sent.at(-1), P.MOST_PX, "held to the most");
  w.push(70);
  w.cancel();
  tick();
  assert.equal(sent.length, 4, "cancelled: what was held is dropped, no frame left");
  assert.equal(frames.size, 0);
});

test("one finger on a fitted picture pinned in an ask or a notice scrolls the page (P2-3)", () => {
  const css = source("deliverables/adapters/adapters.css");
  assert.ok(css.includes('.akp-file[data-placement="panel"] .dla-viewport[data-fitted]:not([data-annotating]){touch-action:pan-y}'));
  assert.match(css, /\n\.dla-viewport\{[^}]*touch-action:none/, "everywhere else the viewer keeps every gesture");
  const img = source("deliverables/adapters/ImageAdapter.tsx");
  assert.match(img, /data-fitted=\{fitted\(\) \? "" : undefined\}/);
  assert.ok(img.includes(`if (e.pointerType === "touch" && fingers.size === 1 && props.placement === "panel" && fitted() && !annotating() && (e.currentTarget as Element).closest('.akp-file[data-placement="panel"]')) return;`));
});


test("it listens once, on the document's capture, a wheel taking (not passive), and lets go of all of it", () => {
  const added = [];
  const removed = [];
  const doc = { addEventListener: (t, fn, o) => added.push([t, fn, o]), removeEventListener: (t, fn, o) => removed.push([t, fn, o]) };
  const stop = P.startScrollPassThrough(doc);
  assert.equal(P.startScrollPassThrough(doc), stop, "a second start is the same listening");
  assert.deepEqual(
    added.map(([t, , o]) => [t, o.capture, o.passive]),
    [
      ["wheel", true, false],
      ["pointerdown", true, true],
    ],
  );
  assert.ok(!added.some(([t]) => t.startsWith("touch")), "no finger is ever listened to");
  stop();
  assert.deepEqual(
    removed.map(([t, fn]) => [t, added.find((a) => a[0] === t)[1] === fn]),
    [
      ["wheel", true],
      ["pointerdown", true],
    ],
  );
  assert.notEqual(P.startScrollPassThrough(doc), stop, "let go of, it starts afresh");
});

test("an inline view's frame hands its unused wheels to the app; full screen's never does", () => {
  const spec = { id: "v1", html: "<p>hi</p>", height: 200 };
  const inline = V.viewPage(spec, null, "tok", false, false, true);
  const full = V.viewPage(spec, null, "tok", false, false, false);
  assert.match(inline, /addEventListener\("wheel"/);
  assert.match(inline, /post\(\{ t: "wheel", dx: e\.deltaX, dy, mode: e\.deltaMode \}\)/);
  assert.match(inline, /\{ passive: false \}/);
  assert.doesNotMatch(full, /addEventListener\("wheel"/);
  for (const page of [inline, full]) assert.match(page, /html,body\{overscroll-behavior-y:auto\}/);
});

test("a frame's wheel is read only when whole and finite, and held to the most", () => {
  assert.deepEqual(V.readMessage({ t: "wheel", dy: 120, mode: 0 }), { t: "wheel", dy: 120, mode: 0 });
  assert.deepEqual(V.readMessage({ t: "wheel", dy: -3, mode: 1 }), { t: "wheel", dy: -3, mode: 1 });
  assert.deepEqual(V.readMessage({ t: "wheel", dy: 1e12, mode: 0 }), { t: "wheel", dy: V.WHEEL_MOST, mode: 0 });
  for (const bad of [{ dy: Number.NaN, mode: 0 }, { dy: Infinity, mode: 0 }, { dy: 0, mode: 0 }, { dy: "120", mode: 0 }, { dy: 120, mode: 3 }, { dy: 120 }])
    assert.equal(V.readMessage({ t: "wheel", ...bad }), null, JSON.stringify(bad));
});

test("the app mounts it once and the thread reads a wheel handed on as its own", () => {
  const main = source("main.tsx");
  assert.match(main, /startViewport\(\);\n[\s\S]{0,400}const stopScrollPassThrough = startScrollPassThrough\(\);/);
  // The thread's reading of the reader's input (thread/follow.ts, drawn from Thread.tsx).
  const follow = source("thread/follow.ts");
  assert.match(follow, /const inner = \(e: Event, dir: number\) => \{\n\s+if \(isPassedThroughWheel\(e\)\) return false;/);
  // A job's output (jobs/outputFollow.ts): a wheel handed on to the thread over a Play's output never lets go of its end.
  const output = source("jobs/outputFollow.ts");
  assert.match(output, /import \{ isPassedThroughWheel \} from "\.\.\/shell\/scrollPassThrough";/);
  assert.match(output, /if \(e\.type === "wheel" && \(\(e as WheelEvent\)\.ctrlKey \|\| e\.defaultPrevented \|\| isPassedThroughWheel\(e\)\)\) return;/);
  const view = source("viz/HtmlView.tsx");
  // The wheel it forwards: the reader's own, once a frame (P2-2's own test above).
  assert.match(view, /if \(m\.t === "wheel"\) \{\n\s+if \(full\(\)\) return;/);
  assert.match(view, /viewPage\(spec\(\), props\.persist === false \? null : loadState\(props\.thread, spec\(\)\.id\), key, dark\(\), !!props\.fit, !full\(\)\)/);
});

// Layer A: inline boxes in a pane hand their vertical overscroll on; the panes, overlays and menus keep theirs.
test("boxes read in place in a pane hand their scroll on at their ends", () => {
  const rules = [
    ["design/asks-pages.css", ".pgr:not(.full) .pgr-c{", "overscroll-behavior-x:contain;overscroll-behavior-y:auto"],
    ["design/asks-blocks.css", ".ask .rbk-diff .pz-d,.ask .rbk-code .pz-d{", "overscroll-behavior-x:contain;overscroll-behavior-y:auto"],
    ["design/app.css", ".ask .pt>.chg{", "overscroll-behavior-y:auto"],
    ["design/app.css", ".th .ald-in dd{", "overscroll-behavior-y:auto"],
    ["design/app.css", ".th .ald-o{", "overscroll-behavior-y:auto"],
    ["design/r5a-core.css", ".brc .bre{", "overscroll-behavior-y:auto"],
    ["design/thread-tools.css", ".th .ald-cmd{", "overscroll-behavior-y:auto"],
    ["design/thread-tools.css", ".th .ald-lead{", "overscroll-behavior-y:auto"],
    ["design/thread-tools.css", ".th .tfail-o{", "overscroll-behavior-y:auto"],
    ["thread/search/search.css", ".tf-inline .tf-hits{", "overscroll-behavior-y:auto"],
    ["wiki/wiki.css", ".wk .wk-pv{", "overscroll-behavior-y:auto"],
    ["design/places.css", ".plc .pfls{", "overscroll-behavior-y:auto"],
    ["design/places2.css", ":is(.upa,.upr,.upw) .pfls{", "overscroll-behavior-y:auto"],
    // Fenced code (P1-1): it scrolls down past its own max-height (board9a.css), so it hands on at its ends, never clipped.
    ["design/app.css", ".th .pz-w [data-markdown=code-block] pre,.th .pz-w pre{", "overscroll-behavior-y:auto"],
    ["wiki/wiki.css", ".wk .wk-md.pz-w [data-markdown=code-block] pre{", "overscroll-behavior-y:auto"],
    ["design/r5a-work.css", ".s10e .ltx .pz-w pre{", "overscroll-behavior-y:auto"],
  ];
  for (const [file, sel, want] of rules) {
    const css = source(file);
    const at = css.indexOf(`\n${sel}`);
    assert.ok(at >= 0, `${file}: ${sel}`);
    const body = css.slice(at, css.indexOf("}", at));
    assert.ok(body.includes(want), `${file} ${sel} ${want}: ${body}`);
    assert.ok(!body.includes("overscroll-behavior:contain"), `${file} ${sel} no longer contains both ways`);
    assert.ok(!body.includes("overflow-y:hidden"), `${file} ${sel} never clips what it scrolls down`);
  }
  const fenced = source("design/structured-content.css");
  const fat = fenced.indexOf('\n.pz-w[data-markdown="root"] [data-markdown="code-block"] pre {');
  const fbody = fenced.slice(fat, fenced.indexOf("}", fat)).replace(/\s+/g, "");
  assert.ok(fat >= 0 && fbody.includes("overscroll-behavior-y:auto") && !fbody.includes("overflow-y:hidden"), fbody);
  // The panes themselves keep theirs.
  const app = source("design/app.css");
  assert.ok(app.includes(".app.r27>.th>.msgs{position:relative;min-height:0;overflow-y:auto;overscroll-behavior:contain;"));
  assert.ok(app.includes(".app.r27>.main{overflow-y:auto;overscroll-behavior:contain;"));
  // A pin read in place hands its file's scroll on; Expanded, Compare and a phone's sheet do not.
  const ask = source("asks/ask-view.css");
  const inline = '.akp-file:not([data-placement="compare"]):not([data-placement="fullpage"])';
  assert.ok(ask.includes(`${inline} :is(.dlv-canvas,.dlv-office-docwrap,.dla-long-scroll,.dla-media-v,.dlv-notes-scroll,.pdfe-thumbs,.dla-grid,.dla-md,.dla-code-host,.dla-diff,.dla-raw,.dla-plain,.dlva-rows){overscroll-behavior-y:auto}`));
  assert.ok(source("deliverables/deliverables.css").includes(".dlv-canvas{position:relative;min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;"), "elsewhere the canvas keeps its own");
  assert.ok(source("design/canvas.css").includes("[data-feed-scrolling] .vhv:not(.vfull) .vfr{pointer-events:none}"));
});

// Layer B: a box that scrolls sideways only says so for the other way too, never a box that scrolls a pixel down.
test("boxes that scroll sideways only never scroll down", () => {
  const rules = [
    ["design/canvas.css", ".vtbl .vts{"],
    ["design/canvas.css", ".cbc{"],
    ["design/structured-content.css", ".ab-ltw {"],
    ["design/unified.css", ".u-code-b {"],
    ["design/asks-blocks.css", ".rbk-code .pz-d{"],
    ["wiki/wiki.css", ".wk .wk-md.pz-w .pz-tw{"],
    ["design/r5a-work.css", ".s10e .ltx .pz-w [data-markdown=table]{"],
    ["deliverables/office/css/document.css", ".dlv-office-tablewrap{"],
    ["deliverables/adapters/adapters.css", ".dla-md-body .wk-blk-src{"],
  ];
  for (const [file, sel] of rules) {
    const css = source(file);
    const at = css.indexOf(`\n${sel}`);
    assert.ok(at >= 0, `${file}: ${sel}`);
    const body = css.slice(at, css.indexOf("}", at)).replace(/\s+/g, "");
    assert.ok(body.includes("overflow-x:auto;overflow-y:hidden"), `${file} ${sel}: ${body}`);
  }
});

// A pane's dead areas: a box with nothing to scroll that keeps its overscroll, and what stands beside the scroller.
test("a box with nothing to scroll that keeps its overscroll hands the wheel to the pane", () => {
  const msgs = pane();
  for (const ob of ["contain", "none"])
    for (const overflowY of ["auto", "scroll", "hidden"]) {
      const kept = box({ css: { overflowY, overflowX: "visible", overscrollBehaviorY: ob } }, msgs);
      const d = P.decide(wheel(box({}, kept)), env());
      assert.deepEqual({ kind: d.kind, pass: d.pass, feed: d.feed === msgs, beside: d.beside }, { kind: "feed", pass: true, feed: true, beside: undefined }, `${overflowY} ${ob}`);
    }
  assert.equal(P.decide(wheel(box({}, box({ css: { overflowY: "auto", overscrollBehaviorY: "auto" } }, msgs))), env()).pass, false, "one that hands it on is left to the browser");
  assert.equal(P.decide(wheel(box({}, box({ css: { overflowY: "visible", overscrollBehaviorY: "contain" } }, msgs))), env()).pass, false, "one that is no scroller says nothing");
});

test("Settings: a page's body with nothing to scroll is passed over for the pane that has; one that scrolls is the pane", () => {
  const main = pane();
  const short = box({ feed: true, css: { overflowY: "auto", overscrollBehaviorY: "contain" } }, main);
  const d = P.decide(wheel(box({}, short)), env());
  assert.equal(d.feed, main);
  assert.equal(d.pass, true);
  const still = box({ feed: true, css: { overflowY: "auto" } });
  const body = pane({ parentElement: still });
  assert.equal(P.decide(wheel(box({}, body)), env()).feed, body);
});

test("beside a pane's scroller: its bar, its composer and its margin scroll it, and it is told", () => {
  const feed = pane();
  const host = box({ host: true });
  const beside = env({ feedIn: (el) => (el.host ? feed : undefined), ownWheel: (el) => !!el.own });
  const bar = box({}, box({}, host));
  assert.deepEqual(P.decide(wheel(bar), beside), { kind: "feed", feed, pass: true, dy: 100, beside: true });
  assert.equal(P.decide(wheel(box({}, box({ css: { overflowY: "auto", overscrollBehaviorY: "contain" } }, host))), beside).feed, feed, "a tree with nothing to scroll");
  assert.equal(P.decide(wheel(box({}, output(host))), beside), null, "a draft or a tree that scrolls keeps its wheel");
  assert.equal(P.decide(wheel(box({}, output(host, 200))), beside), null, "at its end too");
  assert.equal(P.decide(wheel(box({}, box({ contained: true }, host))), beside), null, "an overlay over it");
  assert.equal(P.decide(wheel(box({}, box({ own: true }, host))), beside), null, "a file's own zoom, a terminal");
  assert.equal(P.decide(wheel(bar, { deltaX: 100, deltaY: 40 }), beside), null, "a sideways wheel");
  assert.equal(P.decide(wheel(bar, { ctrlKey: true }), beside), null, "a pinch");
  assert.equal(P.decide(wheel(bar, { cancelable: false }), beside), null, "a gesture the browser has given away");
  assert.equal(P.decide(wheel(box({})), beside), null, "outside any pane (the sidebar)");
  assert.equal(P.decide(wheel(bar), env({ feedIn: (el) => (el.host ? null : undefined) })), null, "a pane with two that scroll, or none");
  feed.scrollTop = 0;
  assert.equal(P.decide(wheel(bar, { deltaY: -100 }), beside), null, "no room that way");
  const latch = { kind: null, feed: null };
  assert.deepEqual(P.wheelStep(latch, true, () => ({ kind: "feed", feed, pass: true, dy: 40, beside: true })).take, { feed, dy: 40, beside: true });
});

test("Settings' pages and a project's settings never keep a wheel or a drag from their pane, on any frame", () => {
  const css = source("design/unified.css");
  assert.match(css, /\n:is\(\.us-page, \.us-main > \.pjp\) > \.u-body \{\s*overscroll-behavior: auto;\s*\}/);
  assert.match(css, /\n\.u-body \{[^}]*overscroll-behavior: contain;/, "every other page's body keeps its own");
});
