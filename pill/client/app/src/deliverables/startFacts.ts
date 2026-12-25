// What a Start thread carries about a file whose view has not told its host yet (Notice Focus pressed before the file's
// bytes were minted, or with its machine offline): the same facts `DeliverableView` tells on load (the member's own
// drafts, their unreturned edits, the revisions for numbers), worked out from the hub's reads alone. Pure: the reads
// are the caller's (`readStartFacts`). `DeliverableView` counts drafts and merges revisions with the same helpers, so
// what is carried before the file loads and after never drift (`itm_01MA6PWSN5KW9E1S3N1RWZ67M7` M3).

import { heldEditsSummary, type UnreturnedEditsSummary } from "./notes/notesModel";
import type { Actor, DeliverableDetail, DeliverableNoteRecord, DeliverableRecord, DeliverableRevisionRecord } from "./types";

/**
 * The most drafts one author keeps on a deliverable (the hub's `DRAFTS_PER_AUTHOR_MOST`). A read of drafts returns only
 * the reader's own, so a read this long holds all of them, however many older sent notes the file has.
 */
export const OWN_DRAFTS_MOST = 64;

export interface StartFacts {
  deliverable: DeliverableRecord;
  revisions: readonly DeliverableRevisionRecord[];
  draftIds: readonly string[];
  edits: UnreturnedEditsSummary | null;
}

/** The member's own drafts, as `DeliverableView` counts them: with no member known, every draft. */
export function ownDrafts(notes: readonly DeliverableNoteRecord[], me: Actor | null): DeliverableNoteRecord[] {
  return notes.filter((n) => n.batch_state === "draft" && (!me || (n.author.kind === "member" && me.kind === "member" && n.author.member === me.member)));
}

/**
 * The notes as listed (oldest first, capped), with the member's own drafts read on their own laid in: a file with more
 * older sent notes than the list holds still shows and carries every newer draft. In the hub's order (by id).
 */
export function withOwnDrafts(notes: readonly DeliverableNoteRecord[], drafts: readonly DeliverableNoteRecord[] | null | undefined): DeliverableNoteRecord[] {
  if (!drafts?.length) return [...notes];
  const seen = new Set(notes.map((n) => n.id));
  const more = drafts.filter((d) => !seen.has(d.id));
  if (!more.length) return [...notes];
  return [...notes, ...more].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Newest first, as Revisions lists them: the list read, the proposals waiting and the head, each once. Where Compare
 * read the change sets (`patched`), each one's summary is laid over its revision. A committed revision at the head's
 * number that is not the head was replaced by it (the hub squashed a held autosave between the two reads): left out.
 */
export function mergeRevisions(
  detail: Pick<DeliverableDetail, "head" | "proposed">,
  revisions: readonly DeliverableRevisionRecord[],
  patched: readonly DeliverableRevisionRecord[] = [],
): DeliverableRevisionRecord[] {
  const all = new Map<string, DeliverableRevisionRecord>();
  for (const v of [...revisions, ...(detail.proposed ?? []), ...(detail.head ? [detail.head] : [])]) all.set(v.id, v);
  for (const v of patched) {
    const was = all.get(v.id);
    all.set(v.id, was ? { ...was, change_set_summary: v.change_set_summary ?? was.change_set_summary } : v);
  }
  const head = detail.head;
  if (head) for (const [id, v] of all) if (id !== head.id && v.state === "committed" && v.seq === head.seq) all.delete(id);
  return [...all.values()].sort((a, b) => b.seq - a.seq);
}

export function startFactsOf(i: {
  detail: DeliverableDetail;
  revisions: readonly DeliverableRevisionRecord[];
  notes: readonly DeliverableNoteRecord[];
  me: Actor | null;
  /** Whether the hub holds edits (`hubHoldsEdits`): an older one told the thread of every save. */
  holdsEdits: boolean;
  /** The revision the member last returned or dismissed (`returnedRevision`). */
  returned: { revision: string; seq: number } | null;
}): StartFacts {
  const r = i.detail.deliverable;
  const revisions = mergeRevisions(i.detail, i.revisions);
  const edits = !r.archived && i.holdsEdits ? heldEditsSummary(i.detail.held_edits ?? null, revisions, i.returned) : null;
  return { deliverable: r, revisions, draftIds: ownDrafts(i.notes, i.me).map((d) => d.id), edits };
}
