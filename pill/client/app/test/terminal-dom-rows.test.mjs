// What `src/terminal/domRows.ts` takes out of xterm.js's own sheet, against the words xterm.js 6 writes (`DomRenderer.ts`);
// and its cursor, which blinks as the member's Motion says and is never left off.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadMany } from "./ts.mjs";

const [{ BLINK_MS, blinking, selectionApart }, { motionChanged }] = await loadMany(["terminal/domRows", "appearance/motion"]);

const T = ".xterm-dom-renderer-owner-1";
const sheet = (on, off) =>
  `${T} .xterm-rows { color: #fff;}${T} .xterm-selection { position: absolute; top: 0; left: 0; z-index: 1; pointer-events: none;}` +
  `${T}.focus .xterm-selection div { position: absolute; background-color: ${on};}${T} .xterm-selection div { position: absolute; background-color: ${off};}${T} .xterm-fg-1 { color: #f00; }`;

test("the selection's colours are taken out, so another of them is the same sheet", () => {
  const a = selectionApart(sheet("#111111", "#222222"));
  const b = selectionApart(sheet("#111111", "#0a84ff"));
  assert.equal(a.css, b.css);
  assert.deepEqual([a.on, a.off, b.off], ["#111111", "#222222", "#0a84ff"]);
  assert.match(a.css, /1\.focus \.xterm-selection \{ --tm-sel: var\(--tm-sel-on\);\}/);
  assert.match(a.css, /1 \.xterm-selection div \{ position: absolute; background-color: var\(--tm-sel, var\(--tm-sel-off\)\);\}/);
  assert.doesNotMatch(a.css, /\.focus[^{]* div/, "a rule on every div as the keyboard comes and goes");
  assert.match(a.css, /\.xterm-fg-1 \{ color: #f00; \}$/);
});

test("a sheet with no selection in it is given back as it is", () => {
  const css = `${T} .xterm-rows span { display: inline-block; height: 100%; vertical-align: top;}`;
  assert.deepEqual(selectionApart(css), { css, on: undefined, off: undefined });
});

test("xterm.js still writes its selection as this reads it", () => {
  const src = readFileSync(new URL("../node_modules/@xterm/xterm/src/browser/renderer/dom/DomRenderer.ts", import.meta.url), "utf8");
  assert.match(src, /\.focus \.\$\{SELECTION_CLASS\} div \{` \+\s*` position: absolute;` \+\s*` background-color: \$\{colors\.selectionBackgroundOpaque\.css\};`/);
  assert.match(src, /_themeStyleElement\.textContent = styles/);
  assert.match(src, /_dimensionsStyleElement\.textContent = styles/);
});

test("the cursor blinks, and stands on with less motion: the member's choice, over the device's own", (t) => {
  const had = { document: globalThis.document, matchMedia: globalThis.matchMedia };
  const root = { dataset: {} };
  let device = false;
  globalThis.document = { documentElement: root };
  globalThis.matchMedia = () => ({ get matches() { return device; }, addEventListener() {}, removeEventListener() {} });
  t.mock.timers.enable({ apis: ["setInterval"] });
  let at = 10_000;
  t.mock.method(performance, "now", () => at);
  let off = false;
  const cursor = { toggleAttribute: () => (off = !off), removeAttribute: () => (off = false) };
  const host = { querySelector: (sel) => (sel === "[data-blinked]" && !off ? null : cursor) };
  const step = () => ((at += BLINK_MS), t.mock.timers.tick(BLINK_MS));
  const blink = blinking(host, () => true);
  try {
    step();
    assert.equal(off, true, "off for a step");
    // Reduced in Pill, though the device asks for nothing.
    root.dataset.uMotion = "reduced";
    motionChanged();
    assert.equal(off, false, "on at once, never left off");
    (step(), step());
    assert.equal(off, false, "and stands");
    // Full in Pill, though the device asks for less.
    device = true;
    root.dataset.uMotion = "full";
    motionChanged();
    step();
    assert.equal(off, true, "blinks");
    delete root.dataset.uMotion;
    motionChanged();
    assert.equal(off, false, "left to the device: stands");
    root.dataset.uMotion = "full";
    motionChanged();
    step();
    blink.stop();
    root.dataset.uMotion = "reduced";
    motionChanged();
    assert.equal(off, true, "stopped, it is told nothing more");
  } finally {
    blink.stop();
    Object.assign(globalThis, had);
  }
});
