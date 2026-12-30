// The long lists of models in Settings (settings/virtualList.tsx, modelSwitches.tsx), with no page: which rows are drawn
// for where the screen is, and the spacers for the rest; a list of 50 or fewer drawn whole; the search, which waits for a
// pause in the typing only where the list is long; and a switch pressed, told to its own row and the count alone. How it
// scrolls, holds the row being read and keeps an open editor: model-lists-perf.mjs, in a browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const V = await load("settings/virtualList", { "solid-js": `import { For, createEffect, createMemo, createSignal, flush, onCleanup, untrack } from ${J(SOLID)};` });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const keysOf = (n) => Array.from({ length: n }, (_, i) => `m${i}`);

test("rows start where those before them end, one not measured taken at the guess", () => {
  const off = V.offsetsOf(["a", "b", "c"], new Map([["a", 40], ["c", 100]]), 76);
  assert.deepEqual([...off], [0, 40, 116, 216]);
  assert.deepEqual([-5, 0, 39, 40, 115, 116, 900].map((y) => V.rowAt(off, y)), [0, 0, 0, 1, 1, 2, 2]);
  assert.equal(V.rowAt(new Float64Array(1), 10), 0, "an empty list has no row to fall in, and none is asked of it");
});

test("the rows drawn cover the screen, eight more each side at least, and never more than 45 however long the list", () => {
  for (const n of [51, 460, 2000])
    for (const h of [48, 66, 76, 108, 160])
      for (const view of [390, 460, 844, 900, 1194]) {
        const off = V.offsetsOf(keysOf(n), new Map(), h);
        for (const at of [0, 0.1, 0.5, 0.93, 1]) {
          const lo = Math.max(0, off[n] - view) * at;
          const { start, end } = V.windowOf(off, lo, lo + view);
          const [first, last] = [V.rowAt(off, lo), V.rowAt(off, lo + view)];
          const said = `${n} rows of ${h}, ${view} high, at ${at}: ${start} to ${end}`;
          assert.ok(end - start <= 45, said);
          assert.ok(start <= Math.max(0, first - 8) && end >= Math.min(n, last + 9), said);
        }
      }
  // The list still below the screen, or left above it: its near end is there to be scrolled to.
  const off = V.offsetsOf(keysOf(460), new Map(), 76);
  assert.equal(V.windowOf(off, -3000, -2100).start, 0);
  assert.equal(V.windowOf(off, off[460] + 2000, off[460] + 2900).end, 460);
});

test("a row drawn in reach of the screen is not dropped again for what drawing it moved", () => {
  // The end of a list, a row there taller than it was taken for: drawn, it scrolls the page to where it is not wanted.
  const [near, far] = [{ start: 433, end: 460 }, { start: 434, end: 460 }];
  assert.deepEqual(V.steady(far, near, 460), near, "one more is wanted: drawn");
  assert.deepEqual(V.steady(near, far, 460), near, "one fewer: left as it is, so the two never take turns");
  assert.deepEqual(V.steady({ start: 10, end: 40 }, { start: 13, end: 43 }, 460), { start: 13, end: 43 }, "further on, it is let go");
  assert.deepEqual(V.steady({ start: 0, end: 20 }, { start: 0, end: 18 }, 18), { start: 0, end: 18 }, "nor is a row drawn that a shorter list has not got");
});

test("the hub says every row again after a write: only what differs is another row", () => {
  const was = [{ name: "a", enabled: true, caps: { tools: true } }, { name: "b", enabled: false }];
  const now = V.asBefore([{ name: "b", enabled: true }, { name: "a", enabled: true, caps: { tools: true } }, { name: "c" }], was, (m) => m.name);
  assert.equal(now[1], was[0], "says the same: the object it was, wherever it now stands");
  assert.deepEqual([now[0], now[2]], [{ name: "b", enabled: true }, { name: "c" }]);
});

const text = (parts) => parts.map((p) => ("row" in p ? p.row : `${p.id}:${p.gap}`)).join(" ");
test("what is left out is as tall as its rows, and the whole as tall as all of them", () => {
  const off = V.offsetsOf(keysOf(10), new Map([["m1", 50]]), 10);
  assert.equal(text(V.partsOf(off, { start: 0, end: 3, shift: 0 }, [])), "0 1 2 below-0:70");
  assert.equal(text(V.partsOf(off, { start: 4, end: 6, shift: 0 }, [])), "above-0:80 4 5 below-0:40");
  assert.equal(text(V.partsOf(off, { start: 7, end: 10, shift: 0 }, [])), "above-0:110 7 8 9");
  assert.equal(text(V.partsOf(off, { start: 4, end: 6, shift: -15 }, [])), "above-0:65 4 5 below-0:40", "the spacer above takes up what moved");
  assert.equal(text(V.partsOf(off, { start: 200, end: 230, shift: 0 }, [])), "above-0:140", "cut short under the window, until it is found again");
});

test("a row kept stays drawn wherever the screen is, in its own place", () => {
  const off = V.offsetsOf(keysOf(10), new Map(), 10);
  assert.equal(text(V.partsOf(off, { start: 4, end: 6, shift: 5 }, [1, -1, 8, 8, 5])), "above-0:10 1 above-1:25 4 5 below-0:20 8 below-1:10");
  assert.equal(text(V.partsOf(off, { start: 4, end: 6, shift: 0 }, [3, 6])), "above-0:30 3 4 5 6 below-0:30", "beside the window, no spacer between");
});

/** A search over `rows`, and how often a row's words were read. */
function find(names) {
  let read = 0;
  return solid.createRoot((dispose) => {
    const [rows, setRows] = solid.createSignal(names.map((name) => ({ name })));
    const f = V.createFind(rows, (r) => (read++, `${r.name} ID-${r.name}`));
    const seen = [];
    solid.createEffect(() => f.found().map((r) => r.name), (now) => void seen.push(now.length));
    solid.flush();
    return { ...f, setRows, seen, reads: () => read, dispose };
  });
}

test("a short list is searched at once, any case, by all a row's words", () => {
  const f = find(["Opus", "Sonnet", "Haiku"]);
  f.type(" id-SON ");
  solid.flush();
  assert.deepEqual([f.q(), f.asked(), f.found().map((r) => r.name)], [" id-SON ", "id-SON", ["Sonnet"]]);
  f.dispose();
});

test("a long one shows what is typed at once and is searched when the typing pauses, once; cleared, at once", async () => {
  const f = find(keysOf(460));
  assert.equal(f.reads(), 0, "no row's words are read before anything is asked");
  for (const q of ["m", "m4", "m45"]) {
    f.type(q);
    solid.flush();
    assert.deepEqual([f.q(), f.asked(), f.found().length], [q, "", 460]);
  }
  await wait(90);
  solid.flush();
  assert.deepEqual([f.asked(), f.found().length, f.seen], ["m45", 11, [460, 11]]);
  f.type("m459");
  await wait(90);
  solid.flush();
  assert.deepEqual([f.found().length, f.reads()], [1, 460], "each row's words are read once, not at every letter");
  f.type("");
  solid.flush();
  assert.equal(f.found().length, 460);
  f.dispose();
});

test("a switch pressed tells its own row and the count, and none of the other 459", async () => {
  const sent = (globalThis.__lists = []);
  const M = await load("settings/modelSwitches", {
    "solid-js": `import { createEffect, createSignal, onCleanup, untrack } from ${J(SOLID)}; const Show = null;`,
    "../sync": `const send = (name, args) => ({ answer: new Promise((answer) => globalThis.__lists.push({ args, answer })) });`,
    "../shell/hubSwitch": `const onHubSwitch = () => () => {};`,
    "../shell/refusals": `const plainWords = (r, or) => r || or;`,
    "../kit/Toast": `const toast = () => "", dismissToast = () => {};`,
    "../ui": `const str = (v) => (typeof v === "string" ? v : "");`,
  });
  globalThis.CSS ??= { escape: (s) => s };
  globalThis.document ??= { querySelector: () => null };
  const names = keysOf(460);
  await solid.createRoot(async (dispose) => {
    const [rev, setRev] = solid.createSignal(0);
    const [word, setWord] = solid.createSignal(new Map(names.map((k, i) => [k, i < 3])));
    const s = M.createModelSwitches({ lane: () => "lists", command: (model, enabled) => ({ name: "account.set_model", args: { model, enabled } }), rev, named: (k) => k });
    const told = [];
    let counts = [];
    for (const k of names) solid.createEffect(() => [s.on(k, false), s.why(k), s.saving(k)], () => void told.push(k));
    solid.createEffect(() => s.tally(word()), (n) => void counts.push(n));
    solid.flush();
    assert.deepEqual([told.length, counts], [460, [3]]);
    const during = async (what) => {
      told.length = 0;
      counts = [];
      await what();
      await wait(0);
      solid.flush();
      return [[...new Set(told)], counts.at(-1)];
    };
    assert.deepEqual(await during(() => s.press("m200", true)), [["m200"], 4]);
    assert.deepEqual(await during(() => s.press("m1", false)), [["m1"], 3]);
    assert.deepEqual((await during(() => sent[1].answer({ ok: false, reason: "no" }))), [["m1"], 4], "refused: its row and the count go back");
    assert.equal(s.why("m1"), "no");
    // Taken, and its row there: let go, the count by the row's own word.
    await during(() => sent[0].answer({ ok: true, rev: 7 }));
    assert.deepEqual(await during(() => (setWord((was) => new Map(was).set("m200", true)), setRev(7))), [["m200"], 4]);
    dispose();
  });
});

test("all four lists draw their rows so, and no rule asks every row of one what it holds", () => {
  for (const f of ["Auth", "PillRouter", "MultiSource", "Harnesses"]) {
    const src = readFileSync(new URL(`../src/settings/${f}.tsx`, import.meta.url), "utf8");
    assert.equal(src.match(/<VirtualRows each=/g)?.length, 1, f);
    assert.match(src, /= createFind\(/, f);
  }
  const css = readFileSync(new URL("../src/design/accounts.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replaceAll(":is(.acx-rows:where(:not(.acx-ml)) *)", "");
  for (const [rule] of css.matchAll(/[^{}]*:has\([^{}]*\{/g)) assert.doesNotMatch(rule, /\.acx-ml[^,{]*:has\(|\.acx-rows \.u-row:has\(/, rule.trim());
  // A jump that lands in a spacer stays where it landed: the browser never holds the page still by one.
  assert.match(css, /li\.acx-vpad\.acx-vpad \{[^}]*overflow-anchor: none;/);
});
