// A list hook asks the worker once per list it means, not once per read of
// what the spec is built from: a thread row that changes and keeps its project
// leaves `useList`, `useListLoaded`, `usePicks` and `useRows` subscribed as they
// were (nothing torn down, nothing shown empty), and a spec that asks for
// another list, or for none, swaps the subscription at once.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effects: these tests need the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const solid = await import(solidUrl);
const { createRoot, createSignal, flush } = solid;

/** A stand-in for the worker's client: lists, rows and threads kept while watched, answered a moment later, every watch counted. */
function fakePill() {
  const specKey = (s) => JSON.stringify([s.kind, s.where ?? null, s.order ?? null, s.limit ?? null]);
  const watched = new Map();
  const log = [];
  const name = (s) => `${s.kind}:${JSON.stringify(s.where ?? {})}`;
  const watch = (key, answer, fn, [on, off] = ["watch", "stop"]) => {
    log.push([on, key]);
    let w = watched.get(key);
    if (!w) {
      w = { n: 0, value: undefined, fns: new Set() };
      watched.set(key, w);
      queueMicrotask(() => {
        if (!watched.has(key)) return;
        w.value = answer();
        for (const f of w.fns) f(w.value);
      });
    }
    w.n++;
    w.fns.add(fn);
    return () => {
      log.push([off, key]);
      w.fns.delete(fn);
      if (--w.n === 0) watched.delete(key);
    };
  };
  // Rows the stand-in answers with, by `kind:key`; any other row is `{ id, kind }`.
  const rows = new Map();
  // Thread rows the copy holds cut: a whole hold is told so until they are whole.
  const cutRows = new Set();
  return {
    log,
    watched,
    rows,
    status: { line: "open", caughtUp: true },
    onStatus() {},
    onLineOpen() {},
    onCaughtUp() {},
    // The engine's raw status edges (`watchReady`): never ready here, so nothing is read by page or by id.
    until() {
      return new Promise(() => {});
    },
    list: (s) => watched.get(`l:${specKey(s)}`)?.value,
    watchList: (s, fn) => watch(`l:${specKey(s)}`, () => [name(s)], fn),
    picks: (s, f) => watched.get(`p:${specKey(s)}:${JSON.stringify(f)}`)?.value,
    watchPicks: (s, f, fn) => watch(`p:${specKey(s)}:${JSON.stringify(f)}`, () => ({ keys: [name(s)], picked: {} }), fn),
    // As the client does: a row or a thread is on hand only while something watches it.
    row: (kind, key) => watched.get(`r:${kind}:${key}`)?.value,
    watchRow: (kind, key, fn) => watch(`r:${kind}:${key}`, () => rows.get(`${kind}:${key}`) ?? { id: key, kind }, fn, ["row", "unrow"]),
    // Held whole while held (`Pill.keepThreadWhole`): the row itself stays where `watchRow` keeps it. Told whether the
    // copy still holds it cut (`cut`, threads in `cutRows`), as the worker says it; `recut` says it anew.
    keepThreadWhole: (key, fn = () => {}) =>
      watch(`w:thread:${key}`, () => rows.get(`thread:${key}`) ?? { id: key, kind: "thread" }, (row) => fn(row, false, cutRows.has(key)), ["whole", "unwhole"]),
    threadWhole: (key) => {
      const w = watched.get(`w:thread:${key}`);
      return w && w.value !== undefined ? !cutRows.has(key) : undefined;
    },
    cutRows,
    recut(key, cut) {
      if (cut) cutRows.add(key);
      else cutRows.delete(key);
      const w = watched.get(`w:thread:${key}`);
      if (w && w.value !== undefined) for (const f of w.fns) f(w.value);
    },
    thread: (t) => watched.get(`t:${t}`)?.value,
    watchThread: (t, fn) => {
      const stop = watch(`t:${t}`, () => ({ thread: t, pieces: [] }), fn, ["thread", "unthread"]);
      return { stop, more() {} };
    },
  };
}

// `sync.ts` as the app has it, its engine swapped for the stand-in and solid-js for the browser's build.
const source = readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8");
const solidImport = source.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");
globalThis.Worker = class {};
let current = null;
globalThis.__pillFake = { start: async () => current };
const sync = await load("sync", {
  "@pill/sync": "const Pill = globalThis.__pillFake;",
  "solid-js": `import {${solidImport[1]}} from "${solidUrl}";`,
});
const fresh = async () => {
  current = fakePill();
  await sync.start("wss://hub.test", "token", null);
  return current;
};
const settle = async () => {
  flush();
  await new Promise((r) => setTimeout(r, 0));
  flush();
};
const watches = (p) => p.log.filter(([what]) => what === "watch").map(([, key]) => key);
const stops = (p) => p.log.filter(([what]) => what === "stop").map(([, key]) => key);

/** A hook over a spec built from a thread row, as a screen builds one. */
function mount(hook) {
  const [thread, setThread] = createSignal({ id: "thr_1", project: "prj_a", title: "one", rev: 1 });
  const [on, setOn] = createSignal(true);
  const [order, setOrder] = createSignal("project-first");
  const spec = () => {
    const t = thread();
    const o = on();
    if (o === false) return undefined;
    if (o === null) return null;
    const where = order() === "project-first" ? { project: t.project, status: "open" } : { status: "open", project: t.project };
    return { kind: "item", where, order: [{ field: "rank" }] };
  };
  let value;
  let dispose;
  createRoot((d) => {
    dispose = d;
    value = hook(spec);
  });
  return { value, setThread, setOn, setOrder, dispose: () => dispose() };
}

const hooks = {
  useList: (spec) => sync.useList(spec),
  useListLoaded: (spec) => sync.useListLoaded(spec),
  usePicks: (spec) => sync.usePicks(spec, ["status"]),
};
const empty = { useList: [], useListLoaded: undefined, usePicks: { keys: [], picked: {} } };
const keysOf = (name, v) => (name === "usePicks" ? v.keys : v);

for (const [name, hook] of Object.entries(hooks)) {
  test(`${name}: a row that changes but asks for the same list keeps its subscription and its keys`, async () => {
    const p = await fresh();
    const m = mount(hook);
    await settle();
    assert.equal(watches(p).length, 1);
    const shown = m.value();
    assert.deepEqual(keysOf(name, shown), ['item:{"project":"prj_a","status":"open"}']);
    for (let rev = 2; rev < 6; rev++) {
      m.setThread({ id: "thr_1", project: "prj_a", title: `rev ${rev}`, rev });
      flush();
      assert.deepEqual(m.value(), shown, "nothing flashes empty while the row changes");
    }
    // The same fields in another order are the same list.
    m.setOrder("status-first");
    flush();
    assert.deepEqual(m.value(), shown);
    await settle();
    assert.equal(watches(p).length, 1, "no new subscription");
    assert.deepEqual(stops(p), [], "nothing torn down");
    m.dispose();
    assert.equal(stops(p).length, 1, "disposal stops the one subscription");
    assert.equal(p.watched.size, 0);
  });

  test(`${name}: a spec for another list, or for none, swaps the subscription at once`, async () => {
    const p = await fresh();
    const m = mount(hook);
    await settle();
    const [first] = watches(p);

    m.setThread({ id: "thr_1", project: "prj_b", title: "moved", rev: 2 });
    flush();
    assert.deepEqual(stops(p), [first], "the old list is let go");
    assert.equal(watches(p).length, 2);
    const second = watches(p)[1];
    assert.ok(second.includes("prj_b"), second);
    await settle();
    assert.deepEqual(keysOf(name, m.value()), ['item:{"project":"prj_b","status":"open"}']);

    m.setOn(false); // a spec of undefined
    flush();
    assert.deepEqual(stops(p), [first, second]);
    assert.deepEqual(m.value(), empty[name]);

    m.setOn(null); // null: still no list, so nothing to ask
    flush();
    assert.equal(watches(p).length, 2);

    m.setOn(true);
    flush();
    assert.equal(watches(p).length, 3, "a spec again subscribes again");
    assert.equal(watches(p)[2], second);
    await settle();
    assert.deepEqual(keysOf(name, m.value()), ['item:{"project":"prj_b","status":"open"}']);

    m.setThread({ id: "thr_1", project: null, title: "out", rev: 3 });
    flush();
    assert.equal(watches(p).length, 4, "a project of null is a list of its own");
    assert.ok(watches(p)[3].includes('"project":null'), watches(p)[3]);
    m.dispose();
    assert.equal(p.watched.size, 0);
  });
}

test("useRows: rows stay watched while the row that builds the spec changes, and follow a real change", async () => {
  const p = await fresh();
  const m = mount((spec) => sync.useRows("item", spec));
  await settle();
  const rowsWatched = () => p.log.filter(([w]) => w === "row").length;
  assert.equal(m.value().length, 1);
  const before = rowsWatched();
  for (let rev = 2; rev < 5; rev++) {
    m.setThread({ id: "thr_1", project: "prj_a", title: `rev ${rev}`, rev });
    await settle();
    assert.equal(m.value().length, 1, "no empty flash");
  }
  assert.equal(watches(p).length, 1);
  assert.equal(rowsWatched(), before, "no row watched again");
  assert.equal(p.log.filter(([w]) => w === "unrow").length, 0);

  m.setThread({ id: "thr_1", project: "prj_c", title: "moved", rev: 9 });
  await settle();
  assert.equal(watches(p).length, 2);
  assert.equal(stops(p).length, 1);
  assert.equal(m.value()[0].id, 'item:{"project":"prj_c","status":"open"}');
  m.dispose();
});

test("specs alike in all but where a field sits, or a value that is undefined, are told apart rightly", () => {
  const same = sync.sameListSpec;
  assert.equal(typeof same, "function", "sync.ts exports sameListSpec");
  const a = { kind: "item", where: { project: "p", status: "open" }, order: [{ field: "rank" }], limit: 5 };
  assert.ok(same(a, { limit: 5, order: [{ field: "rank" }], where: { status: "open", project: "p" }, kind: "item" }));
  assert.ok(same(null, null));
  assert.ok(same(null, undefined));
  assert.ok(!same(a, null));
  assert.ok(!same(null, a));
  assert.ok(!same(a, { ...a, kind: "ask" }));
  assert.ok(!same(a, { ...a, limit: 6 }));
  assert.ok(!same(a, { ...a, where: { project: "q", status: "open" } }));
  assert.ok(!same(a, { ...a, where: { project: null, status: "open" } }));
  assert.ok(!same(a, { ...a, order: [{ field: "rank", desc: true }] }));
  assert.ok(!same(a, { ...a, order: [{ field: "created_rev" }, { field: "rank" }] }), "order is a sequence");
  assert.ok(!same({ kind: "item", where: { project: undefined } }, { kind: "item" }), "a field asked to be empty is not no filter");
  assert.ok(!same({ kind: "item", where: { project: undefined } }, { kind: "item", where: { project: null } }), "undefined and null filter differently");
});

/** The keys a stand-in watched (`row`, `thread`) or let go of (`unrow`, `unthread`), in order. */
const logged = (p, what) => p.log.filter(([w]) => w === what).map(([, key]) => key.replace(/^r:/, ""));

/** A thread row a screen reads a key off, written far more often than that key changes. */
function churn() {
  const [thread, setThread] = createSignal({ id: "thr_1", project: "prj_a", parent: { thread: "thr_p" }, title: "one", rev: 1 });
  let rev = 1;
  const touch = (patch = {}) => setThread((t) => ({ ...t, ...patch, rev: ++rev }));
  return { thread, touch };
}

test("useRow: a key read off a row that changes but keeps it watches the row once and never shows it gone", async () => {
  const p = await fresh();
  const { thread, touch } = churn();
  const [on, setOn] = createSignal(true);
  let value, dispose;
  createRoot((d) => {
    dispose = d;
    value = sync.useRow("project", () => (on() === true ? thread().project : on() === null ? null : on() === "" ? "" : undefined));
  });
  await settle();
  assert.deepEqual(value(), { id: "prj_a", kind: "project" });
  for (let i = 0; i < 4; i++) {
    touch({ title: `rev ${i}` });
    flush();
    assert.deepEqual(value(), { id: "prj_a", kind: "project" }, "the row stays while its key does");
  }
  await settle();
  assert.deepEqual(logged(p, "row"), ["project:prj_a"], "watched once");
  assert.deepEqual(logged(p, "unrow"), [], "never let go");

  touch({ project: "prj_b" });
  flush();
  assert.deepEqual(logged(p, "unrow"), ["project:prj_a"], "another key lets the old row go");
  assert.deepEqual(logged(p, "row"), ["project:prj_a", "project:prj_b"]);
  await settle();
  assert.deepEqual(value(), { id: "prj_b", kind: "project" });

  setOn(null);
  flush();
  assert.equal(value(), undefined);
  assert.deepEqual(logged(p, "unrow"), ["project:prj_a", "project:prj_b"]);
  for (const none of ["", false]) {
    setOn(none); // "" and undefined: no key, as null is
    flush();
  }
  assert.equal(logged(p, "row").length, 2, "no key asks for nothing");
  setOn(true);
  flush();
  assert.deepEqual(logged(p, "row").at(-1), "project:prj_b", "a key again watches again");
  dispose();
  assert.equal(p.watched.size, 0);
});

test("useRow: a row drawn from another watch that lets go in the same change stays drawn until the worker answers", async () => {
  const p = await fresh();
  const roots = [];
  const root = (fn) => createRoot((d) => (roots.push(d), fn()));
  const other = p.watchRow("thread", "thr_1", () => {});
  await settle();

  // Drawn while the other watch holds the row; the other lets go before this one's effect has watched it.
  const seen = [];
  const [key, setKey] = createSignal("thr_1");
  let value;
  root(() => {
    value = sync.useRow("thread", key);
    solid.createEffect(value, (v) => void seen.push(v));
  });
  assert.deepEqual(value(), { id: "thr_1", kind: "thread" }, "read at once from the other's watch");
  other();
  assert.equal(p.row("thread", "thr_1"), undefined, "the copy no longer has it on hand");
  flush();
  assert.deepEqual(value(), { id: "thr_1", kind: "thread" }, "still drawn, the worker not having answered");
  p.rows.set("thread:thr_1", { id: "thr_1", kind: "thread", title: "answered" });
  await settle();
  assert.deepEqual(value(), { id: "thr_1", kind: "thread", title: "answered" }, "then what the worker says");
  assert.ok(seen.length > 0 && seen.every(Boolean), `never blank: ${JSON.stringify(seen)}`);

  // Another key is another row: the one before is never shown for it.
  setKey("thr_2");
  flush();
  assert.equal(value(), undefined, "another row waits for its own answer");
  await settle();
  assert.deepEqual(value(), { id: "thr_2", kind: "thread" });
  for (const d of roots) d();
  assert.equal(p.watched.size, 0);
});

test("useWholeThread: an id read off a row that changes but keeps it holds the thread whole once, and lets go on another or none", async () => {
  const p = await fresh();
  // Ids the hub parses: `useWholeThread` holds nothing for one it cannot read.
  const one = "thr_01MA5XBB07HWPBA52J0V10FX3E";
  const two = "thr_01MABSCAAS4S4A07470FVA3V6W";
  const { thread, touch } = churn();
  touch({ worker: one });
  let dispose;
  createRoot((d) => {
    dispose = d;
    sync.useWholeThread(() => thread().worker);
  });
  await settle();
  const held = () => logged(p, "whole").map((k) => k.replace(/^w:thread:/, ""));
  const let_go = () => logged(p, "unwhole").map((k) => k.replace(/^w:thread:/, ""));
  assert.deepEqual(held(), [one], "held whole once");
  for (let i = 0; i < 4; i++) {
    touch({ title: `rev ${i}` });
    flush();
  }
  await settle();
  assert.deepEqual(held(), [one], "a row that changes but keeps the id holds it once");
  assert.deepEqual(let_go(), [], "and never lets it go");

  touch({ worker: two });
  flush();
  assert.deepEqual(let_go(), [one], "another id lets the old one go");
  assert.deepEqual(held(), [one, two]);
  touch({ worker: null });
  flush();
  assert.deepEqual(let_go(), [one, two], "no id lets go of the last");
  touch({ worker: "thr_1" });
  flush();
  assert.deepEqual(held(), [one, two], "an id the hub cannot read is never held");
  touch({ worker: one });
  flush();
  assert.deepEqual(held(), [one, two, one], "an id again holds again");
  dispose();
  assert.deepEqual(let_go(), [one, two, one], "disposal lets go");
  assert.equal(p.watched.size, 0);
});

// Residual M1: what the hold says is the worker's word on the copy (`Value.cut`), never a guess from a row's fields.
test("useWholeThread: whole only once the worker says the row is whole, false again while cut anew, true with no id", async () => {
  const p = await fresh();
  const one = "thr_01MA5XBB07HWPBA52J0V10FX3E";
  const two = "thr_01MABSCAAS4S4A07470FVA3V6W";
  p.cutRows.add(one);
  const [id, setId] = createSignal(one);
  let whole, dispose;
  createRoot((d) => {
    dispose = d;
    whole = sync.useWholeThread(() => id());
  });
  assert.equal(whole(), false, "held, not answered yet: not whole");
  await settle();
  assert.equal(whole(), false, "the copy holds it cut: not whole");
  p.recut(one, false);
  flush();
  assert.equal(whole(), true, "filled: whole");
  p.recut(one, true);
  flush();
  assert.equal(whole(), false, "a reconnect's catch-up cuts it anew: not whole again");
  p.recut(one, false);
  flush();
  assert.equal(whole(), true);

  // Another id: not whole until its own answer, whatever the last one said.
  setId(two);
  flush();
  assert.equal(whole(), false, "another id starts unread");
  await settle();
  assert.equal(whole(), true, "whole as the worker answers it");

  // No id, or one the hub cannot read: nothing held cut, so nothing to wait on.
  setId(null);
  flush();
  assert.equal(whole(), true);
  setId("thr_1");
  flush();
  assert.equal(whole(), true);
  dispose();
  assert.equal(p.watched.size, 0);
});

test("useThread: an id read off a row that changes but keeps it keeps the thread on screen", async () => {
  const p = await fresh();
  const { thread, touch } = churn();
  let view, dispose;
  createRoot((d) => {
    dispose = d;
    view = sync.useThread(() => thread().id);
  });
  await settle();
  assert.deepEqual(view.window(), { thread: "thr_1", pieces: [] });
  for (let i = 0; i < 4; i++) {
    touch({ title: `rev ${i}` });
    flush();
    assert.deepEqual(view.window(), { thread: "thr_1", pieces: [] }, "the window stays while the id does");
  }
  await settle();
  assert.deepEqual(logged(p, "thread"), ["t:thr_1"], "put on screen once");
  assert.deepEqual(logged(p, "unthread"), []);

  touch({ id: "thr_2" });
  flush();
  assert.deepEqual(logged(p, "unthread"), ["t:thr_1"]);
  assert.deepEqual(logged(p, "thread"), ["t:thr_1", "t:thr_2"]);
  touch({ id: "" });
  flush();
  assert.equal(view.window(), undefined);
  assert.deepEqual(logged(p, "unthread"), ["t:thr_1", "t:thr_2"]);
  dispose();
  assert.equal(p.watched.size, 0);
});

test("useLineage: a thread that changes but keeps its parent does not walk again or show the chain empty", async () => {
  const p = await fresh();
  p.rows.set("thread:thr_p", { id: "thr_p", title: "Parent", role: "rol_1", parent: { thread: "thr_g" } });
  p.rows.set("thread:thr_g", { id: "thr_g", title: "Grandparent", parent: null });
  p.rows.set("role:rol_1", { id: "rol_1", name: "Hive" });
  const { thread, touch } = churn();
  let chain, dispose;
  createRoot((d) => {
    dispose = d;
    chain = sync.useLineage(() => thread().parent?.thread, () => thread().id);
  });
  for (let i = 0; i < 4; i++) await settle(); // one walk per row that comes in
  const names = () => chain().map((a) => [a.id, a.thread.title, a.role?.name ?? null]);
  assert.deepEqual(names(), [["thr_p", "Parent", "Hive"], ["thr_g", "Grandparent", null]]);
  const first = chain();
  const watchedRows = logged(p, "row");
  assert.deepEqual([...watchedRows].sort(), ["role:rol_1", "thread:thr_g", "thread:thr_p"]);

  for (let i = 0; i < 4; i++) {
    touch({ title: `rev ${i}` });
    flush();
    assert.equal(chain(), first, "the chain is not walked again, nor shown empty");
  }
  await settle();
  assert.deepEqual(logged(p, "row"), watchedRows, "no row watched again");
  assert.deepEqual(logged(p, "unrow"), []);

  touch({ parent: { thread: "thr_g" } });
  flush();
  await settle();
  assert.deepEqual(names(), [["thr_g", "Grandparent", null]], "another parent walks from it");
  assert.deepEqual([...logged(p, "unrow")].sort(), ["role:rol_1", "thread:thr_g", "thread:thr_p"], "the old walk's rows let go");
  touch({ parent: null });
  flush();
  assert.deepEqual(chain(), []);
  dispose();
  assert.equal(p.watched.size, 0);
});

test("a spec whose where holds an own __proto__ key compares by it and leaves Object's prototype alone", () => {
  const where = JSON.parse('{"__proto__": {"polluted": true}, "project": "p"}');
  const a = { kind: "item", where };
  assert.ok(sync.sameListSpec(a, { kind: "item", where: JSON.parse('{"project": "p", "__proto__": {"polluted": true}}') }));
  assert.ok(!sync.sameListSpec(a, { kind: "item", where: JSON.parse('{"__proto__": {"polluted": false}, "project": "p"}') }), "the __proto__ key is compared, not dropped");
  assert.ok(!sync.sameListSpec(a, { kind: "item", where: { project: "p" } }));
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
