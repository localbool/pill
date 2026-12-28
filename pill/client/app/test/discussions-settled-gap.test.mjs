// The sidebar's gap above the first fold under Discussions (or Home's Threads). Outcomes' Settled fold sits inside its
// section, flush under the list; the Discussions folds (Working, Snoozed, Settled) are the section's siblings in
// `<nav class="col">`, so `.col`'s grid gap stood between them until `.col>section:not(.tfl)+.tfl` took it back.
// The stylesheets and the sidebar are read as source, as the app's other unit tests read them. No page is opened.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));

const FIRST_FOLD = ".col>section:not(.tfl)+.tfl";
const NEXT_FOLD = ".col>.tfl+.tfl";
// The quiet hairline over the first fold (Option A, waves/active #37062): only with rows above it, 8px + 1px + 8px.
const HAIRLINE_FOLD = ".bd .app.r27>.col>section:not(.tfl):has(li)+.tfl";

/** Every `.css` file under `src`, relative to it. */
function cssFiles(dir = SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(path);
    return e.name.endsWith(".css") ? [relative(SRC, path)] : [];
  });
}

/** The innermost style rules of a stylesheet (those inside `@media`, `@scope` and the like too): selectors and declarations, in order. */
function rules(text) {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  for (const m of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = [];
    for (const d of m[2].split(";")) {
      const at = d.indexOf(":");
      if (at > 0) list.push([d.slice(0, at).trim().toLowerCase(), d.slice(at + 1).trim()]);
    }
    out.push({ selectors: splitTop(m[1].trim(), ","), decls: new Map(list), list });
  }
  return out;
}

/** Splits on `sep` outside parentheses and brackets. */
function splitTop(s, sep) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** A complex selector's compounds, left to right, split at combinators (space, `>`, `+`, `~`) outside parentheses. */
function compounds(sel) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of sel.trim()) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && (ch === " " || ch === ">" || ch === "+" || ch === "~")) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** One compound's parts: its type, classes, ids, attribute names, pseudo-classes (with their argument) and pseudo-element. */
function parts(compound) {
  const p = { type: null, classes: [], ids: [], attrs: [], pseudos: [], element: false };
  let i = 0;
  const ident = () => {
    const m = /^-?[_a-zA-Z0-9\\-]+/.exec(compound.slice(i)) ?? [""];
    i += m[0].length;
    return m[0];
  };
  const group = (open, close) => {
    let depth = 0;
    const start = i;
    for (; i < compound.length; i++) {
      if (compound[i] === open) depth++;
      else if (compound[i] === close && --depth === 0) break;
    }
    i++;
    return compound.slice(start + 1, i - 1);
  };
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === "*") {
      p.type = "*";
      i++;
    } else if (ch === ".") {
      i++;
      p.classes.push(ident());
    } else if (ch === "#") {
      i++;
      p.ids.push(ident());
    } else if (ch === "[") {
      p.attrs.push(/^\s*([\w-]+)/.exec(group("[", "]"))?.[1].toLowerCase() ?? "");
    } else if (ch === ":") {
      i++;
      if (compound[i] === ":") {
        i++;
        p.element = true;
      }
      const name = ident().toLowerCase();
      const arg = compound[i] === "(" ? group("(", ")") : null;
      if (["before", "after", "first-line", "first-letter", "marker", "placeholder", "selection", "backdrop"].includes(name)) p.element = true;
      else p.pseudos.push({ name, arg });
    } else if (/[\w-]/.test(ch)) {
      p.type = ident().toLowerCase();
    } else i++;
  }
  return p;
}

/**
 * The live sidebar: `div.bd > div.app.r27 (scr pd, and phn side dock sb-off sb-collapsing isync as they apply) >
 * nav.col`, whose direct children are `.pj`, the nav `ul`, the Outcomes and Discussions sections, the
 * `section.tfl` folds and `.stz`. A compound left of a selector's subject can only be one of those ancestors or earlier
 * siblings, so one naming any other class never reaches a fold or the nav.
 */
const LIVE = new Set(["bd", "scr", "pd", "app", "r27", "phn", "side", "dock", "sb-off", "sb-collapsing", "isync", "col", "pj", "tfl", "stz"]);
const FOLD = { type: "section", classes: ["tfl"], attrs: ["class", "aria-label"] };
const NAV = { type: "nav", classes: ["col"], attrs: ["class", "aria-label"] };

/** Whether `compound` may select the element `el` (one of FOLD, NAV), or, with `el` left out, a live ancestor or sibling. */
function compoundCould(compound, el) {
  const p = parts(compound);
  if (p.element) return false;
  if (el) {
    if (p.type && p.type !== "*" && p.type !== el.type) return false;
    if (p.ids.length > 0) return false;
    if (!p.classes.every((c) => el.classes.includes(c))) return false;
    if (!p.attrs.every((a) => el.attrs.includes(a))) return false;
  } else if (!p.classes.every((c) => LIVE.has(c))) return false;
  for (const { name, arg } of p.pseudos) {
    if (arg === null) {
      if (name === "root") return false;
      continue; // :last-child, :hover, :scope and the like: may hold.
    }
    const list = splitTop(arg, ",");
    if (["is", "where", "matches", "any", "-webkit-any"].includes(name)) {
      if (!list.some((s) => selectorCould(s, el))) return false;
    } else if (name === "not" && el) {
      // Rules the element out only when an argument is a plain compound the element always has (`.tfl`, `section`).
      const always = (s) => {
        const q = parts(s);
        return compounds(s).length === 1 && q.pseudos.length === 0 && q.attrs.length === 0 && q.ids.length === 0 && !q.element
          && (!q.type || q.type === "*" || q.type === el.type) && q.classes.every((c) => el.classes.includes(c));
      };
      if (list.some(always)) return false;
    }
  }
  return true;
}

/** Whether a complex selector may select `el` in the live sidebar (or, with `el` left out, a live ancestor or sibling). */
function selectorCould(sel, el) {
  const cs = compounds(sel);
  if (cs.length === 0) return false;
  return compoundCould(cs[cs.length - 1], el) && cs.slice(0, -1).every((c) => compoundCould(c, undefined));
}

const px = (v) => {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v ?? "");
  return m ? Number(m[1]) : NaN;
};

/** The row gap a rule's declarations leave, the last of `gap`, `grid-gap`, `row-gap` and `grid-row-gap` winning; undefined if none. */
function rowGap(list) {
  let gap;
  for (const [prop, value] of list) {
    if (prop === "gap" || prop === "grid-gap") gap = value.split(/\s+/)[0];
    else if (prop === "row-gap" || prop === "grid-row-gap") gap = value;
  }
  return gap;
}

const appCss = source("design/app.css");
const appRules = rules(appCss);
const ruleFor = (list, sel) => list.filter((r) => r.selectors.length === 1 && r.selectors[0] === sel);

test("the first fold under Discussions takes back exactly .col's grid gap", () => {
  const col = ruleFor(rules(source("design/board9c.css")), ".col");
  assert.equal(col.length, 1, "board9c.css has one `.col` rule");
  const colGap = px(rowGap(col[0].list));
  assert.equal(colGap, 20, ".col keeps its 20px gap");

  const first = ruleFor(appRules, FIRST_FOLD);
  assert.equal(first.length, 1, `app.css declares ${FIRST_FOLD} once`);
  assert.deepEqual([...first[0].decls.keys()], ["margin-top"], "it sets the top margin and nothing else");
  const firstFoldMarginTop = px(first[0].decls.get("margin-top"));
  assert.equal(firstFoldMarginTop, -20);
  assert.equal(colGap + firstFoldMarginTop, 0, "Discussions to its first fold is flush, as Outcomes to Settled is");
});

test("no live sidebar stylesheet gives .col another row gap the first fold's margin would no longer cancel", () => {
  const seen = [];
  const wrong = [];
  for (const file of cssFiles()) {
    for (const r of rules(source(file))) {
      const gap = rowGap(r.list);
      if (gap === undefined) continue;
      for (const sel of r.selectors) {
        // Only rules that may reach the live `nav.col`: the static design boards (`.col:where(.s10h, .s10h *)` in
        // screens.css, `.col:where(.th .ask, ...)` in ask.css) name classes no live ancestor has.
        if (!selectorCould(sel, NAV)) continue;
        seen.push(`${file}: ${sel}`);
        if (px(gap) !== 20) wrong.push(`${file}: ${sel} { row gap ${gap} }`);
      }
    }
  }
  assert.ok(seen.includes("design/board9c.css: .col"), "the scan reads board9c's `.col`");
  assert.ok(!seen.some((s) => s.startsWith("design/screens.css:")), "the static design boards stay out of it");
  assert.deepEqual(wrong, [], "every row gap on the live .col is 20px");
});

test("the three fold rules stand in app.css with their values", () => {
  const cl = ruleFor(appRules, ".tfl .cl");
  assert.equal(cl.length, 1, ".tfl .cl is kept");
  assert.equal(cl[0].decls.get("padding-left"), "0");
  assert.equal(px(ruleFor(appRules, FIRST_FOLD)[0]?.decls.get("margin-top")), -20, "the first fold sits flush");
  const next = ruleFor(appRules, NEXT_FOLD);
  assert.equal(next.length, 1, `${NEXT_FOLD} is kept`);
  assert.equal(px(next[0].decls.get("margin-top")), -18, "sibling folds stay 2px apart (Option A, #37062)");
});

/** From `open` (the index of a `<section`), the index just past its matching `</section>`. */
function sectionEnd(text, open) {
  const tag = /<section\b|<\/section>/g;
  tag.lastIndex = open;
  let depth = 0;
  for (let m; (m = tag.exec(text)); ) {
    depth += m[0] === "</section>" ? -1 : 1;
    if (depth === 0) return tag.lastIndex;
  }
  return -1;
}

test("Sidebar.tsx: Outcomes' Settled is inside its section; the Discussions folds are the section's siblings", () => {
  const sb = source("shell/Sidebar.tsx");

  const fold = sb.slice(sb.indexOf("function Fold("));
  assert.ok(sb.includes("function Fold("), "the Fold component is there");
  assert.match(fold.slice(0, fold.indexOf("\n}\n")), /<section\s+class="tfl"\s+aria-label=\{props\.name\}[\s>]/, "a fold is a `section.tfl`");

  const outcomesOpen = sb.indexOf('<section aria-label="Outcomes">');
  assert.ok(outcomesOpen >= 0, "Outcomes renders its section");
  const outcomes = sb.slice(outcomesOpen, sectionEnd(sb, outcomesOpen));
  assert.ok(outcomes.includes('<div class="tfl">'), "Outcomes' Settled is a `div.tfl` inside the section");
  assert.ok(!/<Fold[\s>]/.test(outcomes), "Outcomes draws no sibling folds (its Settled head is a FoldHead, inside it)");

  // The section's opening tag, whatever comes before its label (a `ref`, since the drag rework).
  const threadsLabel = sb.indexOf('aria-label={props.project ? "Discussions" : "Threads"} onKeyDown');
  const threadsOpen = threadsLabel >= 0 ? sb.lastIndexOf("<section", threadsLabel) : -1;
  assert.ok(threadsOpen >= 0, "Threads renders its Discussions (or Home's Threads) section");
  const threadsEnd = sectionEnd(sb, threadsOpen);
  assert.ok(threadsEnd > threadsOpen, "the section closes");
  assert.ok(!/<Fold[\s>]/.test(sb.slice(threadsOpen, threadsEnd)), "no fold sits inside the section");

  const after = sb.slice(threadsEnd).replace(/^\s*(\{\/\*[\s\S]*?\*\/\}\s*)*/, "");
  // Each fold under its own switch (Sidebar sections): a <Show> draws no element, so the folds stay the section's siblings.
  assert.match(after, /^<Show when=\{!half\(\)\.alone\(\)\}>\s*<Show when=\{sections\(\)\.working\}>\s*<Fold id="working" name="Working"/, "the folds follow, gated by the half");
  const gated = after.slice(0, after.indexOf("</>"));
  for (const name of ["Working", "Waiting", "Snoozed", "Settled"]) assert.ok(gated.includes(`<Fold id="${name.toLowerCase()}" name="${name}"`), `${name} is a sibling fold`);
});

/** The top-margin properties a rule sets. */
const topMargins = (r) => [...r.decls.keys()].filter((k) => ["margin", "margin-top", "margin-block", "margin-block-start"].includes(k));

test("the override scan tells live fold selectors from unrelated ones", () => {
  const could = (sel) => selectorCould(sel, FOLD);
  for (const sel of [
    "*", ".col>*", "nav>*", "*+*", ".col>section", "section.tfl", ".col>:is(.tfl)", ".col>:where(.tfl)",
    ".bd .app.r27>.col>:is(.tfl)", ".bd .app.r27>.col>[aria-label=Settled]", ".bd .app.r27>.col>:last-child",
    ":is(.phn,.phw) .col>*", ".col>section:not(.tfl)+.tfl", ".col>.tfl+.tfl", ".col>.pj+*",
  ]) assert.ok(could(sel), `${sel} may reach a fold`);
  for (const sel of [
    ".fl>*", ".pz-w>*", ".dph>*+*", ".akd-nl+*", ".col>section:not(.tfl)", ".col>div", ".col>.stz", ".tfl .cl",
    ".col>section::before", ".col>[data-x]", ".col:where(.s10h, .s10h *)>*", ".col>:is(.ord)", "#x", ":root",
  ]) assert.ok(!could(sel), `${sel} never reaches a fold`);
  assert.ok(selectorCould(".col", NAV) && selectorCould(".bd :is(.col)", NAV), "the live nav");
  assert.ok(!selectorCould(".col:where(.s10h, .s10h *)", NAV) && !selectorCould(".col:where(.th .ask, .th .ask *)", NAV), "the design boards");
  assert.equal(rowGap([["gap", "20px"], ["row-gap", "8px"]]), "8px", "row-gap after gap wins");
  assert.equal(rowGap([["grid-row-gap", "8px"], ["gap", "20px 4px"]]), "20px", "gap after row-gap wins");
});

test("no stylesheet overrides the margin on a fold under .col, besides the fold rules and the hairline's", () => {
  const allowed = new Set([FIRST_FOLD, NEXT_FOLD, HAIRLINE_FOLD]);
  const files = cssFiles();
  assert.ok(files.includes("design/app.css") && files.includes("design/board9c.css"), "the scan reads the stylesheets");
  const clashes = [];
  const found = [];
  for (const file of files) {
    for (const r of rules(source(file))) {
      const margin = topMargins(r);
      if (margin.length === 0) continue;
      for (const sel of r.selectors) {
        if (!selectorCould(sel, FOLD)) continue;
        if (allowed.has(sel)) found.push(sel);
        else clashes.push(`${file}: ${sel} { ${margin.join(", ")} }`);
      }
    }
  }
  assert.deepEqual(found.sort(), [NEXT_FOLD, FIRST_FOLD, HAIRLINE_FOLD].sort(), "the scan finds the fold rules themselves");
  assert.deepEqual(clashes, [], "nothing else sets a fold's top margin");
});

/** The body of the first `@media` block in `text` that opens with `head` and holds `needle`. */
function mediaBlock(text, head, needle) {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = bare.indexOf(head); at >= 0; at = bare.indexOf(head, at + 1)) {
    const open = bare.indexOf("{", at);
    let depth = 0;
    for (let i = open; i < bare.length; i++) {
      if (bare[i] === "{") depth++;
      else if (bare[i] === "}" && --depth === 0) {
        const body = bare.slice(open + 1, i);
        if (body.includes(needle)) return body;
        break;
      }
    }
  }
  return null;
}

test("a fold's head row is the finger's 44 wherever its button is: under a finger on the desktop frame as on the phone", () => {
  const sux = source("design/sidebar-ux.css");
  const TABLET = ".bd .app.r27:not(.phn)>.col .tfl>.cl";
  const coarse = mediaBlock(sux, "@media (pointer:coarse)", TABLET);
  assert.ok(coarse, `sidebar-ux.css sets ${TABLET} inside @media (pointer:coarse)`);
  const inBlock = rules(coarse);
  assert.equal(px(ruleFor(inBlock, TABLET)[0]?.decls.get("height")), 44, "the row is 44 under a finger");
  assert.equal(px(ruleFor(inBlock, ".bd .app.r27:not(.phn)>.col .fh")[0]?.decls.get("height")), 44, "beside the button's own 44");
  // Never outside a finger's media: a mouse keeps the 32px row (board9c's `.cl`) and its 32px button.
  const all = rules(sux).filter((r) => r.selectors.includes(TABLET));
  assert.equal(all.length, 1, `${TABLET} is set once, in the coarse block`);
  assert.equal(px(ruleFor(rules(source("design/board9c.css")), ".cl")[0]?.decls.get("height")), 32, "the desktop's row stays 32");
  assert.equal(px(ruleFor(appRules, ".fh")[0]?.decls.get("height")), 32, "and its button 32");
  // The phone's own row and button, untouched.
  assert.equal(px(ruleFor(rules(sux), ".bd .app.r27.phn>.col .tfl>.cl")[0]?.decls.get("height")), 44, "the phone's row stays 44");
  assert.equal(px(ruleFor(appRules, ":is(.phn,.phw) .fh")[0]?.decls.get("height")), 44, "and its button 44");
});
