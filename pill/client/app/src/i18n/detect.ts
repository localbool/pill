// Which language the app speaks, what the page says of it (`<html lang>`), and which script a text people or agents
// wrote is in. Pure: no page, no signals. `public/boot-guard.js` works the first out by itself before any module runs,
// held to this by `test/i18n-boot.test.mjs`.

import { isUiLocale } from "@pill/sync/uiPrefs";
import type { LocalePref, SupportedLocale } from "./types";

/** A device's language as one of the app's, or none. By script first, then by region: a bare `zh` is Simplified. */
function localeOf(tag: string): SupportedLocale | null {
  const [language, ...rest] = tag.toLowerCase().replace(/_/g, "-").split("-");
  if (language === "en") return "en";
  if (language !== "zh") return null;
  if (rest.includes("hant")) return "zh-TW";
  if (rest.includes("hans")) return "zh-CN";
  return rest.some((part) => part === "tw" || part === "hk" || part === "mo") ? "zh-TW" : "zh-CN";
}

/** The language to speak: the one chosen, else the first of the device's the app is written in, else English. */
export function resolveLocale(pref: unknown, languages: readonly string[]): SupportedLocale {
  if (isUiLocale(pref)) return pref;
  for (const tag of languages) {
    const locale = typeof tag === "string" ? localeOf(tag) : null;
    if (locale) return locale;
  }
  return "en";
}

/** The device's languages, best first. */
export function deviceLanguages(nav: { languages?: readonly string[]; language?: string } | undefined = globalThis.navigator): readonly string[] {
  if (nav?.languages?.length) return nav.languages;
  return nav?.language ? [nav.language] : [];
}

/** What `<html lang>` says: the script, never the region, which is what picks the right Chinese face. */
export type HtmlLang = "en" | "zh-Hans" | "zh-Hant";
export const htmlLangFor = (locale: SupportedLocale): HtmlLang => (locale === "zh-CN" ? "zh-Hans" : locale === "zh-TW" ? "zh-Hant" : "en");

/** Each language by its own name, in its own script: never translated. */
export const NATIVE_NAME: Readonly<Record<SupportedLocale, string>> = { en: "English", "zh-CN": "简体中文", "zh-TW": "繁體中文" };

/** What a choice names it by, as a member might choose it. */
export const asPref = (locale: SupportedLocale | null | undefined): LocalePref => locale ?? "auto";

// Common characters only one script writes. Few are enough: running text of a sentence or two holds one.
const HANS_ONLY = /[这个们来说时对会过还进发问间关开门见长东车马鸟鱼风飞龙龟写读语话让认识记许设计论证请谁调谈谢错钱铁银针钟锁键镜项顶顺须领题颜额馆饭饮饿书买卖头实宝审宽层岁帮带广应庆库废张弹强归当录忆态总恋恶悬惯战户执扩扫扬护报担择损换摆数断无旧显晓暂术杀杂权条标样树桥检楼欢残毕汇汉没沟测济浏浓润涨温湿灭灯灵灾炉点炼烦热爱爷牵状犹独狮猫献环现电画畅疗盖盘监众矿码砖礼积称稳窍竞笔签简类粮紧红约级纪纯纲纳纸线练组细终经结给络绝统继绩续维绿编缘缩罗罚职联脑脚脸节苏获营蓝虑虽补装观规视览觉订训讯议访评词试详误课费资赏赖赛赞趋跃踪转轮软轻载较辆输边达迁运违连迟选遗邮郑释钥链销锐阅队阳阴阶际陆陈险随隐难静韩页频驱验鲜齐齿]/;
const HANT_ONLY = /[這個們來說時對會過還進發問間關開門見長東車馬鳥魚風飛龍龜寫讀語話讓認識記許設計論證請誰調談謝錯錢鐵銀針鐘鎖鍵鏡項頂順須領題顏額館飯飲餓書買賣頭實寶審寬層歲幫帶幹廣應慶庫廢異張彈強歸當錄憶態總戀惡懸驚慣願戰戶執擴掃揚護報擔擇損換據擺數斷無舊顯曉暫術機殺雜權條極構標樣樹橋檢樓歡殘畢氣匯漢沒溝測濟瀏濃潤漲溫濕滅燈靈災爐點煉煩熱愛爺牽狀猶獨獅貓獻環現電畫暢療蓋盤監眾礦碼磚確禮離種積稱穩竅競筆簽簡類糧緊紅約級紀純綱納紙線練組細終經結給絡絕統繼績續維綠編緣縮網羅罰職聯勝腦腳臉節蘇蘋獲營藍慮雖補裝觀規視覽覺觸訂訓訊議訪評詞試詳誤課費資賞賴賽贊趕趨躍蹤轉輪軟輕載較輛輸邊達遷運違連遲適選遺郵鄭採釋裡鑰鏈銷銳閱隊陽陰階際陸陳險隨隱難靜韓頁頻驅驗鮮齊齒]/;

const HAN = /\p{Script=Han}/gu;
const KANA_OR_HANGUL = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORDS = /[\p{L}\p{N}]+/gu;
const NOT_HAN = /[^\p{Script=Han}]/u;

/** How much of a text is looked at: its script is plain long before this. */
const LOOKED_AT = 4000;

/**
 * The `lang` a body people or agents wrote carries (a message, a Wiki doc, a document): `zh-Hans` or `zh-Hant` where it
 * is Chinese, by a character only one script has, else as the app's own language is; `""` where it is not, so it is
 * drawn as in English whatever the app speaks. A word or two of Chinese quoted in an English text leaves it English:
 * Chinese is a text with at least as many Chinese characters as words of other scripts.
 */
export function scriptLangForText(text: string, uiLocale: SupportedLocale): "zh-Hans" | "zh-Hant" | "" {
  const seen = text.slice(0, LOOKED_AT);
  const han = seen.match(HAN)?.length ?? 0;
  if (!han) return "";
  // Japanese and Korean write Han too: theirs is told by the kana or hangul round it.
  if ((seen.match(KANA_OR_HANGUL)?.length ?? 0) * 5 > han) return "";
  const other = seen.replace(HAN, " ").match(WORDS)?.filter((word) => NOT_HAN.test(word)).length ?? 0;
  if (han < other) return "";
  const hans = HANS_ONLY.test(seen);
  const hant = HANT_ONLY.test(seen);
  if (hans !== hant) return hans ? "zh-Hans" : "zh-Hant";
  return uiLocale === "zh-TW" ? "zh-Hant" : "zh-Hans";
}
