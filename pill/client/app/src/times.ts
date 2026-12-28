// Times as a thread draws them: the short local clock, the full date and time a tooltip says, a run's start, finish
// and duration. Pure, so they are tested with no page (test/times.test.mjs); ui.tsx draws them (Stamp, Span).
//
// Each that says words takes the language to say them in, last: the one the app speaks unless it is given, which is a
// signal where there is a page, and English where there is none (`i18n/current.ts`). Chinese is glossary 7's.

import { localeNow } from "./i18n/current";
import { dayWords, timeWords } from "./i18n/timeWords";
import type { SupportedLocale } from "./i18n/types";

/** How long something took, as the boards write it: `40 s`, `2 min`, `1 h`. */
export function dur(ms: number, locale: SupportedLocale = localeNow()): string {
  const s = Math.max(0, ms / 1000);
  if (s < 1) return "";
  const say = timeWords(locale);
  if (say) return s < 60 ? say("seconds", { n: Math.round(s) }) : s < 3600 ? say("minutes", { n: Math.round(s / 60) }) : say("hours", { n: Math.round(s / 3600) });
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

/** The word for a time that was measured and came to less than a second (ruling 27; Hive's A3), in English. */
export const UNDER_A_SECOND = "under 1 s";

/**
 * How long something took, for a line that reports a measured time (K9): `dur()`'s words, and "under 1 s" where
 * `dur()` says nothing because it took less than a second. "" only for a time that is not known (not a number, or
 * below zero).
 */
export function took(ms: number | null | undefined, locale: SupportedLocale = localeNow()): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  return dur(ms, locale) || (timeWords(locale)?.("underASecond") ?? UNDER_A_SECOND);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const two = (n: number) => String(n).padStart(2, "0");
const hms = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
export const known = (at: number | null | undefined): at is number => typeof at === "number" && Number.isFinite(at) && at > 0;

/**
 * A time of day on the 24-hour clock with two-digit hours (K10; ruling 40): `09:12`, `22:00`. From a moment (local
 * time), or from hours and minutes as a schedule keeps them. "" when it is not known.
 */
export function hm(at: number | null | undefined): string {
  if (!known(at)) return "";
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Hours and minutes as a schedule keeps them (`9, 0` or `"9:00"`), written as the clock writes them: `09:00`. */
export function hmOf(hours: number | string, minutes = 0): string {
  let h = hours;
  let m: number | string = minutes;
  if (typeof hours === "string") {
    const got = /^\s*(\d{1,2})(?::(\d{1,2}))?\s*$/.exec(hours);
    if (!got) return "";
    h = Number(got[1]);
    m = got[2] === undefined ? 0 : Number(got[2]);
  }
  const hh = Number(h);
  const mm = Number(m);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 24 || mm < 0 || mm > 59 || (hh === 24 && mm > 0)) return "";
  return `${two(hh)}:${two(mm)}`;
}

/** A stretch of the day: `22:00 to 07:00`, in Chinese `22:00–07:00`. Each end is minutes since midnight or a written `H:MM`; "" when either is not a time. */
export function hmSpan(from: number | string, to: number | string, locale: SupportedLocale = localeNow()): string {
  const a = typeof from === "number" ? hmOf(Math.floor(from / 60), from % 60) : hmOf(from);
  const b = typeof to === "number" ? hmOf(Math.floor(to / 60), to % 60) : hmOf(to);
  if (!a || !b) return "";
  return locale === "en" ? `${a} to ${b}` : `${a}–${b}`;
}

/**
 * The local time something happened, short: `14:03:22` today, `7 Dec, 14:03:22` on an earlier day this year,
 * `7 Dec 2025, 14:03:22` in another. "" when it is not known.
 */
export function clock(at: number | null | undefined, nowAt = Date.now(), locale: SupportedLocale = localeNow()): string {
  return known(at) ? onDay(at, nowAt, hms(new Date(at)), locale) : "";
}

/** `clock` without its seconds, for a thing opened to be read: `14:03` today, `7 Dec, 14:03`, `7 Dec 2025, 14:03`. */
export function dayClock(at: number | null | undefined, nowAt = Date.now(), locale: SupportedLocale = localeNow()): string {
  return known(at) ? onDay(at, nowAt, hm(at), locale) : "";
}

/** `time` alone today, after its day on another, and its year when not this one. */
function onDay(at: number, nowAt: number, time: string, locale: SupportedLocale): string {
  const d = new Date(at);
  const t = new Date(nowAt);
  if (d.toDateString() === t.toDateString()) return time;
  const say = timeWords(locale);
  if (say) return `${dayWords(say, d, d.getFullYear() !== t.getFullYear())} ${time}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === t.getFullYear() ? "" : ` ${d.getFullYear()}`}, ${time}`;
}

/** The local date and time in full, for a tooltip: `Mon, 7 Dec 2026, 12:48:05`. */
export function fullTime(at: number | null | undefined, locale: SupportedLocale = localeNow()): string {
  if (!known(at)) return "";
  const d = new Date(at);
  const say = timeWords(locale);
  if (say) return `${dayWords(say, d, true)} ${say("weekdays").split(" ")[d.getDay()]} ${hms(d)}`;
  return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hms(d)}`;
}

/** A length of time as a `<time>` carries it (ISO 8601): `PT12S`, `PT2M5S`, `PT1H3M`. */
export function isoDuration(ms: number | null | undefined): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return undefined;
  const all = Math.round(ms / 1000);
  const h = Math.floor(all / 3600);
  const m = Math.floor((all % 3600) / 60);
  const sec = all % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${sec || (!h && !m) ? `${sec}S` : ""}`;
}

/** The machine-readable time a `<time>` carries. */
export function isoTime(at: number | null | undefined): string | undefined {
  return known(at) ? new Date(at).toISOString() : undefined;
}

/**
 * When something ran, for a tooltip: `Started 14:03:22, finished 14:03:24 (2 s)`; still running, `Started 14:03:22`;
 * begun and done in one second, `At 14:03:22`. The duration is said from a second.
 */
export function spanTitle(from: number | null | undefined, to: number | null | undefined, running = false, nowAt = Date.now(), took?: number, locale: SupportedLocale = localeNow()): string {
  const say = timeWords(locale);
  /** One moment: Chinese says the time alone. */
  const moment = (time: string) => (say ? time : `At ${time}`);
  if (!known(from)) return known(to) ? moment(clock(to, nowAt, locale)) : "";
  const start = clock(from, nowAt, locale);
  if (running) return say ? say("started", { from: start }) : `Started ${start}`;
  // Begun and done within the same second: one moment.
  if (!known(to) || to <= from || clock(to, nowAt, locale) === start) return moment(start);
  // `took`: how long it worked, where that is not the time between (runs with pauses between them).
  const length = dur(took ?? to - from, locale);
  const end = clock(to, nowAt, locale);
  if (say) return length ? say("ranFor", { from: start, to: end, length }) : say("ran", { from: start, to: end });
  return `Started ${start}, finished ${end}${length ? ` (${length})` : ""}`;
}
