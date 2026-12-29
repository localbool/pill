// What a Chinese catalog may not say (wiki architecture/i18n-chinese-localization/glossary, 8 and 6 and 7): the other
// region's words, the other script's characters, Latin punctuation after a Chinese character, a space the app puts in
// itself, a name in the wrong case. `i18n-integrity.test.mjs` runs it over every catalog, and over sentences that break
// each rule, so a rule that stops seeing is seen.

/** The other region's word, and what is said here instead. */
const pairs = (text) => text.trim().split(/,\s*/).map((p) => p.trim().split(/\s+/)).map(([bad, ...use]) => [bad, use.join(" ")]);

// The last line of Taiwan's: a simplified word whose every character is one Taiwan has too (制, 作, 后, 台, 云, 并, 行), or
// that is wanted by name, so its script alone would not give it away.
export const NOT_IN = {
  "zh-TW": pairs(`軟件 軟體, 網絡 網路, 信息 資訊/訊息, 默認 預設, 保存 儲存, 搜索 搜尋, 登錄 登入, 運行 執行, 代碼 程式碼, 命令 指令, 鏈接 連結, 設備 裝置,
    緩存 快取, 刷新 重新整理, 創建 建立, 集成 整合, 歸檔 封存, 屏幕 螢幕, 鼠標 滑鼠, 菜單 選單, 窗口 視窗, 用戶 使用者, 賬號 帳號, 服務器 伺服器, 數據 資料,
    實時 即時, 優化 最佳化, 兼容 相容, 配置 設定, 支持 支援, 視頻 影片, 音頻 音訊, 粘貼 貼上, 剪貼板 剪貼簿, 加載 載入, 激活 啟用, 全屏 全螢幕, 後台 背景,
    內存 記憶體, 硬盤 硬碟, 調試 偵錯, 模板 範本, 二維碼 QR Code, 高級 進階, 自定義 自訂, 撤銷 復原, 批量 批次, 導入 匯入, 導出 匯出, 圖標 圖示, 拖拽 拖曳,
    字體 字型, 界面 介面, 智能 智慧, 發送 傳送, 項目 專案, 文件 檔案, 執行緒 對話串,
    复制 複製, 回复 回覆, 后台 背景, 云端 雲端, 制作 製作, 并行 並行/平行`),
  "zh-CN": pairs(`软体 软件, 网路 网络, 资讯 信息, 讯息 消息, 预设 默认, 储存 保存, 搜寻 搜索, 登入 登录, 程式 程序/代码, 连结 链接, 装置 设备, 快取 缓存,
    档案 文件, 资料夹 文件夹, 专案 项目, 设定 设置, 萤幕 屏幕, 滑鼠 鼠标, 选单 菜单, 视窗 窗口, 帐号 账号, 伺服器 服务器, 资料库 数据库, 相容 兼容, 支援 支持,
    影片 视频, 贴上 粘贴, 载入 加载, 记忆体 内存, 范本 模板, 进阶 高级, 自订 自定义, 复原 撤销, 汇入 导入, 汇出 导出, 图示 图标, 拖曳 拖拽, 字型 字体, 介面 界面,
    封存 归档, 收件匣 收件箱, 核准 批准, 线程 会话`),
};

/**
 * A word above that is right for one English word: 文件 is a document in Taiwan and never a file, 項目 an item and never
 * a project. It passes where the English says that word.
 */
const RIGHT_FOR = { "zh-TW": { 文件: ["doc", /\bdoc(?:ument)?s?\b/i], 項目: ["item", /\bitems?\b/i] }, "zh-CN": {} };

/**
 * Where a forbidden word stands in a phrase that is right: two words' edges met (`確保存在` holds `保存`), or a term
 * the glossary has whole (`字體大小`, Font size; `用戶端`, an OAuth client; `申報文件`, a filing). Each is looked through. Kept short: a phrase is added with the sentence
 * that needs it.
 */
export const WHOLE_PHRASES = { "zh-TW": ["確保存在", "字體大小", "用戶端", "申報文件"], "zh-CN": [] };

/** The voice (glossary 7): formal address, the marks and the fillers Pill's Chinese has none of. */
const VOICE = [
  [/您/, "您: 你, or nothing"],
  [/成功/, "成功: 已…"],
  [/进行(?!中)|進行(?!中)/, "进行: the verb itself"],
  [/一下|[哦啦]/, "a filler word"],
  [/——|～|！/, "—— ～ ！ are not used"],
  [/\.\.\.|…[….。]/, "… once, and nothing after it"],
];

/** Names and abbreviations, as they are always written (glossary 1). */
const WRITTEN = ["Pill", "Redpill", "Hive", "Git", "GitHub", "PR", "MCP", "CLI", "API", "SDK", "SSH", "OAuth", "QR", "URL", "JSON", "YAML", "HTML", "CSS", "Markdown", "PDF", "VM", "CI", "LLM", "Token", "Diff", "Webhook"];
const CASED = new Map(WRITTEN.map((w) => [w.toLowerCase(), w]));
/** Addresses keep their own case. */
const ADDRESS = /[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/g;

/** Every character of a two-byte code page's rows: what a script's own standard holds, with no table kept here. */
function charset(label, rows, cells) {
  const read = new TextDecoder(label);
  const out = new Set();
  for (const [from, to] of rows) for (let row = from; row <= to; row++) for (const [a, b] of cells) for (let cell = a; cell <= b; cell++) for (const c of read.decode(Uint8Array.of(row, cell))) if (/\p{Script=Han}/u.test(c)) out.add(c);
  return out;
}
// GB 2312's own rows of `gbk`, and Big5's of `big5`: its common characters end within row C6 (觀, 鑰, 灣) and its rarer
// ones within F9. What stands past each end is the Hong Kong set's, which holds simplified ones.
const GB2312 = charset("gbk", [[0xb0, 0xf7]], [[0xa1, 0xfe]]);
const LOW = [0x40, 0x7e];
const BIG5 = new Set([
  ...charset("big5", [[0xa4, 0xc5], [0xc9, 0xf8]], [LOW, [0xa1, 0xfe]]),
  ...charset("big5", [[0xc6, 0xc6]], [LOW]),
  ...charset("big5", [[0xf9, 0xf9]], [LOW, [0xa1, 0xd5]]),
]);
/** In Big5 too, as old or rare forms, and never what Taiwan writes: 體, 萬, 與, 機, 價 and so on are. */
const SIMPLIFIED_TOO = new Set("么个体万与机价极适胜据种确听宁洁荐虫优触网坏异气庄怜厂党蜡腊圣岭");
const otherScript = (locale, c) => (locale === "zh-CN" ? !GB2312.has(c) : !BIG5.has(c) || SIMPLIFIED_TOO.has(c));

const HAN = "\\p{Script=Han}";
const DATE = /[年月日号號]/;

/** What is wrong with one value: `english` is the words it says, by which a document's 文件 is told from a file's. */
export function faults(locale, value, english) {
  const out = [];
  let seen = value;
  for (const phrase of WHOLE_PHRASES[locale]) seen = seen.replaceAll(phrase, "□");
  for (const [bad, use] of NOT_IN[locale]) {
    if (!seen.includes(bad)) continue;
    const right = RIGHT_FOR[locale][bad];
    if (!right?.[1].test(english)) out.push(`${bad}: ${use}${right ? `, or say ${right[0]} in the English` : ""}`);
  }
  for (const c of new Set(value)) if (/\p{Script=Han}/u.test(c) && otherScript(locale, c)) out.push(`${c}: the other script's`);
  for (const [bad, why] of VOICE) if (bad.test(value)) out.push(why);
  if (/["']/.test(value)) out.push("a straight quote");
  if (locale === "zh-CN" ? /[「」『』]/.test(value) : /[“”‘’]/.test(value)) out.push("the other region's quotes");
  if (new RegExp(`${HAN}[,:?!;.()]|[(]${HAN}`, "u").test(value)) out.push("half-width punctuation beside Chinese");
  // Between Chinese and a value alone: Latin words keep the space of their own (`PR {n}`).
  if (new RegExp(`${HAN}\\s\\{|\\}\\s${HAN}`, "u").test(value)) out.push("a space between Chinese and a placeholder: t() puts it in");
  if (value !== value.trim() || /\s{2}/.test(value)) out.push("a stray space");
  // Written out in the catalog, the same one space `t()` puts beside a value; none in a date.
  for (const { index: at } of value.matchAll(new RegExp(`${HAN}(?=[A-Za-z0-9])|[A-Za-z0-9](?=${HAN})`, "gu"))) {
    if (!DATE.test(value.slice(at, at + 2))) out.push(`no space between Chinese and Latin at "${value.slice(Math.max(0, at - 1), at + 3)}"`);
  }
  for (const [word] of value.replace(ADDRESS, " ").replace(/\{\w+\}/g, " ").matchAll(/[A-Za-z]+/g)) if (CASED.has(word.toLowerCase()) && CASED.get(word.toLowerCase()) !== word && word !== `${CASED.get(word.toLowerCase())}s`) out.push(`${word}: ${CASED.get(word.toLowerCase())}`);
  return out;
}

/** A value's placeholders, in no order. */
export const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** A source without its comments. */
export const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** From the `(` at `open`, what stands within it: strings and brackets passed over whole. */
function within(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** The strings in `text` written like a key that `isKey` takes, but what is compared with, and by what stands before each (`at`). */
function tableKeys(text, isKey, at) {
  const out = [];
  for (const m of text.matchAll(/(["'`])([a-z]\w*\.[^"'`\s]*)\1/g)) {
    const before = text.slice(0, m.index);
    if (/[=!]==?\s*$/.test(before) || /^\s*[=!]==?/.test(text.slice(m.index + m[0].length))) continue;
    if (isKey(m[2]) && at(before)) out.push(m[2]);
  }
  return out;
}

/**
 * The keys a file holds for another to say (a table of them: `{ open: "shell.a" }`, `["shell.a", …]`, `on ? "shell.a" :
 * "shell.b"`), where it has no `t` of its own. A string a function is called with there (`send("thread.pin", …)`) is a
 * command's name, which may read as a key does.
 */
export const keysHeld = (text, isKey) => [...new Set(tableKeys(text, isKey, (before) => !/(?:[\w$)\]]|(?<!=)>)\s*\(\s*$/.test(before)))];

/**
 * Every key a file says: whatever is written like one inside a `t(…)` or a `tIn(…)`, so each side of `t(on ? "shell.a" :
 * "shell.b")` is seen, and, wherever it stands (a table read later by `t(KEY[state])`), any string that is a key
 * (`isKey`). What a condition compares with (`kind === "shell.a"`) is said to nobody.
 */
export function keysSaid(text, isKey) {
  const out = new Set(tableKeys(text, isKey, () => true));
  for (const m of text.matchAll(/(?<![\w.])t(?:In)?\(/g)) {
    // Its key alone, never what fills it: up to the first comma of its own (`tIn` names a language before it).
    const args = [];
    const all = within(text, m.index + m[0].length - 1);
    let from = 0;
    for (let i = 0, depth = 0; i < all.length; i++) {
      const c = all[i];
      if (c === '"' || c === "'" || c === "`") {
        for (i++; i < all.length && all[i] !== c; i++) if (all[i] === "\\") i++;
      } else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      else if (c === "," && depth === 0) (args.push(all.slice(from, i)), (from = i + 1));
    }
    args.push(all.slice(from));
    for (const key of tableKeys(args[m[0] === "tIn(" ? 1 : 0] ?? "", () => true, () => true)) out.add(key);
  }
  return [...out];
}
