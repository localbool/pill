// How a time and a length of time are said in Chinese (glossary 7): words with placeholders, as a catalog holds them, but
// here and not in one, as a time is written by plain functions that wait for nothing. English is `times.ts`' own.

import { filled } from "./spacing";
import type { LazyLocale, SupportedLocale } from "./types";

export const TIME_WORDS = {
  "zh-CN": {
    seconds: "{n}秒",
    minutes: "{n}分钟",
    hours: "{n}小时",
    underASecond: "不到 1 秒",
    justNow: "刚刚",
    secondsAgo: "{n}秒前",
    minutesAgo: "{n}分钟前",
    hoursAgo: "{n}小时前",
    daysAgo: "{n}天前",
    date: "{M}月{D}日",
    dateOfYear: "{YYYY}年{M}月{D}日",
    monthOfYear: "{YYYY}年{M}月",
    lastOn: "上次{date}",
    weekdays: "周日 周一 周二 周三 周四 周五 周六",
    started: "{from}开始",
    ran: "{from}开始，{to}结束",
    ranFor: "{from}开始，{to}结束（{length}）",
  },
  "zh-TW": {
    seconds: "{n}秒",
    minutes: "{n}分鐘",
    hours: "{n}小時",
    underASecond: "不到 1 秒",
    justNow: "剛剛",
    secondsAgo: "{n}秒前",
    minutesAgo: "{n}分鐘前",
    hoursAgo: "{n}小時前",
    daysAgo: "{n}天前",
    date: "{M}月{D}日",
    dateOfYear: "{YYYY}年{M}月{D}日",
    monthOfYear: "{YYYY}年{M}月",
    lastOn: "上次{date}",
    weekdays: "週日 週一 週二 週三 週四 週五 週六",
    started: "{from}開始",
    ran: "{from}開始，{to}結束",
    ranFor: "{from}開始，{to}結束（{length}）",
  },
} as const satisfies Record<LazyLocale, Record<string, string>>;

type Word = keyof (typeof TIME_WORDS)["zh-CN"];

/** A time's words in `locale`, filled; null where they are English, which each function writes itself. */
export function timeWords(locale: SupportedLocale): ((word: Word, values?: Record<string, string | number>) => string) | null {
  if (locale === "en") return null;
  const words = TIME_WORDS[locale];
  return (word, values = {}) => filled(words[word], Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])), true);
}

/** A day in Chinese: `12月7日`, its year before it where `withYear`. */
export const dayWords = (say: NonNullable<ReturnType<typeof timeWords>>, d: Date, withYear: boolean): string =>
  say(withYear ? "dateOfYear" : "date", { YYYY: d.getFullYear(), M: d.getMonth() + 1, D: d.getDate() });
