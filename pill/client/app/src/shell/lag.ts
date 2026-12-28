// How far behind Memory is, in words: shared by the Status panel and Settings, Memory.

import "../i18n/catalogs/en/shell";
import { localeNow } from "../i18n/current";
import { joined } from "../i18n/spacing";
import { t } from "../i18n/t";
import { timeWords } from "../i18n/timeWords";

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** How far behind, as a person reads it: `45 s`, `3 min`, `2 h 5 min`. */
export function lagWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const say = timeWords(localeNow());
  if (s < 60) return say ? say("seconds", { n: s }) : `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return say ? say("minutes", { n: m }) : `${m} min`;
  const h = Math.floor(m / 60);
  if (say) return m % 60 ? joined(say("hours", { n: h }), say("minutes", { n: m % 60 })) : say("hours", { n: h });
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** Memory's state in a word or two: live from the hub's look at its index every 5 s. */
export function memoryWords(r: Row): { word: string; bad: boolean } {
  const behind = Number(r.behind_s ?? 0);
  const pending = Number(r.pending ?? 0);
  const state = str(r.state) || (behind > 60 ? "behind" : "ok");
  if (state === "error") return { word: r.answering === false ? t("shell.lag.notAnswering") : t("shell.lag.behind", { lag: lagWords(behind) }), bad: true };
  if (pending > 0 || state === "behind") return { word: behind > 0 ? t("shell.lag.behind", { lag: lagWords(behind) }) : t("shell.lag.catchingUp"), bad: false };
  return { word: t("shell.lag.upToDate"), bad: false };
}
