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
const ms = (x: number): number => (x < 1e11 ? x * 1000 : x);
/** Whether a line's points all fall at one time of day, by this device's clock or by UTC's (which no change of the clocks
 *  moves), to the minute: that time then tells none from another, and the date alone does. */
export function sameTimeOfDay(ats: readonly number[]): boolean {
  // All within the hour is one moment, not one time of several days.
  if (!ats.every(isTime) || ms(ats.at(-1) ?? 0) - ms(ats[0] ?? 0) < 3_600_000) return false;
  const one = (of: (at: number) => number) => ats.every((at) => of(at) === of(ats[0]!));
  return one((at) => Math.floor(ms(at) / 60_000) % 1440) || one((at) => ((d) => d.getHours() * 60 + d.getMinutes())(new Date(ms(at))));
}
/** `end`: a point named under the end of its line, where a range of days needs no hour. `daily`: its line's points all fall
 *  at one time of day (`sameTimeOfDay`), so no hour is said at all. */
export function whenAt(at: number, first: number, last: number, end = false, daily = false): string {
  if (!isTime(at)) return "";
  const days = (ms(last) - ms(first)) / 86_400_000;
  const d = new Date(ms(at));
  const hour = () => new Intl.DateTimeFormat("en-GB", HOUR).format(d);
  if (days <= 1.5 && !daily) return hour();
  const timed = days <= 8 && !end && !daily;
  const say = timeWords(localeNow());
  if (say) return timed ? `${dayWords(say, d, false)} ${hour()}` : days <= 420 ? dayWords(say, d, false) : say("monthOfYear", { YYYY: d.getFullYear(), M: d.getMonth() + 1 });
  if (timed) return `${new Intl.DateTimeFormat("en-GB", DAY).format(d)}, ${hour()}`;
  return new Intl.DateTimeFormat("en-GB", days <= 420 ? DAY : MONTH).format(d);
}
type Past = Extract<Key, `assistant.card.past.${string}`>;
const SPOKEN: Record<string, Past> = { "1H": "assistant.card.past.hour", "1D": "assistant.card.past.day", "5D": "assistant.card.past.days5", "1W": "assistant.card.past.week", "2W": "assistant.card.past.weeks2", "1M": "assistant.card.past.month", "3M": "assistant.card.past.months3", "6M": "assistant.card.past.months6", YTD: "assistant.card.past.thisYear", "1Y": "assistant.card.past.year", "2Y": "assistant.card.past.years2", "5Y": "assistant.card.past.years5", "10Y": "assistant.card.past.years10", MAX: "assistant.card.past.all" };
export const rangeWords = (name: string): string => {
  const key = SPOKEN[name.toUpperCase()];
  return key ? t(key) : name;
};
