// What a message's or a Markdown text's body says it is written in (`md/bodyLang.ts`), by the language the app speaks: no
// attribute at all for a text that is not Chinese in an English app, nor for any text on a hub that does not offer the
// app's languages: both are drawn as they always were.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMany } from "./ts.mjs";

const [B, D, O] = await loadMany(["md/bodyLang", "i18n/detect", "i18n/offered"], {
  "../i18n/store": "const activeLocale = () => globalThis.__locale;",
  "../i18n/detect": 'import { scriptLangForText as read } from "../i18n/detect";\nconst scriptLangForText = (text, ui) => ((globalThis.__reads = (globalThis.__reads ?? 0) + 1), read(text, ui));',
});
let offered = true;
O.chineseOfferedBy(() => offered);
const inApp = (locale, f) => {
  globalThis.__locale = locale;
  return f();
};

test("an English app marks Chinese alone; a Chinese one marks every body", () => {
  for (const [text, en, cn, tw] of [
    ["Fixed the build. It passes now.", undefined, "", ""],
    ["", undefined, "", ""],
    ["The label 简体中文 is in the list of languages", undefined, "", ""],
    ["这个问题已经修好了", "zh-Hans", "zh-Hans", "zh-Hans"],
    ["這個問題已經修好了", "zh-Hant", "zh-Hant", "zh-Hant"],
    // No character of one script alone: as the app's own language is.
    ["你好", "zh-Hans", "zh-Hans", "zh-Hant"],
  ]) {
    assert.deepEqual(["en", "zh-CN", "zh-TW"].map((l) => inApp(l, () => B.bodyLang(text))), [en, cn, tw], text);
    assert.deepEqual(["en", "zh-CN", "zh-TW"].map((l) => inApp(l, () => B.bodyLangs()(text))), [en, cn, tw], text);
  }
});

test("on a hub that does not offer the app's languages no text is marked, Chinese or not", () => {
  offered = false;
  try {
    for (const text of ["这个问题已经修好了", "這個問題已經修好了", "你好", "Fixed the build.", ""]) {
      assert.equal(inApp("en", () => B.bodyLang(text)), undefined, text);
      assert.equal(inApp("en", () => B.bodyLangs()(text)), undefined, text);
    }
    // One reader follows the hub's word, either way.
    const of = B.bodyLangs();
    assert.equal(inApp("en", () => of("这个问题已经修好了")), undefined);
    offered = true;
    assert.equal(inApp("en", () => of("这个问题已经修好了")), "zh-Hans");
    offered = false;
    assert.equal(inApp("en", () => of("这个问题已经修好了")), undefined);
  } finally {
    offered = true;
  }
});

test("before the hub has said, only an app that already speaks Chinese takes it as offered", async () => {
  const [{ chineseOffered, chineseOfferedBy }, { localeReadBy }] = await loadMany(["i18n/offered", "i18n/current"]);
  assert.equal(chineseOffered(), false);
  localeReadBy(() => "zh-CN");
  assert.equal(chineseOffered(), true);
  chineseOfferedBy(() => false);
  assert.equal(chineseOffered(), false, "the hub's word goes first");
  const said = readFileSync(new URL("../src/features.ts", import.meta.url), "utf8");
  assert.match(said, /chineseOfferedBy\(\(\) => \(status\(\)\?\.features \? hasFeature\("i18n_chinese"\) : null\)\);/);
});

test("a text that streams in is read again only while what is read of it changes, or the app's language does", () => {
  globalThis.__locale = "en";
  const of = B.bodyLangs();
  globalThis.__reads = 0;
  assert.equal(of("Done"), undefined);
  assert.equal(of("Done"), undefined);
  assert.equal(globalThis.__reads, 1);
  const long = "这个问题已经修好了。".repeat(500);
  assert.equal(of(long), "zh-Hans");
  assert.equal(globalThis.__reads, 2);
  for (let n = 1; n < 50; n++) assert.equal(of(long + " and more words".repeat(n)), "zh-Hans");
  assert.equal(globalThis.__reads, 2, "nothing past what is read");
  globalThis.__locale = "zh-TW";
  assert.equal(of("Done"), "");
  assert.equal(globalThis.__reads, 3);
});

test("as much is kept as `scriptLangForText` reads, never less", () => {
  const most = (file) => Number(/const LOOKED_AT = (\d+);/.exec(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"))[1]);
  assert.equal(most("md/bodyLang.ts"), most("i18n/detect.ts"));
  assert.equal(D.scriptLangForText("这".repeat(10), "en"), "zh-Hans");
});

test("Words and Reply draw it, and a reply's parts are told the whole reply's", () => {
  const src = (f) => readFileSync(new URL(`../src/md/${f}`, import.meta.url), "utf8");
  assert.match(src("Words.tsx"), /const lang = createMemo\(\(\) => \(props\.lang \? props\.lang\(\) : langNow\(props\.text\)\)\);/);
  assert.match(src("Words.tsx"), /data-markdown="root"\n\s*lang=\{lang\(\)\}/);
  assert.match(src("Reply.tsx"), /const lang = createMemo\(\(\) => langOf\(props\.text\)\);/);
  assert.equal((src("Reply.tsx").match(/<Words .* lang=\{props\.lang\} \/>/g) ?? []).length, 2);
});
