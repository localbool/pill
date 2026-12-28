// Unified UX Wave I, read as text (no page, so CI runs it): an outcome's task groups, the open task and a project's
// outcomes are flat ledgers on the ground, never the old filled rounded .sec cards. The markup names each container's
// own flat class; the stylesheet's Wave I block holds them flat, divided by hairlines alone, 12px either side of each,
// with a finger's 44px on any coarse pointer. The pages themselves are measured in uux-wave-i-outcome-project.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (p) => asEnglish(readFileSync(resolve(SRC, p), "utf8"));

/**
 * The CSS with comments out and whitespace squeezed, so a check reads rules, not how they are laid out. A space that
 * is a descendant combinator stays, before a pseudo-class too (`.oc-ng :is(` is not `.oc-ng:is(`).
 */
const squeeze = (css) =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>+~])\s*/g, "$1")
    .replace(/([:(])\s+/g, "$1")
    .replace(/\s+\)/g, ")")
    // Inside a declaration block a colon is a property's, never a pseudo-class's.
    .replace(/\{([^{}]*)\}/g, (_, body) => `{${body.replace(/\s+:/g, ":")}}`)
    .trim();
/** Every declaration block for exactly this selector, at any depth (inside @media too), as a map of property to value. */
function decls(css, sel) {
  const out = [];
  const re = new RegExp(`(?:^|[{};])${squeeze(sel).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{([^{}]*)\\}`, "g");
  for (const m of css.matchAll(re)) out.push(Object.fromEntries(m[1].split(";").filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")), d.slice(d.indexOf(":") + 1)])));
  return out;
}
const RULE = "1px solid var(--u-rule,var(--line))";
const RAW = source("design/r5a-work.css");
const CSS = squeeze(RAW);
const START = "/* Outcome, task and project as flat Unified UX ledgers";
const END = "/* end Wave I */";

test("squeeze keeps a descendant space before a pseudo-class", () => {
  assert.equal(squeeze(".a :is(.b,.c) { x : 1 }"), ".a :is(.b,.c){x:1}");
  assert.equal(squeeze(".a:is( .b , .c ){x:1}"), ".a:is(.b,.c){x:1}");
  assert.notEqual(squeeze(".oc-ng :is(.fw)"), squeeze(".oc-ng:is(.fw)"));
});

test("the three containers drop the boxed .sec card for their own flat classes", () => {
  const project = source("project/Project.tsx");
  const outcome = source("outcome/Outcome.tsx");
  const task = source("outcome/Task.tsx");
  assert.match(project, /<section class="gl-p" aria-labelledby="gl-out">/);
  assert.match(outcome, /<div class="oc-ng ng" role="group" aria-label="Tasks, by status">/);
  assert.match(outcome, /<div class="oc-ng ng ngc">/);
  assert.match(task, /class="itm tkd"\n\s*aria-labelledby="itm-t"/);
  for (const [name, src] of [["Project.tsx", project], ["Outcome.tsx", outcome], ["Task.tsx", task]]) {
    assert.doesNotMatch(src, /class="sec[ "]/, `${name}: no boxed .sec card`);
  }
});

test("each one flat on the ground: no surface, no box, no inset", () => {
  for (const sel of [".s10e .itm.tkd", ".s10e .oc-ng"]) {
    const [d, ...more] = decls(CSS, sel);
    assert.ok(d && more.length === 0, `one rule: ${sel}`);
    assert.equal(d.background, "none", `no filled panel: ${sel}`);
    assert.equal(d["border-radius"], "0", `no rounded card: ${sel}`);
    assert.equal(d.padding, "0", `no card inset: ${sel}`);
    assert.equal(d.border, "0", `no box line: ${sel}`);
    assert.equal(d["min-width"], "0", `never wider than its column: ${sel}`);
  }
  // U6-T's pins on the task stay as they were.
  assert.match(CSS, /\.s10e \.itm\.tkd\{max-width:760px/);
  assert.equal(decls(CSS, ".s10e .itm.tkd")[0].gap, "0");
});

test("hairlines alone divide them, 12px either side of each", () => {
  for (const sel of [".s10e .oc-ng .gp+.gp", ".s10e .oc-ng+.oc-ng", "html .s10e .oc-ng+.u-fold.tkci"]) {
    assert.equal(decls(CSS, sel)[0]?.["border-top"], RULE, `the one hairline over: ${sel}`);
  }
  // Closed and the check-ins fold: the column's 12px gap pulled up by half, and 12px under the rule.
  assert.equal(decls(CSS, ".s10e .oc-ng+.oc-ng")[0]["margin-top"], "-6px");
  assert.equal(decls(CSS, ".s10e .oc-ng+.oc-ng>.gp:first-child")[0]?.["padding-top"], "12px");
  const ci = decls(CSS, "html .s10e .oc-ng+.u-fold.tkci")[0];
  assert.deepEqual([ci["margin-top"], ci["padding-top"]], ["-6px", "12px"], "check-ins: 12px under its rule, as Closed");
  // The check-ins rule ties the phone's (0,4,1) and wins by coming after it.
  const ours = RAW.indexOf("html .s10e .oc-ng+.u-fold.tkci{");
  const phones = RAW.indexOf('html[data-u-at="phone"] .s10e .u-fold.tkci{margin-top:0}');
  assert.ok(ours >= 0 && phones >= 0, "both rules are there");
  assert.ok(ours > phones, "after the phone's rule");
  // Later is no fold of its own any more: its outcomes are rows of the one list, under the same hairlines.
  assert.doesNotMatch(RAW, /#pj-later|\.pj-ops|\.ol2/, "none of the old outcome ledger's rules left");
});

test("the project page keeps a 16px gutter at its end beside the column, and a finger's 44px on any coarse pointer", () => {
  assert.equal(decls(CSS, ".app.r27:not(.phn)>.main.nar.dk.s10e")[0]?.["padding-inline"], "max(16px,calc((100% - 752px)/2))");
  const coarse = CSS.match(/@media \(any-hover:none\),\(pointer:coarse\)\{([^@]*?)\}\}/g)?.find((m) => m.includes(".oc-ng"));
  assert.ok(coarse, "the coarse-pointer block");
  assert.ok(coarse.includes(".s10e .oc-ng :is(.fw,.wg>.fold,.lk.sa,.ar){min-height:44px}"), coarse);
  // A project's outcome rows and the (i) over them (Help's `.inf`, 32px in .s10e) are 44px under a finger too.
  const glance = squeeze(source("glance/glance.css"));
  assert.match(glance, /@media \(pointer:coarse\)\{\.gl-r\.gl-ro,\.gl-oc,[^{]*\{min-height:44px\}/);
  assert.ok(glance.includes(".bd .app .gl-h .inf.pri-i{width:44px;height:44px;min-height:44px;"), glance);
  assert.match(source("outcome/Priority.tsx"), /class=\{\["pri-i", "pri-pop"\]\}/, "the (i) carries pri-i");
  assert.match(source("settings/Tip.tsx"), /PopoverTrigger class=\{props\.class \? `inf \$\{props\.class\[0\]\}` : "inf"\}/, "on Help's .inf trigger");
  // The past-threads chip keeps its fill on a hovered row as on the open one.
  assert.equal(decls(CSS, ".s10e .ar.ot:is(:hover,[aria-current])>.l1.tkl1>.tkpc")[0]?.background, "var(--u-control,var(--control))");
});

test("a narrow list beside an open task gives the task's title its row's whole first line", () => {
  const narrow = CSS.match(/@container \(max-width:380px\)\{(.*?\})\}/g)?.find((m) => m.includes(".s10e.tko .pn.ls"));
  assert.ok(narrow, "the narrow split-pane block");
  for (const rule of [
    '.s10e.tko .pn.ls .ar.ot{grid-template-areas:"t t" "w b" "x x"}',
    ".s10e.tko .pn.ls .ar.ot>.l1.tkl1{flex-direction:column;gap:4px}",
    ".s10e.tko .pn.ls .ar.ot>.l1.tkl1>.tkpc{margin-block:0;align-self:flex-start}",
    ".s10e.tko .pn.ls .u-fold.tkci .u-row-n{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal}",
  ]) assert.ok(narrow.includes(rule), `${rule} in ${narrow}`);
  // Only beside an open task (.tko): the phone's own list, and its rows, are not this block's.
  assert.doesNotMatch(narrow, /data-u-at|\.phn/);
  assert.ok(RAW.indexOf("@container (max-width:380px){") < RAW.indexOf(END), "inside the Wave I block");
});

test("the Wave I block uses tokens only", () => {
  const a = RAW.indexOf(START);
  const b = RAW.indexOf(END);
  assert.ok(a > 0 && b > a, "the Wave I block, bounded by its end marker");
  assert.doesNotMatch(squeeze(RAW.slice(a, b)), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, "no literal colour");
});
