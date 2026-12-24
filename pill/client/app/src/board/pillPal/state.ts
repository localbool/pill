// What an agent's live Pill Pal plays, from what the device already holds about its thread: one rule
// for every place a live pal stands (a thread's header, the board's agent card, the Assistant's
// welcome), so the same thread reads the same everywhere.

import type { Row } from "@pill/sync";
import type { ClipId } from "./live.js";

export type PalClip = ClipId;

/** What a place knows beyond the thread row. */
export interface PalFacts {
  /** An ask of the thread's waits on the owner. */
  needs?: boolean;
  /** A tool call of the running turn is in progress (a thread's page knows; the board does not). */
  acting?: boolean;
  /** Its work is done: its outcome done, its pull request merged, the item it held closed. */
  done?: boolean;
  /** When it last posted on the board, in ms. */
  postedAt?: number | null;
  /** Now, in ms (tests pass their own). */
  now?: number;
}

/** A post or a finished reply this recent plays the post clip; older, the pal is simply idle. */
export const POST_FRESH_MS = 90_000;

const rec = (v: unknown): Row | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

/**
 * The clip for a thread:
 * - `approval` while an ask of its waits on the owner;
 * - `idle` while its turn waits in the queue for a slot: it is not thinking yet;
 * - while a turn runs: `error` once it is called stuck, `tool` while a tool call is in progress, else `thinking`;
 * - `error` when its last turn failed;
 * - `merged` once its work is done (outcome done, pull request merged, item closed), or it was settled after a
 *   turn that completed; settling alone is not done;
 * - `post` just after it posted on the board or finished a reply;
 * - `spawn` for a thread that has not run yet;
 * - otherwise `idle`.
 */
export function palClip(t: Row | null | undefined, f: PalFacts = {}): PalClip {
  if (!t) return "idle";
  if (f.needs) return "approval";
  const last = rec(t.last_turn);
  if (t.state === "queued") return "idle";
  if (t.turn || t.state === "running") {
    const quiet = rec(t.quiet);
    if (quiet && quiet.stuck_at) return "error";
    return f.acting ? "tool" : "thinking";
  }
  if (last && last.how === "failed") return "error";
  if (f.done) return "merged";
  if (t.state === "archived" && last && last.how === "completed") return "merged";
  const now = f.now ?? Date.now();
  const fresh = (at: number) => at > 0 && now - at >= -5_000 && now - at < POST_FRESH_MS;
  if (fresh(num(f.postedAt))) return "post";
  if (last && last.how === "completed" && fresh(num(last.at))) return "post";
  if (!last && !num(t.last_seq)) return "spawn";
  return "idle";
}

/** How long a calm stage's entrance plays when its place opens (the spawn clip's own length, and a breath). */
export const ENTRANCE_MS = 1100;

/** One-off moments: true of a thread for a while, but played only as they happen. */
const MOMENTS = new Set<PalClip>(["spawn", "post", "merged", "error"]);

/**
 * What a calm stage plays (a thread's header) from moment to moment. `state` is the thread's clip now (palClip),
 * `opened` its clip when the page opened, `entered` whether the entrance has played.
 * - It enters first (`spawn`), whatever the thread is doing.
 * - A loop (thinking, tool, approval) plays while the thread does it.
 * - A moment already true when the page opened (work done, a reply posted, a failed turn) is history: it rests.
 *   One that comes true while the page is open plays, once: finished work is the celebration.
 * - A thread that has not run yet rests once it has entered.
 */
export function calmClip(state: PalClip, opened: PalClip | null, entered: boolean): PalClip {
  if (!entered) return "spawn";
  if (MOMENTS.has(state) && (state === opened || state === "spawn")) return "idle";
  return state;
}

/**
 * The clip a header counts as the thread's state when its page opened (calmClip's `opened`). `undefined` until
 * known: taken only once `ready` (the thread, and an outcome it names, are on the device), so a thread already
 * done is not taken for one that finishes as it is watched. Kept while the thread stays so; `null` once it has
 * moved on, so a later return to a moment (another reply, work done again) plays.
 */
export function openedClip(opened: PalClip | null | undefined, state: PalClip, ready: boolean): PalClip | null | undefined {
  if (opened === undefined) return ready ? state : undefined;
  if (opened !== null && state !== opened) return null;
  return opened;
}
