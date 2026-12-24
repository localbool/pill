// layout-lint's Wiki walk reads the list only on the Wiki's measured pane. Wiki.tsx starts its pane at 0 (`data-pane`
// absent) until its ResizeObserver's first width, and `wikiLayout(0)` reads as wide, so at 640x900 the inline list is
// drawn for a moment before "Docs" replaces it: a wait that counted those rows saw "inline", then audited a list that
// was gone ([missing-view] Wiki [640x900]), or, when the observer won, waited out its whole 15s before trying "Docs".
// wikiListExpr is run here against a stub page; the walk is read out of layout-lint.mjs by its text.
//
//   node --test test/layout-lint-wiki-pane.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WIKI_PANE_MEASURED, wikiListExpr } from "./layout-lint.mjs";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const lint = readFileSync(join(here, "layout-lint.mjs"), "utf8");
const wikiSrc = readFileSync(resolve(here, "../src/wiki/Wiki.tsx"), "utf8");
const W = await load("wiki/words");

const ROWS = ".wk .wk-nav .wk-row";
const CONTACT_ROWS = ".wk .wk-nav :is(.wk-row, .wk-sec)";

/** A page with a `.wk` (its `data-pane` if measured), so many rows per selector, and "Docs" in the bar or not. */
function page({ wk = true, pane, rows = {}, docs = false } = {}) {
  return {
    querySelector(sel) {
      if (sel === ".wk") return wk ? { dataset: pane === undefined ? {} : { pane: String(pane) } } : null;
      if (sel === ".wk .wk-bar .wk-pages") return wk && docs ? {} : null;
      throw new Error(`unexpected querySelector(${sel})`);
    },
    querySelectorAll(sel) {
      if (!(sel in rows)) throw new Error(`unexpected querySelectorAll(${sel})`);
      return { length: wk ? rows[sel] : 0 };
    },
  };
}
const run = (expr, doc) => new Function("document", `return ${expr};`)(doc);

test("an unmeasured pane settles nothing, even with the inline list drawn (the 640x900 race)", () => {
  assert.equal(run(wikiListExpr(ROWS), page({ rows: { [ROWS]: 5 } })), "");
  assert.equal(run(wikiListExpr(ROWS), page({ pane: 0, rows: { [ROWS]: 5 } })), "");
  assert.equal(run(wikiListExpr(ROWS), page({ wk: false, rows: { [ROWS]: 0 } })), "");
  assert.equal(run(WIKI_PANE_MEASURED, page({ rows: {} })), false);
  assert.equal(run(WIKI_PANE_MEASURED, page({ pane: 640, rows: {} })), true);
});

test("a measured narrow pane is the sheet, at once, whatever rows linger", () => {
  assert.equal(run(wikiListExpr(ROWS), page({ pane: 640, docs: true, rows: { [ROWS]: 0 } })), "sheet");
  assert.equal(run(wikiListExpr(ROWS), page({ pane: 640, docs: true, rows: { [ROWS]: 5 } })), "sheet");
});

test("a measured wide pane is inline with three rows, and still waiting with fewer", () => {
  assert.equal(run(wikiListExpr(ROWS), page({ pane: 1100, rows: { [ROWS]: 3 } })), "inline");
  assert.equal(run(wikiListExpr(ROWS), page({ pane: 1100, rows: { [ROWS]: 2 } })), "");
  assert.equal(run(wikiListExpr(ROWS, 2), page({ pane: 1100, rows: { [ROWS]: 2 } })), "inline");
  // A contact's wiki counts its sections as rows.
  assert.equal(run(wikiListExpr(CONTACT_ROWS), page({ pane: 1100, rows: { [CONTACT_ROWS]: 3 } })), "inline");
  assert.equal(run(wikiListExpr(CONTACT_ROWS), page({ rows: { [CONTACT_ROWS]: 3 } })), "");
});

test("what the gate stands on: an unmeasured pane reads as wide, and data-pane is set only once measured", () => {
  assert.deepEqual(W.wikiLayout(0), { changed: true, list: true, tocColumn: true });
  assert.equal(W.wikiLayout(640).list, false);
  assert.match(wikiSrc, /createSignal\(0, \{ ownedWrite: true \}\);[\s\S]{0,400}new ResizeObserver\(\(\[e\]\) => e && setPaneW\(/);
  assert.match(wikiSrc, /class=\{\{ main: true, wk: true,[^\n]*data-pane=\{paneW\(\) \|\| undefined\}/);
  assert.match(wikiSrc, /class="wk-ib wk-pages"/);
});

/** A function's body in layout-lint.mjs, from its header to the next top-level declaration. */
function body(header) {
  const from = lint.indexOf(header);
  assert.ok(from >= 0, `layout-lint.mjs has ${header}`);
  const to = lint.slice(from + header.length).search(/\n(?:async )?function |\nexport |\nconst /);
  assert.ok(to > 0, `layout-lint.mjs ends ${header}`);
  return lint.slice(from, from + header.length + to);
}

test("the project wiki walk reads inline or sheet once, on the measured pane, with no bare row-count wait first", () => {
  const walk = body("async function wikiViews(");
  assert.match(walk, /const how = await app\.until\(wikiListExpr\("\.wk \.wk-nav \.wk-row"\), 15_000\)/);
  assert.match(walk, /const sheet = how === "sheet";/);
  assert.match(walk, /let listed = how === "inline";/);
  // The race: a wait on the inline rows alone, which an unmeasured pane passes and a measured narrow one burns out.
  assert.doesNotMatch(walk, /app\.until\(`\$\{rows\} >= 3`/);
  assert.doesNotMatch(walk, /app\.until\(`document\.querySelectorAll\('\.wk \.wk-nav \.wk-row'\)\.length >= 3`/);
  // Hive Review is looked for on the measured pane too.
  assert.match(walk, /await app\.until\(WIKI_PANE_MEASURED, 5_000\)[^\n]*\n\s*if \(!\(await app\.run\(`!!\$\{hive\}`\)\)\)/);
});

test("the contact wiki walk counts its list on the measured pane", () => {
  const walk = body("async function contactWikiWalk(");
  assert.match(walk, /app\.until\(wikiListExpr\("\.wk \.wk-nav :is\(\.wk-row, \.wk-sec\)"\), 15_000\)/);
  assert.doesNotMatch(walk, /\.length >= 3 \|\| !!document\.querySelector\('\.wk \.wk-bar \.wk-pages'\)/);
});
