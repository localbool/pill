// The trail of a screen gone on to in a pop-out, as `shell/useTrail.ts` works it out (wiki ux/structured-breadcrumbs): the
// window has no sidebar and no dock, so every screen past the first has a way back drawn, whatever stands beside it; a list
// a task is open beside is trailed as itself (`at`), and a split's second pane alone never says the way back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadMany } from "./ts.mjs";

globalThis.location = { hash: "#/" };
globalThis.history = { state: null, length: 1, pushState(s, _t, url) { this.state = s; location.hash = url; }, replaceState(s, _t, url) { this.state = s; location.hash = url; }, go() {} };
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
// Solid's browser build: the server's runs no effect.
const SOLID = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../node_modules/solid-js/dist/solid.js")).href;
const { createRoot, createSignal, flush } = await import(SOLID);

const X = "prj_x";
const ROWS = { "project prj_x": { id: X, name: "Pill" }, "thread a": { id: "a", title: "A", project: X }, "thread b": { id: "b", title: "B", project: X, parent: { thread: "a" } }, "outcome out_1": { id: "out_1", title: "Launch", project: X } };
globalThis.__p = { view() {}, list: () => [], row: (kind, id) => ROWS[`${kind} ${id}`], watchRow: (kind, id, fn) => (fn(ROWS[`${kind} ${id}`] ?? null, false), () => {}), workingSetActive: true };
const STUBS = (popout) => ({
  "solid-js": `import { createEffect, createMemo, createSignal, flush, getObserver, onCleanup, runWithOwner, untrack } from ${JSON.stringify(SOLID)};`,
  "./sync": "const the = () => globalThis.__p, warm = () => {};",
  "../sync": "const the = () => globalThis.__p, link = () => 'on', threadsAbove = async () => [], useRows = () => () => [];",
  "./popoutDesktop": `const isPopoutWindow = () => ${popout};`,
  "./shell/popoutDesktop": `const isPopoutWindow = () => ${popout};`,
  "./SidebarResize": "const sidebarOff = () => true;",
  "../thread/parked": "const useParked = () => () => false;",
});
const P = (project, screen) => ({ project, screen });
const thr = (id) => P(X, { kind: "thread", id });
const list = P(X, { kind: "outcome", id: "out_1" });
const task = (item) => P(X, { kind: "outcome", id: "out_1", item });

/** The app opened on `first`, then gone on to `then`: the labels its trail draws, `opts` as a screen hands them. */
async function gone(first, then, opts = {}, popout = true) {
  location.hash = "#/";
  history.state = null;
  const [R0] = await loadMany(["route"], STUBS(popout));
  location.hash = R0.hashOf(first);
  const [T, R] = await loadMany(["shell/useTrail", "route", "shell/breadcrumbs"], STUBS(popout));
  if (then) R.go(then);
  flush();
  let trail;
  let dispose;
  createRoot((stop) => {
    dispose = stop;
    trail = T.useTrail(typeof opts === "function" ? opts(R) : opts);
  });
  flush();
  return { R, dispose, says: () => (flush(), trail.drawn().map((c) => c.label)) };
}

test("a wide pop-out: each screen gone on to with nothing but its own list beside it stands under the first", async () => {
  for (const [what, p, opts, want] of [
    ["a task beside its list", task("itm_1"), { at: () => list }, ["B"]],
    ["the same, its list not beside", task("itm_1"), { at: () => null }, ["Launch"]],
    ["Settings, a project", P(null, { kind: "settings-page", area: "projects", path: [X] }), {}, ["B"]],
    ["a doc at the wiki's top", P(X, { kind: "wiki", slug: "rules" }), { frame: () => ({ wiki: true }) }, ["B"]],
    ["an area of Settings", P(null, { kind: "settings-page", area: "models" }), {}, ["B"]],
    ["a contact", P(null, { kind: "assistant", tab: "approved", sel: "ctc_1" }), { frame: () => ({ assistant: true }) }, ["B"]],
  ]) {
    const m = await gone(thr("b"), p, opts);
    assert.deepEqual(m.says(), want, what);
    m.dispose();
  }
});

test("a pop-out's own first screen has none, a task it was opened on beside its list too; a second pane says no way back", async () => {
  for (const [what, first, then, opts] of [
    ["a thread", thr("b"), null, {}],
    ["an outcome, a task then opened on it", list, task("itm_1"), { at: () => list }],
    ["a task, its list beside it", task("itm_1"), null, { at: () => list }],
    ["a second pane", thr("b"), list, { second: true, at: () => thr("a"), frame: () => ({ split: true }) }],
  ]) {
    const m = await gone(first, then, opts);
    assert.deepEqual(m.says(), [], what);
    m.dispose();
  }
});

test("`at` said and let go again: the screen shown keeps what it was opened under", async () => {
  const [beside, setBeside] = createSignal(null, { ownedWrite: true });
  const m = await gone(list, null, { at: beside }, false);
  m.R.go(thr("b"), { under: { at: thr("a"), under: { at: P(X, { kind: "agent-discussions" }) } } });
  assert.deepEqual(m.says(), ["Pill", "Agent Activity", "A"]);
  setBeside(() => list);
  assert.deepEqual(m.says(), ["Pill"], "another screen, under its own default parent");
  setBeside(() => null);
  assert.deepEqual(m.says(), ["Pill", "Agent Activity", "A"]);
  m.dispose();
});
