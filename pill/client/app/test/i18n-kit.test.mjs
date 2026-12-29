// The kit and the app's root words in Chinese (Wave I2), with no page: a table of words follows the language as it is
// read, a count and a name stand in each language's own sentence, and what is no word of the app's stays as it is.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, loadMany } from "./ts.mjs";

const NONE = "";
/** `t` with both Chinese in, as once their chunks are; `ui` with none of its pictures. */
const IN = {
  ...SYNC_FRAMES,
  "./catalogs": 'import { words as CN } from "./catalogs/zh-CN/index"; import { words as TW } from "./catalogs/zh-TW/index"; const wordsOf = (l, n) => ({ "zh-CN": CN, "zh-TW": TW })[l]?.[n];',
  "./craft/capsules": NONE,
  "./pictures": NONE,
  "./design/pill-dev-lockup-on-dark.svg?raw": 'const onDark = "";',
  "./design/pill-dev-lockup-on-light.svg?raw": 'const onLight = "";',
  "solid-js": "const createSignal = (v) => [() => v, () => {}];",
};
const [L, Say, More, Pick, Perm, Secret, Gates, Ui, Paging, Clip] = await loadMany(["i18n/current", "kit/say", "kit/andMore", "kit/modelPick", "kit/permission", "kit/sealedSecret", "gates", "ui", "paging", "clipboard"], IN);
const speak = (locale) => L.localeReadBy(() => locale);
const inEach = (say) => ["en", "zh-CN", "zh-TW"].map((l) => (speak(l), say()));
test.afterEach(() => speak("en"));

test("a table of words is read in the language spoken, by every reader it had", () => {
  assert.deepEqual(inEach(() => Pick.PICK_WORDS.none), ["Choose a model", "选择模型", "選擇模型"]);
  assert.deepEqual(inEach(() => Perm.PLACE_WORDS.ready), ["Allowed", "已允许", "已允許"]);
  assert.deepEqual(inEach(() => Gates.GATES.spends.name), ["Spending money", "支付费用", "支付費用"]);
  assert.deepEqual(inEach(() => [...Ui.GLYPH_DRAWINGS.star]), [["Star", "i-star"], ["星星", "i-star"], ["星星", "i-star"]]);
  assert.equal(Object.keys(Ui.GLYPH_DRAWINGS).length, 22);
  // What stands beside the words is no word: kept with them.
  assert.deepEqual([Perm.CUA_PERMISSIONS.accessibility.need, Perm.CUA_PERMISSIONS.accessibility.press, Perm.MAC_PERMISSIONS.accessibility.icon], [true, "open", "i-pick"]);
});

test("an effort is said by its word, one not known here by the model's own, and English keeps the model's spelling", () => {
  assert.deepEqual(inEach(() => ["low", "medium", "high", "xhigh", "max"].map(Pick.effortWord)), [["Low", "Medium", "High", "Extra high", "Max"], ["低", "中", "高", "超高", "最高"], ["低", "中", "高", "超高", "最高"]]);
  assert.deepEqual(inEach(() => Pick.effortWord("turbo")), ["Turbo", "Turbo", "Turbo"]);
  assert.deepEqual(inEach(() => Pick.effortWord("LOW")), ["LOW", "低", "低"]);
  assert.deepEqual(inEach(() => Pick.effortFor("Claude Opus 5.6")), ["Effort for Claude Opus 5.6", "Claude Opus 5.6 的思考强度", "Claude Opus 5.6 的思考強度"]);
});

test("a permission's sentences, in Chinese order, macOS's own names in its quotes", () => {
  const mac = { name: "Mac Studio", os: "macos" };
  const home = { name: "Home", kind: "home", status: "needs_permission", permission_kind: "macos_files_and_folders", denied: [{ path: "/u/Desktop" }, { path: "/u/Documents" }, { path: "/u/Downloads" }] };
  assert.deepEqual(inEach(() => Perm.placeSays(home, mac).text), ["Allow pill-node to read Desktop, Documents and Downloads on Mac Studio.", "允许 pill-node 读取 Mac Studio 上的 Desktop、Documents 和 Downloads。", "允許 pill-node 讀取 Mac Studio 上的 Desktop、Documents 和 Downloads。"]);
  assert.deepEqual(inEach(() => Perm.leadLine(mac, "Pill")), ["In System Settings on Mac Studio, turn on Pill.", "在 Mac Studio 的“系统设置”中打开 Pill 的开关。", "在 Mac Studio 的「系統設定」中開啟 Pill 的開關。"]);
});

test("counts, sizes and times", () => {
  assert.deepEqual(inEach(() => Say.showMore(1204)), ["Show 1,204 more", "再显示 1,204 个", "再顯示 1,204 個"]);
  assert.deepEqual(inEach(() => More.andMore("Release notes", 2)), ["Release notes and 2 more", "Release notes，另有 2 个", "Release notes，另有 2 個"]);
  assert.deepEqual(inEach(() => Secret.countSecret("a\nbc")), ["2 lines, 4 characters", "2 行，4 个字符", "2 行，4 個字元"]);
  assert.deepEqual(inEach(() => Secret.tooBigLine()).map((s) => s.includes("64 KB")), [true, true, true]);
  const now = 1_798_400_000_000;
  assert.deepEqual(inEach(() => [0, 9 * 60_000, 3 * 3_600_000, 2 * 86_400_000].map((ms) => Ui.ago(now - ms, now))), [["now", "9 min", "3 h", "2 d"], ["刚刚", "9 分钟前", "3 小时前", "2 天前"], ["剛剛", "9 分鐘前", "3 小時前", "2 天前"]]);
  assert.deepEqual(inEach(() => [1, 60, 65].map((m) => Ui.ran(m * 60_000))), [["1 min", "1 h", "1 h 5 min"], ["1 分钟", "1 小时", "1 小时 5 分钟"], ["1 分鐘", "1 小時", "1 小時 5 分鐘"]]);
});

test("Load more keeps the mark its count is told by, and a copy's toast names what was copied", () => {
  assert.deepEqual(inEach(() => Paging.loadMoreLabel({ total: 1250, loaded: 50 })), ["Load more · 1,200", "加载更多 · 1,200", "載入更多 · 1,200"]);
  assert.deepEqual(inEach(() => [Clip.copiedWords("thread", true), Clip.copiedWords("thread", false)]), [["Thread ID copied", "Couldn't copy ID"], ["已复制会话 ID", "未能复制 ID"], ["已複製對話串 ID", "無法複製 ID"]]);
});
