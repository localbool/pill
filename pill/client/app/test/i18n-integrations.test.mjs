// The built-in integrations in Chinese (`settings/integrations/said/`): every manifest has its line in each, and its name
// where that is a description and no brand's; each reads as its own region writes; what is searched for in English is
// found all the same; and an app in English has every word as its manifest does, and asks for none of these.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { APP, SRC, load } from "./appearance-lib.mjs";
import { faults } from "./i18n-lint.mjs";
import { inLocale } from "./i18n-switch.mjs";

const LOCALES = ["zh-CN", "zh-TW"];
const HAN = /\p{Script=Han}/u;
const DIR = join(APP, "../../plugins/integrations");
const MANIFESTS = readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ folder: d.name, ...JSON.parse(readFileSync(join(DIR, d.name, "pill-plugin.json"), "utf8")) }));
const SAID = Object.fromEntries(await Promise.all(LOCALES.map(async (l) => [l, (await load(`settings/integrations/said/${l}.ts`)).said])));
/** Shown by a name of their own that is a brand's all the same: never in another language (glossary 1). */
const BRANDS = new Set(["Blender", "ComfyUI", "WordPress", "Nextcloud Files"]);
const { letters } = await load("i18n/spacing.ts");
const C = await load("settings/integrations/catalog.ts");
const W = await load("settings/integrations/integrationSaid.ts");
const { BUNDLED_MANIFESTS } = await load("settings/integrations/roster.gen.ts");
const { inEnglish } = await load("i18n/current.ts");
/** What `f` gives with the app in `locale` and that language's own words here. */
const inIt = async (locale, f) => {
  await W.loadIntegrationsSaid(locale);
  return inLocale(locale, f);
};

test("every built-in has its line in each Chinese, and its name where it is a description; none is left over", () => {
  assert.ok(MANIFESTS.length > 240, `${MANIFESTS.length} read`);
  for (const l of LOCALES) {
    assert.deepEqual(Object.keys(SAID[l]).sort(), MANIFESTS.map((m) => m.folder).sort(), l);
    const named = MANIFESTS.filter((m) => m.display_name && !BRANDS.has(m.display_name));
    assert.ok(named.length >= 26, `${named.length} named by what they do`);
    assert.deepEqual(Object.keys(SAID[l]).filter((id) => SAID[l][id].length > 1).sort(), named.map((m) => m.folder).sort(), `${l}: a brand's name is as it is, a description is not`);
  }
});

test("each reads as its own region writes it: one phrase, short, with no stop, and never its own name again", () => {
  const wrong = [];
  for (const l of LOCALES)
    for (const m of MANIFESTS) {
      const [line, name] = SAID[l][m.folder];
      for (const [value, english] of [[line, m.summary], [name, m.display_name]]) {
        if (value === undefined) continue;
        for (const f of faults(l, value, english)) wrong.push(`${l} ${m.folder} “${value}”: ${f}`);
        if (!HAN.test(value)) wrong.push(`${l} ${m.folder} “${value}”: not in Chinese`);
        if (/[。；]/.test(value)) wrong.push(`${l} ${m.folder} “${value}”: more than a phrase`);
      }
      // 20 characters: one line beside its name on a desktop, two on a phone.
      if (letters(line) > 40) wrong.push(`${l} ${m.folder} “${line}”: ${letters(line) / 2} characters wide`);
      if (name && line.includes(name)) wrong.push(`${l} ${m.folder} “${line}”: its name again`);
    }
  assert.deepEqual(wrong, []);
});

test("a catalog's entry says them in the app's language, and its English to the record and to an agent", async () => {
  const cat = C.buildCatalog(BUNDLED_MANIFESTS);
  const of = (id) => cat.find((e) => e.id === id);
  assert.deepEqual([of("emails").name, of("emails").line], ["Email", "Read, search and send mail from your own inbox"]);
  for (const e of cat) assert.deepEqual([e.name, e.line], [e.en.name, e.en.line], `${e.id}: in English, as its manifest`);
  await inIt("zh-CN", () => {
    assert.deepEqual([of("emails").name, of("emails").line], ["电子邮件", "读取、搜索和发送你自己邮箱的邮件"], "the same entry, said again");
    assert.deepEqual([of("github").name, of("blender").name, of("wp-cli").name], ["GitHub", "Blender", "WordPress"]);
    assert.deepEqual(cat.filter((e) => !HAN.test(e.line)).map((e) => e.id), [], "no line is left in English");
    assert.equal(C.inEnglishName(of("emails")), "Email");
    assert.equal(inEnglish(() => of("emails").name), "Email");
    assert.equal(C.autoReauthAdd(of("emails")).text, "My assistant may sign Email in again.", "what the record keeps");
    assert.ok(C.others(of("emails")).includes("Himalaya") && !C.others(of("emails")).includes("Email"));
  });
  await inIt("zh-TW", () => assert.deepEqual([of("vdirsyncer").name, of("your-browser").name], ["行事曆與聯絡人", "你的瀏覽器"]));
  // The same order in every language.
  const inChinese = await inIt("zh-TW", () => C.buildCatalog(BUNDLED_MANIFESTS).map((e) => e.id));
  assert.deepEqual(inChinese, cat.map((e) => e.id));
});

test("a member's own plugin is as they named it, though it has a built-in's id", async () => {
  const own = { id: "dev.pill.emails", folder: "emails", name: "Our mail", summary: "Sends the newsletter", category: "everyday_personal", tier: "custom" };
  await inIt("zh-CN", () => {
    const e = C.toEntry(own);
    assert.deepEqual([e.name, e.line], ["Our mail", "Sends the newsletter"]);
  });
});

test("in Chinese a search finds in Chinese and in English alike, the English as it does in an English app", async () => {
  const cat = C.buildCatalog(BUNDLED_MANIFESTS);
  const find = (q) => C.search(cat.map(C.findableEntry), q).map((f) => f.key);
  const TYPED = ["email", "calendar", "web browser", "inbox", "notes", "pdf", "split", "invoice", "github", "transcri", "whiteboards", "sec filings"];
  const english = Object.fromEntries(TYPED.map((q) => [q, find(q)]));
  assert.equal(english.email[0], "emails");
  assert.deepEqual(C.findableEntry(cat[0]).en, undefined, "and in English nothing is said twice");
  for (const [l, words] of [["zh-CN", { 电子邮件: "emails", 日历: "vdirsyncer", 浏览器: "agent-browser", 白板: "miro" }], ["zh-TW", { 電子郵件: "emails", 行事曆: "vdirsyncer", 瀏覽器: "agent-browser", 白板: "miro" }]])
    await inIt(l, () => {
      for (const q of TYPED) {
        const got = find(q);
        assert.deepEqual(english[q].filter((id) => !got.includes(id)), [], `${l}: “${q}” finds all it does in English`);
        assert.equal(got[0], english[q][0], `${l}: “${q}”, the same one first`);
      }
      for (const [q, id] of Object.entries(words)) assert.ok(find(q).includes(id), `${l}: “${q}” finds ${id}`);
    });
});

test("an app in English asks for none of them, and each language's is a file a failure is known by", () => {
  const src = readFileSync(join(SRC, "settings/integrations/integrationSaid.ts"), "utf8");
  assert.deepEqual([...src.matchAll(/import\("([^"]+)"\)/g)].map((m) => m[1]), ["./said/zh-CN", "./said/zh-TW"]);
  assert.match(src, /if \(locale === "en"\) return undefined;/);
  const chunks = readFileSync(join(APP, "chunks.ts"), "utf8");
  for (const l of LOCALES) {
    assert.ok(chunks.includes(`{ name: "i18n-${l}-integrations", test: oneOf("settings/integrations/said/${l}.ts") }`), l);
    // Nothing else brings one in.
    const brings = readdirSync(SRC, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("integrationSaid.ts") && readFileSync(join(SRC, f), "utf8").includes(`said/${l}"`));
    assert.deepEqual(brings, []);
  }
});
