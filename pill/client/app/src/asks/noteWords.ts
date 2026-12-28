// What the comment beside an answer carries besides its words (files and references), in pure functions: what an
// answer sends of it, whether it holds anything, the list of references with one more, and how an answered part's
// comment reads back. Pure, so the card, the ask's own screen, a row of Needs you and the tests share
// them. The hub keeps what it took of each (`PartAnswer::note_files`, `note_stored`, `note_refs`).

import type { Held } from "./held";
import type { PendingRef } from "../attach/format";
import { viewRefOffered, withoutViewRefs } from "../attach/viewRef";

/** How many references one comment carries (`pill-proto` `attach::REFS_MOST`). */
export const NOTE_REFS_MOST = 12;
/** How many files one comment carries (`pill-proto` `ask::FILE_PART_MOST`). */
export const NOTE_FILES_MOST = 24;
/** What holds an answer back while its comment's files are still going up. */
export const NOTE_UPLOADING = "Uploading…";

/** A reference as an answer sends it: what it names, by its kind on the wire and its id. */
export type WireRef = { kind: string; id: string };

/**
 * A comment's words as they go to the hub: as written, but for a View attached while another hub was on the line, said
 * by its ID on one that takes no reference to it (`noteCarried` leaves it out there), so it is never lost unsaid.
 */
export const noteSaid = (words: string | undefined, h: Held): string => withoutViewRefs(words ?? "", h.noteRefs ?? []).text;

/**
 * What a comment's attachments add to an answer: `note_files` and `note_refs`, each left out when empty; never a View on
 * a hub that would refuse the whole answer for it (`noteSaid` puts it in the words).
 */
export function noteCarried(h: Held): { note_files?: string[]; note_refs?: WireRef[] } {
  const files: string[] = [];
  for (const f of h.noteFiles ?? []) if (f.id && !files.includes(f.id)) files.push(f.id);
  const refs: WireRef[] = [];
  for (const r of withoutViewRefs("", h.noteRefs ?? []).refs) if (r.id && !refs.some((x) => x.kind === r.kind && x.id === r.id)) refs.push({ kind: r.kind, id: r.id });
  return { ...(files.length ? { note_files: files } : {}), ...(refs.length ? { note_refs: refs } : {}) };
}

/** Whether a part's comment carries a file or a reference. */
export function carriesNote(h: Held): boolean {
  return (h.noteFiles?.length ?? 0) > 0 || (h.noteRefs?.length ?? 0) > 0;
}

/** Whether a part's comment still has a file on its way up: its answer waits. */
export function noteGoing(h: Held): boolean {
  return (h.noteUploading ?? 0) > 0;
}

/**
 * The references with one more: none twice (by kind and id), at most `NOTE_REFS_MOST`. `said`: why it was not added,
 * in a few words; empty when it was, or was there already.
 */
export function withRef(list: readonly PendingRef[], r: PendingRef): { list: PendingRef[]; said: string } {
  if (list.some((x) => x.kind === r.kind && x.id === r.id)) return { list: [...list], said: "" };
  if (list.length >= NOTE_REFS_MOST) return { list: [...list], said: `Up to ${NOTE_REFS_MOST} references. Remove one to add another.` };
  return { list: [...list, r], said: "" };
}

/**
 * Why a reference cannot go on an ask's comment, in a few words, as the hub would refuse it (`resolve_noted`): the
 * thread that asked (`asker`) is no reference of its own, and an ask with no asking thread reads no routine and no board
 * post. "" when it can. Said before the answer goes, so one dropped never fails the whole answer.
 */
export function refRefused(r: { kind: string; id: string }, asker: string | null): string {
  if (asker && (r.kind === "thread" || r.kind === "discussion") && r.id === asker) return "That's the thread that asked. Attach something else.";
  if (r.kind === "view" && !viewRefOffered()) return "Views can't go on this comment.";
  if (!asker && r.kind === "routine") return "Routines can't go on this comment: no thread asked this.";
  if (!asker && r.kind === "board_post") return "Board posts can't go on this comment: no thread asked this.";
  return "";
}

/** A resolved reference's kind as the app opens it: a task is an item, a discussion a thread. */
export function openKind(kind: string): string {
  if (kind === "task") return "item";
  if (kind === "discussion") return "thread";
  return kind;
}

/** A reference an answered comment carries, as it reads back. */
export type SavedRef = { kind: string; id: string; title: string };

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** The references an answer's comment carries, as the hub resolved them (or as drawn ahead of it), each once. */
export function savedRefs(answer: unknown): SavedRef[] {
  const a = (answer && typeof answer === "object" ? answer : {}) as { note_refs?: unknown };
  const out: SavedRef[] = [];
  for (const r of Array.isArray(a.note_refs) ? a.note_refs : []) {
    if (!r || typeof r !== "object") continue;
    const x = r as { kind?: unknown; id?: unknown; title?: unknown };
    const id = s(x.id);
    if (!id || out.some((o) => o.id === id && o.kind === s(x.kind))) continue;
    out.push({ kind: s(x.kind), id, title: s(x.title) });
  }
  return out;
}

/** An answer's comment's files, shaped as a `files` value (`{ files, stored }`), for the chips that download them. */
export function savedNoteFiles(answer: unknown): { kind: "files"; files: string[]; stored: unknown[] } | null {
  const a = (answer && typeof answer === "object" ? answer : {}) as { note_files?: unknown; note_stored?: unknown };
  const files = Array.isArray(a.note_files) ? a.note_files.filter((x): x is string => typeof x === "string" && x !== "") : [];
  if (!files.length) return null;
  return { kind: "files", files, stored: Array.isArray(a.note_stored) ? a.note_stored : [] };
}
