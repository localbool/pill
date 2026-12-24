// A thread's reach as the composer's picker reads it (`#12889` N-1), kept apart from the page so the unit tests
// read it with no page. Its parents are watched up to `ROOT_DEPTH` (sync.ts `useReachParents`); a parent not come
// yet is told from one the device will never hold (removed, as a sweep removes a hidden check-in and keeps its
// helpers), and while the device's copy cannot say, the hub's `reaching` (`places.targets`) is read instead.

import { ROOT_DEPTH, reachingOf } from "@pill/sync";
import type { ReachRows, Reaching, Row } from "@pill/sync";

/** A parent as its watch has it: not come yet, come, or settled as none the device holds. */
export type ParentWatchState = { state: "pending" } | { state: "loaded"; row: Row } | { state: "missing" };

/** What `useReachParents` holds: the parents come so far, nearest first, and why the walk stopped short, if it did. */
export interface ReachParents {
  /** The thread the walk is for; null with no parent to walk. */
  of: string | null;
  rows: ReadonlyMap<string, Row>;
  /** A parent on the way up has not come yet. */
  pending: boolean;
  /** A parent on the way up is none the device holds, or the walk ran past `ROOT_DEPTH`. */
  missing: boolean;
}

export const NO_PARENTS: ReachParents = { of: null, rows: new Map(), pending: false, missing: false };

/** The parent a thread's reach goes up to: `parent.thread`, never the thread an agent opened it from. */
export function parentIdOf(thread: Row | null | undefined): string | null {
  const p = (thread?.parent as Row | undefined)?.thread;
  return typeof p === "string" && p ? p : null;
}

/**
 * Each parent's state as a walk for `thread` holds it: a parent it holds is loaded. Any other is missing once the walk
 * for this thread ended missing (a parent none the device holds, or past `ROOT_DEPTH`), and not come yet otherwise:
 * while the walk still waits on a parent, or when the walk is for another thread (`of`), which says nothing of this
 * one.
 */
export function parentStateFrom(parents: ReachParents, thread: string): (id: string) => ParentWatchState {
  return (id) => {
    if (parents.of !== thread) return { state: "pending" };
    const row = parents.rows.get(id);
    if (row) return { state: "loaded", row };
    return parents.missing && !parents.pending ? { state: "missing" } : { state: "pending" };
  };
}

/**
 * A thread's reach through its parents (`parent.thread`, at most `ROOT_DEPTH`; a link back into the chain ends it).
 * `loading`: a parent has not come yet, and the reach is the loaded part's alone (the thread, or the parents come so
 * far, read as the root), so a sealed thread stays behind its wall and an open handoff never shows an empty picker
 * while its parent comes. `missing`: a parent is none the device holds, or the chain runs past `ROOT_DEPTH`; the
 * reach then fails closed, as `reachingOf` reads it.
 */
export function resolveThreadReaching(
  thread: Row,
  parentState: (id: string) => ParentWatchState,
  look: Pick<ReachRows, "project" | "compartment">,
): { reaching: Reaching; loading: boolean; missing: boolean } {
  const loaded = new Map<string, Row>();
  const seen = new Set<string>([String(thread.id)]);
  let at = thread;
  let loading = false;
  let missing = false;
  // The thread whose parent has not come: the loaded part's root.
  let waitsAt: Row | null = null;
  for (let i = 0; i < ROOT_DEPTH; i++) {
    const up = parentIdOf(at);
    if (!up || seen.has(up)) break;
    const s = parentState(up);
    if (s.state === "pending") {
      loading = true;
      waitsAt = at;
      break;
    }
    if (s.state === "missing") {
      missing = true;
      break;
    }
    loaded.set(up, s.row);
    seen.add(up);
    at = s.row;
  }
  // The walk ran out of steps with a parent still to look for.
  if (!loading && !missing) {
    const up = parentIdOf(at);
    if (up && !seen.has(up)) missing = true;
  }
  if (loading && waitsAt) {
    // Read as if the loaded part ended where the parent has not come: its parent link left off.
    const { parent: _waits, ...cut } = waitsAt;
    const own = waitsAt === thread ? cut : thread;
    if (waitsAt !== thread) loaded.set(String(waitsAt.id), cut);
    return { reaching: reachingOf(own, { ...look, thread: (id) => loaded.get(id) }), loading, missing };
  }
  return { reaching: reachingOf(thread, { ...look, thread: (id) => loaded.get(id) }), loading, missing };
}

/**
 * The reach the picker offers by: the device's own while it is whole; the hub's, where the hub has told it, while a
 * parent has not come or is none the device holds. With neither, the device's (fail-closed when a parent is missing).
 */
export function effectivePickerReaching(local: Reaching | undefined, incomplete: boolean | undefined, hub: Reaching | undefined): Reaching | undefined {
  return hub && incomplete ? hub : local;
}

/**
 * What of a walk a reach reads, as one string: each parent's id, project, parent and line, and whether it stopped
 * short. A parent that streams (`last_seq`, `last_line`) leaves it as it was, so nothing redraws.
 */
export function reachSignature(rows: ReadonlyMap<string, Row>, pending: boolean, missing: boolean): string {
  const of = (r: Row) => {
    const on = r.reply_on as Row | undefined;
    const origin = r.origin as Row | undefined;
    return [r.id ?? null, r.project ?? null, parentIdOf(r), on?.channel ?? null, origin?.kind ?? null, origin?.channel ?? null];
  };
  return JSON.stringify([[...rows].map(([id, r]) => [id, ...of(r)]), pending, missing]);
}

/** Two reaches the same. */
export const sameReaching = (a: Reaching, b: Reaching): boolean => JSON.stringify(a) === JSON.stringify(b);
