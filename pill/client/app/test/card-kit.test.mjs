// The mini-app card kit the hub is built with (`crates/hub/src/cards/kit`, put into a page made with `kit: 1`): written
// from its sources as they are now, its colours the app's own in Dark and in Light, no larger than it may be, and nothing
// in it that would end the element it goes in, reach outside its page or run a string as code.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { KIT_GZIP_MOST, OUT, SHEETS, TOKENS, cardKit, heldInline, kitCss, resolved, rootTokens, tokensCss } from "../tools/gen-card-kit.mjs";
import { KIT, withKit } from "./cards-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(resolve(here, "../src", p), "utf8");
const kept = (f) => readFileSync(resolve(OUT, f), "utf8");
const sheets = () => SHEETS.map((s) => src(`design/${s}`));

test("the hub's card kit is what its sources say, and within its size", async () => {
  const { files, total } = await cardKit();
  for (const [name, text] of Object.entries(files)) assert.ok(kept(name) === text, `${name} is out of date: run node pill/client/app/tools/gen-card-kit.mjs`);
  assert.equal(KIT_GZIP_MOST, 16 * 1024);
  assert.ok(total <= KIT_GZIP_MOST, `${total} B gzipped`);
  assert.ok(gzipSync(KIT, { level: 9 }).length <= KIT_GZIP_MOST, "and as it goes into a page");
});

test("its tokens are the app's own colours, each down to the colour, in both modes", () => {
  const { dark, light } = rootTokens(sheets());
  const css = kept("kit.css");
  const [d, l] = [/^:root\{([^}]*)\}/.exec(css)[1], /^:root\{[^}]*\}@media \(prefers-color-scheme:light\)\{:root\{([^}]*)\}\}/.exec(css.replace("(prefers-color-scheme: light)", "(prefers-color-scheme:light)"))[1]];
  const of = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):([^;]+)/g)].map((m) => [m[1], m[2].trim()]));
  const [inDark, inLight] = [of(d), { ...of(d), ...of(l) }];
  assert.deepEqual(Object.keys(inDark).sort(), TOKENS.map(([k]) => k).sort());
  for (const [kit, app, as] of TOKENS)
    for (const [mode, from, given] of [["Dark", dark, inDark], ["Light", light, inLight]]) {
      const want = resolved(from, app);
      assert.equal(given[kit], as === "%" ? `${+(Number(want) * 100).toFixed(2)}%` : want, `--${kit} in ${mode}`);
      assert.ok(!given[kit].includes("var("), `--${kit} stands alone`);
    }
  // Two of them by hand, so that both sides are not wrong together.
  assert.deepEqual([inDark.text, inLight.text, inDark.blue, inLight.blue], ["#f4f4f1", "#121311", "#3388fb", "#1f55de"]);
  assert.deepEqual([inDark.card, inLight.card, inDark.wash, inLight.wash], ["#1d1e1b", "#e7e7e2", "24%", "16%"]);
});

test("a colour changed in the app's sheets changes the kit's, and one taken away stops it", () => {
  const was = sheets();
  const now = was.map((css) => css.replace("--c2-blue: #3388fb;", "--c2-blue: #0000ff;"));
  assert.notDeepEqual(now, was);
  assert.match(tokensCss(now), /--blue: #0000ff;/);
  assert.throws(() => tokensCss(was.map((css) => css.replaceAll(/--c2-teal: [^;]+;/g, ""))), /--c2-teal is not on the root/);
  const round = new Map([["--a", "var(--b)"], ["--b", "var(--a)"]]);
  assert.throws(() => resolved(round, "--a"), /goes round/);
  assert.equal(resolved(new Map([["--a", "mix(var(--x, var(--b, red)) 3%, var(--b))"], ["--b", "blue"]]), "--a"), "mix(blue 3%, blue)");
});

test("the kit's own sheet writes no colour, no left or right a page's direction would turn, and no ring", () => {
  const css = src("cards2/kit/kit.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|oklab)a?\(/gi), null);
  // A plot and a figure read left to right on any page, so theirs are what they say.
  const turned = css.split("\n").filter((line) => !/^pill-(?:figure|chart)\b|^:root/.test(line) && /(?:margin|padding|border)-(?:left|right)|[{;]\s*(?:left|right)\s*:|text-align:\s*(?:left|right)/.test(line));
  assert.deepEqual(turned, []);
  assert.doesNotMatch(css.replace(/@media \(forced-colors: active\) \{[\s\S]*?\n\}/, ""), /outline:(?!\s*none)|box-shadow/);
  const used = new Set([...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]));
  const own = ["pad", "to", "turn", "size", "big", "x", "k", "n", "i", "f"];
  assert.deepEqual([...used].filter((name) => !own.includes(name) && !TOKENS.some(([k]) => k === name)), [], "a token it reads is one it is given");
});

test("both parts sit whole in a page, and reach nothing outside it", () => {
  for (const f of ["kit.css", "kit.js"]) heldInline(f, kept(f));
  assert.throws(() => heldInline("x", "a</SCRIPT>b"), /would end or change/);
  assert.throws(() => heldInline("x", "a<!--b"), /would end or change/);
  assert.doesNotMatch(KIT, /\beval\(|new Function|[^.\w]Function\(|\bimport\(|\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|@import|url\(|localStorage|document\.cookie|postMessage/);
  assert.equal(KIT.replaceAll("http://www.w3.org/", "").includes("://"), false);
  assert.ok(kitCss().length < 12_000);
  assert.match(withKit("<p>x</p>"), /^<!doctype html><meta http-equiv="Content-Security-Policy"[^>]*><script>[\s\S]*?<\/script><style>[\s\S]*?<\/style><script>[\s\S]*?<\/script><p>x<\/p>$/);
});
