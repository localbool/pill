import { localeNow } from "../i18n/current";
import { timeWords } from "../i18n/timeWords";
import type { SupportedLocale } from "../i18n/types";
import { ago } from "../kit/say";

/** From when on `ago`, and so `since`, says a time as its date. */
const DATE_FROM_MS = 7 * 86_400_000;

const known = (at: unknown): at is number => typeof at === "number" && Number.isFinite(at) && at > 0;

/**
 * How long ago, for a line that ticks: to the second within the first minute (`0 s ago` to `59 s ago`), where the
 * kit's `ago` says `Just now`; from a minute on it is the kit's own word: `4 min ago`, `3 h ago`, `2 d ago`, and the
 * date from a week on. "" when it is not known.
 */
export function since(at: number, now: number, locale: SupportedLocale = localeNow()): string {
  if (!known(at)) return "";
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s >= 60) return ago(at, now, locale);
  return timeWords(locale)?.("secondsAgo", { n: s }) ?? `${s} s ago`;
}

/**
 * Whether `ago` and `since` say a time as its date by now (`13 Dec`, `12月13日`), no longer how long ago: read off the
 * time, as the words are another language's in another language. Not for a time that is not known.
 */
export const saysDate = (at: unknown, now: number): boolean => known(at) && now - at >= DATE_FROM_MS;

/** As `since`, for a time beside a count: its date is said as the last of them (`last 13 Dec`), never the day of them all. */
export function lastSince(at: number, now: number, locale: SupportedLocale = localeNow()): string {
  const said = since(at, now, locale);
  if (!saysDate(at, now)) return said;
  return timeWords(locale)?.("lastOn", { date: said }) ?? `last ${said}`;
}

/** A time as `ago` said it, inside a line: "just now", all else as it is. */
export const agoWithin = (said: string): string => (said === "Just now" ? "just now" : said);
