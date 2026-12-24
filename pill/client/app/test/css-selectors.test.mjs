// The shared stylesheet helpers (test/css-selectors.mjs) the stylesheet tests read sheets and selectors with.

import { test } from "node:test";
import assert from "node:assert/strict";
import { atRuleHolding, balanced, splitList } from "./css-selectors.mjs";

test("splitList: a list splits at its top-level commas only, each selector trimmed", () => {
  assert.deepEqual(splitList(".a, .b:not(.c, :is(.d, .e)) .f,.g[title='x,y'] , .h"), [".a", ".b:not(.c, :is(.d, .e)) .f", ".g[title='x,y']", ".h"]);
  assert.deepEqual(splitList(".a"), [".a"]);
  assert.deepEqual(splitList("  .a ,\n .b  "), [".a", ".b"]);
  assert.deepEqual(splitList(""), []);
  assert.deepEqual(splitList(".a,,.b,"), [".a", ".b"], "no empty selector");
});

test("splitList: a comma nested in pseudo-classes, attributes, strings or after a `\\` stays in its selector", () => {
  // The old `/,(?![^(]*\))/` split cut each of these mid-selector.
  assert.deepEqual(splitList(":is(.a, :not(.b, :is(.c))), .d"), [":is(.a, :not(.b, :is(.c)))", ".d"]);
  assert.deepEqual(splitList(".x:not(.a, .b) .y, .z"), [".x:not(.a, .b) .y", ".z"]);
  assert.deepEqual(splitList('[aria-label="a, b"], .c'), ['[aria-label="a, b"]', ".c"]);
  assert.deepEqual(splitList('[aria-label="Open ("], .c'), ['[aria-label="Open ("]', ".c"], "a quoted paren opens nothing");
  assert.deepEqual(splitList("[title='a)'], .c"), ["[title='a)']", ".c"], "a quoted paren closes nothing");
  assert.deepEqual(splitList('[title="say \\"a, b\\""], .c'), ['[title="say \\"a, b\\""]', ".c"], "an escaped quote ends no string");
  assert.deepEqual(splitList(".a\\,b, .c"), [".a\\,b", ".c"], "an escaped comma is a class's own");
  assert.deepEqual(splitList(".a\\(, .b"), [".a\\(", ".b"], "an escaped paren opens nothing");
  assert.deepEqual(splitList("input:not([type=checkbox],[type=radio]),textarea"), ["input:not([type=checkbox],[type=radio])", "textarea"]);
});

test("splitList: a shadow list and a rule's declarations split as a selector list does", () => {
  assert.deepEqual(splitList("color-mix(in srgb,rgb(0,0,0) 20%,transparent) 0 0 0 1px,0 2px 4px #000"), ["color-mix(in srgb,rgb(0,0,0) 20%,transparent) 0 0 0 1px", "0 2px 4px #000"]);
  assert.deepEqual(splitList('background:url("data:image/svg+xml;a(b"),url(data:x;y);color:red;', ";"), ['background:url("data:image/svg+xml;a(b"),url(data:x;y)', "color:red"]);
});

test("balanced: escaped and quoted parens and brackets never count, so whole selectors pass", () => {
  for (const sel of [
    ".a",
    ".b:not(.c, :is(.d, .e)) .f",
    ".g[title='x,y']",
    ".a\\(",
    ".a\\)",
    ".a\\[x",
    ".a\\]",
    '[aria-label="Open ("]',
    "[aria-label='Close )']",
    '[title="a]"]',
    '[title="say \\"(\\""]',
    ":is(.a, :not(.b, :is(.c)))",
    "input:not([type=checkbox],[type=radio])",
    ".x::highlight(a)",
    "",
  ])
    assert.ok(balanced(sel), sel);
});

test("balanced: a selector cut mid-way, or truly unbalanced, still fails", () => {
  for (const sel of [
    ".a:not(.b",
    ".a)",
    ".a[x",
    ".a]",
    "[title=\"x]",
    "[title='x",
    ":is(.a, :not(.b)",
    ":is(.a))",
    ".a(]",
    ".a[)",
    ".a:not([x)]",
    ") .a (",
    "] .a [",
    ".a\\",
    '[title="x\\',
    '.a\\((',
    ".a:not(.b\\)",
  ])
    assert.ok(!balanced(sel), sel);
});

test("balanced: what splitList hands back from a whole list is whole, a cut of the old split is not", () => {
  const list = ':is(.a, :not(.b, :is(.c))), [aria-label="Open (, now"], .d\\(';
  const parts = splitList(list);
  assert.deepEqual(parts, [":is(.a, :not(.b, :is(.c)))", '[aria-label="Open (, now"]', ".d\\("]);
  for (const p of parts) assert.ok(balanced(p), p);
  const old = list.split(/,(?![^(]*\))/).map((s) => s.trim());
  assert.ok(old.some((p) => !balanced(p)), `the old split cuts one: ${JSON.stringify(old)}`);
});

test("atRuleHolding: the one block that holds the marker, whole, wherever it stands among blocks of the same query", () => {
  const Q = "@media (pointer:coarse)";
  const own = `${Q}{\n  .bar .btn{x:1}\n  @container c (min-width:1px){.bar .b{y:"}"}}\n  .z{w:1}\n}`;
  const css = `.a{b:c}\n${Q}{.first{x:1}}\n${own}\n.bar .btn{x:2}\n${Q}{.later{x:1}}\n`;
  assert.deepEqual(atRuleHolding(css, Q, ".bar .btn{"), { start: css.indexOf(own), text: own }, "nested blocks and a quoted brace stay in it");
  assert.equal(atRuleHolding(css, Q, ".later{").text, `${Q}{.later{x:1}}`);
  assert.throws(() => atRuleHolding(css, Q, ".gone{"), /^Error: 0 /, "none: said, never another block");
  assert.throws(() => atRuleHolding(css, Q, "{x:1}"), /^Error: 3 /, "several: said, never a guess");
});

test("atRuleHolding: a block that never closes throws, never the rest of the sheet", () => {
  const Q = "@media (pointer:coarse)";
  assert.throws(() => atRuleHolding(`${Q}{.a{x:1}\n.b{y:2}\n`, Q, ".b{"), /^Error: unclosed `@media \(pointer:coarse\)` block at 0$/);
  // Said even when a whole block holds the marker, and when nothing does.
  const css = `${Q}{.a{x:1}}\n${Q}{.b{y:2}`;
  for (const marker of [".a{", ".b{", ".gone{"]) assert.throws(() => atRuleHolding(css, Q, marker), /^Error: unclosed /, marker);
  // A closing brace that is quoted or escaped closes nothing, nor does a string or a `\\` the sheet ends in.
  for (const tail of ['.a{x:"}}"', ".a\\}{x:1}", '.a{x:"}}', ".a{x:1}\\"]) assert.throws(() => atRuleHolding(`${Q}{${tail}`, Q, ".a"), /^Error: unclosed /, tail);
});

test("atRuleHolding: an unclosed block is named by where it begins, not by the sheet's start or an earlier block", () => {
  const Q = "@media (pointer:coarse)";
  assert.throws(() => atRuleHolding(`.z{w:1}\n${Q}{.b{y:2}`, Q, ".b{"), { message: `unclosed \`${Q}\` block at 8` }, "past a rule");
  const before = `.z{w:1}\n${Q}{.a{x:1}}\n`;
  assert.throws(() => atRuleHolding(`${before}${Q}{.b{y:2}`, Q, ".b{"), { message: `unclosed \`${Q}\` block at ${before.length}` }, "past a whole block of the same query");
});
