// Where a new thread starts, its picker drawn as the Inbox's scope picker is (waves/active #54113): the places it
// offers (a pure module, run), and how it behaves and is drawn (read as source; seen in the real app by
// new-target-shots.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => readFileSync(resolve(SRC, path), "utf8");
const picker = source("shell/NewTargetPicker.tsx");
const css = source("design/in-app.css").replace(/\/\*[^]*?\*\//g, "");
/** The declarations of the first rule written with exactly this selector (never the last of a list of them). */
const rule = (sel) => css.match(new RegExp(`(?<!,)\\n${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

test("Home first, then the open projects in their order; a search on any part of a name", async () => {
  const { startPlaces } = await load("shell/newTarget");
  const projects = [{ id: "p1", name: "Pill" }, { id: "p2", name: "Old", state: "archived" }, { id: "p3", name: "Homestead" }];
  assert.deepEqual(startPlaces(projects, "").map((p) => p.id), [null, "p1", "p3"]);
  assert.deepEqual(startPlaces(projects, " HOME ").map((p) => p.id), [null, "p3"]);
  assert.deepEqual(startPlaces(projects, "pil").map((p) => p.id), ["p1"]);
});

test("the arrows alone scroll the list; a search goes back to the top, in sight; opening keeps the place in force", () => {
  assert.doesNotMatch(picker, /createEffect\((?:at|query),/, "neither the highlight moving nor the words clearing scrolls or resets the list");
  assert.match(picker, /onPointerMove=\{\(\) => setAt\(i\)\}/, "a mouse passing over a row highlights it, no more");
  assert.match(picker, /const step = [^]*?requestAnimationFrame\(\(\) => reveal\(at\(\)\)\);\s*\};/);
  assert.match(picker, /const search = \(words: string\) => \{\s*setQuery\(words\);\s*setAt\(0\);\s*requestAnimationFrame\(\(\) => reveal\(0\)\);\s*\};/);
  assert.match(picker, /onInput=\{\(e\) => search\(e\.currentTarget\.value\)\}/);
});

test("one tile for every mark, Home's too; a long name is cut in its row", () => {
  assert.match(picker, /<span class="ntp-lead" aria-hidden="true">\s*<Show when=\{props\.p\.id\} fallback=\{<Ic i="i-home"/);
  assert.match(rule(".ntp-g"), /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(rule(".ntp-l"), /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(rule(".ntp-n"), /text-overflow: ellipsis;/);
});

test("flat and soft: no divider over a group, pills and 16px corners; uneven insets by the line's direction", () => {
  assert.doesNotMatch(rule(".ntp .ntp-lbl"), /border/);
  for (const s of [".ntp-pill", ".ntp-s", ".ntp-o"]) assert.match(rule(s), /border-radius: var\(--u-r-pill\);/, s);
  assert.match(rule(".ntp.ntp-pop"), /border: 0;\s*border-radius: var\(--u-r-window\);/);
  assert.match(rule(".ntp-pill"), /padding-inline: 5px 8px;/);
  const phone = rule('html[data-u-at="phone"] .ntp-pill');
  assert.match(phone, /height: 44px;\s*padding-inline: 8px 11px;\s*border-block: 4px solid transparent;/, "44 to the finger, 36 painted");
  assert.match(phone, /background-clip: padding-box;/, "its fill stops at the 36, never under the clear border");
  // Hover is a mouse's: a finger's tap leaves no tone on the pill.
  assert.match(css, /@media \(hover: hover\) \{\s*\.ntp-pill:hover \{/);
  assert.equal(css.match(/\.ntp-pill:hover/g).length, 1);
});

test("a search with no answer keeps the marks' own edge at each size; a name's figures are one width", () => {
  // `.ntp` over it: a sheet clears every paragraph's padding (`:is(.u-sheet…) :is(…p…)`, unified.css), a class alone loses.
  assert.match(rule(".ntp .ntp-none"), /padding: 8px;[^]*text-align: start;/, "beside its edge right to left too");
  assert.match(rule(".ntp-sheet .ntp .ntp-none"), /padding-inline: 10px;/);
  assert.doesNotMatch(css, /\n\s*\.ntp-none\b/, "never by its own class alone");
  assert.match(rule(":is(.ntp-pn, .ntp-n)"), /font-variant-numeric: tabular-nums;/);
});

test("a pick under a finger hands the focus to the new screen's pill; with a mouse the composer takes it", () => {
  assert.match(picker, /if \(p\.id === props\.project\) return;\s*if \(phone\(\)\) hapticTick\(\);\s*toPill\.picked\(\);\s*switchStart\(/, "said before the address moves: the screen is drawn afresh on it");
  assert.match(picker, /onSettled\(\(\) => \{\s*if \(toPill\.arrived\(\) && !mayAutoFocusPointer\(\)\) toPill\.focus\(\);\s*\}\);/, "taken by the one that comes, never from the composer");
});

test("both pickers hand the focus over by the one helper, each with its own pill, list and last pick", () => {
  const inbox = source("asks/InboxScopePicker.tsx");
  assert.match(picker, /const toPill = pillFocus\("\.th\.fresh \.ntp-pill", "\.ntp, \.u-sheet"\);/);
  assert.match(inbox, /const toPill = pillFocus\("\.main\.akn \.isp-pill", "\.isp, \.u-sheet"\);/);
  for (const tsx of [picker, inbox]) assert.doesNotMatch(tsx, /pickedAt|function focusPill/, "no copy of its own");
  assert.doesNotMatch(source("shell/pickerFocus.ts"), /^import/m, "a leaf: it imports nothing");
});

test("the hand-over: once for each pick, within 2s; 31 frames at most; never from the focus gone elsewhere, nor while inert", async () => {
  const { pillFocus } = await load("shell/pickerFocus");
  const real = Object.fromEntries(["document", "requestAnimationFrame", "performance"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  let now = 10_000;
  let frames = [];
  const body = { closest: () => null };
  const doc = { body, activeElement: body, pill: null, querySelector: (sel) => (sel === ".pill" ? doc.pill : null) };
  /** A pill that takes the focus unless `deaf`; `inert`: under a closing sheet. */
  const pill = (o = {}) => ({ inert: false, deaf: false, asked: [], closest(sel) { return sel === "[inert]" && this.inert ? {} : null; }, focus(how) { this.asked.push(how); if (!this.deaf) doc.activeElement = this; }, ...o });
  const frame = () => { const due = frames; frames = []; for (const f of due) f(); return due.length; };
  const run = () => { let n = 0; while (frame()) n++; return n; };
  try {
    put("performance", { now: () => now });
    put("requestAnimationFrame", (f) => frames.push(f));
    put("document", doc);
    const a = pillFocus(".pill", ".list, .u-sheet");
    const b = pillFocus(".pill", ".list, .u-sheet");

    assert.equal(a.arrived(), false, "no pick yet");
    a.picked();
    assert.equal(b.arrived(), false, "the other picker's pick is not this one's");
    now += 2000;
    assert.equal(a.arrived(), true, "2s after it, still");
    assert.equal(a.arrived(), false, "once");
    a.picked();
    now += 2001;
    assert.equal(a.arrived(), false, "too long ago");

    doc.pill = pill();
    a.focus();
    assert.equal(doc.activeElement, body, "never at once: from the next frame");
    assert.equal(run(), 1, "taken on the first, no more tried");
    assert.deepEqual(doc.pill.asked, [{ preventScroll: true }]);

    doc.activeElement = body;
    doc.pill = pill({ inert: true });
    a.focus();
    for (let i = 0; i < 5; i++) frame();
    assert.equal(doc.pill.asked.length, 0, "not while the page is inert");
    doc.pill.inert = false;
    run();
    assert.equal(doc.activeElement, doc.pill, "as soon as it is not");

    doc.activeElement = body;
    doc.pill = pill({ deaf: true });
    a.focus();
    assert.equal(run(), 31, "then given up");

    const own = { closest: (sel) => (sel === ".list, .u-sheet" ? {} : null) };
    doc.activeElement = own;
    doc.pill = pill();
    a.focus();
    run();
    assert.equal(doc.activeElement, doc.pill, "taken over from the picker's own list");

    const elsewhere = { closest: () => null };
    doc.activeElement = elsewhere;
    doc.pill = pill();
    a.focus();
    assert.equal(run(), 1, "no more tried");
    assert.equal(doc.activeElement, elsewhere, "left where it went");
    assert.equal(doc.pill.asked.length, 0);
  } finally {
    for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});

test("rows slip away under the search, and a scroll bar never makes the lit one lopsided; a name keeps its own direction", () => {
  assert.match(rule(".ntp-l"), /margin: -8px;\s*padding: 8px;[^]*mask-image: linear-gradient\(to bottom, transparent 0, #000 8px\);/, "at rest the faded 8px are padding");
  assert.match(rule(".ntp-pop .ntp-l"), /padding-inline-end: 0;/);
  assert.match(rule(".ntp-pop .ntp-l > *"), /max-width: calc\(var\(--ntp-w\) - 16px\);/, "as wide as the search, the bar in the list's own 8px");
  assert.match(rule(".ntp-sheet .ntp-l"), /scroll-padding-block: 8px var\(--ntp-foot\);/, "a row in sight is clear of the home indicator");
  for (const [name, tsx] of [["New discussion", picker], ["Inbox", source("asks/InboxScopePicker.tsx")]]) {
    assert.match(tsx, /<span class="ntp-n" dir="auto">/, `${name}'s list`);
    assert.match(tsx, /<span class="ntp-pn" dir="auto">/, `${name}'s pill`);
  }
});

test("the search takes the focus under a mouse or by the shortcut, never as a finger opens the list", () => {
  const rule = picker.match(/const toField = \(\) => ([^;]+);/)?.[1];
  assert.ok(rule, "one rule, asked by the sheet, the popover and the effect");
  const toField = new Function("byKey", "phone", "mayAutoFocusPointer", `return ${rule};`);
  const says = (key, phone, mouse) => toField(() => key, () => phone, () => mouse);
  assert.equal(says(false, true, false), false, "a phone's tap");
  assert.equal(says(false, false, false), false, "a tablet's tap");
  assert.equal(says(true, false, false), true, "Cmd+J on a tablet's keyboard");
  assert.equal(says(true, true, false), true, "Cmd+J on a phone's");
  assert.equal(says(false, false, true), true, "a mouse's click");
  assert.equal(says(true, false, true), true, "Cmd+J on the desktop");
  // Said to the sheet and to the popover, whose own default is the first field in it.
  assert.equal(picker.match(/initialFocus=\{toField\(\) \? FIELD : "content"\}/g)?.length, 2);
  assert.doesNotMatch(picker, /initialFocus="/);
  assert.match(picker, /if \(!o\) return void setByKey\(false\);/, "one opening's alone");
  assert.match(picker, /setByKey\(!open\(\)\);\s*setOpen\(\(o\) => !o\);/);
  assert.match(picker, /if \(field\) document\.querySelector<HTMLInputElement>\(FIELD\)\?\.focus\(\);\s*reveal\(i\);/, "the row in force in sight either way");
});

test("the arrows, Enter and Escape work from the list's frame too, each key taken once", () => {
  assert.match(picker, /const frameKey = [^]*?matches\?\.\(FRAME\)\) onKey\(e\);/, "the frame's own keys, never one from the search or Close");
  assert.equal(picker.match(/onKeyDown=\{onKey\}/g)?.length, 1, "the search's, on the search alone");
  assert.match(picker, /const FRAME = "\.ntp\.ntp-pop, \.ntp-sheet";/);
  assert.match(picker, /removeEventListener\("keydown", frameKey\)/);
});
