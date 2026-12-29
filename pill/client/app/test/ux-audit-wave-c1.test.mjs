// UI/UX Audit Wave C1 (waves/active #32920): what the touch floor, the title clamp and the strip fades hold to, read
// from the sheets and the thread's head. The rendered checks are test/ux-audit-wave-c1-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inEnglish } from "./said.mjs";

const said = await inEnglish("thread");

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (f) => readFileSync(resolve(SRC, f), "utf8");
/** The body of the first `@media <query> {` block, up to its closing brace at column 0. */
const media = (css, query) => {
  const at = css.indexOf(`@media ${query} {`);
  assert.ok(at >= 0, `@media ${query}`);
  const rest = css.slice(at);
  return rest.slice(0, rest.indexOf("\n}\n"));
};

test("UX-12: keycaps go where nothing hovers, in Files and in the toast", () => {
  assert.match(media(read("design/files-explorer.css"), "(any-hover: none)"), /\.fx-goto-b \.u-kbd,[^}]*display: none;/);
  assert.match(media(read("kit/toast-rich.css"), "(any-hover: none)"), /\.u-toasts \.u-toast-k \{\s*display: none;/);
});

test("UX-43: every toast button draws its own 44px press where nothing hovers, the footer's at -8px -5px", () => {
  const block = media(read("kit/toast-rich.css"), "(any-hover: none), (pointer: coarse)");
  assert.match(block, /\.u-toasts :is\(\.u-toast-x, \.u-toast-details-copy, \.u-toast-a, \.u-toast-det-toggle\)::after \{\s*content: "";[^}]*min-width: 44px;\s*min-height: 44px;/);
  assert.match(block, /\.u-toasts \.u-toast-foot :is\(\.u-toast-a, \.u-toast-det-toggle\)::after \{[^}]*inset: -8px -5px;/);
  assert.match(block, /\.u-toasts \.u-toast-det-link::after \{\s*content: "";\s*position: absolute;\s*inset: -8px -6px;/);
});

test("UX-43, UX-45: Search's kinds and a card's Open are 44px under a finger", () => {
  assert.match(read("search/search.css"), /@media \(any-hover:none\),\(pointer:coarse\)\{\s*\.skd-k,\.spj-b\{box-sizing:border-box;height:44px;min-width:44px;border-block:8px solid transparent;border-inline:0;border-radius:14px\/22px;background-clip:padding-box\}/);
  assert.match(read("thread/thread-lineage.css"), /@media \(any-hover:none\),\(pointer:coarse\)\{\.dlc-act\{min-width:44px;min-height:44px\}\}/);
});

test("UX-46: a thread's and a sub-agent's title hold to two lines; the full name in the tooltip, Rename as the description", () => {
  const css = read("design/inline-rename.css");
  assert.match(css, /\.bd \.thh :is\(#th-title,#th-run-title\)>\.th-title-btn>\.th-title-tx\{display:-webkit-box;[^}]*-webkit-line-clamp:2;line-clamp:2\}/);
  assert.match(css, /\.bd \.thh #th-run-title>\.th-title-btn\{display:block;/);
  const tsx = said(read("thread/Thread.tsx"));
  assert.match(tsx, /class="th-title-btn"\s+title=\{threadTitle\(row\(\)\?\.title\)\}\s+aria-description=\{t\(row\(\)\?\.project \? "thread\.pane\.renameDiscussion" : "thread\.pane\.renameThread"\)\}/);
  assert.match(tsx, /<span class="th-title-tx">\{threadTitle\(row\(\)\?\.title\)\}<\/span>/);
  assert.match(tsx, /<span class="th-title-btn" title=\{run\(\)\.task \|\| "Sub-agent"\}>\s*<span class="th-title-tx">\{run\(\)\.task \|\| "Sub-agent"\}<\/span>/);
});

test("UX-28: the phone's projects row fades on its scroll, mirrored right to left", () => {
  const css = read("design/sidebar-ux.css");
  const s = css.slice(css.indexOf("@supports (animation-timeline:scroll()){"));
  const block = s.slice(0, s.indexOf("\n}\n"));
  assert.match(block, /\.bd \.app\.r27\.phn>\.rail\{[^}]*mask-image:linear-gradient\(to right,[^}]*animation-timeline:scroll\(self inline\)\}/);
  assert.match(block, /\.bd \.app\.r27\.phn>\.rail:is\(\[dir=rtl\],\[dir=rtl\] \*\)\{[^}]*mask-image:linear-gradient\(to left,/);
});

test("UX-36: Sign in's pairing line has no dot", () => {
  assert.doesNotMatch(read("home/SignIn.tsx"), /class="gpd"/);
  assert.doesNotMatch(read("design/start.css"), /\.gpd\b/);
});
