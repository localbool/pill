// The rows an open model picker shows (`kit/openRows.ts`), with no page: the catalogue as it was at the open, or, opened
// before the catalogue came, the first rows that come and no later ones; shut, the catalogue is not read at all. One made
// of several reads (`ready`) is not taken while some of them are still out, however many rows it has by then. One not yet
// `settled` (the hub's first welcome may still change it) is shown at once, and taken once more when it is: never before,
// and never after.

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

/**
 * A picker's open and a catalogue behind it, with how often each is read. `whole`: whether it is all in; `settled`: whether
 * it is what it will stay (each left out, not said).
 */
function stage(first, whole, settled) {
  return createRoot((dispose) => {
    const [open, setOpen] = createSignal(false);
    const [cat, setCat] = createSignal(first);
    const [ready, setReady] = createSignal(whole);
    const [still, setStill] = createSignal(settled);
    let reads = 0;
    let asks = 0;
    let stills = 0;
    const now = () => (reads++, cat());
    const said = [];
    if (whole !== undefined) said.push(() => (asks++, ready()));
    if (settled !== undefined) said.push(() => (stills++, still()));
    const held = openRows(open, now, ...said);
    flush();
    return {
      dispose,
      rows: held.rows,
      reads: () => reads,
      asks: () => asks,
      /** How often the catalogue, whether it is whole and whether it has settled were read. */
      seen: () => [reads, asks, stills],
      cat: (next) => (setCat(next), flush()),
      whole: (is) => (setReady(is), flush()),
      settled: (is) => (setStill(is), flush()),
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

test("opened before it settled: the rows there are at once, held still until it does, then taken once more and kept", () => {
  const kept = ["a"];
  const s = stage(kept, true, false);
  s.open();
  assert.equal(s.rows(), kept, "never an empty picker while the hub is waited for");
  const reads = s.reads();
  s.cat(["b", "a"]);
  s.cat([]);
  const all = ["a:1", "a:2"];
  s.cat(all);
  assert.equal(s.rows(), kept, "no row moves before it settles");
  assert.equal(s.reads(), reads, "nor is the catalogue read");
  s.settled(true);
  assert.equal(s.rows(), all, "settled: what it is now");
  assert.equal(s.reads(), reads + 1, "read once for it");
  const seen = s.seen();
  s.cat(["late", ...all]);
  s.settled(false);
  s.cat(["later"]);
  s.whole(false);
  s.whole(true);
  s.settled(true);
  assert.equal(s.rows(), all, "nothing after moves a row");
  assert.deepEqual(s.seen(), seen, "none of the three is watched any more");
  s.dispose();
});

test("settled on none: the rows shown stay, for good", () => {
  const kept = ["a"];
  const s = stage(kept, true, false);
  s.open();
  s.cat([]);
  s.settled(true);
  assert.equal(s.rows(), kept, "never blanked");
  const seen = s.seen();
  s.cat(["b"]);
  s.settled(false);
  s.settled(true);
  assert.equal(s.rows(), kept);
  assert.deepEqual(s.seen(), seen, "none of the three is watched any more");
  s.dispose();
});

test("opened before it was whole or settled: nothing, then the first whole rows, then the settled ones, then no more", () => {
  const s = stage(["part"], false, false);
  s.open();
  assert.deepEqual(s.rows(), []);
  assert.equal(s.reads(), 0, "not read while it is not whole");
  const first = ["a"];
  s.cat(first);
  s.whole(true);
  assert.equal(s.rows(), first);
  s.cat(["b"]);
  assert.equal(s.rows(), first, "held while it has not settled");
  const last = ["a:1", "a:2"];
  s.cat(last);
  s.settled(true);
  assert.equal(s.rows(), last);
  const seen = s.seen();
  s.cat(["c"]);
  assert.equal(s.rows(), last);
  assert.deepEqual(s.seen(), seen);
  s.dispose();
});

test("settled while a read is out again: taken once more only when it is whole too", () => {
  const kept = ["a"];
  const s = stage(kept, true, false);
  s.open();
  s.whole(false);
  s.cat(["part"]);
  s.settled(true);
  assert.equal(s.rows(), kept, "not from a catalogue that is not whole");
  const all = ["a:1", "a:2"];
  s.cat(all);
  s.whole(true);
  assert.equal(s.rows(), all);
  s.cat(["c"]);
  assert.equal(s.rows(), all);
  s.dispose();
});

test("settled while there are none: still waiting for the first rows, which are kept", () => {
  const s = stage([], true, false);
  s.open();
  s.settled(true);
  assert.deepEqual(s.rows(), []);
  const came = ["a"];
  s.cat(came);
  assert.equal(s.rows(), came);
  const seen = s.seen();
  s.cat(["b", "a"]);
  s.settled(false);
  s.settled(true);
  assert.equal(s.rows(), came);
  assert.deepEqual(s.seen(), seen);
  s.dispose();
});

test("shut before it settled: none of it is watched, and the next open has the settled rows, read once", () => {
  const s = stage(["a"], true, false);
  s.open();
  s.shut();
  const seen = s.seen();
  const all = ["a:1", "a:2"];
  s.cat(all);
  s.whole(false);
  s.whole(true);
  s.settled(true);
  assert.deepEqual(s.seen(), seen, "shut, neither the catalogue nor how it stands is read");
  assert.deepEqual(s.rows(), ["a"]);
  s.open();
  assert.equal(s.rows(), all);
  assert.deepEqual(s.seen(), seen.map((n) => n + 1), "each read once, as it opened");
  s.cat(["b"]);
  s.settled(false);
  s.settled(true);
  assert.equal(s.rows(), all);
  assert.deepEqual(s.seen(), seen.map((n) => n + 1));
  s.dispose();
});

test("opened again on a catalogue unsettled since: shown at once, and taken once more again", () => {
  const s = stage(["a"], true, true);
  s.open();
  s.shut();
  s.settled(false);
  s.open();
  s.cat(["b"]);
  assert.deepEqual(s.rows(), ["a"], "what the last open was done with says nothing of this one");
  s.settled(true);
  assert.deepEqual(s.rows(), ["b"]);
  s.dispose();
});
