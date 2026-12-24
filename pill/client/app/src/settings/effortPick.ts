// What a pick in a built-in role's Fallbacks or in Dictation's Cleanup asks of the hub: the model, its harness and the
// effort asked of it, and (a fallback's) the speed. Pure, so the node tests read it with no page.

import { pickedSpeed } from "../kit/modelPick";

/** One of a role's fallbacks, as Settings shows it. */
export interface FallbackPick {
  model: string;
  harness: string | null;
  effort: string | null;
  /** Its speed (service tier): none is Standard. */
  speed?: string | null;
}

/** The part of a picker's choice these read. */
export interface Picked {
  model: string | null;
  harness: string | null;
  effort: string | null;
  speed?: string | null;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** `p` with its speed said only where it is faster (or slower) than Standard: Standard is said by leaving it out. */
const withSpeed = <T extends object>(p: T, speed: string | null | undefined): T & { speed?: string } => {
  const s = pickedSpeed(speed);
  return s ? { ...p, speed: s } : (p as T & { speed?: string });
};

/** A role row's fallbacks, in order: each with a model, its harness and its effort where it has one. */
export function fallbacksOf(role: { fallbacks?: unknown } | null | undefined): FallbackPick[] {
  const list = Array.isArray(role?.fallbacks) ? (role.fallbacks as Array<Record<string, unknown>>) : [];
  return list.map((f) => withSpeed({ model: text(f?.model), harness: text(f?.harness) || null, effort: text(f?.effort) || null }, text(f?.speed))).filter((f) => f.model);
}

/** What one open Fallbacks picker has picked so far. */
export interface FallbackSession {
  /** The model it picked last. */
  model: string;
  /** Whether that pick added it (the role did not have it). */
  added: boolean;
  /** Every model this picker added, the ones a later pick took the place of too. */
  mine: string[];
  /** The fallbacks it last sent, none yet: what a pick is weighed against while the role's row may lag behind. */
  sent: FallbackPick[] | null;
}

const sameList = (a: readonly FallbackPick[], b: readonly FallbackPick[]): boolean =>
  a.length === b.length && a.every((f, i) => f.model === b[i]?.model && f.harness === b[i]?.harness && f.effort === b[i]?.effort && pickedSpeed(f.speed) === pickedSpeed(b[i]?.speed));

/**
 * The fallbacks once `c` is picked in an open picker, which says a model and then, where it offers efforts, the
 * effort chosen (`session`: what this open picker picked before, none when it has just opened).
 * - A new model goes last; within one open picker, a later model takes the place of one this picker added before it,
 *   never of one the role already had. One it added and a later pick replaced is gone from the role even while the
 *   row that says so is still on its way, so picking it again adds it again.
 * - A model already there keeps its place: picked anew it keeps its own effort (the picker carries the effort before),
 *   which the effort step then shows; its effort picked next changes that one.
 * `next` is null when nothing changes from what this picker last sent (else the role's row); `shown` is what the
 * picker is to show as picked.
 */
export function pickFallback(list: readonly FallbackPick[], session: FallbackSession | null, c: Picked): { next: FallbackPick[] | null; session: FallbackSession | null; shown: Picked } {
  if (!c.model) return { next: null, session, shown: c };
  const model = c.model;
  const modelPick = !session || session.model !== model;
  const mine = session?.mine ?? [];
  // A model this picker added is the role's only as its latest pick says: one a later pick took the place of, or (on
  // a new model pick) the one it picked last, is left out, whatever the row says yet.
  const base = list.filter((f) => !mine.includes(f.model) || (!modelPick && f.model === model));
  const there = base.find((f) => f.model === model);
  const effort = modelPick && there ? there.effort : c.effort || null;
  // Its speed as its effort: kept on a model already there, as picked otherwise (Standard unless the member picks one).
  const speed = modelPick && there ? pickedSpeed(there.speed) : pickedSpeed(c.speed);
  const entry: FallbackPick = withSpeed({ model, harness: c.harness || there?.harness || null, effort }, speed);
  const next = there ? base.map((f) => (f.model === model ? entry : f)) : [...base, entry];
  const same = sameList(next, session?.sent ?? list);
  const sent = same ? (session?.sent ?? null) : next;
  const added = modelPick ? !there : (session?.added ?? false);
  return {
    next: same ? null : next,
    session: { model, added, mine: added && !mine.includes(model) ? [...mine, model] : mine, sent },
    shown: withSpeed({ model, harness: entry.harness, effort }, speed),
  };
}

/**
 * The open picker's session once the save of `sent` (what a pick sent) came back refused or lost: the role never took
 * it, so a pick is weighed against the role's row again, and the same pick sends it again. A session that has sent
 * something newer since keeps that.
 */
export function unsent(session: FallbackSession | null, sent: FallbackPick[] | null): FallbackSession | null {
  return session && sent && session.sent === sent ? { ...session, sent: null } : session;
}

/** The `role.update` that keeps `list` as the role's fallbacks: each says only what is set; none empties them. */
export function fallbacksUpdate(role: string, list: readonly FallbackPick[]): Record<string, unknown> {
  if (!list.length) return { role, clear: ["fallbacks"] };
  return { role, fallbacks: list.map((f) => ({ model: f.model, ...(f.harness ? { harness: f.harness } : {}), ...(f.effort ? { effort: f.effort } : {}), ...(pickedSpeed(f.speed) ? { speed: pickedSpeed(f.speed) } : {}) })) };
}

/**
 * The `dictation.set_cleanup` a cleanup pick sends: the harness, the model and its effort, always said, so an effort
 * the picker dropped (the new model does not offer it) or cleared goes back to the model's own default (`""`).
 */
export function cleanupPick(harness: string, model: string, effort: string | null): { harness: string; model: string; effort: string } {
  return { harness, model, effort: effort ?? "" };
}
