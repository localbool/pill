// When a routine runs, in words. Alone here: a chip's hover card reads these, and none of the routine form (`target.ts`).
// They bring every word routines say, so nothing of the first screen imports them (`listed.ts` is what it reads).

import type { Row } from "@pill/sync";
import "../i18n/catalogs/en/jobs";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import { dayWords, timeWords } from "../i18n/timeWords";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

const DAY = { mon: "jobs.runs.dayShort.mon", tue: "jobs.runs.dayShort.tue", wed: "jobs.runs.dayShort.wed", thu: "jobs.runs.dayShort.thu", fri: "jobs.runs.dayShort.fri", sat: "jobs.runs.dayShort.sat", sun: "jobs.runs.dayShort.sun" } as const;
const dayWord = (d: string): string => {
  const known = d.slice(0, 3) as keyof typeof DAY;
  return Object.hasOwn(DAY, known) ? t(DAY[known]) : d.charAt(0).toUpperCase() + d.slice(1, 3);
};

// What the other word builders of routines share.

/** "a", "a, b", "a, b, c". */
export const commas = (xs: readonly string[]): string => (xs.length ? xs.reduce((a, b) => t("jobs.runs.list.comma", { a, b })) : "");

/** A table with the shape of `of`, each value said (`say`) as it is read, so it is in the language of that moment. */
export function spoken<K extends string, V, W>(of: Readonly<Record<K, V>>, say: (v: V) => W): Readonly<Record<K, W>> {
  const out = {} as Record<K, W>;
  for (const k of Object.keys(of) as K[]) Object.defineProperty(out, k, { enumerable: true, get: () => say(of[k]) });
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day by its date alone: "7 Dec", "7 Dec 2027" `withYear`. */
export function dayOf(d: Date, withYear: boolean): string {
  const say = timeWords(localeNow());
  return say ? dayWords(say, d, withYear) : `${d.getDate()} ${MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`;
}

/**
 * When a routine runs, in words: the routines' page, the board and an entity's hover card all write it so (the hub's
 * `entity_detail::schedule` writes the same words).
 */
export function scheduleWords(when: unknown): string {
  const w = (when ?? {}) as Row;
  const MIN = 60_000;
  if (w.kind === "every") {
    const ms = Number(w.interval) || 0;
    if (ms > 0 && ms % (24 * 60 * MIN) === 0) return ms === 24 * 60 * MIN ? t("jobs.runs.when.everyDay") : t("jobs.runs.when.everyNDays", { n: String(ms / (24 * 60 * MIN)) });
    if (ms > 0 && ms % (60 * MIN) === 0) return ms === 60 * MIN ? t("jobs.runs.when.everyHour") : t("jobs.runs.when.everyNHours", { n: String(ms / (60 * MIN)) });
    return t("jobs.runs.when.everyNMinutes", { n: String(Math.round(ms / MIN)) });
  }
  if (w.kind === "at") {
    const at = (w.at ?? {}) as Row;
    const times = commas(((at.times as number[] | undefined) ?? []).map(clockText));
    const days = (at.days as string[] | undefined) ?? [];
    return days.length ? t("jobs.runs.when.daysAt", { days: commas(days.map(dayWord)), times }) : t("jobs.runs.when.dailyAt", { times });
  }
  if (w.kind === "on") return t("jobs.runs.when.onNamed", { event: s(w.event) });
  return t("jobs.runs.when.byHand");
}

/** `HH:MM` for minutes after midnight (`target.ts` reads it back). */
export function clockText(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
