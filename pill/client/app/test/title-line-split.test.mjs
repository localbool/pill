// The one title line (design/title-line.css) and a phone's section bars (design/mobile-bar-line.css), read from the files:
// the two sheets load one after the other and split by frame, never by proposal. No browser, so CI's unit step runs it;
// what they draw is title-line-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const css = (path) => readFileSync(resolve(here, "../src/design", path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("the split: title-line.css is a desktop's and an iPad's, mobile-bar-line.css a phone's", () => {
  /** Every selector of a sheet: commas inside `:is()` and `:not()` do not part one. */
  const selectors = (text) =>
    [...text.replace(/@media[^{]*\{/g, "").matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/).map((s) => s.trim()));
  const title = selectors(css("title-line.css"));
  const bars = selectors(css("mobile-bar-line.css"));
  assert.ok(title.length >= 8 && bars.length >= 6, "both read");
  for (const s of title) assert.match(s, /^\.bd \.app\.r27:not\(\.phn(,\.sp-on)?\)>/, s);
  for (const s of bars) assert.match(s, /^\.bd \.app\.r27\.phn>/, s);
  // The 56px said once, for every bar that has it.
  assert.equal([...css("title-line.css").matchAll(/height:56px/g)].length, 1);
});

test("a phone's bar starts on the pane's edge, whichever way the page reads: the 6px it has is on its right", () => {
  assert.match(css("app.css"), /\.bd \.app\.r27\.phn>\.main>\.pgh\{[^}]*padding:6px 6px 0 0\}/, "the bar's own, physical");
  const bars = css("mobile-bar-line.css");
  assert.match(bars, /\.pgh:not\(\.wrh\)\{align-items:center;gap:0\}/, "its trail, then its name, in a row from the start");
  assert.doesNotMatch(bars, /padding-(?:left|right)|margin-(?:left|right)/, "no side of its own");
  // The one first button a phone's bar still has, the search's own way out, by the direction it reads.
  assert.match(css("app.css"), /\.bd \.app\.r27\.phn>\.main>\.pgh>\.ib:first-child,[^{]*\{[^}]*padding:0 0 0 calc\(var\(--phx\) - 5\.4px\)/, "the padding it turns");
  // The pane's own start margin (Queue's 20px) is taken back on both sides, in app.css alone.
  assert.match(css("screens.css"), /\.app>\.main:where\(\.s10h\)[^{]*\{[^}]*margin-inline-start:20px\}/, "what is taken back");
  assert.match(css("app.css"), /\.bd \.app\.r27\.phn>\.main\{margin-inline:0;/);
  assert.match(css("app.css"), /\.bd \.app\.r27\.phn>\.th\{[^}]*;margin-inline:0;/, "a thread's pane too");
  assert.doesNotMatch(bars, /\.main\.s10h\{/, "said once");
});
