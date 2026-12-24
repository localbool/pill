// The comment beside an answer, carrying files and references (`noteWords.ts` for what it sends): files picked,
// dropped or pasted go up as a `file` part's do (`fileUploads.ts`, slot "note"), kept by the ids the hub gave them in
// `Held.noteFiles`; references go into `Held.noteRefs`, each once. Put away with the comment's ×, all of it goes, and
// what is still going up stops.

import { heldNow, hold, holdFrom } from "./held";
import { clearNoteUploads, removeFile, startUploads } from "./fileUploads";
import type { PendingRef } from "../attach/format";
import { refRefused, withRef } from "./noteWords";

/** Starts uploading files for a part's comment; says, in a few words, what was not taken. */
export function addNoteFiles(ask: string, part: string, files: File[]): string {
  return startUploads(ask, part, files, true, "note");
}

/**
 * Adds a reference to a part's comment; says why not when it could not. `asker`: the thread that asked (none for an
 * ask no thread raised), so one the hub would refuse is said here and never taken (`refRefused`).
 */
export function addNoteRef(ask: string, part: string, r: PendingRef, asker: string | null): string {
  const refused = refRefused(r, asker);
  if (refused) return refused;
  let said = "";
  holdFrom(ask, part, (h) => {
    const got = withRef(h.noteRefs ?? [], r);
    said = got.said;
    return { noteRefs: got.list };
  });
  return said;
}

/** Takes a reference off a part's comment. */
export function removeNoteRef(ask: string, part: string, r: { kind: string; id: string }): void {
  if (!(heldNow(ask, part).noteRefs ?? []).some((x) => x.kind === r.kind && x.id === r.id)) return;
  holdFrom(ask, part, (h) => ({ noteRefs: (h.noteRefs ?? []).filter((x) => !(x.kind === r.kind && x.id === r.id)) }));
}

/** Takes an uploaded file off a part's comment. */
export function removeNoteFile(ask: string, part: string, id: string): void {
  removeFile(ask, part, id, "note");
}

/** The comment put away (its ×): its words, files and references go, and what is still going up stops. */
export function putNoteAway(ask: string, part: string): void {
  clearNoteUploads(ask, part);
  hold(ask, part, { note: undefined, noteFiles: undefined, noteRefs: undefined, noteUploading: 0 });
}

/** A comment's attachments let go of once its answer was taken some other way than `release` (a draft's Send). */
export function clearNoteCarried(ask: string, part: string): void {
  clearNoteUploads(ask, part);
  hold(ask, part, { noteFiles: undefined, noteRefs: undefined, noteUploading: 0 });
}
