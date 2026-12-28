// The rows an open model picker shows (`kit/openRows.ts`), with no page: the catalogue as it was at the open, or, opened
// before the catalogue came, the first rows that come and no later ones; shut, the catalogue is not read at all. One made
// of several reads (`ready`) is not taken while some of them are still out, however many rows it has by then.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { load } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effect: this needs the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const { createRoot, createSignal, flush } = await import(solidUrl);
const { openRows } = await load("kit/openRows", { "solid-js": `import { createEffect, createSignal, untrack } from ${JSON.stringify(solidUrl)};` });

/** A picker's open and a catalogue behind it, with how often each is read. `whole`: whether it is all in (left out, not said). */
function stage(first, whole) {
  return createRoot((dispose) => {
    const [open, setOpen] = createSignal(false);
    const [cat, setCat] = createSignal(first);
    const [ready, setReady] = createSignal(whole);
    let reads = 0;
    let asks = 0;
    const now = () => (reads++, cat());
    const held = whole === undefined ? openRows(open, now) : openRows(open, now, () => (asks++, ready()));
    flush();
    return {
      dispose,
      rows: held.rows,
      reads: () => reads,
      asks: () => asks,
      cat: (next) => (setCat(next), flush()),
      whole: (is) => (setReady(is), flush()),
      // As `ModelPicker` opens: the rows taken, then the open said.
      open: () => (held.take(), setOpen(true), flush()),
      shut: () => (setOpen(false), flush()),
    };
  });
}

test("opened before the catalogue came: its first rows fill the open picker, and those stay", () => {
  const s = stage([]);
  s.open();
  assert.deepEqual(s.rows(), []);
  s.cat([]);
  assert.deepEqual(s.rows(), [], "still none: still waiting");
  const came = ["a", "b"];
  s.cat(came);
  assert.equal(s.rows(), came);
  const reads = s.reads();
  s.cat(["c", "a", "b"]);
  assert.equal(s.rows(), came, "no row moves once there are some");
  assert.equal(s.reads(), reads, "nor is the catalogue read again");
  s.dispose();
});

test("opened with a catalogue: its rows as they are, never watched", () => {
  const was = ["a"];
  const s = stage(was);
  s.open();
  assert.equal(s.rows(), was);
  const reads = s.reads();
  s.cat(["a", "b"]);
  s.cat([]);
  assert.equal(s.rows(), was);
  assert.equal(s.reads(), reads, "read once, as it opened");
  s.dispose();
});

test("shut, the catalogue is never read: not before an open, nor after one that was still waiting", () => {
  const s = stage([]);
  s.cat(["a"]);
  s.cat([]);
  assert.equal(s.reads(), 0, "never opened");
  s.open();
  s.shut();
  const reads = s.reads();
  s.cat(["a"]);
  assert.equal(s.reads(), reads, "shut while waiting: it stops watching");
  assert.deepEqual(s.rows(), [], "and takes nothing");
  s.open();
  assert.deepEqual(s.rows(), ["a"], "the next open has them");
  s.dispose();
});

test("opened on some of the rows: none is shown, nor the catalogue read, until all are in; then those, for good", () => {
  const s = stage(["pi"], false);
  s.open();
  assert.deepEqual(s.rows(), []);
  s.cat(["pi", "codex"]);
  assert.deepEqual(s.rows(), [], "more rows, still not all");
  assert.equal(s.reads(), 0, "not read while it is not whole");
  const all = ["openrouter", "pi", "codex"];
  s.cat(all);
  s.whole(true);
  assert.equal(s.rows(), all);
  const [reads, asks] = [s.reads(), s.asks()];
  s.cat(["late", ...all]);
  s.whole(false);
  s.whole(true);
  assert.equal(s.rows(), all, "no row moves once there are some");
  assert.deepEqual([s.reads(), s.asks()], [reads, asks], "neither is watched any more");
  s.dispose();
});

test("whole but empty: the first rows that come after are taken", () => {
  const s = stage([], false);
  s.open();
  s.whole(true);
  assert.deepEqual(s.rows(), []);
  s.cat(["a"]);
  assert.deepEqual(s.rows(), ["a"]);
  s.cat(["b", "a"]);
  assert.deepEqual(s.rows(), ["a"]);
  s.dispose();
});

test("shut, whether it is whole is never asked: not before an open, nor after one that was still waiting", () => {
  const s = stage(["a"], false);
  s.whole(true);
  s.whole(false);
  assert.equal(s.asks(), 0, "never opened");
  s.open();
  s.shut();
  const asks = s.asks();
  s.whole(true);
  assert.deepEqual([s.asks(), s.reads()], [asks, 0], "shut while waiting: neither is watched");
  assert.deepEqual(s.rows(), [], "and nothing is taken");
  s.open();
  assert.deepEqual(s.rows(), ["a"], "the next open has them");
  s.dispose();
});

test("opened with a whole catalogue: taken at once, and a read that is out again later changes nothing", () => {
  const was = ["a", "b"];
  const s = stage(was, true);
  s.open();
  assert.equal(s.rows(), was);
  assert.deepEqual([s.asks(), s.reads()], [1, 1], "each asked once, as it opened");
  s.whole(false);
  s.cat(["a"]);
  s.whole(true);
  assert.equal(s.rows(), was);
  assert.deepEqual([s.asks(), s.reads()], [1, 1]);
  s.dispose();
});
