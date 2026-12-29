// Go to file's polish (waves/active #37703, itm_01MAA7WTG75Q7QF5Q77H2RKVGM): the desktop palette is a panel, so its
// controls take a panel's step (the field, Search in, the chosen row and the keycaps showed nothing against it); its
// edge, its one 16px rhythm, a centred empty state with a way on ("Go up one folder", "Search all locations", "Clear"),
// and keycaps that read as keys. The pure part is compiled and run; the palette and its sheet are read as source.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (f) => asEnglish(readFileSync(resolve(SRC, f), "utf8"), { tr: "" });
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const X = await load("files/explorer");

/** A top-level rule's declarations by its exact selector, alone on its line, comments dropped (the first such rule). */
function block(css, selector) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const at = text.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `${selector} is styled`);
  return text.slice(text.indexOf("{", at) + 1, text.indexOf("}", at));
}

test("upOneFolder: the folder above what is typed, as typed, ending in its separator", () => {
  assert.equal(X.upOneFolder("/Users/a/Projects/nope"), "/Users/a/Projects/");
  assert.equal(X.upOneFolder("/Users/a/Projects/nope/"), "/Users/a/Projects/", "a typed folder's own separator");
  assert.equal(X.upOneFolder("  /Users/a/x.txt  "), "/Users/a/", "what is typed, trimmed");
  assert.equal(X.upOneFolder("/nope"), "/", "the root above a top folder");
  assert.equal(X.upOneFolder("~/Documents/nope"), "~/Documents/", "a leading ~ kept");
  assert.equal(X.upOneFolder("~/nope"), "~/");
  assert.equal(X.upOneFolder("C:\\Users\\a\\nope"), "C:\\Users\\a\\", "a Windows path keeps its separator");
  assert.equal(X.upOneFolder("C:\\nope"), "C:\\");
  assert.equal(X.upOneFolder("C:/foo/bar"), "C:/foo/", "a Windows path written with / keeps /");
  assert.equal(X.upOneFolder("C:/nope"), "C:/", "and its drive too");
  assert.equal(X.upOneFolder("\\\\?\\C:\\Users\\nope"), "C:\\Users\\", "a verbatim prefix dropped");
  for (const none of ["/", "~", "~/", "C:\\", "budget", "", "notes.md"]) assert.equal(X.upOneFolder(none), null, `nothing above ${JSON.stringify(none)}`);
});

test("Nothing at that path says one thing to check; the way up is a button, not a sentence", () => {
  const words = X.nothingWords("/nope/x", { path_jump: { path: "/nope/x", status: "not_found" }, volumes_indexed: [] }, []);
  assert.deepEqual(words, { title: "Nothing at that path", text: "Check the spelling." });
});

test("the empty state offers a way on: Go up one folder, Search all locations, Clear", () => {
  const goto = code(read("files/GoTo.tsx"));
  assert.match(goto, /<Match when=\{nothing\(\)\}>\{\(w\) => <Empty icon="i-search" title=\{w\(\)\.title\} text=\{w\(\)\.text\} actions=\{recovery\(\)\} \/>\}<\/Match>/);
  assert.match(goto, /const upTo = \(\) => \(found\(\)\?\.path_jump \? upOneFolder\(askedFor\(\)\) : null\);/, "from what was asked, only after a path's miss");
  assert.match(goto, /const widen = \(\) => !found\(\)\?\.path_jump && !!scope\(\);/, "every location only when one is chosen");
  assert.match(goto, /onClick=\{\(\) => typeIn\(up\(\)\)\}>\s*Go up one folder/);
  assert.match(goto, /onClick=\{\(\) => chooseScope\(""\)\}>\s*Search all locations/);
  assert.match(goto, /<Btn kind="quiet" class="fx-g-reset" onClick=\{\(\) => typeIn\(""\)\}>\s*Clear/);
  // Going up types the folder, asks at once and keeps the caret in the field, as Clear does.
  const typeIn = goto.slice(goto.indexOf("const typeIn = "), goto.indexOf("const chooseScope = "));
  for (const step of [/input\.value = text;/, /setQuery\(text\);/, /later\.cancel\(\);/, /void ask\(\);/, /input\?\.focus\(\);/]) assert.match(typeIn, step);
  assert.match(goto, /class="fx-g-clear"[\s\S]*?onClick=\{\(\) => typeIn\(""\)\}/, "the field's Clear is the same step");
  // Search in's choice and the empty state's "Search all locations" are one step: read by the request at once.
  const choose = goto.slice(goto.indexOf("const chooseScope = "), goto.indexOf("const chooseScope = ") + 200);
  assert.match(choose, /asks\.setScope\(v\);\s*setScope\(v\);/);
  assert.match(goto, /onChange=\{\(v\) => chooseScope\(v\)\}/);
});

test("the desktop palette is a panel: its controls take the panel's step, and it has an edge on the veil", () => {
  const css = read("design/files-explorer.css");
  const desk = block(css, '.fx-goto[data-at="desk"]');
  assert.match(desk, /--u-surf: var\(--u-panel\);/);
  assert.match(desk, /--u-step: var\(--u-control\);/, "never the ground's control, the panel's own colour");
  assert.match(desk, /--u-hover: color-mix\(in srgb, var\(--u-text\) 4%, transparent\);/);
  assert.match(desk, /--step: var\(--u-control\);/, "the shared Select reads --step");
  assert.match(desk, /background: var\(--u-panel\);/);
  assert.match(desk, /border: 1px solid color-mix\(in srgb, var\(--u-text\) 12%, transparent\);/, "the search palette's edge");
  assert.match(desk, /box-shadow: var\(--u-shadow-float\);/, "still the one floating surface with a shadow");
  const phone = block(css, '.fx-goto[data-at="phone"]');
  assert.match(phone, /background: var\(--u-ground\);/, "the phone's sheet is the ground");
  assert.doesNotMatch(phone, /--u-step/, "and keeps the ground's step");
});

test("one 16px rhythm: header, body and keys; the field and Search in one height on every pointer", () => {
  const css = read("design/files-explorer.css");
  assert.match(block(css, ".fx-g-top"), /gap: 10px;\s*padding: 12px 16px;/);
  assert.match(block(css, ".fx-g-body"), /padding: 8px 12px;/);
  const keys = block(css, ".fx-g-keys");
  assert.match(keys, /padding: 10px 16px;/);
  assert.match(keys, /background: color-mix\(in srgb, var\(--u-ink\) 28%, transparent\);/, "a step below the panel");
  assert.match(css, /\nhtml\[data-mode="paper"\] \.fx-g-keys,\n\.pd\[data-mode="paper"\] \.fx-g-keys \{\s*background: color-mix\(in srgb, var\(--u-ink\) 4%, transparent\);/, "a faint shade of ink in Paper");
  assert.match(css, /\nhtml\[data-mode="paper"\] \.pd\[data-mode="ink"\] \.fx-g-keys \{\s*background: color-mix\(in srgb, var\(--u-ink\) 28%, transparent\);/, "an Ink panel inside Paper");
  const field = block(css, ".fx-g-field");
  assert.match(field, /height: 40px;/);
  assert.match(field, /background: var\(--u-step\);\s*box-shadow: inset 0 0 0 1px var\(--u-rule\);/);
  assert.match(field, /padding-inline: 12px 6px;/, "logical sides");
  assert.match(block(css, ".fx-g-clear"), /width: 28px;\s*height: 28px;/, "28px under a mouse");
  assert.match(css, /@media \(any-hover: hover\) \{\s*\.fx-g-clear:hover \{\s*background: color-mix\(in srgb, var\(--u-text\) 8%, transparent\);/, "seen on the field's step");
  assert.match(block(css, '.fx-goto[data-at="phone"] .fx-g-field'), /height: 44px;\s*padding-inline-end: 4px;/, "the 36px Clear sits 4px in");
  const scope = block(css, ".fx-goto .fx-g-scope .sel.pd-sel.pd-sel > select");
  assert.match(scope, /height: 40px;\s*background-color: var\(--u-step\);\s*box-shadow: inset 0 0 0 1px var\(--u-rule\);/, "its colour alone: the kit's finger pill keeps its clip");
  assert.doesNotMatch(scope, /background:/);
  // The old screens' `.sel` (screens.css, under `.s10h`, where the palette is drawn) paints nothing round the pill.
  assert.match(block(css, ".fx-goto .fx-g-scope .sel.pd-sel.pd-sel"), /height: auto;\s*padding: 0;\s*background: none;/);
  // Nor lays its tap box over the select (it took the press) or dims it on hover.
  assert.match(block(css, ".fx-goto .fx-g-scope .sel.pd-sel.pd-sel::after"), /content: none;/);
  assert.match(block(css, ".fx-goto .fx-g-scope .sel.pd-sel.pd-sel:hover"), /opacity: 1;/);
  assert.match(read("files/GoTo.tsx"), /<div class="s10h fx-gw">/, "the scope the reset answers");
  assert.match(css, /\.fx-goto\[data-at="desk"\] \.fx-g-scope \.sel\.pd-sel\.pd-sel\.pd-sel > select \{\s*border-block-width: 0;/, "painted 44px beside the field on a tablet");
  assert.match(css, /\.fx-goto\[data-at="phone"\] \.fx-g-scope \.sel\.pd-sel\.pd-sel > select \{\s*height: 44px;/);
  assert.match(css.replace(/\/\*[\s\S]*?\*\//g, ""), /@media \(pointer: coarse\) \{\s*\.fx-goto\[data-at="desk"\] \.fx-g-field,\s*\.fx-goto\[data-at="desk"\] \.fx-g-scope \.sel\.pd-sel\.pd-sel > select \{\s*height: 44px;\s*\}\s*\.fx-goto\[data-at="desk"\] \.fx-g-field \{\s*padding-inline-end: 4px;\s*\}\s*\.fx-goto\[data-at="desk"\] \.fx-g-clear \{\s*position: relative;\s*width: 36px;\s*height: 36px;\s*\}\s*\.fx-goto\[data-at="desk"\] \.fx-g-clear::after \{\s*content: "";\s*position: absolute;\s*inset: -4px -4px;/, "a tablet's finger: the field, Search in and a 44px Clear as on the phone");
  assert.match(block(css, ".fx-g-hit"), /padding-block: 0;\s*padding-inline: 0 4px;/, "logical sides");
  assert.match(block(css, ".fx-g-trouble"), /padding: 16px 4px;/, "on the body's 12px, the 16px edge");
});

test("the empty state is centred in the palette, its icon in a medallion; keycaps read as keys", () => {
  const css = read("design/files-explorer.css");
  const empty = block(css, ".fx-g-body > .u-empty");
  for (const d of [/justify-items: center;/, /max-width: 360px;/, /margin-inline: auto;/, /padding: 40px 24px;/, /text-align: center;/, /gap: 6px;/]) assert.match(empty, d);
  const medal = block(css, ".fx-g-body > .u-empty > .u-ic");
  for (const d of [/box-sizing: content-box;/, /width: 18px;/, /padding: 10px;/, /border-radius: 12px;/, /background: var\(--u-step\);/, /box-shadow: inset 0 0 0 1px var\(--u-rule\);/]) assert.match(medal, d);
  assert.match(block(css, ".fx-g-body > .u-empty > h2"), /font: 600 15px\/22px var\(--u-sans\);/);
  assert.match(block(css, '.fx-goto[data-at="phone"] .fx-g-body > .u-empty'), /padding: 28px 20px;/);
  assert.match(block(css, ".fx-g-keys > span"), /display: inline-flex;\s*align-items: center;\s*gap: 6px;/);
  assert.match(block(css, ".fx-g-keys .u-kbd > span"), /background: var\(--u-step\);\s*box-shadow: inset 0 0 0 1px var\(--u-rule\);/);
  // No key list where nothing hovers, and the hiding rule comes after the list's own display (it lost to it before).
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const shown = text.indexOf("\n.fx-g-keys {");
  const hidden = text.lastIndexOf("@media (any-hover: none) {\n  .fx-g-keys {\n    display: none;");
  assert.ok(shown >= 0 && hidden > shown, "the any-hover: none rule follows .fx-g-keys { display: flex }");
});

test("the palette's sheet stays calm: no accent colour, no dots, logical sides", () => {
  const css = read("design/files-explorer.css");
  const from = css.indexOf("/* ---------------------------------------------------------------- Go to file */");
  const part = css.slice(from, css.indexOf("@media (prefers-reduced-motion: reduce)", from)).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(part, /#[0-9a-f]{3,8}\b|orange|--u-accent|--accent/i, "tokens only, never an accent");
  assert.doesNotMatch(part, /\b(margin|padding)-(left|right)\b|\b(left|right): (?!50%)/, "logical sides (the desk's centring aside)");
});
