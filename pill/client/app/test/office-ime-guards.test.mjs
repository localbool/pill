// Review 1 N4 (PO-1B-R m6): every Office text box that commits, moves or finds on a key lets an input method confirm a
// word first. Safari reports that key as `keyCode 229`, others as `isComposing`. Each handler must return on either
// before it prevents anything, so a Japanese, Chinese or Korean word is never cut off as a commit.
// Read from source only: the editors are not loaded, and this file never changes them.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";

const OFFICE = resolve(dirname(fileURLToPath(import.meta.url)), "../src/deliverables/office");
const GUARD = "if (e.isComposing || e.keyCode === 229) return;";

/** The source with comments taken out (as `office-built-in.test.mjs` reads it), so a comment never satisfies a check. */
const code = (rel) =>
  asEnglish(readFileSync(resolve(OFFICE, rel), "utf8"), { tr: "" })
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/**
 * The body of the first key handler (`opener`, an inline `onKeyDown={(e) => {` by default) at or after `anchor`, by
 * brace matching (no braces sit in its strings).
 */
function keyHandlerAfter(src, anchor, opener = "onKeyDown={(e) => {") {
  const at = src.indexOf(anchor);
  assert.ok(at >= 0, `anchor ${JSON.stringify(anchor)} is in the source`);
  const open = src.indexOf(opener, at);
  assert.ok(open >= 0, `a key handler follows ${JSON.stringify(anchor)}`);
  const start = src.indexOf("{", src.indexOf("=>", open)) + 1;
  let depth = 1;
  let i = start;
  for (; i < src.length && depth > 0; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
  }
  assert.equal(depth, 0, `the handler after ${JSON.stringify(anchor)} closes`);
  return src.slice(start, i - 1);
}

// Each site: the file, a unique anchor at or before its handler, what must also come before the guard (`before`) or
// after it (`after`), and the first thing it does to a key (`acts`: `e.preventDefault()` unless said).
const SITES = [
  { file: "SpreadsheetEditor.tsx", name: "find in sheet", anchor: 'aria-label="Find in sheet"' },
  { file: "SpreadsheetEditor.tsx", name: "formula bar", anchor: 'aria-label="Cell contents"' },
  // The grid must never see a composing key, so the cell editor stops it first, then returns on the guard.
  { file: "SpreadsheetEditor.tsx", name: "cell editor", anchor: "onBlur={() => void commitInline()}", before: ["e.stopPropagation();"] },
  { file: "SpreadsheetEditor.tsx", name: "sheet rename", anchor: "onBlur={() => commitRename()}" },
  // Iter 3B: Find and replace's Find (Enter steps) and Replace with (Enter replaces).
  { file: "SpreadsheetEditor.tsx", name: "find and replace · find", anchor: 'class="dlv-input dlv-ss-find-q"' },
  { file: "SpreadsheetEditor.tsx", name: "find and replace · replace with", anchor: 'class="dlv-input dlv-ss-find-by"' },
  // Review 2 R3: the panel's own keys (Escape closes it) wait for an input method's word, so its cancel keeps the panel.
  { file: "SpreadsheetEditor.tsx", name: "find and replace · panel", anchor: 'role="dialog" aria-label="Find and replace"', opener: "onKeyDown={(e: KeyboardEvent) => {", acts: "closeFindReplace()" },
  { file: "DocumentEditor.tsx", name: "table cell", anchor: 'class="dlv-office-cell-edit"' },
  // #21955 residual 1: the paragraph box (a named handler) guards before Escape too, so an IME's cancel keeps the box.
  { file: "DocumentEditor.tsx", name: "paragraph box", anchor: "const onEditKey = (e: KeyboardEvent) => {", opener: "const onEditKey = (e: KeyboardEvent) => {" },
  // Track 3B-Link: the Link panel's address field (Enter applies, Escape closes back to the paragraph).
  { file: "DocumentEditor.tsx", name: "link address", anchor: "aria-label={DOCS_WORDS.linkField}" },
  // Docs pictures: the Alt text box (Enter saves, Escape cancels).
  { file: "DocumentEditor.tsx", name: "alt text", anchor: "ref={mountAlt}" },
  { file: "PresentationEditor.tsx", name: "deck text box", anchor: 'class="dlv-od-edit"' },
  // PO-2D: the slide canvas's own keys (a named handler). Iter 3B: Find and Find and replace are taken from a field
  // too, so the guard comes first and a field's keys stay its own after them (pinned in order below).
  { file: "PresentationEditor.tsx", name: "slide canvas keys", anchor: "const onKey = (e: KeyboardEvent) => {", opener: "const onKey = (e: KeyboardEvent) => {", after: ["if (isField(e.target)) return;"] },
  // Iter 3B: Find and replace's Find box (Enter steps, Escape closes) and its Replace with box (Enter replaces).
  { file: "PresentationEditor.tsx", name: "find box", anchor: 'placeholder="Find"' },
  { file: "PresentationEditor.tsx", name: "replace box", anchor: 'aria-label="Replace with"' },
  // PO-2D: a colour's hex box; Enter blurs it (which applies the colour) rather than being prevented.
  { file: "PresentationEditor.tsx", name: "colour hex box", anchor: "aria-label={`${label} hex`}", acts: ".blur()" },
  // 1D: the toolbar's font size box; Enter blurs it (which applies the size).
  { file: "PresentationEditor.tsx", name: "font size box", anchor: 'class="dlv-input dlv-sp-font-input"', acts: ".blur()" },
  // 1D: Present's keys (a named handler on the window, live only while the show is on).
  { file: "PresentationEditor.tsx", name: "slideshow keys", anchor: "const onShowKey = (e: KeyboardEvent) => {", opener: "const onShowKey = (e: KeyboardEvent) => {" },
];

describe("Office editors: the input-method guard comes before any key is prevented (Review 1 N4)", () => {
  for (const site of SITES) {
    test(`${site.file} · ${site.name}`, () => {
      const body = keyHandlerAfter(code(site.file), site.anchor, site.opener);
      const guard = body.indexOf(GUARD);
      assert.ok(guard >= 0, `${site.name}: guard present`);
      const acts = site.acts ?? "e.preventDefault()";
      const act = body.indexOf(acts);
      assert.ok(act > guard, `${site.name}: guard (${guard}) before the first ${acts} (${act})`);
      // Nothing the handler does (a commit, a move, a find) runs before the guard.
      const head = body.slice(0, guard);
      assert.doesNotMatch(head, /\b(?:commit\w*|step|runFind|cancelInline|setRenaming|setEditing|editCell|edit|typeDraft)\(/, `${site.name}: nothing acts before the guard`);
      for (const b of site.before ?? []) assert.ok(head.includes(b), `${site.name}: ${b} comes before the guard`);
      for (const a of site.after ?? []) assert.ok(body.indexOf(a, guard) > guard, `${site.name}: ${a} comes after the guard`);
    });
  }

  test("PresentationEditor.tsx · slide canvas keys: guard, then Find and replace, then a field's keys kept, then the canvas", () => {
    // Iter 3B regression: Find/Replace once sat before the guard, so Safari's 229 was prevented. A field's own keys must
    // still never reach the canvas: that return must survive between the Find block and the first canvas action.
    const src = code("PresentationEditor.tsx");
    for (const a of ['placeholder="Find"', 'aria-label="Replace with"']) assert.equal(src.split(a).length - 1, 1, `${a} is a unique anchor`);
    const body = keyHandlerAfter(src, "const onKey = (e: KeyboardEvent) => {", "const onKey = (e: KeyboardEvent) => {");
    const at = (s) => {
      const i = body.indexOf(s);
      assert.ok(i >= 0, `onKey has ${s}`);
      return i;
    };
    const guard = at(GUARD);
    const find = at("if (!props.compact && (isFindKey(e) || isReplaceKey(e))) {");
    const findEnd = body.indexOf("return;", find);
    const field = at("if (isField(e.target)) return;");
    const canvas = at('if (e.key === "Escape" && marquee) {');
    assert.ok(guard < find, `guard (${guard}) before Find and replace (${find})`);
    assert.ok(findEnd > find && findEnd < field, `Find and replace returns (${findEnd}) before the field check (${field})`);
    assert.ok(field < canvas, `field check (${field}) before the first canvas key (${canvas})`);
    assert.equal(body.split(GUARD).length - 1, 1, "one guard in onKey");
    assert.equal(body.split("if (isField(e.target)) return;").length - 1, 1, "one field return in onKey");
  });

  test("no key handler in a text box loses its guard unseen: the guard count per editor is pinned", () => {
    // The sites above (the document paragraph box is also pinned in office-document.test.mjs). A new text box
    // that commits on a key adds its own site here.
    const count = (f) => code(f).split(GUARD).length - 1;
    assert.equal(count("SpreadsheetEditor.tsx"), 7);
    assert.equal(count("DocumentEditor.tsx"), 4);
    assert.equal(count("PresentationEditor.tsx"), 7);
  });

  test("the guard, run as written: composing or Safari's 229 returns, plain keys go on", () => {
    // The exact text every site above is checked for, evaluated: a change to GUARD that lets a composing key through fails here.
    const returns = new Function("e", `${GUARD.replace("return;", "return true;")} return false;`);
    assert.equal(returns({ key: "Enter", isComposing: true, keyCode: 13 }), true, "Chrome/Firefox: composing Enter");
    assert.equal(returns({ key: "Enter", isComposing: false, keyCode: 229 }), true, "Safari: 229 after compositionend");
    assert.equal(returns({ key: "Process", isComposing: false, keyCode: 229 }), true, "a Process key mid-word");
    assert.equal(returns({ key: "Enter", isComposing: false, keyCode: 13 }), false, "a plain Enter commits");
    assert.equal(returns({ key: "Escape", isComposing: false, keyCode: 27 }), false, "a plain Escape cancels");
  });
});
