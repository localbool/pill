// A Find anchored to its origin while a linked thread is looked at (Locked Option A, wiki engineering/in-thread-search
// §1.2): a press on a linked match opens that thread in the main canvas, and the search stays the origin's, with the
// Origin Return Strip (`Prev thread`, `Next thread`, `Return to origin`). One at a time for the whole app; it outlives
// the screens it moves between, so it is held here and not in any pane.

import { createSignal } from "solid-js";
import type { FindHit, FindPage, FindSwitches } from "./model";

export interface LinkedFind {
  /** The thread searched: every other one is linked to it. */
  origin: string;
  originTitle: string;
  query: string;
  switches: FindSwitches;
  /** More threads searched beside it (a task's past claims, a contact's other threads). */
  extra: string[];
  page: FindPage | null;
  /** The thread on screen now: a linked one, or the origin once returned to. */
  viewing: string;
  /** The match to step onto once `viewing` is drawn. */
  pending: FindHit | null;
  /** The linked results stand beside the thread looked at (false: put away, as an overlay is when a match is picked). */
  panel?: boolean;
  /** Back to where the search began: the origin's own screen (a thread, a task, a chat). */
  returnTo: () => void;
  /** Opens a linked thread in the main canvas. */
  openThread: (thread: string) => void;
}

const [linked, setLinkedNow] = createSignal<LinkedFind | null>(null, { ownedWrite: true });
export { linked };

export function setLinked(next: LinkedFind | null): void {
  setLinkedNow(() => next);
}

/** Changes the session in place, if there is one. */
export function updateLinked(patch: Partial<LinkedFind>): void {
  setLinkedNow((was) => (was ? { ...was, ...patch } : was));
}

/** Ends the session: Find closed, or a search typed again. */
export function endLinked(): void {
  setLinkedNow(null);
}

/** A move the session makes itself (a linked thread opened, the origin returned to): the screen it leaves keeps it. */
let ownMove = false;
export function sessionMoves(): void {
  ownMove = true;
  // A screen leaves at once as the move is made (route.ts `leaving`), so the mark lasts this tick only.
  queueMicrotask(() => (ownMove = false));
}
/** Whether the screen just left was left by the session's own move; asked once per move. */
export function tookOwnMove(): boolean {
  const was = ownMove;
  ownMove = false;
  return was;
}
