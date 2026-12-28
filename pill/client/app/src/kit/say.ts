// Words for a size, a time and a count: one way of saying each, on every screen (spec 5.1, "Words for sizes and
// times"; rulings 27 and 40). Pure, so the node tests read it with no page (test/kit-words.test.mjs).

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import { dayWords, timeWords } from "../i18n/timeWords";
import type { SupportedLocale } from "../i18n/types";
import { dur, hm, hmOf, hmSpan, took, UNDER_A_SECOND } from "../times";

export { dur, hm, hmOf, hmSpan, took, UNDER_A_SECOND };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A number as the interface writes it: `1,204`. */
export const num = (n: number, locale: SupportedLocale = localeNow()) => n.toLocaleString(locale === "en" ? "en-US" : locale);

/** A size in bytes, in steps of a thousand: `512 B`, `1.5 KB`, `12.4 MB`, `120 GB`, the same in every language. "" when it is not known. */
export function size(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  // How a number is shown: whole from 100, one decimal under it, a trailing ".0" dropped.
  const shown = (v: number) => (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, ""));
  if (Math.round(n) < 1000) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let v = n / 1000;
  let i = 0;
  // A number that would show as 1000 moves up a unit: never "1000 KB" (Review 1, M1).
  while (Number(shown(v)) >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${shown(v)} ${units[i]}`;
}

/**
 * How long ago, for a row's second line: `Just now`, `12 min ago`, `3 h ago`, `2 d ago`, then the date (`7 Dec`, and
 * `7 Dec 2025` in another year). "" when it is not known.
 */
export function ago(at: number | null | undefined, now = Date.now(), locale: SupportedLocale = localeNow()): string {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return "";
  const s = Math.max(0, (now - at) / 1000);
  const say = timeWords(locale);
  if (say) {
    if (s < 60) return say("justNow");
    if (s < 3600) return say("minutesAgo", { n: Math.floor(s / 60) });
    if (s < 86_400) return say("hoursAgo", { n: Math.floor(s / 3600) });
    if (s < 86_400 * 7) return say("daysAgo", { n: Math.floor(s / 86_400) });
    const day = new Date(at);
    return dayWords(say, day, day.getFullYear() !== new Date(now).getFullYear());
  }
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86_400 * 7) return `${Math.floor(s / 86_400)} d ago`;
  const d = new Date(at);
  const year = d.getFullYear() === new Date(now).getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year}`;
}

/** A count with its noun: `1 machine`, `3 machines`, `1,204 files`; `many` for a plural that is not `one` + s. */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

/** "Show N more" (ruling 15): the button under a folded list, N being what it hides. */
export const showMore = (hidden: number) => t("common.showMore", { n: hidden });

/**
 * What a folded list shows (K13; ruling 15): the first `fold` rows and a button for the rest. `least`: the fewest rows
 * worth hiding behind the button; the Inbox gives 2, so a group of six shows whole and a single row is never hidden.
 * `open`: the member asked for all of them.
 */
export function folded(total: number, open: boolean, fold = 5, least = 1): { shown: number; hidden: number } {
  const n = Math.max(0, Math.floor(total));
  if (open || n - fold < Math.max(1, least)) return { shown: n, hidden: 0 };
  return { shown: fold, hidden: n - fold };
}

/** The sentence of a load that failed (ruling 30): what failed, and what to do. */
export const didNotLoad = (thing: string) => t("common.didNotLoad", { thing });

/** The words of Copy (ruling 31), in the language spoken now: what it says for two seconds after a press, and its one failure sentence. */
export const copiedWord = () => t("common.copied");
export const copyFailedWord = () => t("common.copyFailed");
/** The same in English, for a caller that says no other language yet. */
export const COPIED = "Copied";
export const COPY_FAILED = "Copying did not work. Select it and copy by hand.";
/** How long a pressed button keeps its after-word (ruling 31). */
export const AFTER_MS = 2000;
/** How long a button that waits for an answer stays busy before it gives up waiting (rulings 13 and the Files states). */
export const WAIT_MS = 15_000;
/** How long a toast stays: words alone, and with an action (ruling 35). */
export const TOAST_MS = 1800;
export const TOAST_ACTION_MS = 7000;

/** The lines a block shows: all, the first or the last `cut`, as ruling 16 says. Pure, for the tests. */
export function cutLines(total: number, open: boolean, opts: { compact?: boolean; live?: boolean } = {}): { from: number; to: number; cut: boolean } {
  const limit = opts.compact ? 8 : 24;
  const over = opts.compact ? total > 12 : total > 24;
  if (open || !over) return { from: 0, to: total, cut: false };
  return opts.live ? { from: total - limit, to: total, cut: true } : { from: 0, to: limit, cut: true };
}

/** "Show all N lines" (ruling 16). */
export const showAllLines = (n: number) => t("common.showAllLines", { n });

