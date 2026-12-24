// A thread that waits in the queue for a slot while its node runs a turn of its own (B46: a turn its node began with
// no room runs ahead of the queue rather than be stopped). The record says `queued`, but a turn streams and can be
// stopped: its live end and Stop are drawn as for a running turn, and Stop asks `thread.interrupt`, which the hub
// carries to the node. Once that turn ends while the thread still waits, the wait is drawn again, with Cancel wait
// (`queue.cancel`). Only the transcript says the turn is open: the thread's row is the same either way.

import type { Piece, Row } from "@pill/sync";

/**
 * The seq of the start mark of the newest turn the pieces mark, while that turn is open (no end after it); `null` once
 * it ended, or when the pieces mark no turn at all (a window that begins mid-turn says nothing of one). Which turn is
 * open, not only whether one is: a Stop pressed on a turn run ahead is held against it until it ends (`stopping.ts`).
 */
export function openTurnStart(pieces: readonly Piece[]): number | null {
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i]!;
    if (p.retract) continue;
    const mark = p.turn?.mark;
    if (mark === "started") return p.seq;
    if (mark === "ended") return null;
  }
  return null;
}

/**
 * Whether the newest turn the pieces mark is open: its start read and no end after it. Pieces with no mark at all (a
 * window that begins mid-turn) say nothing of one: not open, so the wait is drawn as before.
 */
export function openTurn(pieces: readonly Piece[]): boolean {
  return openTurnStart(pieces) !== null;
}

/**
 * What the thread's live end draws. `running`: a turn the record runs. `ahead`: the thread waits in the queue while
 * its node runs a turn (live, with Stop). `waiting`: it waits with no turn open (the wait, with Cancel wait). `idle`:
 * none of these (the live end draws nothing).
 */
export type LiveEndKind = "running" | "ahead" | "waiting" | "idle";

/** `runs`: a turn of the thread runs now as the record has it (`runsNow`); `open`: `openTurn` of its transcript. */
export function liveEndOf(row: Row | null | undefined, runs: boolean, open: boolean): LiveEndKind {
  if (!row) return "idle";
  if (row.state === "queued") return open ? "ahead" : "waiting";
  return runs ? "running" : "idle";
}
