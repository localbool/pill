// Settings in more than one language (wiki architecture/i18n-chinese-localization/ux-and-typography, 1 and 7): the
// Language row is found in any of them; a find goes to its row by a key and never by the words on it; and what a
// section's action does is said, not read off its label.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SRC, load } from "./appearance-lib.mjs";
import { inLocale } from "./i18n-switch.mjs";

const F = await load("settings/findSettings.ts");
const src = (f) => readFileSync(join(SRC, f), "utf8");

test("Language is found in every script and by its pinyin, right after Your name, and only where the hub offers it", () => {
  const list = [{ name: "Your name", tab: "System", scope: "system" }];
  assert.ok(!F.generalFinds(list).some((f) => f.key === F.LANGUAGE));
  assert.ok(!F.generalFinds(list, { language: null }).some((f) => f.key === F.LANGUAGE));
  for (const name of ["Language", "语言", "語言"]) {
    const finds = F.generalFinds(list, { language: name });
    assert.deepEqual(finds.slice(0, 2).map((f) => f.name), ["Your name", name]);
    const { words } = finds[1];
    for (const typed of ["language", "Lang", "locale", "语言", "語言", "english", "chinese", "中文", "简体", "繁體", "简体中文", "繁體中文", "yuyan"]) assert.ok(F.wordsFound(`${name} ${words}`, typed), `${typed} in ${name}`);
  }
});

test("a row is marked with the key it is found by: what it is given, else its own English name", () => {
  assert.equal(F.findOf({ name: "Time zone" }), "Time zone");
  assert.equal(F.findOf({ name: "语言", find: F.LANGUAGE }), "Language");
  assert.equal(F.findOf({ name: { drawn: true } }), undefined);
  for (const [file, least] of [["settings/Form.tsx", 6], ["settings/DetailParts.tsx", 4]]) assert.ok(src(file).split("data-find={findOf(props)}").length - 1 >= least, file);
});

test("a find is looked for by its mark before any words, wherever its page draws it", async () => {
  const { reveal } = await load("settings/reveal.ts");
  const timers = [];
  const real = globalThis.setTimeout;
  const el = (words, find) => ({ textContent: words, dataset: find ? { find } : {}, attrs: {}, closest: () => null, getClientRects: () => [1], setAttribute(k) { this.attrs[k] = true; }, removeAttribute() {}, querySelector: () => null, getBoundingClientRect: () => ({ top: 0, height: 10 }), parentElement: null });
  const words = [el("Language and region"), el("Language")];
  const row = el("语言跟随系统", "Language");
  globalThis.document = { querySelectorAll: (q) => (q.includes("[data-find]") ? [row] : words) };
  globalThis.getComputedStyle = () => ({ overflowY: "visible" });
  globalThis.setTimeout = (f) => (timers.push(f), 0);
  try {
    reveal("Language", ".us-page");
    timers.shift()();
  } finally {
    globalThis.setTimeout = real;
    delete globalThis.document;
  }
  assert.ok(row.attrs["data-found"] && !words.some((w) => w.attrs["data-found"]));
});

test("every section's action that adds says so: the phone's plus never hangs on an English word", () => {
  assert.match(src("settings/DetailParts.tsx"), /const showPlus = \(a: LAction\) => a\.add === true;/);
  const unsaid = [];
  for (const f of readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".tsx")))
    for (const [tag] of src(f).matchAll(/<LSection\b[^>]*?action=\{[\s\S]*?\}\s*\}?>/g)) if (/label: ["'`](?:Add|New)\b/.test(tag) && !/\badd: (?:true|false)\b/.test(tag)) unsaid.push(`${f}: ${tag.slice(0, 140)}`);
  assert.deepEqual(unsaid, []);
});

test("a language's own name is in its own script wherever a choice draws it: the row's words, the list, and a finger's words over it", () => {
  const select = src("Select.tsx");
  assert.match(select, /<span class="sel-v" lang=\{shown\(\)\?\.lang\} aria-hidden="true"/);
  assert.equal(select.split("<option value={o.value} lang={o.lang}").length - 1, 2);
  assert.match(src("settings/Form.tsx"), /us-pick-v"\} lang=\{at\(\)\?\.lang\}/);
});

test("a language whose words did not come: none of the list is chosen, so English is a change as much as the other again", async () => {
  const { languageShown } = await load("settings/languageShown.ts");
  assert.deepEqual(languageShown(false, "zh-CN", "zh-CN"), { value: "zh-CN" });
  assert.deepEqual(languageShown(false, "auto", "en"), { value: "auto" });
  // The row names the language the page is in, and no choice of the list equals its value (`LChoice` sends nothing for one that does).
  assert.deepEqual(languageShown(true, "zh-CN", "en"), { value: "", none: "English" });
  assert.deepEqual(languageShown(true, "zh-TW", "zh-CN"), { value: "", none: "简体中文" });
  const row = src("settings/Settings.tsx");
  assert.match(row, /const shown = \(\) => languageShown\(wordsMissing\(\), localePref\(\), activeLocale\(\)\);/);
  assert.match(row, /value=\{shown\(\)\.value\}\s+none=\{shown\(\)\.none\}/);
  assert.match(src("settings/Form.tsx"), /if \(v === props\.value\) return;/);
});

test("Settings' search finds a line in the app's language and in English, and goes to it by its English name", async () => {
  const { said, saidFind } = await load("settings/findWords.ts");
  const find = { name: "File access", tab: "Places", scope: "system", words: "folders drives" };
  assert.equal(saidFind(find), find, "in English, as it is");
  for (const locale of ["zh-CN", "zh-TW"])
    await inLocale(locale, () => {
      const got = saidFind(find);
      assert.ok(/\p{Script=Han}/u.test(got.name) && got.name === said("File access"), got.name);
      assert.equal(got.key, "File access");
      for (const typed of [got.name, "file access", "drives"]) assert.ok(F.wordsFound(`${got.name} ${got.words}`, typed), typed);
      assert.equal(said("Studio Mac"), "Studio Mac", "a name of the member's own is said as it is");
      const keyed = { ...find, name: "语言", key: "Language" };
      assert.deepEqual([saidFind(keyed).key, saidFind(keyed).name], ["Language", "语言"], "a key already given is kept");
    });
});
