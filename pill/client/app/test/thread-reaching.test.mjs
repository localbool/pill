// `#12889` N-1: the composer's picker reads a thread's reach through its parents as they come
// (settings/threadReach.ts `resolveThreadReaching`, sync.ts `useReachParents`, up to `ROOT_DEPTH`, past the
// lineage's `LINEAGE_MAX`). A parent not come yet never fails the picker closed (an open handoff keeps its choices, a
// sealed one stays behind its wall) and narrows it once it comes; a chain past `ROOT_DEPTH`, or a parent the device
// will never hold (swept, `gone = 1`), fails closed, and the hub's `reaching` (`places.targets`) is read instead
// (`effectivePickerReaching`). A parent that only streams redraws nothing (`reachSignature`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The real reach rules (sync/src/reach.ts), compiled once, in place of the package import the app's bundler resolves.
const scratch = mkdtempSync(join(tmpdir(), "pill-thread-reaching-"));
const reachJs = ts.transpileModule(readFileSync(resolve(here, "../../sync/src/reach.ts"), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
writeFileSync(join(scratch, "reach.mjs"), reachJs);
const reachUrl = pathToFileURL(join(scratch, "reach.mjs")).href;
const R = await import(reachUrl);
const X = await load("settings/threadReach", { "@pill/sync": `import { ROOT_DEPTH, reachingOf } from "${reachUrl}";` });

const VAULT = "prj_vault";
const LAUNCH = "prj_launch";
const SEALED = "cmp_sealed";
const projects = new Map([
  [VAULT, { id: VAULT, compartment: SEALED }],
  [LAUNCH, { id: LAUNCH, compartment: null }],
]);
const compartments = new Map([[SEALED, { id: SEALED, sealed: true }]]);
const look = { project: (id) => projects.get(id), compartment: (id) => compartments.get(id) };

const thr = (id, more = {}) => ({ id, project: null, ...more });
const child = (id, parent, more = {}) => thr(id, { parent: { thread: parent, as: "helper" }, ...more });
const loaded = (row) => ({ state: "loaded", row });
const PENDING = { state: "pending" };
const MISSING = { state: "missing" };
const states = (byId, otherwise = MISSING) => (id) => (byId.has(id) ? loaded(byId.get(id)) : otherwise);

// Reaches a resource may have: every project and every thread outside them; only what names the sealed compartment.
const everywhere = R.EVERYWHERE;
const namesSealed = { projects: { kind: "compartments", compartments: [SEALED] }, threads: { kind: "none" } };
const allProjects = { projects: { kind: "all" }, threads: { kind: "none" } };

/** A handoff `depth` parents below a root in `project`, each parent outside projects. */
function chain(depth, project) {
  const rows = new Map();
  const root = thr(`thr_root${depth}`, { project });
  rows.set(root.id, root);
  let above = root.id;
  for (let i = depth - 1; i >= 1; i--) {
    const up = child(`thr_up${i}`, above);
    rows.set(up.id, up);
    above = up.id;
  }
  return { thread: child("thr_hand", above), rows, root };
}

// ------------------------------------------------------------------ a parent not come yet

test("a parent not come yet never fails an open handoff closed", () => {
  const hand = child("thr_hand", "thr_parent");
  const r = X.resolveThreadReaching(hand, () => PENDING, look);
  assert.equal(r.loading, true);
  assert.equal(r.missing, false);
  assert.deepEqual(r.reaching.own, { project: null, compartment: null, sealed: false, root: "thr_hand", line: null });
  assert.equal(R.coversThread(everywhere, r.reaching), true, "its choices stay while the parent comes");
  // What the composer read before: the parent not held is read as a root that cannot be found, so nothing reaches it.
  assert.equal(R.coversThread(everywhere, R.reachingOf(hand, { ...look, thread: () => undefined })), false, "the premise: base fails it closed");
});

test("a sealed handoff stays behind its wall while its parent comes", () => {
  const hand = child("thr_hand", "thr_parent", { project: VAULT });
  const r = X.resolveThreadReaching(hand, () => PENDING, look);
  assert.equal(r.loading, true);
  assert.deepEqual([r.reaching.own.project, r.reaching.own.compartment, r.reaching.own.sealed], [VAULT, SEALED, true]);
  assert.equal(R.coversThread(everywhere, r.reaching), false);
  assert.equal(R.coversThread(namesSealed, r.reaching), true);
});

test("the loaded part reads as the root: a sealed parent come keeps the handoff sealed while a grandparent comes", () => {
  const parent = child("thr_parent", "thr_grand", { project: VAULT });
  const hand = child("thr_hand", "thr_parent");
  const r = X.resolveThreadReaching(hand, (id) => (id === "thr_parent" ? loaded(parent) : PENDING), look);
  assert.equal(r.loading, true);
  assert.deepEqual([r.reaching.own.project, r.reaching.own.sealed, r.reaching.root.root], [VAULT, true, "thr_parent"]);
  assert.equal(R.coversThread(everywhere, r.reaching), false);
  assert.equal(hand.parent.thread, "thr_parent", "the row is never changed");
  assert.equal(parent.parent.thread, "thr_grand");
});

test("once the parent comes, the open handoff narrows to the sealed parent's compartment", () => {
  const parent = thr("thr_parent", { project: VAULT });
  const hand = child("thr_hand", "thr_parent");
  const before = X.resolveThreadReaching(hand, () => PENDING, look);
  assert.equal(R.coversThread(everywhere, before.reaching), true, "open while the parent comes");
  const after = X.resolveThreadReaching(hand, states(new Map([[parent.id, parent]])), look);
  assert.deepEqual([after.loading, after.missing], [false, false]);
  assert.deepEqual(after.reaching, R.reachingOf(hand, { ...look, thread: (id) => (id === parent.id ? parent : undefined) }), "exactly as @pill/sync reads it");
  assert.deepEqual([after.reaching.own.project, after.reaching.own.sealed, after.reaching.own.root], [VAULT, true, "thr_parent"]);
  assert.equal(R.coversThread(everywhere, after.reaching), false);
  assert.equal(R.coversThread(allProjects, after.reaching), false, "a sealed compartment's projects only by naming");
  assert.equal(R.coversThread(namesSealed, after.reaching), true);
});

// ------------------------------------------------------------------ deep chains

for (const depth of [20, 64]) {
  for (const [project, sealed] of [
    [LAUNCH, false],
    [VAULT, true],
  ]) {
    test(`a handoff ${depth} parents deep (past the lineage's 16) under ${sealed ? "a sealed" : "an open"} root reads exactly`, () => {
      const { thread, rows, root } = chain(depth, project);
      assert.equal(rows.size, depth);
      const r = X.resolveThreadReaching(thread, states(rows), look);
      assert.deepEqual([r.loading, r.missing], [false, false]);
      assert.deepEqual(r.reaching, R.reachingOf(thread, { ...look, thread: (id) => rows.get(id) }));
      assert.deepEqual([r.reaching.own.project, r.reaching.own.sealed, r.reaching.own.root], [project, sealed, root.id]);
      assert.equal(R.coversThread(everywhere, r.reaching), !sealed);
      assert.equal(R.coversThread(namesSealed, r.reaching), sealed);
    });
  }
}

test("a handoff past ROOT_DEPTH (65 parents) fails closed", () => {
  assert.equal(R.ROOT_DEPTH, 64);
  const { thread, rows } = chain(65, LAUNCH);
  const asked = [];
  const r = X.resolveThreadReaching(thread, (id) => (asked.push(id), states(rows)(id)), look);
  assert.deepEqual([r.loading, r.missing], [false, true]);
  assert.equal(asked.length, 64, "never asks past ROOT_DEPTH");
  assert.equal(r.reaching.root.sealed, true);
  assert.equal(r.reaching.root.project, null);
  assert.equal(R.coversThread(everywhere, r.reaching), false);
  assert.deepEqual(r.reaching, R.reachingOf(thread, { ...look, thread: (id) => rows.get(id) }));
});

test("a parent link back into the chain ends the walk: no loop, nothing missing", () => {
  const self = child("thr_self", "thr_self", { project: LAUNCH });
  const one = X.resolveThreadReaching(self, () => assert.fail("a thread is never its own parent"), look);
  assert.deepEqual([one.loading, one.missing, one.reaching.own.project, one.reaching.own.sealed], [false, false, LAUNCH, false]);
  const a = child("thr_a", "thr_b");
  const b = child("thr_b", "thr_a", { project: VAULT });
  const two = X.resolveThreadReaching(a, states(new Map([[b.id, b]])), look);
  assert.deepEqual([two.loading, two.missing], [false, false]);
  assert.deepEqual([two.reaching.own.project, two.reaching.own.sealed], [VAULT, true]);
});

// ------------------------------------------------------------------ a parent the device will never hold

const hubSealed = { own: { project: VAULT, compartment: SEALED, sealed: true, root: "thr_swept", line: null }, root: { project: VAULT, compartment: SEALED, sealed: true, root: "thr_swept", line: null }, between: [] };
const hubOpen = { own: { project: LAUNCH, compartment: null, sealed: false, root: "thr_swept", line: null }, root: { project: LAUNCH, compartment: null, sealed: false, root: "thr_swept", line: null }, between: [] };
const hubUnknown = { own: { project: null, compartment: null, sealed: false, root: "thr_gone", line: null }, root: { project: null, compartment: null, sealed: true, root: "thr_gone", line: null }, between: [] };

test("a swept parent fails the device's read closed, and the hub's reaching restores the picker", () => {
  const hand = child("thr_hand", "thr_swept");
  const r = X.resolveThreadReaching(hand, () => MISSING, look);
  assert.deepEqual([r.loading, r.missing], [false, true]);
  assert.equal(R.coversThread(everywhere, r.reaching), false, "fail-closed");
  const incomplete = r.loading || r.missing;
  // A sealed project's swept thread: its helper reads behind the wall, as the hub reads it.
  const sealed = X.effectivePickerReaching(r.reaching, incomplete, hubSealed);
  assert.equal(sealed, hubSealed);
  assert.equal(R.coversThread(everywhere, sealed), false);
  assert.equal(R.coversThread(namesSealed, sealed), true);
  // An open project's: its accounts and places come back.
  const open = X.effectivePickerReaching(r.reaching, incomplete, hubOpen);
  assert.equal(R.coversThread(everywhere, open), true);
  assert.equal(R.coversThread(namesSealed, open), false);
  // A hub that cannot find the root either: still closed.
  assert.equal(R.coversThread(everywhere, X.effectivePickerReaching(r.reaching, incomplete, hubUnknown)), false);
  // No hub answer yet, or an older hub: the device's own, closed.
  assert.equal(X.effectivePickerReaching(r.reaching, incomplete, undefined), r.reaching);
});

test("the hub's reaching is read only while the device's is incomplete", () => {
  const local = R.reachingWork(LAUNCH, look);
  assert.equal(X.effectivePickerReaching(local, false, hubSealed), local, "a whole read on the device wins");
  assert.equal(X.effectivePickerReaching(local, undefined, hubSealed), local);
  assert.equal(X.effectivePickerReaching(undefined, false, hubSealed), undefined, "no reach asked: everything");
  assert.equal(X.effectivePickerReaching(local, true, hubOpen), hubOpen, "a parent still coming: the hub's");
});

test("each parent's state is the walk's for the same thread alone", () => {
  const parent = thr("thr_parent", { project: LAUNCH });
  const rows = new Map([[parent.id, parent]]);
  const of = X.parentStateFrom({ of: "thr_hand", rows, pending: false, missing: false }, "thr_hand");
  assert.deepEqual(of("thr_parent"), loaded(parent));
  assert.deepEqual(of("thr_new"), PENDING, "a parent the walk has not reached is not come yet");
  assert.deepEqual(X.parentStateFrom({ of: "thr_hand", rows, pending: false, missing: true }, "thr_hand")("thr_gone"), MISSING);
  assert.deepEqual(X.parentStateFrom({ of: "thr_hand", rows, pending: true, missing: false }, "thr_hand")("thr_next"), PENDING);
  assert.deepEqual(X.parentStateFrom({ of: "thr_other", rows, pending: false, missing: true }, "thr_hand")("thr_parent"), PENDING, "another thread's walk says nothing of this one");
  assert.deepEqual(X.parentStateFrom(X.NO_PARENTS, "thr_hand")("thr_parent"), PENDING);
});

// ------------------------------------------------------------------ what redraws

test("reachSignature ignores what streams and keys what a reach reads", () => {
  const up = thr("thr_up", { project: LAUNCH, last_seq: 1, last_line: "hi", parent: { thread: "thr_root" } });
  const sig = (row, pending = false, missing = false) => X.reachSignature(new Map([[row.id, row]]), pending, missing);
  const base = sig(up);
  assert.equal(sig({ ...up, last_seq: 99, last_line: "later", title: "Renamed", state: "running" }), base);
  assert.notEqual(sig({ ...up, project: VAULT }), base);
  assert.notEqual(sig({ ...up, parent: { thread: "thr_other" } }), base);
  assert.notEqual(sig({ ...up, reply_on: { channel: "ops" } }), base);
  assert.notEqual(sig({ ...up, origin: { kind: "channel", channel: "ops" } }), base);
  assert.notEqual(sig(up, true), base);
  assert.notEqual(sig(up, false, true), base);
});

// ------------------------------------------------------------------ the parents, watched

// Node resolves solid-js to its server build, which runs no effects: these need the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const { createRoot, createSignal, flush } = await import(solidUrl);
const syncSource = readFileSync(resolve(here, "../src/sync.ts"), "utf8");
const solidImport = syncSource.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");

/** The worker's client as `watchRow` has it: a row the copy settled is told at once; any other when `settle` says. */
function fakePill() {
  const copy = new Map();
  const watchers = new Map();
  const log = [];
  return {
    copy,
    log,
    live: () => [...watchers].filter(([, fns]) => fns.size).map(([k]) => k),
    status: { line: "open", caughtUp: true },
    onStatus() {},
    onLineOpen() {},
    watchOtherItemCounts() {},
    onCaughtUp() {},
    // The engine's raw status edges (`watchReady`): never ready here, so nothing is read by page or by id.
    until() {
      return new Promise(() => {});
    },
    row: (kind, key) => copy.get(`${kind}:${key}`),
    watchRow(kind, key, fn) {
      const k = `${kind}:${key}`;
      log.push(k);
      if (!watchers.has(k)) watchers.set(k, new Set());
      if (copy.has(k)) fn(copy.get(k), false);
      watchers.get(k).add(fn);
      return () => watchers.get(k).delete(fn);
    },
    settle(kind, key, row) {
      const k = `${kind}:${key}`;
      copy.set(k, row);
      for (const fn of watchers.get(k) ?? []) fn(row, false);
    },
  };
}

globalThis.Worker = class {};
let current = null;
globalThis.__pillReachFake = { start: async () => current };
const sync = await load("sync", {
  "@pill/sync": `import { ROOT_DEPTH, reachingOf } from "${reachUrl}"; const Pill = globalThis.__pillReachFake;`,
  "solid-js": `import {${solidImport[1]}} from "${solidUrl}";`,
});
/**
 * The worker's client as its `watch` is (client.ts): a key already watched with a value is told at once, inside
 * `watchRow`; a key watched afresh is told only when the worker answers, a moment later (a message from the worker:
 * a task of its own, after every microtask), with the row or `null`. `answered` counts the answers given.
 */
function workerPill(copy) {
  const watched = new Map();
  const log = [];
  let answered = 0;
  const later = (fn) => setTimeout(fn, 0);
  return {
    log,
    answered: () => answered,
    live: () => [...watched].filter(([, w]) => w.fns.size).map(([k]) => k),
    status: { line: "open", caughtUp: true },
    onStatus() {},
    onLineOpen() {},
    watchOtherItemCounts() {},
    onCaughtUp() {},
    // The engine's raw status edges (`watchReady`): never ready here, so nothing is read by page or by id.
    until() {
      return new Promise(() => {});
    },
    row: (kind, key) => watched.get(`${kind}:${key}`)?.value,
    watchRow(kind, key, fn) {
      const k = `${kind}:${key}`;
      log.push(k);
      let w = watched.get(k);
      if (!w) {
        w = { has: false, value: undefined, fns: new Set() };
        watched.set(k, w);
        const asked = w;
        later(() => {
          if (watched.get(k) !== asked) return;
          asked.has = true;
          asked.value = copy.get(key) ?? null;
          answered++;
          for (const f of asked.fns) f(asked.value, false);
        });
      } else if (w.has) fn(w.value, false);
      w.fns.add(fn);
      const held = w;
      return () => {
        held.fns.delete(fn);
        if (!held.fns.size && watched.get(k) === held) watched.delete(k);
      };
    },
  };
}

const fresh = async (make = fakePill) => {
  current = make();
  await sync.start("wss://hub.test", "token", null);
  return current;
};
const settle = async () => {
  flush();
  await new Promise((r) => setTimeout(r, 0));
  flush();
};
function mount(first) {
  const [thread, setThread] = createSignal(first);
  let value;
  let dispose;
  createRoot((d) => {
    dispose = d;
    value = sync.useReachParents(thread);
  });
  flush();
  return { value, setThread, dispose: () => dispose() };
}
/** What `useThreadReaching` reads from the hook, without its page. */
const reachingNow = (thread, parents) => X.resolveThreadReaching(thread, X.parentStateFrom(parents, thread.id), look);

test("useReachParents watches nothing for a thread with no parent", async () => {
  const p = await fresh();
  const m = mount(thr("thr_root", { project: LAUNCH }));
  await settle();
  assert.deepEqual(p.log, []);
  assert.equal(m.value().rows.size, 0);
  m.setThread(null);
  await settle();
  assert.deepEqual(p.log, []);
  m.dispose();
});

test("useReachParents reads a parent as it comes, and the open handoff narrows to its sealed compartment", async () => {
  const p = await fresh();
  const hand = child("thr_hand", "thr_parent");
  const m = mount(hand);
  await settle();
  assert.deepEqual([m.value().of, m.value().pending, m.value().missing, m.value().rows.size], ["thr_hand", true, false, 0]);
  const before = reachingNow(hand, m.value());
  assert.equal(before.loading, true);
  assert.equal(R.coversThread(everywhere, before.reaching), true, "nothing fails closed while it comes");
  p.settle("thread", "thr_parent", thr("thr_parent", { project: VAULT }));
  await settle();
  assert.deepEqual([m.value().pending, m.value().missing, [...m.value().rows.keys()]], [false, false, ["thr_parent"]]);
  const after = reachingNow(hand, m.value());
  assert.deepEqual([after.loading, after.missing, after.reaching.own.project, after.reaching.own.sealed], [false, false, VAULT, true]);
  assert.equal(R.coversThread(everywhere, after.reaching), false);
  m.dispose();
  assert.deepEqual(p.live(), [], "every watch let go once it goes");
});

test("useReachParents walks past LINEAGE_MAX to the root, and a parent that only streams changes nothing", async () => {
  const p = await fresh();
  const { thread, rows, root } = chain(20, VAULT);
  for (const [id, row] of rows) p.settle("thread", id, row);
  const m = mount(thread);
  await settle();
  const got = m.value();
  assert.deepEqual([got.pending, got.missing, got.rows.size], [false, false, 20]);
  assert.equal(p.live().length, 20, "each parent watched, past the lineage's 16");
  const r = reachingNow(thread, got);
  assert.deepEqual([r.reaching.own.project, r.reaching.own.sealed, r.reaching.own.root], [VAULT, true, root.id]);
  p.settle("thread", "thr_up3", { ...rows.get("thr_up3"), last_seq: 41, last_line: "streaming" });
  await settle();
  assert.equal(m.value(), got, "the same answer, nothing redrawn");
  // A parent moved into another project: read again.
  p.settle("thread", "thr_up3", { ...rows.get("thr_up3"), project: LAUNCH });
  await settle();
  assert.notEqual(m.value(), got);
  assert.equal(m.value().rows.get("thr_up3").project, LAUNCH);
  m.dispose();
  assert.deepEqual(p.live(), []);
});

test("useReachParents walks an unwatched 20-deep chain hop by hop as the worker answers each parent, a moment later", async () => {
  const { thread, rows, root } = chain(20, VAULT);
  const p = await fresh(() => workerPill(rows));
  const m = mount(thread);
  // Nothing held yet: the first parent asked, and not come.
  assert.deepEqual([m.value().of, m.value().pending, m.value().missing, m.value().rows.size], ["thr_hand", true, false, 0]);
  assert.deepEqual(p.log, [`thread:${thread.parent.thread}`], "one parent asked at a time");
  const first = reachingNow(thread, m.value());
  assert.equal(first.loading, true);
  assert.equal(R.coversThread(everywhere, first.reaching), true, "not failed closed while the chain comes");
  // Each answer comes as a message of its own and asks the next parent: the walk comes up one parent per answer.
  const seen = [];
  for (let i = 0; i < 200 && (m.value().pending || m.value().rows.size < 20); i++) {
    await settle();
    const got = m.value();
    if (seen.at(-1) !== got.rows.size) seen.push(got.rows.size);
    if (got.pending) assert.equal(reachingNow(thread, got).loading, true);
  }
  const got = m.value();
  assert.deepEqual([got.pending, got.missing, got.rows.size], [false, false, 20]);
  assert.equal(p.answered(), 20, "each parent asked once");
  assert.equal(new Set(p.log).size, 20, "never asked again");
  assert.equal(p.live().length, 20);
  assert.ok(seen.length > 2, `the walk came up in steps: ${seen.join(" → ")}`);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] > seen[i - 1], `only ever up: ${seen.join(" → ")}`);
  const r = reachingNow(thread, got);
  assert.deepEqual([r.loading, r.missing, r.reaching.own.project, r.reaching.own.sealed, r.reaching.own.root], [false, false, VAULT, true, root.id]);
  assert.deepEqual(r.reaching, R.reachingOf(thread, { ...look, thread: (id) => rows.get(id) }));
  assert.equal(R.coversThread(everywhere, r.reaching), false);
  m.dispose();
  assert.deepEqual(p.live(), []);
});

test("useReachParents: a parent the worker answers as none, a moment later, fails the walk closed and stays watched", async () => {
  const { thread, rows } = chain(5, LAUNCH);
  rows.delete("thr_up3");
  const p = await fresh(() => workerPill(rows));
  const m = mount(thread);
  for (let i = 0; i < 50 && m.value().pending; i++) await settle();
  assert.deepEqual([m.value().pending, m.value().missing, [...m.value().rows.keys()]], [false, true, ["thr_up1", "thr_up2"]]);
  assert.ok(p.live().includes("thread:thr_up3"), "the missing parent stays watched");
  assert.ok(!p.live().includes("thread:thr_up4"), "nothing past it is asked");
  assert.equal(R.coversThread(everywhere, reachingNow(thread, m.value()).reaching), false);
  m.dispose();
});

test("useReachParents stops at ROOT_DEPTH: a 65-deep chain is missing and its 65th parent is never watched", async () => {
  const p = await fresh();
  const { thread, rows, root } = chain(65, LAUNCH);
  for (const [id, row] of rows) p.settle("thread", id, row);
  const m = mount(thread);
  await settle();
  assert.deepEqual([m.value().pending, m.value().missing, m.value().rows.size], [false, true, 64]);
  assert.equal(p.live().length, 64);
  assert.ok(!p.live().includes(`thread:${root.id}`));
  assert.equal(R.coversThread(everywhere, reachingNow(thread, m.value()).reaching), false);
  m.dispose();
});

test("useReachParents keeps watching a parent settled as none, so a late answer heals it", async () => {
  const p = await fresh();
  const hand = child("thr_hand", "thr_swept");
  p.settle("thread", "thr_swept", null);
  const m = mount(hand);
  await settle();
  assert.deepEqual([m.value().pending, m.value().missing], [false, true]);
  assert.deepEqual(p.live(), ["thread:thr_swept"], "still watched");
  const swept = reachingNow(hand, m.value());
  assert.equal(swept.missing, true);
  assert.equal(R.coversThread(everywhere, swept.reaching), false);
  p.settle("thread", "thr_swept", thr("thr_swept", { project: LAUNCH }));
  await settle();
  assert.deepEqual([m.value().pending, m.value().missing], [false, false]);
  assert.equal(R.coversThread(everywhere, reachingNow(hand, m.value()).reaching), true);
  m.dispose();
});

test("useReachParents follows a parent that changes, and lets go of the old one", async () => {
  const p = await fresh();
  p.settle("thread", "thr_a", thr("thr_a", { project: VAULT }));
  p.settle("thread", "thr_b", thr("thr_b", { project: LAUNCH }));
  const m = mount(child("thr_hand", "thr_a"));
  await settle();
  assert.deepEqual(p.live(), ["thread:thr_a"]);
  // Another thread in a composer drawn again: the other walk's answer is never read as its own.
  m.setThread(child("thr_other", "thr_b"));
  await settle();
  assert.deepEqual(p.live(), ["thread:thr_b"]);
  assert.equal(m.value().of, "thr_other");
  m.dispose();
  assert.deepEqual(p.live(), []);
});
