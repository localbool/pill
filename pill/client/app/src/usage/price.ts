// Numbers, names and the page's arithmetic for the usage screen (UNIFIED_SPEC 7.13). Re-pricing a tick uses the hub's
// own formula (`@pill/sync` `valueOf`, `price.rs` `value`), with the rates the reply carries, so the screen and a fresh
// read agree to the cent. Everything here is pure: the screen draws what these work out.

import { rateFor, valueOf } from "@pill/sync";
import type { BreakdownRow, UsageDelta, UsageView } from "@pill/sync";
import { knownHarnessName } from "../harnessNames";
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";
import { localeNow } from "../i18n/current";

export { valueOf };

/** The language a day of the usage view is written in: `7 Dec`, `12月7日`. */
export const dateLocale = (): string => (localeNow() === "en" ? "en-GB" : localeNow());

const nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const money = (v: number) => (v < 0 ? "−$" : "$") + nf2.format(Math.abs(v));
export const money0 = (v: number) => "$" + nf0.format(Math.round(v));
export const count = (v: number) => nf0.format(v);
export function moneyAxis(v: number): string {
  if (v >= 1000) return "$" + (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k";
  return "$" + (v < 10 && v % 1 ? v.toFixed(v < 1 ? 2 : 1) : nf0.format(v));
}
/** `40K`, never `40.0K`. */
const whole = (s: string) => s.replace(/\.0+$/, "");
export function tok(v: number): string {
  if (v >= 1e9) return whole((v / 1e9).toFixed(v >= 1e10 ? 1 : 2)) + "B";
  if (v >= 1e6) return whole((v / 1e6).toFixed(v >= 1e8 ? 0 : 1)) + "M";
  if (v >= 1e3) return whole((v / 1e3).toFixed(v >= 1e5 ? 0 : 1)) + "K";
  return nf0.format(v);
}
export const pct = (v: number) => (!Number.isFinite(v) || v <= 0 ? "0%" : v >= 0.0995 ? Math.round(v * 100) + "%" : v < 0.0005 ? t("usage.price.under01") : (v * 100).toFixed(1) + "%");
/** `$6,217` and `.72`: the cents are drawn in the second colour. */
export function splitMoney(v: number): [string, string] {
  const s = money(v);
  const i = s.lastIndexOf(".");
  return [s.slice(0, i), s.slice(i)];
}

/** What a delta's tokens are worth at the view's rate for its model and tier on its day, or null with no price. */
export function deltaUsd(view: UsageView, d: UsageDelta): number | null {
  const rate = rateFor(view, d.model, d.tier, d.day);
  if (!rate || rate[2] === null || rate[3] === null) return null;
  const v = valueOf(d, rate);
  return v.input + v.output + v.cacheRead + v.cacheWrite;
}

const PROVIDERS: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", moonshot: "Moonshot", xai: "xAI", deepseek: "DeepSeek", mistral: "Mistral" };

export function harnessName(name: string): string {
  if (!name) return t("usage.price.throughPill");
  return knownHarnessName(name) ?? name;
}
export function providerName(name: string): string {
  if (!name) return t("usage.usage.other");
  return PROVIDERS[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/** A breakdown row's tokens, every kind. */
export const rowTokens = (r: BreakdownRow) => r[2] + r[3] + r[4] + r[5];

/**
 * Each row's bar, 0 to 1: its share of the largest API value, or, where no
 * row has a list price (a custom API provider's models alone), of the
 * largest token count, so unpriced usage is never drawn as nothing.
 */
export function barShares(rows: BreakdownRow[]): number[] {
  const priced = rows.some((r) => r[6] > 0);
  const of = (r: BreakdownRow) => (priced ? r[6] : rowTokens(r));
  const max = Math.max(1e-9, ...rows.map(of));
  return rows.map((r) => of(r) / max);
}

/** The measure the chart opens on: tokens when nothing used has a list price, else API value. */
export function openingMetric(view: UsageView | null | undefined): "usd" | "tokens" {
  return view && view.totals.usd <= 0 && view.totals.unpricedTokens > 0 ? "tokens" : "usd";
}

// ------------------------------------------------------------------ the words of the page

export const RANGE_LABEL: Record<string, string> = { "24h": "24h", "7d": "7d", "30d": "30d", "90d": "90d", get all() { return t("usage.price.all"); } };
export const RANGE_WORDS: Record<string, string> = { get "24h"() { return t("usage.price.last24Hours"); }, get "7d"() { return t("usage.price.last7Days"); }, get "30d"() { return t("usage.price.last30Days"); }, get "90d"() { return t("usage.price.last90Days"); }, get all() { return t("usage.price.allTime"); } };
export const PRIOR_WORDS: Record<string, string> = { get "24h"() { return t("usage.price.n24HoursBefore"); }, get "7d"() { return t("usage.price.n7DaysBefore"); }, get "30d"() { return t("usage.price.n30DaysBefore"); }, get "90d"() { return t("usage.price.n90DaysBefore"); } };
export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The four groupings of "Group by", as the page names them; `role` is the wire's group for a swarm role. */
export type UsageBy = "model" | "project" | "role" | "harness";
export const GROUP_BY: ReadonlyArray<{ value: UsageBy; name: string }> = [
  { value: "model", get name() { return t("usage.price.model"); } },
  { value: "project", get name() { return t("usage.price.project"); } },
  { value: "role", get name() { return t("usage.price.role"); } },
  { value: "harness", get name() { return t("usage.price.harness"); } },
];
/** The breakdown's name for each grouping. */
export const MANY: Record<UsageBy, string> = { get model() { return t("usage.price.models"); }, get project() { return t("usage.price.projects"); }, get role() { return t("usage.price.swarmRoles"); }, get harness() { return t("usage.price.harnesses"); } };
/** The one lane that holds the rest. */
export const REST: Record<UsageBy, string> = { get model() { return t("usage.price.otherModels"); }, get project() { return t("usage.price.otherProjects"); }, get role() { return t("usage.price.otherRoles"); }, get harness() { return t("usage.price.otherHarnesses"); } };
export const isBy = (v: unknown): v is UsageBy => v === "model" || v === "project" || v === "role" || v === "harness";

// ------------------------------------------------------------------ lanes

/** At most this many lanes are named; four groups or fewer each keep their own. */
export const NAMED = 3;
/** The steps of the text colour a lane takes (1 the text itself, 4 the faintest). Never a hue, never Signal. */
export const STEPS = 4;

export interface Lane {
  /** The series key, or "other" for the lane of the rest. */
  key: string;
  /** The series keys it sums (one, or the rest). */
  keys: string[];
  /** 1 to 4: its step of the text colour, by where it sits. */
  tone: number;
  values: number[];
  total: number;
}

/**
 * The lanes a range's series make, in the order of the range's own totals, the largest first: every group its own
 * lane while there are four or fewer, else the first three and one lane of the rest (the hub's own `other` with them).
 * `buckets`: how many bars the range has, for series the hub left short.
 */
export function lanesOf(of: Record<string, number[]>, buckets: number): Lane[] {
  const sum = (k: string) => (of[k] ?? []).reduce((a, b) => a + b, 0);
  const keys = Object.keys(of).filter((k) => sum(k) > 0);
  keys.sort((a, b) => (a === "other" ? 1 : b === "other" ? -1 : sum(b) - sum(a) || (a < b ? -1 : 1)));
  const values = (ks: string[]) => Array.from({ length: buckets }, (_, i) => ks.reduce((t, k) => t + (of[k]?.[i] ?? 0), 0));
  const lane = (ks: string[], key: string, tone: number): Lane => {
    const v = values(ks);
    return { key, keys: ks, tone, values: v, total: v.reduce((a, b) => a + b, 0) };
  };
  const named = keys.filter((k) => k !== "other");
  if (keys.length <= NAMED + 1) return keys.map((k, i) => lane([k], k, i + 1));
  const drawn = named.slice(0, NAMED);
  const rest = keys.filter((k) => !drawn.includes(k));
  return [...drawn.map((k, i) => lane([k], k, i + 1)), lane(rest, "other", STEPS)];
}

/** The rows a breakdown draws: those with tokens or value, the largest value first, then the most tokens. */
export function breakdownRows(rows: readonly BreakdownRow[]): BreakdownRow[] {
  return rows.filter((r) => rowTokens(r) > 0 || r[6] > 0).sort((a, b) => b[6] - a[6] || rowTokens(b) - rowTokens(a));
}

/**
 * The steps of the text colour a list in its own order takes, by id: four or fewer each their own, else the first
 * three and the rest on the fourth, as the chart's lanes are told. The breakdown's swatches follow its own order, so
 * the measure the chart is in never re-tones it.
 */
export function rankTones(ids: readonly number[]): Map<number, number> {
  const many = ids.length > NAMED + 1;
  return new Map(ids.map((id, i) => [id, many ? Math.min(i + 1, STEPS) : i + 1]));
}

/** The screen's own choices (the address names the range alone). */
export interface Choices {
  by: UsageBy;
  picked: "usd" | "tokens" | null;
  table: boolean;
}
/**
 * The choices a visit to Usage opens on: kept while the member stays and on a step back, so the last visit's when the
 * browser stepped through its history a moment before; any other way in starts afresh (and so opens on Tokens again
 * where nothing used has a price).
 */
export function openingChoices(left: Choices | null, stepped: number, now: number): Choices {
  return left && now - stepped < 1500 ? left : { by: "model", picked: null, table: false };
}

/** The step of the text colour a group's row takes in the breakdown: its lane's, or the rest's. */
export function toneIn(lanes: readonly Lane[], key: string | number): number {
  const k = String(key);
  return lanes.find((l) => l.keys.includes(k))?.tone ?? STEPS;
}

/** Each bucket's total across the lanes. */
export const bucketTotals = (lanes: readonly Lane[], buckets: number): number[] => Array.from({ length: buckets }, (_, i) => lanes.reduce((t, l) => t + (l.values[i] ?? 0), 0));

// ------------------------------------------------------------------ the chart's geometry

/** A round top for the scale with three to five steps: the lowest that leaves room over the tallest bar. */
export function scaleOf(max: number): { step: number; top: number; parts: number } {
  let best: { step: number; top: number; parts: number } | null = null;
  for (const parts of [4, 5, 3]) {
    const raw = Math.max(max, 1e-9) / 0.9 / parts;
    const p = 10 ** Math.floor(Math.log10(raw));
    const step = ([1, 2, 2.5, 5, 10].find((k) => k * p >= raw) ?? 10) * p;
    if (!best || step * parts < best.top - 1e-12) best = { step, top: step * parts, parts };
  }
  return best!;
}

/** Which bars carry a name under them: as many as `room` allows, counted back from the last, so the one that is now always has one. */
export function tickIndexes(n: number, room: number): number[] {
  if (n <= 0) return [];
  const every = Math.max(1, Math.ceil(n / Math.max(1, room)));
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i -= every) out.unshift(i);
  return out;
}

/** The tallest bar, which carries its total; -1 with nothing. */
export function peakIndex(totals: readonly number[]): number {
  let best = -1;
  totals.forEach((t, i) => {
    if (t > 0 && (best < 0 || t > totals[best]!)) best = i;
  });
  return best;
}

/** A bar's width: the slot less 2px, at most 24px, at least 2px. */
export const barWidth = (slot: number) => Math.max(2, Math.min(24, Math.floor(slot - 2)));

/** The arrow keys over a row of `n` bars (or of days): where the pick goes from `at`, or undefined for a key that does nothing. */
export function stepPick(key: string, at: number | null, n: number): number | undefined {
  const last = n - 1;
  if (last < 0) return undefined;
  const to = key === "ArrowLeft" ? (at ?? n) - 1 : key === "ArrowRight" ? (at ?? -1) + 1 : key === "Home" ? 0 : key === "End" ? last : undefined;
  return to === undefined ? undefined : Math.max(0, Math.min(last, to));
}

/** The four arrow keys over the map of days (seven to a column): where the pick goes, up to the last day that has come. */
export function stepDay(key: string, at: number | null, last: number): number | undefined {
  const step = key === "ArrowLeft" ? -7 : key === "ArrowRight" ? 7 : key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
  if (!step || last < 0) return undefined;
  return Math.max(0, Math.min(last, (at ?? last - step) + step));
}

// ------------------------------------------------------------------ the five stats

export interface Stat {
  name: string;
  value: string;
  second: string;
}

/**
 * "Change": up or down on the span before, "Level" within half a percent, "New" with nothing before; for all time
 * "Since", the day usage began and the weeks since.
 */
export function changeStat(range: string, total: number, prior: number | null, since?: { day: string; weeks: number }): Stat {
  if (range === "all") {
    const w = Math.max(0, Math.round(since?.weeks ?? 0));
    return { name: t("usage.price.since"), value: since?.day ?? "", second: t(w === 1 ? "usage.price.weeks.one" : "usage.price.weeks.many", { w }) };
  }
  const before = PRIOR_WORDS[range] ?? t("usage.price.spanBefore");
  if (!prior || prior <= 0) return { name: t("usage.price.change"), value: t("usage.price.new"), second: t("usage.price.nothing", { before }) };
  const d = total / prior - 1;
  if (Math.abs(d) < 0.005) return { name: t("usage.price.change"), value: t("usage.price.level"), second: t("usage.price.on", { before }) };
  return { name: t("usage.price.change"), value: t(d > 0 ? "usage.price.down.yes" : "usage.price.down.no", { pct: pct(Math.abs(d)) }), second: t("usage.price.on", { before }) };
}

/** The stats under the figure, in their order: Change, Per day (Per hour), Tokens, Cache saved, Turns. */
export function statsOf(view: UsageView, range: string, since?: { day: string; weeks: number }): Stat[] {
  const one = view.totals;
  const all = one.input + one.output + one.cacheRead + one.cacheWriteShort + one.cacheWriteLong;
  const fed = one.input + one.cacheRead + one.cacheWriteShort + one.cacheWriteLong;
  const hourly = range === "24h";
  const span = Math.max(0, Math.min(view.asOf, view.range.to) - view.range.from);
  const units = Math.max(1, hourly ? Math.ceil(span / 3_600_000) : Math.ceil(span / 86_400_000));
  return [
    changeStat(range, one.usd, view.prior?.usd ?? null, since),
    { name: hourly ? t("usage.price.perHour") : t("usage.price.perDay"), value: money(one.usd / units), second: t("usage.price.average") },
    { name: t("usage.usage.tokens"), value: tok(all), second: t("usage.price.cache", { pct: pct(fed > 0 ? one.cacheRead / fed : 0) }) },
    { name: t("usage.price.cacheSaved"), value: money(one.usdSaved), second: t("usage.price.againstFreshInput") },
    { name: t("usage.usageRhythm.turns2"), value: count(one.events), second: t("usage.price.outputTokens", { tok: tok(one.output) }) },
  ];
}

// ------------------------------------------------------------------ settings, and the rest

/** "Dubai time" of "Asia/Dubai"; "UTC time" of "UTC". */
export function zoneWords(tz: string): string {
  const city = (tz || "UTC").split("/").pop()!.replace(/_/g, " ");
  return t("usage.price.time", { city });
}

/** Where "Set prices" leads: the one model's own page when exactly one used model has no price, else the prices. */
export function pricesAddress(unpriced: ReadonlyArray<{ model: number; name: string }>): string {
  if (unpriced.length === 1) return `#/settings/models/prices/${encodeURIComponent(unpriced[0]!.name || String(unpriced[0]!.model))}`;
  return "#/settings/models/prices";
}

/** Nothing ever used: no turn in the range, none before it, and none in thirteen weeks of days. */
export function neverUsed(view: UsageView): boolean {
  return view.totals.events === 0 && !(view.prior && view.prior.events > 0) && view.rhythm.days.every((d) => d === 0) && view.totals.unpricedTokens === 0;
}

/** The share card's drawing: the steps of the text colour on each ground, Signal kept to the lockup. */
export const TONES = {
  ink: ["#F4F4F1", "#F4F4F1", "#BDBEB6", "#8E9087", "#62645C"],
  paper: ["#121311", "#121311", "#4A4C45", "#7C7E75", "#A9AAA2"],
} as const;
export const GROUND = {
  ink: { bg: "#121311", text: "#F4F4F1", muted: "#9FA197", track: "#2A2B27", grid: "#2A2B27" },
  paper: { bg: "#F4F4F1", text: "#121311", muted: "#5A5C54", track: "#E0E0DA", grid: "#DEDED8" },
} as const;
