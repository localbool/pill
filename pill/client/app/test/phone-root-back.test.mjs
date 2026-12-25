// A phone's Back is bounded by its roots (waves/active #62368): Home, a project's list, the Inbox and what More opens
// have nothing behind them, whatever was opened before; a screen pushed from one goes back the way it came (a list to its
// detail, or a jump across the app) and stops at that root. A desktop and an iPad keep the whole session's stack. The
// real `route.ts` over a browser history stood in for, whose steps land at once or, as a browser's do, later.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");

const writes = [];
let listeners = {};
let stack = [{ state: null, url: "#/" }];
let at = 0;
let narrow = true;
/** Steps asked and not landed, while `slow`. */
let slow = false;
let asked = [];
globalThis.location = { hash: "#/" };
const tell = (type) => (listeners[type] ?? []).forEach((f) => f());
const moveTo = (i) => {
  // Past either end a browser stays where it is.
  if (i < 0 || i >= stack.length) return;
  at = i;
  globalThis.location.hash = stack[at].url;
  tell("popstate");
  tell("hashchange");
};
globalThis.history = {
  get state() {
    return stack[at].state;
  },
  get length() {
    return stack.length;
  },
  pushState: (s, _t, url) => {
    writes.push(["push", url]);
    stack.splice(at + 1, Infinity, { state: s, url });
    at = stack.length - 1;
    globalThis.location.hash = url;
  },
  replaceState: (s, _t, url) => {
    writes.push(["replace", url]);
    stack[at] = { state: s, url };
    globalThis.location.hash = url;
  },
  go: (n) => {
    writes.push(["go", n]);
    if (slow) asked.push(n);
    else moveTo(at + n);
  },
};
/** The next step asked lands. */
const land = () => {
  moveTo(at + asked.shift());
  flush();
};
globalThis.window = {
  matchMedia: (q) => ({
    get matches() {
      return q.includes("max-width") && narrow;
    },
    addEventListener() {},
  }),
  addEventListener: (type, f) => (listeners[type] ??= []).push(f),
};
globalThis.performance ??= { now: () => 0 };
const { flush } = await import(import.meta.resolve("solid-js"));

const STUBS = {
  "./sync": "const the = () => ({ view() {} }), warm = () => {};",
  "../sync": "const the = () => ({ row: () => null, list: () => undefined });",
};
/** The router loaded afresh at `hash`, on a phone unless `wide`, with no history of its own. */
async function opened(hash, { wide = false } = {}) {
  listeners = {};
  narrow = !wide;
  slow = false;
  asked = [];
  stack = [{ state: null, url: hash }];
  at = 0;
  globalThis.location.hash = hash;
  const [R, D, T] = await loadMany(["route", "shell/dock", "terminal/offered"], STUBS);
  writes.length = 0;
  return { R, D, T };
}
/** The window made a phone's or a desktop's, as one narrowed beside another app. */
const resized = (phone) => {
  narrow = phone;
  tell("resize");
  flush();
};
const P = (project, screen) => ({ project, screen });
const go = (R, ...places) => {
  for (const p of places) {
    R.go(p);
    flush();
  }
};
const back = (R) => {
  const went = R.back();
  flush();
  return went;
};
const urls = () => stack.slice(0, at + 1).map((e) => e.url);

const HOME = P(null, { kind: "none" });
const LIST = P("prj_1", { kind: "none" });
const INBOX = P(null, { kind: "needs" });
const TA = P("prj_1", { kind: "thread", id: "thr_a" });
const TB = P("prj_2", { kind: "thread", id: "thr_b" });

/** The eleven roots of the spec, Files with a machine picked beside Files itself. */
const ROOTS = {
  "Home": HOME,
  "a project's list": LIST,
  "the Inbox": INBOX,
  "a project's Inbox": P("prj_1", { kind: "needs" }),
  "Home's Overview": P(null, { kind: "overview" }),
  "the Assistant": P(null, { kind: "assistant", tab: "approved" }),
  "Home's Routines": P(null, { kind: "runs" }),
  "Files": P(null, { kind: "files" }),
  "Files on a machine": P(null, { kind: "files", node: "nod_1" }),
  "Usage": P(null, { kind: "usage" }),
  "Home's Views": P(null, { kind: "views" }),
  "Settings": P(null, { kind: "settings-page" }),
};
/** Each pushed screen, and the root (or the screen) one Back from it opened cold goes up to. */
const PUSHED = {
  "a project's Overview": [P("prj_1", { kind: "overview" }), LIST],
  "a project's Routines": [P("prj_1", { kind: "runs" }), LIST],
  "a project's Wiki": [P("prj_1", { kind: "wiki" }), LIST],
  "a wiki folder": [P("prj_1", { kind: "wiki", folder: "ops" }), P("prj_1", { kind: "wiki" })],
  "a contact's Wiki": [P(null, { kind: "wiki", contact: "ctc_1" }), P(null, { kind: "assistant", tab: "approved", sel: "ctc_1" })],
  "Roles": [P("prj_1", { kind: "roles" }), LIST],
  "the Board": [P("prj_1", { kind: "board" }), LIST],
  "the Queue": [P("prj_1", { kind: "queue" }), LIST],
  "Agent Activity": [P("prj_1", { kind: "agent-discussions" }), LIST],
  "Deliverables": [P("prj_1", { kind: "deliverables" }), LIST],
  "a project's Views": [P("prj_1", { kind: "views" }), LIST],
  "an outcome": [P("prj_1", { kind: "outcome", id: "out_1" }), LIST],
  "a discussion": [TA, LIST],
  "a project's settings": [P(null, { kind: "settings-page", area: "projects", path: ["prj_1"] }), ROOTS.Settings],
  "a Home thread": [P(null, { kind: "thread", id: "thr_h" }), HOME],
  "the In-app chat": [P(null, { kind: "in-app" }), HOME],
  "a new thread": [P(null, { kind: "new" }), HOME],
  "a View": [P(null, { kind: "view", slug: "sales" }), ROOTS["Home's Views"]],
  "an ask": [P(null, { kind: "needs", ask: "ask_1" }), INBOX],
  "a project's ask": [P("prj_1", { kind: "needs", ask: "ask_1" }), ROOTS["a project's Inbox"]],
  "a notice": [P(null, { kind: "needs", notice: "ntc_1" }), INBOX],
  "a contact": [P(null, { kind: "assistant", tab: "approved", sel: "ctc_1" }), ROOTS["the Assistant"]],
  "a routine": [P(null, { kind: "runs", id: "rtn_1" }), ROOTS["Home's Routines"]],
  "a folder": [P(null, { kind: "files", node: "nod_1", path: "src" }), ROOTS["Files on a machine"]],
  "a file expanded": [P(null, { kind: "files", node: "nod_1", path: "src/a.ts", view: "expanded" }), P(null, { kind: "files", node: "nod_1", path: "src/a.ts" })],
  "a Settings area": [P(null, { kind: "settings-page", area: "models" }), ROOTS.Settings],
};

test("isRoot: the eleven roots, and every pushed screen none", async () => {
  const { isRoot } = await load("shell/dock");
  for (const [name, p] of Object.entries(ROOTS)) assert.equal(isRoot(p), true, name);
  for (const [name, [p]] of Object.entries(PUSHED)) assert.equal(isRoot(p), false, name);
});

test("no root of a phone has a Back, whatever was opened before it, nor anything behind it in the browser", async () => {
  for (const [name, root] of Object.entries(ROOTS)) {
    const { R } = await opened("#/p/prj_2/t/thr_0");
    go(R, TA, P(null, { kind: "needs", ask: "ask_1" }), TB);
    assert.equal(R.canGoBack(), true, `${name}: from a thread there is a Back`);
    go(R, root);
    assert.equal(location.hash, R.hashOf(root), name);
    assert.deepEqual(urls(), [R.hashOf(root)], `${name}: the browser has nothing behind it`);
    assert.equal(R.canGoBack(), false, `${name}: no swipe back`);
    assert.equal(R.canGoBackHistory(), false, name);
    assert.equal(R.canGoForwardHistory(), false, name);
    assert.deepEqual([R.backTarget(), R.previousPlace()], [null, null], name);
    writes.length = 0;
    assert.equal(R.back(), false, `${name}: Android's Back is the device's`);
    assert.equal(R.goBack(HOME), false, `${name}: a fallback is no way off it either`);
    flush();
    assert.deepEqual([writes, location.hash], [[], R.hashOf(root)], `${name}: nothing moved`);
  }
});

test("switching between roots writes over the one entry: the history never grows", async () => {
  const { R } = await opened("#/");
  for (let i = 0; i < 3; i++) go(R, ...Object.values(ROOTS));
  assert.equal(stack.length, 1);
  assert.ok(writes.every(([how]) => how === "replace"), JSON.stringify(writes));
  assert.equal(R.canGoBack(), false);
});

test("a pushed screen opened cold climbs, written over in place, and stops at its root", async () => {
  const { isRoot } = await load("shell/dock");
  for (const [name, [p, up]] of Object.entries(PUSHED)) {
    const { R } = await opened("#/");
    const cold = await opened(R.hashOf(p));
    assert.deepEqual(cold.R.backTarget(), up, name);
    assert.equal(back(cold.R), true, name);
    assert.equal(location.hash, cold.R.hashOf(up), name);
    let climbs = 1;
    while (back(cold.R)) assert.ok(++climbs < 8, `${name}: Back never stops`);
    assert.ok(isRoot(cold.R.place()), `${name}: stops at ${location.hash}`);
    assert.equal(stack.length, 1, `${name}: never a second entry`);
  }
});

test("down a hierarchy and back up it: each step the screen it was opened from, then the root", async () => {
  const { R } = await opened("#/");
  const out = P("prj_1", { kind: "outcome", id: "out_1" });
  const task = P("prj_1", { kind: "outcome", id: "out_1", item: "itm_1" });
  go(R, INBOX, LIST, out, task);
  assert.deepEqual(urls(), [LIST, out, task].map(R.hashOf), "from the project's list down");
  for (const want of [out, LIST]) {
    assert.equal(back(R), true);
    assert.deepEqual(R.place(), want);
  }
  assert.equal(back(R), false);
});

test("a jump returns where it was made from, then stops at that root", async () => {
  const { R } = await opened("#/");
  const ask = P(null, { kind: "needs", ask: "ask_1" });
  go(R, INBOX, ask, TA);
  assert.equal(back(R), true);
  assert.deepEqual(R.place(), ask, "Inbox, an ask, its thread: Back to the ask");
  assert.equal(back(R), true);
  assert.deepEqual(R.place(), INBOX);
  assert.equal(back(R), false, "and stop");
  // Search at Home, a thread in another project.
  go(R, HOME);
  R.go(TB, { via: "jump" });
  flush();
  assert.deepEqual(R.backTarget(), HOME);
  assert.equal(back(R), true);
  assert.deepEqual(R.place(), HOME);
  assert.equal(back(R), false);
  // A link in a thread to another project's.
  go(R, LIST, TA, TB);
  assert.equal(back(R), true);
  assert.deepEqual(R.place(), TA);
  assert.equal(back(R), true);
  assert.deepEqual(R.place(), LIST);
  assert.equal(back(R), false);
});

test("the stack goes back to its first entry: the root is up at once, said and left once, and written over it as the step lands", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA, TB);
  const said = [];
  const left = [];
  R.onNavTransition((dir, from, to) => said.push([dir, R.hashOf(from), R.hashOf(to)]));
  R.onLeave((to) => left.push(R.hashOf(to)));
  slow = true;
  go(R, INBOX);
  assert.deepEqual(R.place(), INBOX, "up before the history has moved");
  assert.deepEqual([asked, location.hash], [[-2], R.hashOf(TB)]);
  assert.deepEqual([R.stepInFlight(), R.stepAhead()], [true, -2]);
  assert.deepEqual(R.shownEntry(), { previous: null, jump: false }, "nothing behind it from its first frame");
  assert.deepEqual([R.canGoBack(), R.backTarget(), R.back(), R.goBack(HOME)], [false, null, false, false]);
  land();
  assert.deepEqual([R.stepInFlight(), location.hash, urls()], [false, "#/inbox", ["#/inbox"]]);
  assert.deepEqual([said.length, left], [1, ["#/inbox"]]);
  assert.deepEqual(asked, [], "one step");
  // What was ahead of it in the browser goes with the next screen opened.
  slow = false;
  go(R, TA);
  assert.deepEqual(stack.map((e) => e.url), ["#/inbox", R.hashOf(TA)]);
  assert.equal(back(R), true);
  assert.deepEqual([R.place(), back(R)], [INBOX, false]);
});

test("which way it goes: up to a list above the screen left is a pop; the dock's switch to another root is none", async () => {
  // Read from the router's own call: `matchMedia` here asks for no less motion.
  const cases = [
    [[LIST, P("prj_1", { kind: "outcome", id: "out_1" })], LIST, "pop"],
    [[LIST, P("prj_1", { kind: "outcome", id: "out_1" }), P("prj_1", { kind: "outcome", id: "out_1", item: "itm_1" })], LIST, "pop"],
    [[LIST, TA], INBOX, "none"],
    [[LIST], INBOX, "none"],
    [[LIST], P("prj_1", { kind: "wiki" }), "push"],
  ];
  for (const [before, to, want] of cases) {
    const { R } = await opened("#/");
    go(R, ...before);
    go(R, to);
    assert.equal(R.navTransition(), want, `${R.hashOf(before.at(-1))} to ${R.hashOf(to)}`);
  }
});

test("a leave guard is asked before a root is opened: no keeps the screen and its stack, a later yes goes then", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA, TB);
  const kept = urls();
  writes.length = 0;
  let off = R.beforeLeave(() => false);
  go(R, INBOX);
  assert.deepEqual([R.place(), urls(), writes], [TB, kept, []], "held");
  off();
  let yes;
  off = R.beforeLeave(() => new Promise((r) => (yes = r)));
  go(R, INBOX);
  assert.deepEqual([R.place(), writes], [TB, []], "not before it is answered");
  yes(true);
  await new Promise((r) => setImmediate(r));
  flush();
  off();
  assert.deepEqual([R.place(), urls()], [INBOX, ["#/inbox"]]);
});

test("a screen picked while a root's step is on its way opens from that root once it lands", async () => {
  for (const [name, next, want] of [
    ["a thread", TB, [INBOX, TB]],
    ["another root", P(null, { kind: "usage" }), [P(null, { kind: "usage" })]],
    ["the very address the step lands on", LIST, [LIST]],
    ["the same root again", INBOX, [INBOX]],
  ]) {
    const { R } = await opened("#/");
    go(R, LIST, TA);
    slow = true;
    go(R, INBOX);
    go(R, next);
    assert.deepEqual(R.place(), INBOX, `${name}: waits`);
    assert.deepEqual(asked, [-1], `${name}: no second step`);
    land();
    assert.deepEqual([R.place(), urls()], [want.at(-1), want.map(R.hashOf)], name);
    assert.equal(R.stepInFlight(), false, name);
  }
});

test("a root that says its address better as it mounts keeps it as its step lands", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA);
  slow = true;
  go(R, P(null, { kind: "files" }));
  const on = P(null, { kind: "files", node: "nod_1" });
  R.replacePlace(on);
  flush();
  land();
  assert.deepEqual([R.place(), urls()], [on, [R.hashOf(on)]]);
  assert.equal(R.canGoBack(), false);
});

test("a pushed screen whose address becomes a root's has nothing behind it", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA, P(null, { kind: "files", node: "gone", path: "src" }));
  R.replacePlace(P(null, { kind: "files", node: "nod_1" }));
  flush();
  assert.deepEqual(urls(), [R.hashOf(R.place())]);
});

test("the browser's own Back landing first never puts its screen up over the root asked for", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA, TB);
  slow = true;
  go(R, INBOX);
  // A finger's Back in a Safari tab, a moment before: the step is then taken from the entry it went to.
  moveTo(at - 1);
  flush();
  assert.deepEqual([R.place(), R.stepInFlight(), R.canGoBack()], [INBOX, true, false]);
  asked = [-1];
  land();
  assert.deepEqual([R.place(), R.stepInFlight(), urls()], [INBOX, false, ["#/inbox"]]);
});

test("a step the browser drops: the root is a stack of its own where the history stands; landing late, it keeps the screen shown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { R } = await opened("#/");
  go(R, LIST, TA, TB);
  slow = true;
  go(R, INBOX);
  t.mock.timers.tick(1500);
  flush();
  assert.deepEqual([R.stepInFlight(), R.place(), location.hash], [false, INBOX, "#/inbox"]);
  assert.deepEqual([R.canGoBackHistory(), R.canGoBack(), R.previousPlace()], [false, false, null]);
  land();
  assert.deepEqual([R.place(), location.hash, urls()], [INBOX, "#/inbox", ["#/inbox"]], "never the list it was on its way through");
  slow = false;
  go(R, TA);
  assert.equal(back(R), true);
  assert.deepEqual([R.place(), back(R)], [INBOX, false]);
});

test("a stack deeper than the browser keeps (50 entries): the root is a stack of its own at once, no tap waits for a step it drops", async () => {
  const { R } = await opened("#/", { wide: true });
  for (let i = 0; i < 60; i++) go(R, P("prj_1", { kind: "thread", id: `thr_${i}` }));
  // The oldest let go, as Chromium does.
  stack.splice(0, stack.length - 50);
  at = 49;
  resized(true);
  slow = true;
  go(R, INBOX);
  assert.deepEqual([asked, R.stepInFlight(), R.place(), location.hash], [[], false, INBOX, "#/inbox"], "no step asked");
  assert.deepEqual([R.canGoBack(), R.canGoBackHistory()], [false, false]);
  go(R, TA);
  assert.deepEqual(R.place(), TA, "the next tap opens at once");
  assert.deepEqual(R.backTarget(), INBOX);
  // One the browser still holds the first entry of steps back to it as ever.
  const kept = await opened("#/", { wide: true });
  for (let i = 0; i < 49; i++) go(kept.R, P("prj_1", { kind: "thread", id: `thr_${i}` }));
  resized(true);
  go(kept.R, INBOX);
  assert.deepEqual(urls(), ["#/inbox"]);
});

test("the browser's Forward left ahead of a root, then its Back and Forward again: each said the way it went", async () => {
  const { R } = await opened("#/");
  go(R, TA);
  assert.equal(back(R), true);
  go(R, INBOX);
  const said = [];
  R.onNavTransition((dir, from, to) => said.push([dir, R.hashOf(from), R.hashOf(to)]));
  const walked = (by) => {
    history.go(by);
    flush();
    return said.splice(0);
  };
  const [inbox, thread] = [INBOX, TA].map(R.hashOf);
  assert.deepEqual(walked(1), [["push", inbox, thread]]);
  assert.deepEqual(walked(-1), [["pop", thread, inbox]], "a Back, so one the browser drew is never slid again");
  assert.deepEqual(walked(1), [["push", inbox, thread]]);
  assert.deepEqual(walked(-1), [["pop", thread, inbox]]);
  // An answer that comes later says the same.
  walked(1);
  let yes;
  const off = R.beforeLeave(() => new Promise((r) => (yes = r)));
  history.go(-1);
  yes(true);
  await new Promise((r) => setImmediate(r));
  flush();
  off();
  assert.deepEqual(said, [["pop", thread, inbox]]);
  assert.deepEqual([R.place(), R.canGoBack()], [INBOX, false]);
});

test("a root opened by a press is no step back (Usage keeps its choices for a real one alone)", async () => {
  const { R } = await opened("#/");
  go(R, LIST, TA);
  const before = R.lastTraversalAt();
  slow = true;
  go(R, P(null, { kind: "usage" }));
  land();
  assert.deepEqual([location.hash, R.lastTraversalAt()], [R.hashOf(R.place()), before]);
  slow = false;
  go(R, TA);
  const now = Date.now();
  assert.equal(back(R), true);
  assert.ok(R.lastTraversalAt() >= now, "a Back is");
});

test("a root pressed starts the stack again, and says so (a list's kept place is the old stack's); Back to it, itself pressed, or its address said better do not; nor does a desktop", async () => {
  const { R } = await opened("#/");
  const ASK = P(null, { kind: "needs", ask: "ask_1" });
  const n = () => R.stackStarted();
  go(R, INBOX);
  const was = n();
  go(R, ASK);
  back(R);
  assert.deepEqual([location.hash, n()], [R.hashOf(INBOX), was], "Back to it");
  go(R, INBOX);
  assert.equal(n(), was, "the same screen still");
  go(R, ASK);
  R.go(INBOX, { replace: true });
  flush();
  assert.deepEqual([location.hash, n()], [R.hashOf(INBOX), was], "closed back onto it");
  go(R, ASK, INBOX);
  assert.deepEqual([location.hash, n()], [R.hashOf(INBOX), was + 1], "pressed from the ask");
  go(R, HOME, INBOX);
  assert.equal(n(), was + 3, "each root pressed");
  // Files says which machine it shows, another root's address: written over the entry, no root opened.
  const FILES = P(null, { kind: "files" });
  const MACHINE = P(null, { kind: "files", node: "nod_1" });
  go(R, FILES);
  assert.equal(n(), was + 4);
  writes.length = 0;
  R.replacePlace(MACHINE);
  flush();
  assert.deepEqual([writes, R.place(), n(), R.pressedSinceStep()], [[["replace", R.hashOf(MACHINE)]], MACHINE, was + 4, true], "its address said better");
  const wide = (await opened("#/", { wide: true })).R;
  go(wide, INBOX, ASK, INBOX);
  assert.equal(wide.stackStarted(), 0);
});

test("closed onto the entry behind it was opened from: a step back, said so before its screen is up and long before the browser lands it (no Navigation API)", async () => {
  for (const wide of [false, true]) {
    const { R } = await opened("#/", { wide });
    const OUT = P("prj_1", { kind: "outcome", id: "out_1" });
    const TASK = P("prj_1", { ...OUT.screen, item: "itm_1" });
    go(R, LIST, OUT, TASK);
    assert.deepEqual([R.lastTraversalAt(), R.pressedSinceStep()], [0, true]);
    slow = true;
    const now = Date.now();
    let seen;
    // Told right before the screen is set.
    R.onNavTransition(() => (seen = [R.lastTraversalAt() >= now, R.pressedSinceStep()]));
    R.go(OUT, { replace: true });
    flush();
    assert.deepEqual([seen, R.place(), asked, R.stepInFlight()], [[true, false], OUT, [-1], true]);
    land();
    assert.deepEqual([location.hash, R.stepInFlight()], [R.hashOf(OUT), false]);
    slow = false;
    // Written over an entry with something else behind it, it is no step.
    go(R, TA, TASK);
    const last = R.lastTraversalAt();
    R.go(OUT, { replace: true });
    flush();
    assert.deepEqual([R.lastTraversalAt(), R.pressedSinceStep()], [last, true]);
  }
});

test("closing a flow onto a root leaves nothing of it, nor of what came before", async () => {
  const { R } = await opened("#/");
  const models = R.settingsAt("models");
  const claude = R.settingsAt("models", "claude-code");
  const owns = (p) => p.screen.kind === "settings-page";
  // Opened by a link from a thread: Settings' own list is none of the entries behind.
  go(R, LIST, TA, models, claude);
  R.closeTo(R.settingsAt(), owns);
  flush();
  assert.deepEqual([urls(), R.canGoBack()], [["#/settings"], false]);
  // An outcome closed onto the list it was opened from: one step back, a pop.
  const out = P("prj_1", { kind: "outcome", id: "out_1" });
  go(R, LIST, out, P("prj_1", { ...out.screen, item: "itm_1" }));
  writes.length = 0;
  R.closeTo(LIST, (p) => p.screen.kind === "outcome");
  flush();
  assert.deepEqual([writes, R.place(), R.navTransition(), R.canGoBack()], [[["go", -2]], LIST, "pop", false]);
});

test("a desktop's stack in a window made a phone's: a root has no Back; the next root opened clears what is behind", async () => {
  const { R } = await opened("#/", { wide: true });
  go(R, TA, INBOX);
  assert.deepEqual(R.backTarget(), TA);
  resized(true);
  assert.deepEqual([R.phone(), R.canGoBack(), R.backTarget(), R.back(), R.goBack(HOME)], [true, false, null, false, false]);
  resized(false);
  assert.deepEqual([R.canGoBack(), R.backTarget()], [true, TA], "wide again: its Back as it was");
  resized(true);
  go(R, INBOX);
  assert.deepEqual(urls(), ["#/inbox"], "the dock's Inbox pressed on the Inbox");
});

test("a desktop and an iPad: every move is an entry of its own, roots too, and Back takes each in turn", async () => {
  const { R } = await opened("#/", { wide: true });
  const walk = [LIST, TA, INBOX, P(null, { kind: "usage" }), P("prj_1", { kind: "wiki" }), ROOTS.Settings, HOME];
  go(R, ...walk);
  assert.deepEqual(writes, walk.map((p) => ["push", R.hashOf(p)]));
  for (const want of [...walk].reverse().slice(1)) {
    assert.deepEqual(R.backTarget(), want);
    assert.equal(back(R), true);
    assert.deepEqual(R.place(), want);
  }
  assert.equal(R.canGoForwardHistory(), true);
  assert.equal(R.goForward(), true);
  flush();
  assert.deepEqual(R.place(), TA);
  // A close onto a list from a flow opened elsewhere keeps what came before the flow.
  go(R, R.settingsAt("models"), R.settingsAt("models", "claude-code"));
  R.closeTo(R.settingsAt(), (p) => p.screen.kind === "settings-page");
  flush();
  assert.deepEqual([R.place(), R.previousPlace()], [ROOTS.Settings, TA]);
});

test("the roots draw no Back on a phone, and the sidebar's stays a desktop's and an iPad's", () => {
  const sidebar = source("shell/Sidebar.tsx");
  assert.equal(sidebar.match(/<SidebarBack /g).length, 1);
  assert.match(sidebar, /<Show when=\{!phone\(\) && canGoBackHistory\(\)\}>\s*<SidebarBack focusTo=\{focusTo\} \/>/);
  assert.match(source("asks/MobileInbox.tsx"), /<Page title="Inbox" titleEnd=/);
  assert.match(source("settings/Settings.tsx"), /<Page title="Settings" layout="reading" class="us-page us-root">/);
  assert.doesNotMatch(source("glance/HomeOverview.tsx"), /i-back|goBack/);
  const views = source("views/ViewsIndex.tsx");
  assert.match(views, /back=\{phone\(\) && !props\.project \? undefined : \(\) => back\(\)\}/, "Home's Views none, a project's its own");
  assert.match(views, /deskBack=\{listBack\(\)\}/);
});

test("the Terminal, whose keys take the dock's place, keeps its Back and what is behind it: never a screen with no way out", async () => {
  const TERM = P(null, { kind: "terminal" });
  const SHELL = P(null, { kind: "terminal", node: "nod_1", session: "tty_1" });
  const { R, D, T } = await opened("#/");
  T.terminalOfferedBy(() => true);
  assert.deepEqual([D.isRoot(TERM), D.docked(TERM), D.docked(SHELL)], [true, false, false]);
  for (const root of Object.values(ROOTS)) assert.equal(D.docked(root), true, R.hashOf(root));
  // From More over Usage: a session named in place as it opens, then its Back.
  const USAGE = P(null, { kind: "usage" });
  go(R, USAGE, TERM);
  R.replacePlace(SHELL);
  flush();
  assert.deepEqual(urls(), [USAGE, SHELL].map(R.hashOf));
  assert.deepEqual([R.canGoBack(), R.backTarget()], [true, USAGE]);
  assert.equal(R.goBack(HOME), true, "its bar's Back");
  flush();
  assert.deepEqual([R.place(), R.canGoBack()], [USAGE, false], "and stop at the root it was opened from");
  // Opened cold, its bar's Back goes to Home.
  const cold = await opened(R.hashOf(SHELL));
  cold.T.terminalOfferedBy(() => true);
  assert.equal(cold.R.goBack(HOME), true);
  flush();
  assert.deepEqual([cold.R.place(), cold.R.canGoBack()], [HOME, false]);
  // Where the hub offers none, Home is drawn at its address, with the dock: a root as Home is.
  const none = await opened("#/");
  go(none.R, TA, TERM);
  assert.deepEqual([none.D.docked(TERM), none.R.canGoBack(), urls()], [true, false, [none.R.hashOf(TERM)]]);
});

test("a pop with no pane to slide away (the phone's list) plays nothing", () => {
  assert.match(source("shell/spatialTransition.ts"), /const leaving = visibleKids\(app, PANE_SEL\)\[0\] \?\? null;[^\n]*\n[^\n]*\n\s*if \(dir === "pop" && !leaving\) return cancelPhoneTransition\(\);/);
});
