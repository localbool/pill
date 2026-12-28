// The app's words for a page that is not the app (src/i18n/standalone.ts, for secrets.pill.link): the device's language,
// words filled as `t()` fills them, and nothing brought along that keeps, or needs, anything of the member's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { APP, SRC, load } from "./appearance-lib.mjs";
import { uncommented } from "./i18n-lint.mjs";

const { formatMessage, resolveStaticLocale, staticWords } = await load("i18n/standalone.ts");

test("it speaks the device's language, and English where the app has none of them", () => {
  assert.deepEqual([["zh-HK", "en"], ["zh"], ["fr", "zh-TW"], ["en-GB", "zh-CN"], ["fr"], []].map((l) => resolveStaticLocale(l)), ["zh-TW", "zh-CN", "zh-TW", "en", "en", "en"]);
});

test("words are filled as the app fills them: spaced in Chinese as the value asks, a number as the language writes it", () => {
  assert.equal(formatMessage("打开{name}", { name: "report.pdf" }, "zh-CN"), "打开 report.pdf");
  assert.equal(formatMessage("打开{name}", { name: "发布检查" }, "zh-CN"), "打开发布检查");
  assert.equal(formatMessage("PR {n}已合并", { n: 1204 }, "zh-CN"), "PR 1,204 已合并");
  assert.equal(formatMessage("PR {n} merged", { n: 1204 }, "en"), "PR 1,204 merged");
});

test("one namespace's words by key, in English where its own language has none", () => {
  const en = { send: "Send", "sent.count": "{n} sent", only: "In {n} days" };
  const own = { send: "傳送", "sent.count": "已傳送{n}則" };
  const t = staticWords("zh-TW", en, own);
  assert.deepEqual([t("send"), t("sent.count", { n: 3 }), t("only", { n: 2 })], ["傳送", "已傳送 3 則", "In 2 days"]);
  assert.deepEqual([staticWords("en", en, own)("send"), staticWords("zh-CN", en)("sent.count", { n: 3 })], ["Send", "3 sent"]);
});

test("all it imports is pure: no store, no storage, no signal, no page, and no catalog it was not given", () => {
  const seen = new Map();
  const read = (file) => {
    if (seen.has(file)) return;
    const text = uncommented(readFileSync(file, "utf8"));
    seen.set(file, text);
    for (const [, spec] of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)) {
      const at = spec.startsWith("@pill/sync/") ? join(APP, "../sync/src", spec.slice(11)) : /^\.\.?\//.test(spec) ? normalize(join(dirname(file), spec)) : assert.fail(`${file} imports ${spec}`);
      read(`${at.replace(/\.js$/, "")}.ts`);
    }
    assert.doesNotMatch(text, /\bimport\(|^\s*import\s+"/m, file);
  };
  read(join(SRC, "i18n/standalone.ts"));
  assert.ok(seen.size >= 4, [...seen.keys()].join());
  for (const [file, text] of seen) assert.doesNotMatch(text, /\b(?:localStorage|sessionStorage|indexedDB|document|window)\b|solid-js|catalogs\//, file);
});
