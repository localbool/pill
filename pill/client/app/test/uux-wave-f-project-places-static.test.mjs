// Unified UX Wave F (waves/active #15847), with no page: a project's places on its settings page are a section of the
// page as its others are (`.pjs2`: a name over the kit's hairline, flat rows on the ledger, no `.sec` box), its switch
// the kit's (`.u-switch` with its knob), No places yet's Open Places the kit's button, and the project's Integrations
// (the kit's `LSection`, `.us-sec`) 32 below the section above it, never butting it. Its rows are read from the kit's
// tokens only; under a finger each row takes the 48 a switch row takes on this page and Try sooner and Try later a 44
// press. The page drawn and measured is `uux-wave-f-project-places.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));

const parts = source("settings/ProjectParts.tsx");
const places = parts.slice(parts.indexOf("export function PlacesPart("), parts.indexOf("// ------------------------------------------------------------ integrations"));
const css = source("design/project-page.css");
const BEGIN = "/* ---- Wave F: a project's places, flat on the ledger (begin) ----";
const END = "/* ---- Wave F: a project's places, flat on the ledger (end) ---- */";
const waveF = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
/** A rule's body in `text`, by its exact selector (the first one). */
const rule = (text, selector) => {
  const at = text.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule ${selector}`);
  return text.slice(at, text.indexOf("}", at) + 1);
};
/** The body of a block (an at-rule or a nested one) opened by `head`, braces counted. */
const block = (text, head) => {
  const at = text.indexOf(head);
  assert.ok(at >= 0, `no block ${head}`);
  let depth = 0;
  for (let i = text.indexOf("{", at); i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(at, i + 1);
  }
  return text.slice(at);
};

test("Wave F: the places are a section of the page as the others are, not a boxed `.sec`", () => {
  assert.ok(places.length > 0, "PlacesPart found");
  assert.match(places, /<section class="pjs2 ppl" aria-labelledby="pp-h">/, "the page's own section, its .ppl kept");
  assert.doesNotMatch(places, /class="[^"]*\bsec\b[^"]*"/, "no .sec box in the places");
  assert.doesNotMatch(places, /\bset\b ppl|class="sec set/, "no .sec.set");
  // Its heading stays the section's own h2 (the page's order and layout's checks read `:scope > h2`).
  assert.match(places, /<section class="pjs2 ppl"[^>]*>\s*<h2 id="pp-h"/);
  // A21 and every capability kept.
  assert.match(places, /<li class=\{l\(\)\.on \? "ppr" : "ppr off"\} data-a21="">/);
  for (const s of ['class="ppu"', 'class="ppn"', 'class="ppst"', 'class="ppb"', 'class="pmv"', "Try ${l().name} sooner", "Try ${l().name} later", "WORDS.onePlace", "<Why why={act.why()} />", "project.set_places", "project.set_target"]) assert.ok(places.includes(s), s);
});

test("Wave F: each place's switch is the kit's, its knob in it, the last control of the row", () => {
  assert.match(places, /<Toggle class="u-switch" checked=\{l\(\)\.on\} disabled=\{kept\(l\(\)\)\} aria-label=\{`\$\{l\(\)\.name\} for \$\{str\(props\.project\.name\)\}`\} onCheckedChange=\{\(on: boolean\) => flip\(l\(\), on\)\}>\s*<i \/>\s*<\/Toggle>/);
  assert.doesNotMatch(places, /<Toggle class="sw"/, "not the older switch");
  const li = places.slice(places.indexOf("<li class="), places.indexOf("</li>"));
  assert.ok(li.indexOf("<Toggle") > li.indexOf('class="pmv"'), "the switch is the last control");
});

test("Wave F: No places yet, then the kit's Open Places, flat on the ledger", () => {
  const nil = places.slice(places.indexOf("fallback={"), places.indexOf('<ul class="ppu"'));
  assert.match(nil, /<div class="pp-nil">\s*<p class="q nil">No places yet<\/p>/);
  assert.match(nil, /<Btn onClick=\{\(\) => openSystem\("Places", null, true\)\}>Open Places<\/Btn>/, "the kit's button");
  assert.doesNotMatch(nil, /class="btn ton"|<button/, "no older button");
  const r = rule(waveF, ".pjc .pp-nil");
  for (const d of ["display: grid;", "justify-items: start;", "gap: 10px;", "padding: 12px 0;", "border-bottom: 1px solid var(--u-rule);"]) assert.ok(r.includes(d), `${d} in ${r}`);
});

test("Wave F: the project's Integrations stand 32 below the section above them, as every section of the page does", () => {
  assert.match(rule(css, ".pjc > .us-sec"), /margin-top: 32px;/);
  assert.match(rule(css, ".pjs2"), /margin-top: 32px;/, "the page's sections' own 32");
  // The page's order is unchanged: Memory, then Integrations, then the places, then Pause, Stop and Archive.
  const page = parts.slice(parts.indexOf("<ProjectIntegrations project={props.project} />"));
  assert.ok(page.indexOf("<PlacesPart") > 0 && page.indexOf("<PlacesPart") < page.indexOf('class="pjs2 pjlife"'));
  // The retired places section's heading selector is gone.
  assert.doesNotMatch(css, /\.pls > \.plh > h2/);
});

test("Wave F: each place's row is flush on the ledger, in the kit's tokens", () => {
  assert.ok(css.includes(BEGIN) && css.includes(END) && waveF.length > BEGIN.length, "the Wave F block is marked");
  const row = rule(waveF, ".pjc .ppu > .ppr[data-a21]");
  for (const d of ["grid-template-columns: minmax(0, 1fr) fit-content(48%);", "column-gap: 16px;", "min-height: var(--u-row-2);", "padding: 8px 0;", "border-top: 0;", "border-bottom: 1px solid var(--u-rule);", "border-radius: 0;", "background: none;"])
    assert.ok(row.includes(d), `${d} in ${row}`);
  assert.match(rule(waveF, ".pjc .ppr[data-a21] .ppn b"), /color: var\(--u-text\);\s*font: var\(--u-t-ui\);\s*font-weight: 500;/);
  assert.match(rule(waveF, ".pjc .ppr[data-a21].off .ppn b"), /color: var\(--u-text-2\);/);
  assert.match(rule(waveF, ".pjc .ppr[data-a21] .ppst"), /color: var\(--u-text-2\);\s*font: var\(--u-t-small\);/);
  assert.match(rule(waveF, ".pjc .ppr[data-a21] .ppst.bad"), /color: var\(--u-fault\);/, "the fault colour on the state word only");
  assert.match(rule(waveF, ".pjc .ppr[data-a21] .pmv"), /align-items: center;\s*gap: 4px;/);
  // A name never cut.
  assert.doesNotMatch(waveF, /nowrap|ellipsis/);
});

test("Wave F: the older list's phone rule and the shared empty line do not reach the page's places", () => {
  // settings2.css (under 600) gives `.ppu > .ppr` a 4px row gap and lays `.ppr .pmv` over two rows: one row here.
  assert.match(rule(waveF, ".pjc .ppu > .ppr[data-a21]"), /\brow-gap: 0;/);
  assert.match(rule(waveF, ".pjc .ppr[data-a21] .pmv"), /\bgrid-row: auto;/);
  // `.nil` (board9c.css) brings its own padding and height: the .pp-nil row gives the room instead.
  const nil = rule(waveF, ".pjc .pp-nil > .nil");
  assert.match(nil, /\bpadding: 0;/);
  assert.match(nil, /\bmin-height: 0;/);
});

test("Wave F: under a finger, a row takes a switch row's 48 and Try sooner, Try later and Open Places a 44 press", () => {
  for (const head of ["@media (any-hover: none), (pointer: coarse) {", 'html[data-u-at="phone"] {\n  .pjc .ppu']) {
    const b = block(waveF, head);
    assert.match(b, /\.pjc \.ppu > \.ppr\[data-a21\] \{\s*min-height: max\(48px, var\(--u-row-2\)\);/, `${head}: the row's 48`);
    assert.match(b, /\.pjc \.ppr\[data-a21\] \.pmv \.ib \{\s*min-width: var\(--u-tap\);\s*min-height: var\(--u-tap\);/, `${head}: a 44 press`);
    assert.match(b, /\.pjc \.pp-nil \.u-btn \{\s*min-height: var\(--u-tap\);/, `${head}: Open Places' 44`);
  }
});

test("Wave F: the page's stylesheet names no colour of its own, only the kit's tokens", () => {
  assert.doesNotMatch(css, /--u-line\b/, "the one hairline is --u-rule");
  assert.doesNotMatch(waveF, /#[0-9a-fA-F]{3,8}\b/, "no literal hex colour");
  assert.doesNotMatch(waveF, /\b(rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\(/, "no literal colour function");
  assert.doesNotMatch(waveF, /\bvar\(--(?!u-)[a-z]/, "only the kit's --u- tokens");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\(/, "none on the whole page either");
});
