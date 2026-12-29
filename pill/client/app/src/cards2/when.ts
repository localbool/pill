// When a point was, in as few words as its range needs: an hour within a day or two, a day within a year or so, else a
// month, as the language the app speaks writes a date. A point that is no time (a bare index) says nothing.
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";
import { dayWords, timeWords } from "../i18n/timeWords";
import type { Key } from "../i18n/types";

const HOUR: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
const MONTH: Intl.DateTimeFormatOptions = { month: "short", year: "numeric" };
const TIME_LEAST = 1e8;

/** The last millisecond a date can be. */
const TIME_MOST = 8.64e15;

export const isTime = (at: number): boolean => at >= TIME_LEAST && at <= TIME_MOST;
/** `end`: a point named under the end of its line, where a range of days needs no hour. */
export function whenAt(at: number, first: number, last: number, end = false): string {
  if (!isTime(at)) return "";
  const ms = (x: number) => (x < 1e11 ? x * 1000 : x);
  const days = (ms(last) - ms(first)) / 86_400_000;
  const d = new Date(ms(at));
  const hour = () => new Intl.DateTimeFormat("en-GB", HOUR).format(d);
  if (days <= 1.5) return hour();
  const say = timeWords(localeNow());
  if (say) return days <= 8 && !end ? `${dayWords(say, d, false)} ${hour()}` : days <= 420 ? dayWords(say, d, false) : say("monthOfYear", { YYYY: d.getFullYear(), M: d.getMonth() + 1 });
  if (days <= 8 && !end) return `${new Intl.DateTimeFormat("en-GB", DAY).format(d)}, ${hour()}`;
  return new Intl.DateTimeFormat("en-GB", days <= 420 ? DAY : MONTH).format(d);
}
type Past = Extract<Key, `assistant.card.past.${string}`>;
const SPOKEN: Record<string, Past> = { "1H": "assistant.card.past.hour", "1D": "assistant.card.past.day", "5D": "assistant.card.past.days5", "1W": "assistant.card.past.week", "2W": "assistant.card.past.weeks2", "1M": "assistant.card.past.month", "3M": "assistant.card.past.months3", "6M": "assistant.card.past.months6", YTD: "assistant.card.past.thisYear", "1Y": "assistant.card.past.year", "2Y": "assistant.card.past.years2", "5Y": "assistant.card.past.years5", "10Y": "assistant.card.past.years10", MAX: "assistant.card.past.all" };
export const rangeWords = (name: string): string => {
  const key = SPOKEN[name.toUpperCase()];
  return key ? t(key) : name;
};
