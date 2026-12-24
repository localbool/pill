// The kit's segmented control (`Seg`, kit/Field.tsx; `.u-seg`, design/unified.css) under a finger: each choice's own
// box is a whole --u-tap high (44px, WCAG 2.5.5), not 4 under its track, on the phone's frame and wherever the pointer
// is coarse (a tablet on the desktop frame); to a mouse the choice stays 4 under its 32px track. Read from the
// stylesheet itself; test/kit-seg-coarse-shots.mjs measures it drawn (itm_01MAC5AZN1PEMEMVENXJ2CZBG5).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const css = readFileSync(resolve(SRC, "design/unified.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule outside an at-rule as [selector parts, declarations], and those inside `@media (pointer: coarse)`. */
function rules(text) {
  return [...text.matchAll(/(?<=^|[};])\s*([^{}@;]+)\{([^{}]*)\}/g)].map((m) => [m[1].split(",").map((s) => s.trim()), m[2]]);
}
const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
/** The stylesheet with every `@media` block taken out: the rules that hold whatever the pointer. */
const top = css.replace(/@media[^{]*\{[\s\S]*?\n\}/g, "");
const heightOf = (list, sel) =>
  list
    .filter(([sels]) => sels.includes(sel))
    .map(([, body]) => body.match(/(?:^|;|\s)height:\s*([^;]+);/)?.[1]?.trim())
    .filter(Boolean);

test("a choice is 4 under its track to a mouse", () => {
  // Outside every `@media` block, so the coarse block's own rule never counts here whatever its place in that block.
  assert.deepEqual(heightOf(rules(top), ".u-seg > button"), ["calc(var(--u-tap) - 4px)"]);
});

test("on the phone's frame (and the frame of old) a choice is a whole --u-tap high", () => {
  assert.deepEqual(heightOf(rules(top), 'html[data-u-at="phone"] .u-seg > button'), ["var(--u-tap)"]);
  assert.deepEqual(heightOf(rules(top), "html:not([data-u-at]) .phn .u-seg > button"), ["var(--u-tap)"]);
});

test("under a coarse pointer on any frame a choice is a whole --u-tap high, and --u-tap is a finger's 44px there", () => {
  assert.deepEqual(heightOf(rules(coarse), ".u-seg > button"), ["var(--u-tap)"]);
  assert.match(coarse, /html\[data-u-at="desk"\]\s*\{[^}]*--u-tap:\s*44px;/);
  assert.match(css, /html\[data-u-at="phone"\],\s*html:not\(\[data-u-at\]\) \.phn\s*\{[^}]*--u-tap:\s*44px;/);
});

test("a choice not made reads in the quieter ink over the boards' own `.scr button`, the choice made in full ink", () => {
  // The boards say `.scr button{color:inherit}` inside `@scope (.bd)`: of two rules of one weight the scoped one wins
  // whatever the order (scope proximity), so at one class the quieter ink never showed (#52471 #5).
  const board = readFileSync(resolve(SRC, "design/board9c.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(board, /@scope \(\.bd\)/);
  assert.match(board, /\.scr button\{[^}]*color:inherit/, "the rule this one outweighs; gone, the second class can go too");
  const list = rules(top);
  const inkOf = (sel) => list.filter(([sels, body]) => sels.includes(sel) && /(?:^|;|\s)color:/.test(body)).map(([, body]) => body.match(/(?:^|;|\s)color:\s*([^;]+);/)[1]);
  assert.deepEqual(inkOf(".u-seg.u-seg > button"), ["var(--u-text-2)"]);
  assert.deepEqual(inkOf('.u-seg > button[aria-checked="true"]'), ["var(--u-text)"]);
  // The two weigh the same (two classes and an element): the choice made is the later.
  const at = (sel) => list.findIndex(([sels]) => sels.includes(sel));
  assert.ok(at('.u-seg > button[aria-checked="true"]') > at(".u-seg.u-seg > button"));
});

test("a choice not made lights under a mouse, as a View's does; one that cannot be pressed does not", () => {
  const hover = [...css.matchAll(/@media \(hover: hover\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
  assert.match(hover, /\.u-seg > button:hover:not\(:disabled, \[aria-disabled="true"\]\) \{\s*color: var\(--u-text\);\s*\}/);
});

/**
 * Every rule, in any of the app's stylesheets, on a choice built on the kit's: [sheet, selector, declarations]. The
 * classes a screen puts beside `u-seg` (`class="u-seg ags-seg"`) are read from its markup: a rule on any of them is a
 * rule on the kit's choice. The bare legacy `seg` (settings' own control, design/app.css) is its own control and not
 * counted here. Views draw their own kit (sidebar-pages/kit.css; sidebar-pages-kit-seg.test.mjs).
 */
function choiceRules() {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(SRC);
  const beside = new Set(["u-seg"]);
  for (const p of files.filter((f) => f.endsWith(".tsx")))
    for (const m of readFileSync(p, "utf8").matchAll(/class=\{?["`]([^"`]*\bu-seg\b[^"`]*)["`]/g))
      for (const c of m[1].split(/\s+/)) if (/^[a-z][\w-]*$/.test(c) && c !== "seg") beside.add(c);
  assert.ok(beside.has("ags-seg"), `the classes beside u-seg: ${[...beside]}`);
  const onChoice = new RegExp(`\\.(?:${[...beside].join("|")})\\b[^\\s,>]*\\s*>\\s*(?::is\\()?button\\b`);
  const found = [];
  for (const p of files.filter((f) => f.endsWith(".css"))) {
    const sheet = relative(SRC, p).split(sep).join("/");
    if (sheet === "sidebar-pages/kit.css") continue;
    const text = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) if (m[1].split(",").some((x) => onChoice.test(x.trim()))) found.push([sheet, m[1].trim(), m[2]]);
  }
  return found;
}

test("no screen gives a choice built on the kit's a finger's height of its own: the kit's is every one's", () => {
  // The Agents filters (agents.css) and an integration's sheet (integrations.css) once each set 44px on their own; the kit's choice under a finger is that, so an override is
  // either the same twice or a different height for one screen.
  const own = choiceRules().filter(([sheet, , body]) => sheet !== "design/unified.css" && /(?:^|;|\s)(?:min-)?height\s*:/.test(body));
  assert.deepEqual(own.map(([sheet, sel]) => `${sheet}: ${sel}`), []);
});

test("a choice stands off its track by its tone alone, on every screen: no ring, no shadow, no border", () => {
  // Rules, Pill geometry: flat tone steps, never a 1px ring on an active choice (the setup editor's had one in Light).
  const lined = choiceRules().filter(([, , body]) => /(?:^|;|\s)(?:box-shadow|outline|border)\s*:(?!\s*(?:none|0)\s*(?:;|$))/.test(body));
  assert.deepEqual(lined.map(([sheet, sel]) => `${sheet}: ${sel}`), []);
});
