// The words' plain parts (src/i18n): which language a device comes to, which script a text is in, the space between
// Chinese and Latin, times and numbers in each language (glossary 6 and 7), and a key input methods take.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SRC, load } from "./appearance-lib.mjs";

const D = await load("i18n/detect.ts");
const P = await load("i18n/spacing.ts");
const T = await load("times.ts");
const S = await load("kit/say.ts");
const { isImeComposing } = await load("kit/ime.ts");

test("a language chosen is spoken; System is the first of the device's the app is written in, else English", () => {
  for (const locale of ["en", "zh-CN", "zh-TW"]) assert.equal(D.resolveLocale(locale, ["fr"]), locale);
  for (const [tags, locale] of [
    [["zh-TW"], "zh-TW"], [["zh-HK"], "zh-TW"], [["zh-MO"], "zh-TW"], [["zh-Hant"], "zh-TW"], [["zh-Hant-CN"], "zh-TW"],
    [["zh-CN"], "zh-CN"], [["zh-SG"], "zh-CN"], [["zh-Hans"], "zh-CN"], [["zh-Hans-TW"], "zh-CN"], [["zh"], "zh-CN"],
    [["fr", "zh-TW", "en"], "zh-TW"], [["en-GB", "zh-CN"], "en"], [["ja", "ko"], "en"], [[], "en"],
  ]) for (const none of ["auto", null, undefined, "ja", 7]) assert.equal(D.resolveLocale(none, tags), locale, `${none} ${tags}`);
  assert.deepEqual(D.deviceLanguages({ languages: [], language: "zh-TW" }), ["zh-TW"]);
  assert.deepEqual(D.deviceLanguages({ languages: ["en", "zh"], language: "en" }), ["en", "zh"]);
  assert.deepEqual(["en", "zh-CN", "zh-TW"].map(D.htmlLangFor), ["en", "zh-Hans", "zh-Hant"]);
});

test("a text's own language: Chinese by its script, else as the app's; anything else none", () => {
  for (const [text, ui, lang] of [
    ["请帮我写一个 React 组件，用 TypeScript", "en", "zh-Hans"],
    ["請幫我寫一個 React 元件", "zh-CN", "zh-Hant"],
    ["你好", "zh-TW", "zh-Hant"], ["你好", "zh-CN", "zh-Hans"], ["你好", "en", "zh-Hans"],
    ["The label 简体中文 is shown in the list of languages", "zh-CN", ""],
    ["これは日本語の文章です", "zh-CN", ""], ["한국어 漢字 문장입니다", "zh-TW", ""],
    ["plain English", "zh-TW", ""], ["", "zh-CN", ""], ["1234 !?", "zh-CN", ""],
  ]) assert.equal(D.scriptLangForText(text, ui), lang, `${text} in ${ui}`);
});

test("one space where a value meets the words of the other script, and nowhere else", () => {
  const zh = (words, values) => P.filled(words, values, true);
  for (const [words, values, said] of [
    ["打开{name}", { name: "report.pdf" }, "打开 report.pdf"],
    ["打开{name}", { name: "发布检查" }, "打开发布检查"],
    ["打开“{name}”", { name: "report.pdf" }, "打开“report.pdf”"],
    ["已读取{n}个文件，编辑{m}个文件", { n: "4", m: "2" }, "已读取 4 个文件，编辑 2 个文件"],
    ["已完成{n}%", { n: "40" }, "已完成 40%"],
    ["{n}%已完成", { n: "40" }, "40%已完成"],
    ["{Y}年{M}月{D}日", { Y: "2026", M: "12", D: "27" }, "2026年12月27日"],
    ["{n}个月", { n: "3" }, "3 个月"],
    ["每月{n}次", { n: "3" }, "每月 3 次"],
    ["{a}{b}", { a: "在", b: "GitHub" }, "在 GitHub"],
    ["打开{name}", { name: "" }, "打开"],
    ["打开{name}文件", { name: "" }, "打开文件"],
    ["打开{name}", { name: " a" }, "打开 a"],
    ["{who}已回复", { who: "Élodie" }, "Élodie 已回复"],
    ["{n}台设备（{m}台在线）", { n: "3", m: "1" }, "3 台设备（1 台在线）"],
  ]) assert.equal(zh(words, values), said);
  // Through the marks that turn a name's direction, the space outside them.
  assert.equal(zh("打开{name}吧", { name: "\u2068a.pdf\u2069" }), "打开 \u2068a.pdf\u2069 吧");
  assert.equal(zh("打开{name}", { name: "\u2068发布\u2069" }), "打开\u2068发布\u2069");
  // English is as it is written, and what is missing is seen.
  assert.equal(P.filled("Open {name}now", { name: "发布" }, false), "Open 发布now");
  assert.equal(zh("打开{name}", {}), "打开{name}");
  assert.equal(zh("打开{toString}", {}), "打开{toString}");
});

const at = new Date(2026, 11, 27, 14, 3, 22).getTime();
const [S1, M1, H1, D1] = [1000, 60_000, 3_600_000, 86_400_000];

test("how long ago, how long, and when, in each language", () => {
  const all = (f) => ["en", "zh-CN", "zh-TW"].map(f);
  assert.deepEqual(all((l) => S.ago(at - 5 * S1, at, l)), ["Just now", "刚刚", "剛剛"]);
  assert.deepEqual(all((l) => S.ago(at - 3 * M1, at, l)), ["3 min ago", "3 分钟前", "3 分鐘前"]);
  assert.deepEqual(all((l) => S.ago(at - 5 * H1, at, l)), ["5 h ago", "5 小时前", "5 小時前"]);
  assert.deepEqual(all((l) => S.ago(at - 2 * D1, at, l)), ["2 d ago", "2 天前", "2 天前"]);
  assert.deepEqual(all((l) => S.ago(new Date(2026, 11, 7).getTime(), at, l)), ["7 Dec", "12月7日", "12月7日"]);
  assert.deepEqual(all((l) => S.ago(new Date(2025, 11, 7).getTime(), at, l)), ["7 Dec 2025", "2025年12月7日", "2025年12月7日"]);
  assert.deepEqual(all((l) => T.dur(40 * S1, l)), ["40 s", "40 秒", "40 秒"]);
  assert.deepEqual(all((l) => T.dur(2 * M1, l)), ["2 min", "2 分钟", "2 分鐘"]);
  assert.deepEqual(all((l) => T.dur(H1, l)), ["1 h", "1 小时", "1 小時"]);
  assert.deepEqual(all((l) => T.took(400, l)), ["under 1 s", "不到 1 秒", "不到 1 秒"]);
  assert.deepEqual(all((l) => T.hmSpan("22:00", 7 * 60, l)), ["22:00 to 07:00", "22:00–07:00", "22:00–07:00"]);
  assert.deepEqual(all((l) => T.clock(at, at, l)), ["14:03:22", "14:03:22", "14:03:22"]);
  assert.deepEqual(all((l) => T.dayClock(at - 20 * D1, at, l)), ["7 Dec, 14:03", "12月7日 14:03", "12月7日 14:03"]);
  assert.deepEqual(all((l) => T.fullTime(at, l)), ["Sun, 27 Dec 2026, 14:03:22", "2026年12月27日 周日 14:03:22", "2026年12月27日 週日 14:03:22"]);
  assert.deepEqual(all((l) => T.spanTitle(at - 2 * S1, at, false, at, undefined, l)), ["Started 14:03:20, finished 14:03:22 (2 s)", "14:03:20 开始，14:03:22 结束（2 秒）", "14:03:20 開始，14:03:22 結束（2 秒）"]);
  assert.deepEqual(all((l) => T.spanTitle(at, null, true, at, undefined, l)), ["Started 14:03:22", "14:03:22 开始", "14:03:22 開始"]);
  assert.deepEqual(all((l) => T.spanTitle(at, at, false, at, undefined, l)), ["At 14:03:22", "14:03:22", "14:03:22"]);
  assert.deepEqual(all((l) => S.num(1_234_567, l)), ["1,234,567", "1,234,567", "1,234,567"]);
  assert.equal(S.size(12_400_000), "12.4 MB");
  // Nothing known says nothing, in any language; and with none given it is English.
  for (const l of ["en", "zh-CN", "zh-TW"]) assert.deepEqual([S.ago(null, at, l), T.dur(400, l), T.took(-1, l), T.clock(0, at, l), T.fullTime(undefined, l), T.spanTitle(null, null, false, at, undefined, l), T.hmSpan("x", 1, l)], ["", "", "", "", "", "", ""]);
  assert.deepEqual([S.ago(at - 3 * M1, at), T.took(1), T.hmSpan("1:00", "2:00")], ["3 min ago", "under 1 s", "01:00 to 02:00"]);
});

test("a key an input method took is told by either sign: WebKit sends the Enter that picks a word with 229 alone", () => {
  assert.equal(isImeComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isImeComposing({}), false);
});

test("every field that acts on Enter asks it first: a word picked never sends, saves or chooses", () => {
  /** The handler's own text, from where it starts to the first Enter in it. */
  const HANDLERS = {
    "chat/InAppChat.tsx": ["const onKey = (e: KeyboardEvent) => {", 1],
    "kit/Search.tsx": ["onKeyDown={(e) => {", 1],
    "kit/ModelPicker.tsx": ["const fieldKeys = (e: KeyboardEvent) => {", 1],
    "assistant/parts.tsx": ["onKeyDown={(e) => {", 1],
    "assistant/Approved.tsx": ["onKeyDown={(e) => {", 1],
    "chat/ChannelChat.tsx": ["onKeyDown={(e) => {", 1],
    "settings/vaultForm.tsx": ["onKeyDown={(e) => {", 1],
    "settings/Form.tsx": ["const keyed = (e: KeyboardEvent) => {", 1],
    "wiki/WikiMove.tsx": ["onKeyDown={(e) => {", 1],
    "asks/VaultFinder.tsx": ["const keys = (e: KeyboardEvent) => {", 1],
    "asks/OutwardDraftPart.tsx": ["onKeyDown={(e) => {", 1],
  };
  for (const [file, [opens, least]] of Object.entries(HANDLERS)) {
    const text = readFileSync(join(SRC, file), "utf8");
    assert.match(text, /import \{ isImeComposing \} from "\.{1,2}\/(?:kit\/)?ime";/, file);
    const guarded = text.split(opens).slice(1).filter((body) => {
      const asked = body.indexOf("isImeComposing(e)");
      const enter = body.search(/"Enter"/);
      // Asked before anything is done: the same line as the key, or one above it.
      return asked >= 0 && asked < 400 && (enter < 0 || asked < body.indexOf("\n", enter));
    });
    assert.ok(guarded.length >= least, file);
  }
});

const SOURCES = readdirSync(SRC, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => [f.replaceAll("\\", "/"), readFileSync(join(SRC, f), "utf8")]);

test("no handler of Enter asks `isComposing` alone, which WebKit leaves false on the Enter that picks a word", () => {
  const alone = [];
  for (const [f, text] of SOURCES) {
    if (f === "kit/ime.ts") continue;
    for (const m of text.matchAll(/\b\w+\.isComposing\b(?!:)/g)) {
      const line = text.slice(text.lastIndexOf("\n", m.index) + 1, text.indexOf("\n", m.index));
      if (/229/.test(line)) continue;
      // On the line of the Enter, or left at once (`if (e.isComposing) return;`) by a handler that comes to one.
      const after = text.slice(m.index, text.indexOf("\n  };", m.index) + 1 || m.index + 500).slice(0, 700);
      if (/"Enter"/.test(line) || (/^\s*if \(.*isComposing.*\) return;/.test(line) && !/"Escape"/.test(line) && /key === "Enter"/.test(after))) alone.push(`${f}: ${line.trim().slice(0, 140)}`);
    }
  }
  assert.deepEqual(alone, []);
});

test("the fields that asked nothing ask now", () => {
  for (const f of ["settings/Overlay", "settings/integrations/StripeLinkWallet", "settings/Places", "settings/VaultAccess", "deliverables/pdf/PdfSignaturePad", "terminal/TerminalScreen", "chat/InAppChat", "chat/StyleField", "assistant/setup/KeyField", "asks/OutwardDraftPartLegacy", "asks/InboxScopePicker", "shell/NewTargetPicker"]) {
    const text = SOURCES.find(([name]) => name === `${f}.tsx`)[1];
    // The first Enter after each field's own handler opens is asked about, on its line or above it.
    const bare = [...text.matchAll(/(?:onKeyDown=\{\(e\) =>|const onKey = \(e: KeyboardEvent\) =>)/g)].map((m) => text.slice(m.index, m.index + 420)).filter((body) => {
      const enter = body.search(/key [!=]== "Enter"/);
      return enter >= 0 && !/isImeComposing\(e\)/.test(body.slice(0, body.indexOf("\n", enter) + 1 || undefined)) && !/key [!=]== " "/.test(body.slice(enter, enter + 60));
    });
    assert.deepEqual(bare, [], f);
    assert.match(text, /isImeComposing\(e\)/, f);
  }
  // The split's "Find a thread": its Enter comes after the arrows' in one handler, and opens a thread.
  const picker = SOURCES.find(([name]) => name === "shell/SplitWorkspace.tsx")[1];
  assert.deepEqual([...picker.matchAll(/key === "Enter"[^{\n]*/g)].map((m) => m[0].trim()), ['key === "Enter" && !isImeComposing(e))'], "shell/SplitWorkspace");
});

test("a vault item's kind is named for an ask, in English as the vault names it and in each Chinese as its own word", async () => {
  const { KIND_NAMES } = await load("../../sync/src/vault.ts");
  const { kindName, isSecretKind } = await load("asks/kindName.ts");
  const kinds = Object.keys(KIND_NAMES);
  for (const kind of kinds) assert.equal(kindName(kind), KIND_NAMES[kind], kind);
  for (const word of ["", "passkey", "constructor", "__proto__", "toString"]) assert.equal(isSecretKind(word), false, word);
  for (const locale of ["zh-CN", "zh-TW"]) {
    const words = (await load(`i18n/catalogs/${locale}/asks.ts`)).asks;
    for (const key of ["kind.secret", "kind.apiKey", "find.password", "kind.totp", "find.card", "kind.custom"]) assert.match(words[key], /\p{Script=Han}/u, `${locale} ${key}`);
  }
});
