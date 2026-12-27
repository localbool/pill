// Where a list opened from and gone back to is put (`shell/listScroll.ts`), on a page made up: only a step back (or
// forward) onto the entry it was left on finds it there; a row meant to be seen wins over the place kept, whatever the
// list's length by then; another hub's lists are other lists. The real app: `swipe-back-fidelity-browser.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// ------------------------------------------------------------- a page made up

const frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
globalThis.cancelAnimationFrame = (id) => void (frames[id - 1] = () => {});
const frame = () => frames.splice(0).forEach((f) => f());
/** Every size watch there is: told by hand, as the browser tells one after layout and before it paints. */
const watches = new Set();
globalThis.ResizeObserver = class {
  constructor(fn) {
    this.fn = fn;
  }
  observe() {
    watches.add(this);
  }
  disconnect() {
    watches.delete(this);
  }
};
const resized = () => [...watches].forEach((w) => w.fn());
globalThis.getComputedStyle = (e) => ({ overflowY: e.overflowY ?? "visible" });
const target = () => {
  const on = {};
  return {
    addEventListener: (t, fn) => (on[t] ??= new Set()).add(fn),
    removeEventListener: (t, fn) => on[t]?.delete(fn),
    fire: (t, e = {}) => [...(on[t] ?? [])].forEach((f) => f({ type: t, ...e })),
  };
};
globalThis.window = Object.assign(target(), {});
globalThis.document = { activeElement: null };
/** The browser's history: the entry it stands on, by name where it names them (`named`), the address shown there, whether a press came since its last step, and how often each entry was written over. */
const history = { at: "a", ahead: 0, stepped: 0, named: true, shown: "", pressed: false, over: new Map() };
Object.defineProperty(globalThis, "navigation", { configurable: true, get: () => (history.named ? { currentEntry: { key: history.at, index: 0 }, entries: () => [{ key: history.at }] } : undefined) });
globalThis.__route = { place: () => ({ shown: history.shown }), stepAhead: () => history.ahead, lastTraversalAt: () => history.stepped, pressedSinceStep: () => history.pressed, timesWrittenOver: (e) => history.over.get(e) ?? 0 };
globalThis.__cleanups = [];
/** Each list's effects, run by hand as the framework runs them: once the page is drawn, before the turn's microtasks end. */
globalThis.__effects = [];
const effects = () => globalThis.__effects.forEach((f) => f());

const [L, H] = await loadMany(["shell/listScroll", "shell/hubSwitch"], {
  "solid-js": "const createEffect = (read, fn) => globalThis.__effects.push(() => fn(read())), onCleanup = (fn) => globalThis.__cleanups.push(fn), untrack = (fn) => fn();",
  "../route": "const { place, stepAhead, lastTraversalAt, pressedSinceStep, timesWrittenOver } = globalThis.__route;",
  "../sync": "const lineDown = () => false;",
  "./swipePeek": "const peeking = () => false;",
  "./window": "const scrollerOf = () => null;",
});

/** A list 500 tall holding `n` rows of 50, `above` px of something else over them. */
function listOf(n, above = 0) {
  const el = Object.assign(target(), {
    overflowY: "auto",
    isConnected: true,
    clientWidth: 800,
    clientHeight: 500,
    scrollWidth: 800,
    scrollLeft: 0,
    n,
    above,
    top: 0,
    children: [],
    style: { getPropertyValue: () => "", setProperty() {}, removeProperty() {} },
    get scrollHeight() {
      return Math.max(500, this.above + this.n * 50);
    },
    get scrollTop() {
      return Math.min(this.top, this.scrollHeight - 500);
    },
    set scrollTop(v) {
      this.top = Math.max(0, Math.min(v, this.scrollHeight - 500));
    },
    getBoundingClientRect: () => ({ top: 0, bottom: 500, height: 500 }),
    contains: (x) => x === el || x?.list === el,
    querySelector: () => null,
  });
  el.row = (i) => {
    const row = { list: el, isConnected: true, closest: () => row };
    row.getBoundingClientRect = () => ({ top: el.above + i * 50 - el.scrollTop, bottom: el.above + (i + 1) * 50 - el.scrollTop, height: 50 });
    row.scrollIntoView = () => {
      const r = row.getBoundingClientRect();
      if (r.top < 0) el.scrollTop += r.top;
      else if (r.bottom > 500) el.scrollTop += r.bottom - 500;
    };
    return row;
  };
  return el;
}
const turn = () => new Promise((r) => setTimeout(r));
/** A screen drawn with its list: what it kept, and how it is left. */
async function drawn(key, el) {
  const kept = L.keepListScroll(key);
  const clean = globalThis.__cleanups.splice(0);
  kept(el);
  await turn();
  return {
    kept,
    leave: () => {
      el.isConnected = false;
      clean.forEach((f) => f());
      globalThis.document.activeElement = null;
    },
  };
}
/** A screen opened by a press on an entry of its own, written over the entry `at`, or stepped back (or on) to just now. */
const pressed = (at) => Object.assign(history, { at, pressed: true });
const writtenOver = (at) => (history.over.set(at, (history.over.get(at) ?? 0) + 1), pressed(at));
const stepped = (at) => Object.assign(history, { at, pressed: false, stepped: Date.now() - 10 });
const scrolled = (el, top) => ((el.scrollTop = top), window.fire("wheel"), el.fire("scroll"));

// ------------------------------------------------------------- opened afresh, or come back to

test("come back to by the entry it was left on, never by the clock where the browser names its entries", () => {
  const now = 10_000;
  const on = (...e) => ({ on: new Set(e) });
  assert.equal(L.comeBackTo(undefined, "a", now, now), false, "never left");
  assert.equal(L.comeBackTo(on("a", "b"), "b", 0, now), true, "any entry it stood on, however long after");
  assert.equal(L.comeBackTo(on("a"), "c", now, now), false, "a press on its link, even at once after a Back");
  assert.equal(L.comeBackTo(on(), null, now - 100, now), true, "no names: just stepped");
  assert.equal(L.comeBackTo(on(), null, 0, now), false, "no names, no step");
});

test("a step back finds the list where it was left; opened afresh it is at its top, and what was kept is gone", async () => {
  history.at = "a";
  const one = listOf(60);
  const first = await drawn("needs p", one);
  assert.equal(first.kept.back(), false);
  scrolled(one, 1200);
  history.at = "ask";
  first.leave();
  // Back's screen is put up before the browser lands on its entry: read ahead of it.
  history.at = "a";
  const two = listOf(60);
  const second = await drawn("needs p", two);
  assert.equal(second.kept.back(), true);
  assert.equal(two.scrollTop, 1200);
  second.leave();
  // The dock's tab: an entry of its own.
  history.at = "c";
  const three = listOf(62);
  const third = await drawn("needs p", three);
  assert.deepEqual([third.kept.back(), three.scrollTop], [false, 0], "at the top, the new rows in view");
  resized();
  assert.equal(three.scrollTop, 0, "nothing kept of it, at any width");
  third.leave();
  history.at = "a";
  const four = listOf(62);
  assert.equal((await drawn("needs p", four)).kept.back(), false, "and the entry it was left on before says nothing any more");
  assert.equal(four.scrollTop, 0);
});

for (const named of [true, false]) {
  test(`a phone's root: come back to from what it opened it is where it was left; pressed, it is at its top, though written over that very entry (${named ? "entries named" : "by the clock"})`, async () => {
    const key = `needs root ${named}`;
    Object.assign(history, { named, stepped: 0 });
    writtenOver("root");
    try {
      const one = listOf(60);
      const first = await drawn(key, one);
      scrolled(one, 1200);
      pressed("ask");
      first.leave();
      stepped("root");
      const two = listOf(60);
      const second = await drawn(key, two);
      assert.deepEqual([second.kept.back(), two.scrollTop], [true, 1200], "Back");
      // The dock's tab from the ask, at once after that Back: the same entry, written over.
      second.leave();
      writtenOver("root");
      const three = listOf(60);
      const third = await drawn(key, three);
      assert.deepEqual([third.kept.back(), three.scrollTop], [false, 0], "pressed");
      // And in that stack, Back finds it again.
      scrolled(three, 700);
      pressed("ask 2");
      third.leave();
      stepped("root");
      const four = listOf(60);
      assert.deepEqual([(await drawn(key, four)).kept.back(), four.scrollTop], [true, 700], "Back, in the new stack");
    } finally {
      Object.assign(history, { named: true, stepped: 0, pressed: false });
    }
  });

  test(`a list left on an entry no press wrote over is come back to, whatever root was opened since (${named ? "entries named" : "by the clock"})`, async () => {
    const key = `outcome over ${named}`;
    Object.assign(history, { named, stepped: 0 });
    pressed("outcome");
    try {
      const one = listOf(60);
      const first = await drawn(key, one);
      scrolled(one, 900);
      writtenOver("base");
      first.leave();
      stepped("outcome");
      const two = listOf(60);
      assert.deepEqual([(await drawn(key, two)).kept.back(), two.scrollTop], [true, 900], "the browser's Forward");
    } finally {
      Object.assign(history, { named: true, stepped: 0, pressed: false });
    }
  });

  test(`the Inbox of All, a project's written over it, then All's again: at its top; the project's, back from its ask, where it was (${named ? "entries named" : "by the clock"})`, async () => {
    const [all, one] = [`needs all ${named}`, `needs one ${named}`];
    // Just stepped back to, so the clock alone would say each of these is come back to.
    Object.assign(history, { named });
    stepped("inbox");
    try {
      const a = listOf(60);
      const home = await drawn(all, a);
      scrolled(a, 1200);
      writtenOver("inbox");
      home.leave();
      const b = listOf(60);
      const project = await drawn(one, b);
      assert.deepEqual([project.kept.back(), b.scrollTop], [false, 0]);
      scrolled(b, 600);
      pressed("ask");
      project.leave();
      stepped("inbox");
      const c = listOf(60);
      const again = await drawn(one, c);
      assert.deepEqual([again.kept.back(), c.scrollTop], [true, 600], "Back from its ask");
      writtenOver("inbox");
      again.leave();
      const d = listOf(60);
      assert.deepEqual([(await drawn(all, d)).kept.back(), d.scrollTop], [false, 0], "picked again");
    } finally {
      Object.assign(history, { named: true, stepped: 0, pressed: false });
    }
  });
}

// ------------------------------------------------------------- let go of: what the screen says stands above its rows

test("dropped as it is come back to: at its top, before its list is in the page or once it is held where it was, and nothing puts it back", async () => {
  for (const when of ["before", "held"]) {
    const key = `needs clear ${when}`;
    history.at = key;
    const one = listOf(60);
    const first = await drawn(key, one);
    scrolled(one, 1200);
    first.leave();
    const two = listOf(59);
    const kept = L.keepListScroll(key);
    globalThis.__cleanups.splice(0);
    assert.equal(kept.back(), true);
    kept(two);
    if (when === "before") kept.drop();
    await turn();
    if (when === "held") {
      assert.equal(two.scrollTop, 1200, "held where it was left");
      kept.drop();
    }
    assert.deepEqual([kept.back(), two.scrollTop], [false, 0], when);
    // Its rows still coming in, and the frames after.
    two.n = 70;
    resized();
    for (let i = 0; i < 8; i++) frame();
    two.clientWidth = 700;
    resized();
    assert.equal(two.scrollTop, 0, `${when}: the hold is over, at any width`);
    // From here it is kept as any list: scrolled, opened from, come back to.
    scrolled(two, 300);
    two.isConnected = false;
    const three = listOf(70);
    three.clientWidth = 700;
    assert.deepEqual([(await drawn(key, three)).kept.back(), three.scrollTop], [true, 300]);
  }
});

test("dropped while it is on screen, scrolled by hand: at its top, and left there; a row given the keyboard before says nothing any more", async () => {
  history.at = "drop on screen";
  const el = listOf(60);
  const { kept } = await drawn("needs on screen", el);
  scrolled(el, 1200);
  globalThis.document.activeElement = el.row(30);
  el.fire("focusin");
  globalThis.document.activeElement = null;
  kept.drop();
  assert.equal(el.scrollTop, 0);
  el.clientWidth = 400;
  resized();
  assert.equal(el.scrollTop, 0);
});

test("dropped to show something under the rows: at its top where that is in view, else down by the least that shows it, and that is the place kept", async () => {
  for (const when of ["before", "on screen"]) {
    for (const [rows, at] of [[6, 0], [14, 250]]) {
      const key = `needs show ${when} ${rows}`;
      history.at = key;
      const el = listOf(rows + 6);
      const kept = L.keepListScroll(key);
      const clean = globalThis.__cleanups.splice(0);
      kept(el);
      // The row meant to be seen by its keyboard never wins over it.
      globalThis.document.activeElement = el.row(0);
      let there = el.row(rows);
      const drop = () => kept.drop(() => there);
      if (when === "before") drop();
      await turn();
      if (when === "on screen") {
        scrolled(el, 300);
        drop();
      }
      const tag = `${when}, ${rows} rows over it`;
      assert.equal(el.scrollTop, at, tag);
      // Another row over it, a beat after: still all of it, and not a pixel more.
      el.n++;
      there = el.row(rows + 1);
      resized();
      const then = at ? at + 50 : 0;
      assert.equal(el.scrollTop, then, `${tag}: one more`);
      // Another width, as what stood beside the list goes: the same.
      el.clientWidth = 700;
      resized();
      assert.equal(el.scrollTop, then, `${tag}: at another width`);
      // A press elsewhere ends it with no scroll, and Back finds the list there.
      window.fire("pointerdown");
      el.isConnected = false;
      clean.forEach((f) => f());
      globalThis.document.activeElement = null;
      const two = listOf(rows + 7);
      two.clientWidth = 700;
      const again = await drawn(key, two);
      assert.deepEqual([again.kept.back(), two.scrollTop], [true, then], `${tag}: come back to`);
      again.leave();
    }
  }
});

test("dropped as it comes back into sight, before its size is told: what it is to show is in view, and kept", async () => {
  history.at = "show again";
  const el = listOf(40);
  const { kept, leave } = await drawn("needs show again", el);
  el.clientWidth = 0;
  resized();
  el.top = 0;
  el.clientWidth = 700;
  const it = el.row(20);
  kept.drop(() => it);
  assert.equal(el.scrollTop, 550);
  resized();
  assert.equal(el.scrollTop, 550, "told its size");
  window.fire("pointerdown");
  leave();
  const two = listOf(40);
  two.clientWidth = 700;
  assert.deepEqual([(await drawn("needs show again", two)).kept.back(), two.scrollTop], [true, 550]);
});

test("shown what it was dropped for, a list a hand scrolls is the hand's", async () => {
  history.at = "show then hand";
  const el = listOf(40);
  const { kept, leave } = await drawn("needs show hand", el);
  const it = el.row(20);
  kept.drop(() => it);
  assert.equal(el.scrollTop, 550);
  scrolled(el, 100);
  el.n++;
  resized();
  el.clientWidth = 700;
  resized();
  assert.equal(el.scrollTop, 100);
  leave();
});

test("a list drawn again by a screen that stayed (a task closed over its outcome) is read afresh by where it is", async () => {
  history.at = "o";
  const one = listOf(60);
  const { kept } = await drawn("outcome x", one);
  scrolled(one, 900);
  one.isConnected = false;
  const back = listOf(60);
  kept(back);
  await turn();
  assert.deepEqual([kept.back(), back.scrollTop], [true, 900], "Back onto its entry");
  back.isConnected = false;
  history.at = "task";
  effects();
  history.at = "pressed";
  const fresh = listOf(60);
  kept(fresh);
  // The place's own effect runs before the list is taken up: the entry it is pressed on to is not one it was left on.
  effects();
  await turn();
  assert.deepEqual([kept.back(), fresh.scrollTop], [false, 0], "its row pressed in the sidebar");
});

for (const named of [true, false]) {
  test(`a list two steps back, its screen made again on the task between, is where it was left; opened afresh, at its top (${named ? "entries named" : "by the clock"})`, async () => {
    const key = `outcome deep ${named}`;
    /** On to an entry: pressed (the last step long ago), or stepped back to just now. */
    const on = (at, shown, stepped) => Object.assign(history, { at, shown, pressed: !stepped, stepped: Date.now() - (stepped ? 10 : 5000) });
    /** The outcome's screen made on an entry its task is open on: no list of it in the page. */
    const made = async () => {
      const kept = L.keepListScroll(key);
      const clean = globalThis.__cleanups.splice(0);
      await turn();
      effects();
      return { kept, leave: () => clean.forEach((f) => f()) };
    };
    const list = async (kept) => {
      const el = listOf(60);
      kept(el);
      await turn();
      return el;
    };
    history.named = named;
    try {
      // The list scrolled, a task opened from it in its place, then the task's thread.
      on("o", "list", false);
      const one = listOf(60);
      const first = await drawn(key, one);
      scrolled(one, 900);
      one.isConnected = false;
      on("t", "task", false);
      effects();
      first.leave();
      on("h", "thread", false);
      // Back, and Back.
      on("t", "task", true);
      const second = await made();
      on("o", "list", true);
      const two = await list(second.kept);
      assert.deepEqual([second.kept.back(), two.scrollTop], [true, 900], "Back from the thread, then from the task");
      // Again as far as the task: its outcome pressed from there is another entry.
      two.isConnected = false;
      on("t2", "task", false);
      second.leave();
      on("t2", "task", true);
      const third = await made();
      on("p", "list", false);
      const three = await list(third.kept);
      assert.deepEqual([third.kept.back(), three.scrollTop], [false, 0], "pressed over the task come back to");
      // Left scrolled once more; one of its tasks opened by a link, and the list written over it.
      scrolled(three, 900);
      three.isConnected = false;
      third.leave();
      on("l", "task", false);
      const fourth = await made();
      on("l", "list", false);
      const four = await list(fourth.kept);
      assert.deepEqual([fourth.kept.back(), four.scrollTop], [false, 0], "over a linked task");
      // Left scrolled once more, and opened directly.
      scrolled(four, 900);
      four.isConnected = false;
      fourth.leave();
      on("d", "list", false);
      const five = listOf(60);
      const fifth = await drawn(key, five);
      assert.deepEqual([fifth.kept.back(), five.scrollTop], [false, 0], "directly");
      // One step back, its screen made with its list.
      scrolled(five, 900);
      fifth.leave();
      on("d", "list", true);
      const six = listOf(60);
      assert.deepEqual([(await drawn(key, six)).kept.back(), six.scrollTop], [true, 900], "Back from what was opened from it");
    } finally {
      Object.assign(history, { named: true, shown: "", stepped: 0, pressed: false });
    }
  });
}

test("the phone's list for the desktop's, on the page together for a moment, is the same visit", async () => {
  history.at = "w";
  const wide = listOf(60);
  const { kept } = await drawn("runs w", wide);
  scrolled(wide, 700);
  history.at = "unnamed";
  const narrow = listOf(60);
  narrow.clientWidth = 390;
  kept(narrow);
  await turn();
  assert.equal(narrow.scrollTop, 700);
});

test("a list that stays while what it opened stands beside it is left on every entry it stands on", async () => {
  history.at = "beside";
  const el = listOf(60);
  await drawn("needs beside", el);
  scrolled(el, 500);
  history.at = "beside, an ask open";
  effects();
  history.at = "elsewhere";
  el.isConnected = false;
  history.at = "beside, an ask open";
  const again = listOf(60);
  const { kept } = await drawn("needs beside", again);
  assert.deepEqual([kept.back(), again.scrollTop], [true, 500]);
});

test("drawn before the screen it takes the place of has gone, it finds its width a moment later: still coming in, its row in view throughout", async () => {
  history.at = "t";
  const one = listOf(60, 700);
  const first = await drawn("needs t", one);
  scrolled(one, 1200);
  first.leave();
  const two = listOf(60, 0);
  two.clientWidth = 417;
  await drawn("needs t", two);
  two.clientWidth = 800;
  resized();
  const row = two.row(14);
  globalThis.document.activeElement = row;
  two.fire("focusin");
  assert.equal(two.scrollTop, 700, "in view, reckoned on a list with nothing yet above its rows");
  // What stands above comes in: the place it was left is right again, and the row is in view there.
  two.above = 700;
  resized();
  assert.equal(two.scrollTop, 1200);
  globalThis.document.activeElement = null;
});

test("a row given the keyboard stays in view as the list is wide again, however late that comes, until a hand scrolls the list", async () => {
  for (const hand of [false, true]) {
    const key = `needs late ${hand}`;
    history.at = key;
    const el = listOf(60);
    await drawn(key, el);
    // Scrolled by hand while an ask stands beside it: nothing is kept for the wide list.
    el.clientWidth = 400;
    resized();
    scrolled(el, 200);
    el.fire("wheel");
    const row = el.row(33);
    globalThis.document.activeElement = row;
    el.fire("focusin");
    if (hand) el.fire("wheel");
    const real = performance.now;
    performance.now = () => real.call(performance) + 5000;
    el.clientWidth = 800;
    resized();
    performance.now = real;
    const r = row.getBoundingClientRect();
    assert.equal(r.top >= 0 && r.bottom <= 500, !hand, hand ? "left where the hand put it" : "in view, five seconds on");
    globalThis.document.activeElement = null;
  }
});

test("another hub's lists are other lists", async () => {
  history.at = "h";
  const one = listOf(60);
  const first = await drawn("needs ", one);
  scrolled(one, 800);
  first.leave();
  H.hubSwitched();
  const two = listOf(60);
  const second = await drawn("needs ", two);
  assert.deepEqual([second.kept.back(), two.scrollTop], [false, 0]);
});

// ------------------------------------------------------------- the row meant

for (const [what, n] of [["as long", 60], ["an ask answered meanwhile", 59], ["a notice come meanwhile", 61]]) {
  test(`come back to, ${what}: the row the screen gives the keyboard is in view at once, and stays so as the rest comes in above it`, async () => {
    const key = `needs ${what}`;
    history.at = "r";
    const one = listOf(60, 300);
    const first = await drawn(key, one);
    scrolled(one, 450);
    first.leave();
    // Drawn first without what stands above its rows.
    const two = listOf(n, 0);
    await drawn(key, two);
    assert.equal(two.scrollTop, 450, "held where it was left until a row is meant");
    const row = two.row(40);
    globalThis.document.activeElement = row;
    two.fire("focusin");
    const shown = () => {
      const r = row.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= 500;
    };
    assert.ok(shown(), "in the same turn");
    // The rest of it comes in, over it.
    two.above = 300;
    resized();
    assert.ok(shown(), "before that frame is painted");
    // Its keyboard gone to nothing: still the row it is held for.
    globalThis.document.activeElement = null;
    two.above = 350;
    resized();
    assert.ok(shown());
    for (let i = 0; i < 8; i++) frame();
    two.fire("scroll");
    assert.ok(shown(), "and nothing takes it back later");
  });
}

test("a list still coming in puts right a scroll no hand made; still for a few frames, it is believed; a hand always is", async () => {
  history.at = "s";
  const one = listOf(60);
  const first = await drawn("needs s", one);
  scrolled(one, 600);
  first.leave();
  const two = listOf(50);
  await drawn("needs s", two);
  two.scrollTop = 100;
  two.fire("scroll");
  assert.equal(two.scrollTop, 600, "reckoned on a list half in");
  // Never as long as it was, as one ask was answered: its length is still, and that is enough.
  for (let i = 0; i < L.STILL_FRAMES; i++) frame();
  two.scrollTop = 100;
  two.fire("scroll");
  assert.equal(two.scrollTop, 100, "moved on purpose");
  resized();
  assert.equal(two.scrollTop, 100, "and let go of");
});

test("the list wide again beside nothing: the row its ask closed on is in view at once, whatever its length, and the hold is over", async () => {
  history.at = "b";
  const el = listOf(60);
  const { kept } = await drawn("needs b", el);
  assert.equal(kept.back(), false);
  scrolled(el, 300);
  // An ask opened beside it: narrower, stepped far down, one answered on the way.
  el.clientWidth = 400;
  resized();
  el.scrollTop = 1500;
  el.fire("scroll");
  el.n = 59;
  resized();
  const row = el.row(33);
  globalThis.document.activeElement = row;
  el.fire("focusin");
  el.clientWidth = 800;
  resized();
  const at = el.scrollTop;
  const r = row.getBoundingClientRect();
  assert.ok(r.top >= 0 && r.bottom <= 500, `in view as it is wide again: ${JSON.stringify(r)}`);
  el.n = 58;
  resized();
  assert.equal(el.scrollTop, at, "no later jump");
  globalThis.document.activeElement = null;
});
