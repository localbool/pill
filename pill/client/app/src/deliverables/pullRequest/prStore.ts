// The newest snapshot of each pull request this device has seen, by its deliverable's id: the one its head revision
// holds once read, or the one the hub answered a Refresh, an Approve, a Request changes or a Merge with (before the new
// revision has reached this device). Every place that draws the pull request's head (a thread's card, the Side Panel,
// an ask in Inbox) reads it, so a refresh pressed in one shows in all at once; an earlier revision (Compare, the Rev
// switcher) never reads it.

import { createSignal } from "solid-js";
import type { PullRequestSnapshotV1 } from "./prTypes";

const [seen, setSeen] = createSignal<Readonly<Record<string, PullRequestSnapshotV1>>>({}, { ownedWrite: true });
/** What is kept as last written: a write to the signal shows only once it settles, and two notes in one task can't wait. */
let latest: Readonly<Record<string, PullRequestSnapshotV1>> = {};

/** Whether `next` is newer than `was`: a later revision, or the same one fetched later. */
export function newerSnapshot(was: PullRequestSnapshotV1 | null | undefined, next: PullRequestSnapshotV1): boolean {
  if (!was) return true;
  return next.revision > was.revision || (next.revision === was.revision && next.fetched_at > was.fetched_at);
}

/** Keeps `snap` as the pull request's newest when it is newer than the one kept. */
export function notePrSnapshot(deliverable: string, snap: PullRequestSnapshotV1): void {
  if (!deliverable || !newerSnapshot(latest[deliverable], snap)) return;
  latest = { ...latest, [deliverable]: snap };
  setSeen(latest);
}

/** The newest snapshot kept for a pull request, or null; reactive. */
export function prSnapshotOf(deliverable: string | null | undefined): PullRequestSnapshotV1 | null {
  return deliverable ? (seen()[deliverable] ?? null) : null;
}

/** The newer of what a revision holds and what is kept: what a place drawing the head shows. */
export function newestOf(deliverable: string, read: PullRequestSnapshotV1): PullRequestSnapshotV1 {
  const kept = prSnapshotOf(deliverable);
  return kept && newerSnapshot(read, kept) ? kept : read;
}
