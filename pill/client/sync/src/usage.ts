// The usage dashboard as the hub sends it (`usage_dashboard`), and live
// ticks (`usage_tick`) applied to it, so a screen redraws without asking
// again. A tick is applied only when it follows the view exactly (its
// `from` is the view's watermark); otherwise the view says it wants a fresh
// read. Values are worked out with the rates the view carries for each
// delta's own day, the hub's own formula, so an applied tick and a fresh
// read agree to the cent. `UsageFollower` holds a view between reads: it
// asks again at most once a throttle window, and replays the ticks that
// came while a read was on its way.

import type { UsageDelta, UsageDim, UsageDimGroup, UsageFilter, UsageGroup, UsageImporting, UsageRangeName, UsageTickFrame } from "./frames.js";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** [id, name, display, providerId, estimatedAs, priced] */
export type ModelDim = [number, string, string, number | null, string | null, boolean];
/** [id, name] */
export type NamedDim = [number, string];
/** [dimId, events, input, output, cacheRead, cacheWrite, usd, unpricedTokens] */
export type BreakdownRow = [number, number, number, number, number, number, number, number];
/** [model, input, output, cacheRead, cacheWrite] in USD */
export type SplitRow = [number, number, number, number, number];
/**
 * [model, tier, in, out, read, writeShort, writeLong, fromDay], USD per million; nulls: unpriced. `fromDay`: the
 * local day the rate holds from (null or absent: from before the view's days). A model and tier may have a row
 * for each change of its rate in the view's days, earliest first.
 */
export type PriceRow = [number, number, number | null, number | null, number | null, number | null, number | null, (number | null)?];

export interface UsageTotals {
  events: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWriteShort: number;
  cacheWriteLong: number;
  genMs: number;
  usd: number;
  usdSaved: number;
  unpricedTokens: number;
  estimatedUsd: number;
}

export interface UsageView {
  v: number;
  asOf: number;
  watermark: number;
  priceBook: string;
  pricesAsOf: string;
  tz: string;
  hubTz: string;
  tzApprox: boolean;
  range: {
    name: UsageRangeName | "custom";
    from: number;
    to: number;
    grain: "hour" | "day" | "week";
    first: number;
    buckets: number;
    partialLast: boolean;
    starts: number[];
    /** Read from the events (a filter or split by thread or outcome): `events`, or `exact_events` for a custom window all kept. */
    alignment?: string;
    /** Where the events kept begin (null: none cut), and whether the window is all after it. */
    eventsCut?: number | null;
    eventsComplete?: boolean;
  };
  groupBy: UsageGroup;
  /** `threads` and `outcomes` only in a view read from the events: numbered by that reply alone (an outcome's name is its id, "" for none). */
  dims: { models: ModelDim[]; providers: NamedDim[]; harnesses: NamedDim[]; roles: NamedDim[]; projects: NamedDim[]; threads?: NamedDim[]; outcomes?: NamedDim[] };
  totals: UsageTotals;
  prior: { usd: number; tokens: number; events: number } | null;
  series: { usd: Record<string, number[]>; tokens: Record<string, number[]> };
  breakdown: Record<UsageDimGroup, BreakdownRow[]> & Partial<Record<"thread" | "outcome", BreakdownRow[]>>;
  modelSplit: SplitRow[];
  categoryUsd: { input: number; output: number; cacheRead: number; cacheWrite: number };
  rhythm: { fromDay: number; fromDate: string; today: number; days: number[]; usd: number[]; streak: number; peakDay: number | null; peakUsd: number | null };
  plans: Array<{ id: number; name: string; provider: string | null; usdMonth: number; usd: number; x: number }>;
  unpriced: Array<{ model: number; name: string; tokens: number }>;
  estimated: Array<{ model: number; as: string; asName: string }>;
  prices: PriceRow[];
  geoUs: number;
  importing: Array<{ harness: string; done: number; total: number }>;
}

/** The most series a chart draws; the rest are "other". */
export const SERIES_MOST = 6;

export const GROUPS: readonly UsageDimGroup[] = ["model", "provider", "harness", "role", "project"];

const GROUP_FIELD: Record<UsageDimGroup, "model" | "provider" | "harness" | "role" | "project"> = {
  model: "model",
  provider: "provider",
  harness: "harness",
  role: "role",
  project: "project",
};

const DIM_LIST: Record<number, keyof UsageView["dims"]> = { 1: "providers", 2: "models", 3: "harnesses", 4: "roles", 5: "projects" };

export function cents(usd: number): number {
  return Math.round(usd * 100) / 100;
}

/** The Monday-aligned week a day number is in (1970-01-01 was a Thursday). */
export function weekOf(day: number): number {
  return Math.floor((day + 3) / 7);
}

/** What a delta's tokens are worth at a rate, the hub's formula (`price.rs` `value`). */
export function valueOf(d: Pick<UsageDelta, "input" | "output" | "cache_read" | "cache_write_short" | "cache_write_long">, rate: PriceRow) {
  const [, , usdIn, usdOut, read, ws, wl] = rate;
  const m = 1e6;
  const i = usdIn ?? 0;
  return {
    input: (d.input * i) / m,
    output: (d.output * (usdOut ?? 0)) / m,
    cacheRead: (d.cache_read * (read ?? i)) / m,
    cacheWrite: (d.cache_write_short * (ws ?? i) + d.cache_write_long * (wl ?? i)) / m,
    saved: (d.cache_read * Math.max(0, i - (read ?? i))) / m,
  };
}

function priced(rate: PriceRow | undefined): rate is PriceRow {
  return rate !== undefined && rate[2] !== null && rate[3] !== null;
}

/** The rate a view holds for a model and tier on a day: the last whose `fromDay` is that day or before. */
export function rateFor(view: Pick<UsageView, "prices">, model: number, tier: number, day: number): PriceRow | undefined {
  let found: PriceRow | undefined;
  for (const p of view.prices) {
    if (p[0] !== model || p[1] !== tier) continue;
    const from = p[7];
    if (from === null || from === undefined || from <= day) {
      if (!found || (found[7] ?? -Infinity) <= (from ?? -Infinity)) found = p;
    }
  }
  return found;
}

/** The history imports a tick says, as a view holds them: those not done yet. */
function takeImporting(view: UsageView, importing: UsageImporting[] | undefined): boolean {
  if (!importing) return false;
  const next = importing.filter((p) => p.total > 0 && p.done < p.total).map((p) => ({ harness: p.harness, done: p.done, total: p.total }));
  next.sort((a, b) => (a.harness < b.harness ? -1 : a.harness > b.harness ? 1 : 0));
  if (JSON.stringify(next) === JSON.stringify(view.importing)) return false;
  view.importing = next;
  return true;
}

/** The names a view's filter sees for a delta's dims. */
function nameOf(view: UsageView, list: keyof UsageView["dims"], id: number): string | undefined {
  for (const row of view.dims[list] as Array<[number, string]>) if (row[0] === id) return row[1];
  return undefined;
}

/** Whether a filter lets a delta through. */
export function lets(view: UsageView, filter: UsageFilter | undefined, d: UsageDelta): boolean {
  if (!filter) return true;
  const sets: Array<[keyof UsageView["dims"], number, "models" | "providers" | "harnesses" | "roles" | "projects"]> = [
    ["models", d.model, "models"],
    ["providers", d.provider, "providers"],
    ["harnesses", d.harness, "harnesses"],
    ["roles", d.role, "roles"],
    ["projects", d.project, "projects"],
  ];
  for (const [list, id, key] of sets) {
    const name = nameOf(view, list, id) ?? "";
    const include = filter.include?.[key];
    if (include && include.length > 0 && !include.includes(name)) return false;
    const exclude = filter.exclude?.[key];
    if (exclude && exclude.includes(name)) return false;
  }
  return true;
}

/** The bucket of the view's window a delta falls in, or -1 outside it. */
export function bucketOf(view: UsageView, d: UsageDelta): number {
  const r = view.range;
  let idx: number;
  if (r.grain === "hour") idx = d.bucket_hour - r.first;
  else if (view.tz === view.hubTz) idx = (r.grain === "day" ? d.day : weekOf(d.day)) - r.first;
  else {
    // Another zone than the hub's: by where the hour begins.
    const at = d.bucket_hour * HOUR_MS;
    idx = -1;
    for (let i = r.starts.length - 1; i >= 0; i--)
      if (r.starts[i]! <= at) {
        idx = i;
        break;
      }
    if (at >= r.to) idx = r.buckets;
  }
  return idx;
}

export type Applied = "applied" | "behind" | "progress" | "reread";

export type TickLike = Pick<UsageTickFrame, "from" | "watermark" | "deltas" | "dims" | "importing" | "changed">;

/**
 * Applies a tick to a view in place. `behind`: the tick is older than the
 * view, nothing to do. `progress`: only the history imports it says moved.
 * `reread`: the view cannot follow it (a gap, a model or tier it has no
 * rate for on the delta's day in what it shows, an hour past its window,
 * usage before the first week of all of it, settings that changed) and
 * should be read again; what could be applied was. A delta outside both
 * the rhythm and the window changes nothing the view shows: old history
 * being imported does not make it read again.
 */
export function applyTick(view: UsageView, tick: TickLike, filter?: UsageFilter): Applied {
  const progressed = takeImporting(view, tick.importing);
  if (tick.changed) return "reread";
  if (tick.watermark <= view.watermark) return progressed ? "progress" : "behind";
  // A tick's deltas carry no thread: a view split or filtered by thread or
  // outcome is read again on any new usage.
  if (readFromEvents(view, filter)) return "reread";
  if (tick.from !== view.watermark) return "reread";
  let reread = false;
  for (const dim of tick.dims ?? []) addDim(view, dim);
  for (const d of tick.deltas) {
    if (!lets(view, filter, d)) continue;
    const rate = rateFor(view, d.model, d.tier, d.day);
    const ok = priced(rate);
    const v = ok ? valueOf(d, rate) : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, saved: 0 };
    const usd = v.input + v.output + v.cacheRead + v.cacheWrite;
    const tokens = d.input + d.output + d.cache_read + d.cache_write_short + d.cache_write_long;
    const unpriced = ok ? 0 : tokens;

    // The rhythm, in the hub's days: thirteen weeks whatever the chart's window.
    const ri = d.day - view.rhythm.fromDay;
    const inRhythm = ri >= 0 && ri < view.rhythm.days.length;
    if (inRhythm) {
      view.rhythm.days[ri] = view.rhythm.days[ri]! + d.events;
      view.rhythm.usd[ri] = cents(view.rhythm.usd[ri]! + usd);
    }

    const idx = bucketOf(view, d);
    if (rate === undefined && (inRhythm || idx >= 0)) reread = true;
    if (idx < 0) {
      // All of it begins where the usage does: older usage widens it.
      if (view.range.name === "all") reread = true;
      continue;
    }
    if (idx >= view.range.buckets) {
      reread = true;
      continue;
    }
    const t = view.totals;
    t.events += d.events;
    t.input += d.input;
    t.output += d.output;
    t.reasoning += d.reasoning;
    t.cacheRead += d.cache_read;
    t.cacheWriteShort += d.cache_write_short;
    t.cacheWriteLong += d.cache_write_long;
    t.genMs += d.gen_ms;
    t.usd = cents(t.usd + usd);
    t.usdSaved = cents(t.usdSaved + v.saved);
    t.unpricedTokens += unpriced;
    if (ok && view.estimated.some((e) => e.model === d.model)) t.estimatedUsd = cents(t.estimatedUsd + usd);

    // The chart's series. Each measure ranks its own (the hub draws value by
    // value and tokens by tokens), so a group has its place in each apart.
    const key = String(d[GROUP_FIELD[view.groupBy as UsageDimGroup]]);
    const into = (series: Record<string, number[]>, add: number, round: boolean) => {
      let at = key in series ? key : undefined;
      if (at === undefined) {
        const named = Object.keys(series).filter((k) => k !== "other");
        at = named.length < SERIES_MOST && !("other" in series) ? key : "other";
        series[at] ??= new Array(view.range.buckets).fill(0);
      }
      const held = series[at]!;
      held[idx] = round ? cents(held[idx]! + add) : held[idx]! + add;
    };
    into(view.series.usd, usd, true);
    into(view.series.tokens, tokens, false);

    // Every breakdown.
    for (const group of GROUPS) {
      const id = d[GROUP_FIELD[group]];
      const rows = view.breakdown[group];
      let row = rows.find((r) => r[0] === id);
      if (!row) {
        row = [id, 0, 0, 0, 0, 0, 0, 0];
        rows.push(row);
      }
      row[1] += d.events;
      row[2] += d.input;
      row[3] += d.output;
      row[4] += d.cache_read;
      row[5] += d.cache_write_short + d.cache_write_long;
      row[6] = cents(row[6] + usd);
      row[7] += unpriced;
    }
    if (ok && usd > 0) {
      let split = view.modelSplit.find((r) => r[0] === d.model);
      if (!split) {
        split = [d.model, 0, 0, 0, 0];
        view.modelSplit.push(split);
      }
      split[1] = cents(split[1] + v.input);
      split[2] = cents(split[2] + v.output);
      split[3] = cents(split[3] + v.cacheRead);
      split[4] = cents(split[4] + v.cacheWrite);
    }
    const c = view.categoryUsd;
    c.input = cents(c.input + v.input);
    c.output = cents(c.output + v.output);
    c.cacheRead = cents(c.cacheRead + v.cacheRead);
    c.cacheWrite = cents(c.cacheWrite + v.cacheWrite);
    if (unpriced > 0) {
      const u = view.unpriced.find((x) => x.model === d.model);
      if (u) u.tokens += unpriced;
      else view.unpriced.push({ model: d.model, name: nameOf(view, "models", d.model) ?? "", tokens: unpriced });
    }
  }
  for (const group of GROUPS) view.breakdown[group].sort((a, b) => b[6] - a[6] || b[2] + b[3] + b[4] + b[5] - (a[2] + a[3] + a[4] + a[5]) || a[0] - b[0]);
  view.modelSplit.sort((a, b) => b[1] + b[2] + b[3] + b[4] - (a[1] + a[2] + a[3] + a[4]));
  view.watermark = tick.watermark;
  return reread ? "reread" : "applied";
}

/**
 * Whether a view was read from the hub's events: split or filtered by thread or outcome, which a tick cannot follow.
 * Told by the ask, or by the reply itself (its thread and outcome names, or its `events` alignment), so a view whose
 * filter was not passed along is never followed. `exact_events` alone is not one: an exact custom window from the
 * rollups' events is followed as before.
 */
export function readFromEvents(view: Pick<UsageView, "groupBy"> & { dims?: Partial<UsageView["dims"]>; range?: Partial<UsageView["range"]> }, filter?: UsageFilter): boolean {
  if (view.groupBy === "thread" || view.groupBy === "outcome") return true;
  if (view.dims?.threads !== undefined || view.dims?.outcomes !== undefined || view.range?.alignment === "events") return true;
  const named = (sets: UsageFilter["include"]) => (sets?.threads?.length ?? 0) > 0 || (sets?.outcomes?.length ?? 0) > 0;
  return named(filter?.include) || named(filter?.exclude);
}

function addDim(view: UsageView, dim: UsageDim) {
  const list = DIM_LIST[dim.kind];
  if (!list) return;
  const rows = view.dims[list] as Array<Array<unknown>>;
  if (rows.some((r) => r[0] === dim.id)) return;
  if (list === "models") rows.push([dim.id, dim.name, dim.display ?? dim.name, dim.provider ?? null, null, false]);
  else rows.push([dim.id, dim.name]);
}

/** A copy a tick can be applied to without changing what a screen holds. */
export function cloneView(view: UsageView): UsageView {
  return structuredClone(view);
}

/** Names for a dim id in a group. */
export function dimName(view: UsageView, group: UsageGroup, id: number | string): string {
  if (id === "other") return "Other";
  const n = Number(id);
  if (group === "model") {
    const m = view.dims.models.find((r) => r[0] === n);
    return m ? m[2] || m[1] : String(id);
  }
  if (group === "thread" || group === "outcome") {
    const named = (group === "thread" ? view.dims.threads : view.dims.outcomes)?.find((r) => r[0] === n);
    if (!named) return String(id);
    return named[1] === "" ? (group === "thread" ? "No thread" : "No outcome") : named[1];
  }
  const list: Record<Exclude<UsageDimGroup, "model">, keyof UsageView["dims"]> = { provider: "providers", harness: "harnesses", role: "roles", project: "projects" };
  return nameOf(view, list[group as Exclude<UsageDimGroup, "model">], n) ?? String(id);
}

/** What a `UsageFollower` is given: how to read a view, and where to show it. */
export interface FollowerHooks {
  /** A fresh read of the view. */
  ask(): Promise<UsageView>;
  /** The view to draw now; `tick` when a tick moved it. */
  show(view: UsageView, why: "read" | "tick"): void;
  failed?(err: unknown): void;
  filter?: UsageFilter;
  /** The least time between two asks a tick causes, in ms. */
  throttle?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
}

/** Ticks kept while a read is on its way; more than this and the read is followed by another. */
const BUFFER_MOST = 512;

/**
 * A view kept between reads and moved by ticks. A tick it cannot follow asks
 * for a read at most once a throttle window: a later tick never puts that
 * ask off, so steady ticks cannot starve it. Ticks that come while a read is
 * on its way are kept and played over the reply, so the reply does not lose
 * what landed after the hub read it.
 */
export class UsageFollower {
  view: UsageView | null = null;
  /** Reads asked for, for the tests. */
  asks = 0;
  private asking = 0;
  private inFlight = false;
  private buffer: TickLike[] = [];
  private overflow = false;
  private timer: unknown;
  private readonly hooks: FollowerHooks;

  constructor(hooks: FollowerHooks) {
    this.hooks = hooks;
  }

  /** A view to start from (one kept for the range), until a read comes. */
  hold(view: UsageView | null): void {
    this.view = view ? cloneView(view) : null;
  }

  /** Reads the view now. */
  read(): void {
    const n = ++this.asking;
    this.asks++;
    this.inFlight = true;
    this.buffer = [];
    this.overflow = false;
    this.hooks
      .ask()
      .then((got) => {
        if (n !== this.asking) return;
        const view = cloneView(got);
        let again = this.overflow;
        for (const tick of this.buffer) {
          if (tick.watermark <= view.watermark && !tick.importing && !tick.changed) continue;
          if (applyTick(view, tick, this.hooks.filter) === "reread") again = true;
        }
        this.inFlight = false;
        this.buffer = [];
        this.overflow = false;
        this.view = view;
        this.hooks.show(view, "read");
        if (again) this.soon();
      })
      .catch((err: unknown) => {
        if (n !== this.asking) return;
        this.inFlight = false;
        this.buffer = [];
        this.hooks.failed?.(err);
      });
  }

  /** Reads the view again within the throttle window; never later because more ticks came. */
  soon(): void {
    if (this.timer !== undefined) return;
    const set = this.hooks.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = undefined;
      this.read();
    }, this.hooks.throttle ?? 400);
  }

  /** A tick from the hub. */
  tick(tick: TickLike): void {
    if (this.inFlight) {
      if (this.buffer.length >= BUFFER_MOST) {
        this.buffer.shift();
        this.overflow = true;
      }
      this.buffer.push(tick);
    }
    const was = this.view;
    if (!was) return;
    const next = cloneView(was);
    const got = applyTick(next, tick, this.hooks.filter);
    if (got === "behind") return;
    // A read on its way is followed by the ticks kept for it: no other is needed.
    if (got === "reread" && (!this.inFlight || tick.changed)) this.soon();
    if (next.watermark !== was.watermark || got === "progress" || JSON.stringify(next.importing) !== JSON.stringify(was.importing)) {
      this.view = next;
      this.hooks.show(next, "tick");
    }
  }

  /** Stops: no read it asked for is shown. */
  stop(): void {
    if (this.timer !== undefined) (this.hooks.clearTimeout ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = undefined;
    this.asking++;
    this.inFlight = false;
    this.buffer = [];
  }
}
