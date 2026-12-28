// Settings in more than one language (wiki architecture/i18n-chinese-localization/ux-and-typography, 1 and 7): the
// Language row is found in any of them; a find goes to its row by a key and never by the words on it; and what a
// section's action does is said, not read off its label.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SRC, load } from "./appearance-lib.mjs";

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

test("a language whose words did not come can be chosen again: the row says the one the page is in", () => {
  assert.match(src("settings/Settings.tsx"), /value=\{wordsMissing\(\) \? activeLocale\(\) : localePref\(\)\}/);
});
