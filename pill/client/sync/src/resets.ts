// Saved (banked) resets as the record keeps them on an account's row
// (`SavedReset` in the hub's rows), and what the hub's planner advises on
// each (`ResetAdvice`), read on the device: which can be spent now, which
// wait on more use, which cool down, and the order a screen lists them in.
// One account at a time: each harness has one sign-in, so nothing here
// weighs one account against another.
// The plan the hub reads whole (`hub.reset_plan`) has the same names
// (`ResetPlan` in the hub's `resets`).

import type { Row } from "./frames.js";

export type ResetIneligibleReason =
  | "usage_below_threshold"
  | "requires_limit"
  | "cooldown"
  | "paused"
  | "not_started"
  | { other: string };

export type ResetAdvice =
  | { kind: "spend"; at: number; restores: number; hours: number; natural_reset_at?: number | null; restarts_week?: boolean; narrower?: number | null }
  | { kind: "hold" }
  | { kind: "expiring"; at: number; restores: number }
  | { kind: "unlock" };

export interface SavedReset {
  id: string;
  label: string;
  clears: string;
  clears_windows: string[];
  models: string[];
  scope: string;
  restarts_week: boolean;
  left: number;
  starts_at: number | null;
  expires_at: number | null;
  usable: boolean;
  ineligible_reason: ResetIneligibleReason | null;
  min_usage_to_claim: number | null;
  cooldown_until: number | null;
  when_best: boolean;
  advice: ResetAdvice | null;
}

/** Within this long of lapsing a reset is expiring soon (the hub's `EXPIRING_SOON_MS`). */
export const EXPIRING_SOON_MS = 72 * 3_600_000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The hub's advice as this version reads it: what an older hub also sent on `hold` and `unlock` is dropped. */
function adviceOf(v: unknown): ResetAdvice | null {
  if (!v || typeof v !== "object") return null;
  const a = v as Row;
  switch (a.kind) {
    case "hold":
      return { kind: "hold" };
    case "unlock":
      return { kind: "unlock" };
    case "expiring":
      return { kind: "expiring", at: Number(a.at ?? 0), restores: Number(a.restores ?? 0) };
    case "spend":
      return {
        kind: "spend",
        at: Number(a.at ?? 0),
        restores: Number(a.restores ?? 0),
        hours: Number(a.hours ?? 0),
        ...(a.natural_reset_at !== undefined ? { natural_reset_at: num(a.natural_reset_at) } : {}),
        ...(a.restarts_week !== undefined ? { restarts_week: !!a.restarts_week } : {}),
        ...(a.narrower !== undefined ? { narrower: num(a.narrower) } : {}),
      };
    default:
      return null;
  }
}

/** A saved reset from a row's `saved_resets`, every field as the record gives it or its default. */
export function resetOf(r: Row): SavedReset {
  return {
    id: typeof r.id === "string" ? r.id : "",
    label: typeof r.label === "string" ? r.label : "",
    clears: typeof r.clears === "string" ? r.clears : "",
    clears_windows: strs(r.clears_windows),
    models: strs(r.models),
    scope: typeof r.scope === "string" ? r.scope : "",
    restarts_week: !!r.restarts_week,
    left: Math.max(0, Number(r.left ?? 0) || 0),
    starts_at: num(r.starts_at),
    expires_at: num(r.expires_at),
    usable: !!r.usable,
    ineligible_reason: (r.ineligible_reason as ResetIneligibleReason | undefined) ?? null,
    min_usage_to_claim: num(r.min_usage_to_claim),
    cooldown_until: num(r.cooldown_until),
    when_best: !!r.when_best,
    advice: adviceOf(r.advice),
  };
}

/** An account's saved resets that are still to be had at `now`. */
export function resetsOf(account: Row, now: number): SavedReset[] {
  const list = Array.isArray(account.saved_resets) ? (account.saved_resets as Row[]) : [];
  return list.map(resetOf).filter((r) => r.left > 0 && (r.expires_at === null || r.expires_at > now));
}

/** How many resets are left on every account. */
export function bankedTotal(accounts: Row[], now: number): number {
  return accounts.reduce((n, a) => n + resetsOf(a, now).reduce((m, r) => m + r.left, 0), 0);
}

/** Where a reset stands, for what may be done with it. */
export type ResetState =
  | { kind: "ready" }
  | { kind: "below_threshold" }
  | { kind: "cooldown"; until: number | null }
  | { kind: "not_started"; at: number | null }
  | { kind: "paused" }
  | { kind: "unavailable"; why: string };

export function stateOf(r: SavedReset, now: number): ResetState {
  if (r.cooldown_until !== null && r.cooldown_until > now) return { kind: "cooldown", until: r.cooldown_until };
  if (r.usable && r.ineligible_reason === null) return { kind: "ready" };
  const why = r.ineligible_reason;
  if (why === "usage_below_threshold" || why === "requires_limit") return { kind: "below_threshold" };
  if (why === "cooldown") return { kind: "cooldown", until: r.cooldown_until };
  if (why === "not_started") return { kind: "not_started", at: r.starts_at };
  if (why === "paused") return { kind: "paused" };
  if (r.usable) return { kind: "ready" };
  return { kind: "unavailable", why: why && typeof why === "object" ? why.other : "" };
}

/** A reset's scope in words: every model, a family, or one model's own limit. */
export function scopeWords(scope: string): string {
  switch (scope) {
    case "":
    case "all":
      return "All models";
    case "gemini":
      return "Gemini";
    case "gemini-argon":
      return "Gemini Argon";
    case "3p":
      return "Claude & GPT";
    case "unknown":
      return "Some models";
    default: {
      const name = scope.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
      return `${name} only`;
    }
  }
}

/** One reset in the queue, with its account. */
export interface Queued {
  account: string;
  reset: SavedReset;
}

/**
 * The order a screen lists resets in: one to spend now first, then those that lapse soon below their threshold,
 * then those the plan spends later, then the rest; within each, the first to lapse first.
 */
export function queueOf(accounts: Row[], now: number): Queued[] {
  const all: Queued[] = accounts.flatMap((a) => resetsOf(a, now).map((reset) => ({ account: typeof a.name === "string" ? a.name : "", reset })));
  const rank = (q: Queued): number => {
    const a = q.reset.advice;
    if (a?.kind === "spend" && a.at <= now + 3_600_000) return 0;
    if (a?.kind === "unlock" || (q.reset.expires_at !== null && q.reset.expires_at - now <= EXPIRING_SOON_MS)) return 1;
    if (a?.kind === "spend" || a?.kind === "expiring") return 2;
    return 3;
  };
  return all.sort((x, y) => rank(x) - rank(y) || (x.reset.expires_at ?? Infinity) - (y.reset.expires_at ?? Infinity) || x.account.localeCompare(y.account));
}

/** The screen's one-line verdict, numbers first. */
export type VerdictLine =
  | { kind: "none" }
  | { kind: "spend"; account: string; scope: string; restores: number; hours: number }
  | { kind: "unlock"; account: string; scope: string; expiresIn: number | null }
  | { kind: "later"; account: string; scope: string; at: number }
  | { kind: "hold"; count: number }
  /** Not planned yet: only how many there are. */
  | { kind: "banked"; count: number };

export function verdictOf(accounts: Row[], now: number): VerdictLine {
  const count = bankedTotal(accounts, now);
  if (!count) return { kind: "none" };
  const queue = queueOf(accounts, now);
  const first = queue[0]!;
  const a = first.reset.advice;
  if (a?.kind === "spend" && a.at <= now + 3_600_000 && stateOf(first.reset, now).kind === "ready") {
    return { kind: "spend", account: first.account, scope: first.reset.scope, restores: a.restores, hours: a.hours };
  }
  const unlock = queue.find((q) => stateOf(q.reset, now).kind === "below_threshold" && q.reset.expires_at !== null && q.reset.expires_at - now <= EXPIRING_SOON_MS);
  if (unlock) {
    return {
      kind: "unlock",
      account: unlock.account,
      scope: unlock.reset.scope,
      expiresIn: unlock.reset.expires_at === null ? null : unlock.reset.expires_at - now,
    };
  }
  const later = queue.find((q) => q.reset.advice?.kind === "spend");
  if (later && later.reset.advice?.kind === "spend") return { kind: "later", account: later.account, scope: later.reset.scope, at: later.reset.advice.at };
  // No claim before the hub has planned every reset.
  if (queue.some((q) => q.reset.advice === null)) return { kind: "banked", count };
  return { kind: "hold", count };
}
