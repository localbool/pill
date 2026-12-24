// The threads this page started, kept in memory from Send until the hub's row for each comes (`rev` > 0): the composer
// that sent one goes as the screen moves to the thread, and the thread's own composer knows from here that it was
// started here (its picker keeps its project's places until the thread's own are read: `TargetScope.fresh`). Where it
// was sent to run is on the device's drawn row (`predict.ts` `thread.create`), which a reload keeps; this never is.

import type { Row } from "@pill/sync";

export interface PendingCreate {
  project: string | null;
}

// A handful at most is ever waiting: past this, the oldest goes, so nothing builds up over a long session.
export const PENDING_MAX = 16;

const pending = new Map<string, PendingCreate>();

export function notePendingCreate(id: string, sent: PendingCreate): void {
  if (!id) return;
  pending.delete(id);
  pending.set(id, sent);
  while (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value!);
}

export function forgetPendingCreate(id: string | null | undefined): void {
  if (id) pending.delete(id);
}

/**
 * What `id` was sent with, while the hub has not answered for it: none once its row is the hub's (`rev` > 0, which
 * also forgets it), and none for a thread this page did not start (one opened from a link).
 */
export function pendingCreate(id: string | null | undefined, row: Row | null | undefined): PendingCreate | null {
  if (!id) return null;
  const sent = pending.get(id);
  if (!sent) return null;
  if (row && Number(row.rev) > 0) {
    pending.delete(id);
    return null;
  }
  return sent;
}

/** For tests: how many wait. */
export const pendingSize = (): number => pending.size;
