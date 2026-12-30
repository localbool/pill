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
const DAY_MS = 86_400_000;
/** What a line's points are told by: "" their hour too, where its range is short; "here" their date alone, by this device's
 *  clock; "utc" their date alone, as it is in UTC; "live" as "utc", but for the last, a moment by this device's clock,
 *  whose day there is never before the day of the one ahead of it. */
export type Dated = "" | "here" | "utc" | "live";
/** 00:00 UTC, as a plain date is: but the last date there can be, whose noon is past it (`whenAt`). */
const isPlain = (at: number): boolean => ms(at) % DAY_MS === 0 && ms(at) < TIME_MOST;
/** The day a point is on, counted from 1970: in UTC, and by this device's clock. */
const dayUtc = (at: number): number => Math.floor(ms(at) / DAY_MS);
const dayHere = (at: number): number => ((d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)(new Date(ms(at)));
/**
 * How a line's points are dated. All at 00:00 UTC they are plain dates ("2026-12-24", as most code reads one), and are
 * those dates in every zone: west of UTC this device's clock has each a day early. So are all before a last one at
 * another time, a day or more from the first: days, then now. Now is on this device's day, unless that is before the day
 * ahead of it (west of UTC, in the evening): then it is a plain date too, its own in UTC, and the line keeps one calendar.
 * Else, all at one time of day by this device's clock or by UTC's (which no change of the clocks moves), to the minute,
 * that time tells none from another, and the date alone does: so too now, in the first minute of a day that starts here
 * as it does in UTC.
 */
export function datedBy(ats: readonly number[]): Dated {
  if (!ats.length || !ats.every(isTime)) return "";
  if (ats.every(isPlain)) return "utc";
  // All within the hour is one moment, not one time of several days.
  const long = ms(ats.at(-1)!) - ms(ats[0]!);
  if (long < 3_600_000) return "";
  const one = (of: (at: number) => number) => ats.every((at) => of(at) === of(ats[0]!));
  const clock = (at: number) => ((d) => d.getHours() * 60 + d.getMinutes())(new Date(ms(at)));
  const own = one(clock);
  const utc = one((at) => Math.floor(ms(at) / 60_000) % 1440);
  // One time of day here and not in UTC is days by this device's clock, over a change of it: its midnights in London in
  // late March, 20:00 in New York in early November. No last one is live there, nor at this device's own midnight.
  if (long >= DAY_MS && (!own || (utc && clock(ats[0]!) !== 0)) && ats.slice(0, -1).every(isPlain)) return dayHere(ats.at(-1)!) < dayUtc(ats.at(-2)!) ? "utc" : "live";
  return own || utc ? "here" : "";
}
/** `end`: a point named under the end of its line, where a range of days needs no hour. `dated`: how its line's points are
 *  (`datedBy`); by their date alone, no hour is said at all. A live last one says its date, and its hour with it. */
export function whenAt(at: number, first: number, last: number, end = false, dated: Dated = ""): string {
  if (!isTime(at)) return "";
  const days = (ms(last) - ms(first)) / DAY_MS;
  const moment = new Date(ms(at));
  const live = dated === "live" && ms(at) === ms(last);
  // A plain date is written from its own day, at a noon of this device's clock, which no change of the clocks skips.
  const d = dated === "utc" || (dated === "live" && !live) ? new Date(moment.getUTCFullYear(), moment.getUTCMonth(), moment.getUTCDate(), 12) : moment;
  const hour = () => new Intl.DateTimeFormat("en-GB", HOUR).format(d);
  if (days <= 1.5 && !dated) return hour();
  const timed = days <= 8 && !end && (!dated || live);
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
