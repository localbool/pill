// The Inbox, the assistant, the wiki and the roles, where giving their words a language could change what they do (wave I3,
// Review 1): a list made anew keeps its rows and the focus, a line or a version number is never said as a count, Chinese
// is set as Chinese only where the hub offers it, nothing is told by its English words, and words set side by side are
// parted as the language parts them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { englishWords } from "./i18n-english.mjs";
import { loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => readFileSync(join(SRC, rel), "utf8");
const WORDS = { "./catalogs": "const wordsOf = (locale, namespace) => globalThis.__words[locale]?.[namespace];" };

const [Current, Join, Pins, Notes, Wiki, Logic, Lease, Files, Inbox, Facts, Bundle, Simplified, Traditional] = await loadMany(
  ["i18n/current", "i18n/join", "asks/askPin", "asks/pageNotes", "wiki/words", "assistant/logic", "asks/secretLease", "asks/fileWords", "asks/mobileInbox", "asks/proposalFacts", "asks/bundleScope", "i18n/catalogs/zh-CN/index", "i18n/catalogs/zh-TW/index"],
  { ...WORDS, "../sync": "const send = null;", "./pageCache": "const isPendingNote = null, optimisticAddNote = null, optimisticDismissNote = null, reconcilePageNote = null, rollbackPageNote = null;" },
);
globalThis.__words = { "zh-CN": Simplified.words, "zh-TW": Traditional.words };
let locale = "en";
Current.localeReadBy(() => locale);
/** What `say` says in each language. */
const each = (say) => {
  const said = ["en", "zh-CN", "zh-TW"].map((l) => ((locale = l), say()));
  locale = "en";
  return said;
};

/** The app's own Solid, not its server's build, which Node would pick and which draws a list once. */
const solid = await import(pathToFileURL(join(dirname(createRequire(import.meta.url).resolve("solid-js/package.json")), "dist/solid.js")).href);

/** A `<For>` over `list(changed())`, each row an object that stands for its button: the rows before and after a change. */
function rowsAcross(list, keyed) {
  const [changed, setChanged] = solid.createSignal(false);
  return solid.createRoot((dispose) => {
    const drawn = solid.createMemo(() => solid.For({ get each() { return list(changed()); }, ...(keyed ? { keyed } : {}), children: () => ({ button: true }) }));
    const now = () => [].concat(typeof drawn() === "function" ? drawn()() : drawn());
    solid.flush();
    const before = now();
    setChanged(true);
    solid.flush();
    const after = now();
    dispose();
    return { before, after };
  });
}

test("a list whose words are made anew keeps its rows, so the button in use keeps the focus", () => {
  const KINDS = () => [{ id: "all" }, { id: "keys" }, { id: "cards" }];
  const MODES = () => [["edit"], ["split"], ["preview"]];
  for (const [file, opened, list] of [
    ["assistant/Requests.tsx", /<For each=\{EXPIRY_OPTIONS\(\)\.filter\([^\n]*?\)\} keyed=\{(.+?)\}>\n/, (set) => Logic.EXPIRY_OPTIONS().filter((o) => o[2] !== null || set)],
    ["asks/VaultFinder.tsx", /<For each=\{kinds\(\)\} keyed=\{(.+?)\}>\n/, (more) => KINDS().filter((k) => more || k.id !== "cards")],
    ["wiki/WikiEditor.tsx", /<For each=\{MODES\(\)\.filter\([^\n]*?\)\} keyed=\{(.+?)\}>\n/, (wide) => MODES().filter(([m]) => m !== "split" || wide)],
  ]) {
    const key = opened.exec(source(file))?.[1];
    assert.ok(key, `${file}: its list is kept by a key`);
    const keyed = new Function(`return ${key};`)();
    const [was, is] = [list(false).map(keyed), list(true).map(keyed)];
    const { before, after } = rowsAcross(list, keyed);
    assert.equal(before.length, was.length, file);
    assert.equal(after.length, is.length, file);
    was.forEach((k, i) => assert.ok(after[is.indexOf(k)] === before[i], `${file}: the row of ${k} is the one that was there`));
    // With no key every row is another one: what this holds off.
    const plain = rowsAcross(list);
    assert.ok(plain.before.every((r) => !plain.after.includes(r)), `${file}: this test sees a row replaced`);
  }
});

/** The words that say which one it is, not how many: their number is written as it stands. */
const WHICH = ["asks.rb.notInChange", "asks.page.version", "asks.version", "asks.pn.page", "asks.pn.fixedIn", "asks.pin.rev", "asks.pin.compareRevs", "asks.pin.revDelivered", "asks.starts.minutes", "wiki.changedTo", "wiki.version", "board.replyTo", "roles.minutes"];

test("a line, a page, a version and a time-out are said as they stand, past 999 too", () => {
  const pin = { is_stale: true, moved_by: null, pinned_state: "head" };
  assert.equal(Pins.askPinModel({ pin, me: null, pinnedSeq: 1204, headSeq: 1205 }).primary.label.includes("1204"), true);
  const notice = Pins.noticePinModel({ pin, pinnedSeq: 1204, headSeq: 1205 });
  assert.deepEqual([notice.compare, notice.cardWord], ["Compare rev 1204 with rev 1205", "Rev 1204, delivered"]);
  assert.equal(Notes.placeWords({ anchor: { on: "pdf", name: "Plan.pdf", page: 1204 }, kind: "text" }), "Page 1204");
  const more = Wiki.subWikiMore({ folder: "a", movable: false, overview: { version: 1204 }, online: true, history: false, about: false });
  assert.equal(more.find((x) => x.value === "ov-history").sub, "Version 1204");
  // Every place that says one, read as written: `asEnglish` cannot tell `String(n)` from `n`.
  const seen = new Set();
  for (const f of readdirSync(SRC, { recursive: true })) {
    if (!/\.tsx?$/.test(f) || f.includes("catalogs")) continue;
    for (const [, key, values] of source(f).matchAll(/\bt\("([\w.]+)", \{ ([^\n]*?) \}\)/g)) {
      if (!WHICH.includes(key)) continue;
      seen.add(key);
      for (const v of values.split(/, (?=\w+: )/)) assert.match(v, /^\w+: String\(/, `${f}: ${key}`);
    }
  }
  assert.deepEqual(WHICH.filter((k) => !seen.has(k)), [], "each is said somewhere, or this holds nothing");
  for (const k of WHICH) assert.ok(englishWords().has(k), k);
});

test("what was written is marked with its script only where the hub offers the app's languages", async () => {
  const [C, Now] = await loadMany(["i18n/contentLang", "i18n/current"], { "../features": "const hasFeature = (id) => id === 'i18n_chinese' && globalThis.__offered === true;" });
  let speaking = "en";
  Now.localeReadBy(() => speaking);
  assert.deepEqual([C.contentLang("请检查发布"), C.contentLang("Check the release"), C.ownWordsLang()], [undefined, undefined, undefined], "a page as it always was");
  globalThis.__offered = true;
  assert.deepEqual([C.contentLang("请检查发布"), C.contentLang("請檢查發佈"), C.contentLang("Check the release"), C.ownWordsLang()], ["zh-Hans", "zh-Hant", "", "en"]);
  // A start in Chinese, before the hub has said what it offers.
  globalThis.__offered = false;
  speaking = "zh-TW";
  assert.deepEqual([C.contentLang("請檢查發佈"), C.ownWordsLang()], ["zh-Hant", "zh-Hant"]);
  delete globalThis.__offered;
  // Nothing drawn asks for the script itself.
  for (const f of readdirSync(SRC, { recursive: true })) if (/\.tsx$/.test(f)) assert.doesNotMatch(source(f), /lang=\{scriptLangForText/, f);
});

test("a sub-wiki too deep is said at once in every language, by which fault it is", () => {
  assert.deepEqual(each(() => Wiki.newSubFault("", "a/b/c/d/e").kind), ["deep", "deep", "deep"]);
  assert.deepEqual(each(() => Wiki.newSubFault("", "a").kind), ["name", "name", "name"]);
  assert.equal(Wiki.newSubFault("Drills", "a"), null);
  assert.match(source("wiki/WikiMove.tsx"), /p\.kind === "deep" \|\| addTried\(\)/);
});

test("words set side by side are parted as the language parts them", () => {
  assert.deepEqual(each(() => Join.joinList(["PDF", "CSV"])), ["PDF, CSV", "PDF、CSV", "PDF、CSV"]);
  assert.deepEqual(each(() => Join.joinFacts(["Atlas", "Hive"])), ["Atlas, Hive", "Atlas，Hive", "Atlas，Hive"]);
  assert.deepEqual(each(() => Join.labelled("A", "b")), ["A: b", "A：b", "A：b"]);
  assert.deepEqual(each(Join.sentenceGap), [" ", "", ""]);
  assert.equal(Join.joinSentences("One.", "", "Two."), "One. Two.");
  assert.deepEqual(((locale = "zh-CN"), [Join.joinSentences("已停止。", "请重试。"), Join.joinSentences("Refused.", "请重试。")]), ["已停止。请重试。", "Refused. 请重试。"]);
  // A name beside a word: a space against Latin alone.
  assert.deepEqual([Join.nameGap("位于", "发布"), Join.nameGap("位于", "Atlas"), Join.nameGap("Atlas", "位于")], ["", " ", " "]);
  locale = "en";
  assert.equal(Join.nameGap("in", "Atlas"), " ");
  assert.deepEqual(each(() => Join.noteAfter("A", "B")), ["A. B", "A。B", "A。B"]);
  assert.deepEqual(each(() => Files.acceptWords([".pdf", ".csv"])), ["PDF, CSV", "PDF、CSV", "PDF、CSV"]);
  assert.deepEqual(each(() => Inbox.metaWords("Atlas", "", "Hive")), ["Atlas, Hive", "Atlas，Hive", "Atlas，Hive"]);
  assert.deepEqual(each(() => Logic.scheduleWords({ kind: "at", at: { days: ["mon", "fri"], times: [600, 660] } })), ["Mondays, Fridays 10:00, 11:00", "每周一、每周五 10:00、11:00", "每週一、每週五 10:00、11:00"]);
  assert.equal(((locale = "zh-CN"), Wiki.placeWords("runbooks/recovery").shown), "Runbooks、Recovery");
  locale = "en";
  const was = (rows) => ({ was: { Model: "Default model", ...rows }, now: {} });
  assert.deepEqual(each(() => Facts.modelWas(was({ Harness: "codex" }), (m) => m)), ["Default model, codex", "默认模型，codex", "預設模型，codex"]);
  assert.deepEqual(each(() => Facts.modelWas(was({ Speed: "Fast" }), (m) => m)), ["Default model, Fast", "默认模型，快速", "預設模型，快速"]);
  assert.equal(((locale = "zh-CN"), Facts.modelWas(was({ Speed: "Flex" }), (m) => m)), "默认模型，Flex", "a speed no picker offers, as the hub says it");
  locale = "en";
  const role = { blocks: [{ kind: "meta", title: "This change", items: [{ label: "What", value: "Change the role Reader: model, text and may use", note: "" }] }], spec: { kind: "change", of: { kind: "setting", command: { name: "role.update", args: { role: "r", model: "opus" } } } } };
  assert.deepEqual(each(() => Bundle.partIndexLabel(role, { role: () => null }, { kind: "unknown", id: "", name: "" }, false).name), ["Reader: text, may use", "Reader：text、may use", "Reader：text、may use"]);
});

test("a tick, a wiki place and a role's number are read out as the language joins them, and Try again stands off its status", () => {
  assert.equal(source("asks/MobileInbox.tsx").match(/mbi-tick"[^\n]* aria-label=\{labelled\(/g)?.length, 2);
  assert.match(source("asks/ProposalEditor.tsx"), /aki-f-n" role="group" aria-label=\{labelled\(props\.role, props\.label\)\}/);
  assert.match(source("wiki/Wiki.tsx"), /wk-row wk-hit" label=\{joinFacts\(\[name\(\), where\(\)\.whole\]\)\}/);
  assert.match(source("asks/ReviewBlocks.tsx"), /why\(\) !== NOT_SHOWN\(\)\}>\s*\{" "\}\s*<button/, "the status has no full stop to part them");
  assert.match(source("asks/ProposalCard.tsx"), /key === "speed" \? speedWord\(value\) \|\| value/);
});

test("a device's own check is named in the app's language, a maker's name as it is", () => {
  assert.deepEqual(each(() => Lease.verifierChip({ via: "biometric", name: "Biometrics" })), ["Biometrics", "生物识别", "生物辨識"]);
  assert.deepEqual(each(() => Lease.verifierChip({ via: "biometric", name: "Face ID" })), ["Face ID", "Face ID", "Face ID"]);
});

test("the locked words: pinned to a revision, a review apart from a View, and what waits on the member", () => {
  const cn = Simplified.words, tw = Traditional.words;
  for (const [k, v] of Object.entries(cn.asks)) if (k.startsWith("pin.")) assert.doesNotMatch(v, /置顶/, k);
  const en = englishWords();
  for (const ns of ["wiki", "inbox", "asks"]) for (const [k, v] of Object.entries(tw[ns])) if (/review/i.test(en.get(`${ns}.${k}`) ?? "")) assert.doesNotMatch(v, /檢視/, `${ns}.${k}`);
  assert.deepEqual([cn.outcomes["stand.you"], tw.outcomes["stand.you"]], ["等你回复", "等你回覆"]);
});

test("no style is told by an English label: a chat's Cancel stays beside the name while it is renamed, in any language", () => {
  for (const f of readdirSync(join(SRC, "design")).filter((n) => n.endsWith(".css"))) assert.doesNotMatch(source(`design/${f}`), /\[(?:aria-label|title|placeholder)[*^$~|]?=/, f);
  assert.match(source("design/chat.css"), /\.ccbar\[data-renaming\] \.cctools>:not\(\.ccno\)\{display:none\}/);
  assert.match(source("chat/ChannelChat.tsx"), /<IconBtn icon="i-x" class="ccno" label=\{CHAT_WORDS\.cancel\}/);
});
