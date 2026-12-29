// Markdown's parser is the one without TeX (`WORDS_ALIAS`, vite.config.ts): the app draws no maths, and the renderer
// would otherwise bring the larger module to every launch.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORDS = join(APP, "node_modules/@pierre/words/dist");
const without = existsSync(WORDS) ? false : "no node_modules (npm ci)";

/** A module's bytes, as its package writes them in a script. */
const embedded = (name) => /atob\("([^"]+)"\)/.exec(readFileSync(join(WORDS, `${name}.wasm.mjs`), "utf8"))[1];

test("the build holds Markdown's parser once, the one without TeX", { skip: without || (existsSync(join(APP, "dist/index.html")) ? false : "no dist/ (npm run build)") }, () => {
  const dir = join(APP, "dist/assets");
  const scripts = readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dir, f), "utf8"));
  const holding = (name) => scripts.filter((s) => s.includes(embedded(name))).length;
  assert.equal(holding("words-no-math"), 1);
  assert.equal(holding("words"), 0);
});

test("it draws Markdown as the whole one does, maths off", { skip: without }, async () => {
  const [whole, plain] = await Promise.all([import("@pierre/words"), import("@pierre/words/no-math")]);
  const text = "# A *title*\n\nIt costs $5, then $6.\n\n- one\n  - two\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nconst a = 1;\n```\n\n[x](https://example.com) and `code`[^1]\n\n[^1]: A note\n";
  // Each gives the page's bytes.
  const html = (words, t) => new TextDecoder().decode(words.renderToHtml(t));
  assert.match(html(plain, text), /<table>[^]*\$5, then \$6|\$5, then \$6[^]*<table>/);
  for (const at of [12, 60, 95, 130, text.length]) assert.equal(html(plain, text.slice(0, at)), html(whole, text.slice(0, at)), `cut at ${at}`);
});
