// What waits in each draft besides its words: comments made with Add
// comments (on a diff, a picture, a PDF, a video, a page) and references
// attached by a drag or Attach reference. Kept on the device with the words
// (`drafts.ts`), and sent with them as one message (`thread.send_attached`).

import { keepPart, partOf } from "../drafts";
import { noteId } from "./format";
import type { Anchor, PendingNote, PendingRef } from "./format";

export function notesFor(draft: string): PendingNote[] {
  return partOf<PendingNote>("notes", draft);
}

export function refsFor(draft: string): PendingRef[] {
  return partOf<PendingRef>("refs", draft);
}

function putNotes(draft: string, list: PendingNote[]): void {
  keepPart("notes", draft, list);
}

function putRefs(draft: string, list: PendingRef[]): void {
  keepPart("refs", draft, list);
}

/** `title`: what its picture is called on screen, when the anchor's name is not words (kept here, never sent). */
export function addNote(draft: string, anchor: Anchor, text: string, voice = false, title?: string): string {
  const id = noteId();
  putNotes(draft, [...notesFor(draft), { id, anchor, text, ...(voice ? { voice: true } : {}), ...(title ? { title } : {}) }]);
  return id;
}

/** A comment's new words; emptied, it is taken off rather than sent empty. `voice`, when given: the new words were spoken. */
export function changeNote(draft: string, id: string, text: string, voice?: boolean): void {
  if (!text.trim()) return dropNote(draft, id);
  putNotes(
    draft,
    notesFor(draft).map((n) => {
      if (n.id !== id) return n;
      const out = { ...n, text };
      if (voice === true) out.voice = true;
      else if (voice === false) delete out.voice;
      return out;
    }),
  );
}

export function dropNote(draft: string, id: string): void {
  putNotes(draft, notesFor(draft).filter((n) => n.id !== id));
}

/** Adds a reference once: the same thread or project twice is one. */
export function addRef(draft: string, ref: PendingRef): void {
  const list = refsFor(draft);
  if (list.some((r) => r.kind === ref.kind && r.id === ref.id)) return;
  putRefs(draft, [...list, ref]);
}

export function dropRef(draft: string, ref: Pick<PendingRef, "kind" | "id">): void {
  putRefs(draft, refsFor(draft).filter((r) => !(r.kind === ref.kind && r.id === ref.id)));
}

export function clearAttached(draft: string): void {
  putNotes(draft, []);
  putRefs(draft, []);
}

/** A refused message's comments and references, back on its draft ahead of any added since. */
export function restoreAttached(draft: string, notes: PendingNote[], refs: PendingRef[]): void {
  const keepNotes = notesFor(draft).filter((n) => !notes.some((m) => m.id === n.id));
  putNotes(draft, [...notes, ...keepNotes]);
  const keepRefs = refsFor(draft).filter((r) => !refs.some((x) => x.kind === r.kind && x.id === r.id));
  putRefs(draft, [...refs, ...keepRefs]);
}

/** What a message took with it, off its draft: anything added since stays. */
export function dropSent(draft: string, notes: PendingNote[], refs: PendingRef[]): void {
  if (notes.length) putNotes(draft, notesFor(draft).filter((n) => !notes.some((m) => m.id === n.id)));
  if (refs.length) putRefs(draft, refsFor(draft).filter((r) => !refs.some((x) => x.kind === r.kind && x.id === r.id)));
}

export function hasAttached(draft: string): boolean {
  return notesFor(draft).length > 0 || refsFor(draft).length > 0;
}
