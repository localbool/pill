// Notes on what an ask brings (a picture, a PDF, a video), made in Review for the ask itself and not for a message:
// they wait here, by ask and part, and go with that part's answer, written into its comment. Any ask takes them, a
// thread that takes no messages included (a workhorse, a helper, a routine, the hub). Kept until the hub takes the
// answer: refused, they stay.

import { createSignal } from "solid-js";
import { noteId, placeOf } from "../attach/format";
import type { Anchor, PendingNote, Shape } from "../attach/format";

const [store, setStore] = createSignal<Record<string, PendingNote[]>>({}, { ownedWrite: true });
const key = (ask: string, part: string) => `${ask}:${part}`;

/** The notes waiting on an ask's part, oldest first. */
export const askNotesFor = (ask: string, part: string): PendingNote[] => store()[key(ask, part)] ?? [];

/** Adds a note to an ask's part; its id, for the screen that made it to change or drop it. */
export function addAskNote(ask: string, part: string, anchor: Anchor, text: string, voice: boolean, title?: string): string {
  const note: PendingNote = { id: noteId(), anchor, text, ...(voice ? { voice } : {}), ...(title ? { title } : {}) };
  setStore((s) => ({ ...s, [key(ask, part)]: [...(s[key(ask, part)] ?? []), note] }));
  return note.id;
}

/**
 * A note's new words; emptied, it is taken off rather than sent empty (as a draft's, `attach/batch`). `voice`, when
 * given, is whether the new words were spoken: left out, the note keeps its mark.
 */
export function changeAskNote(ask: string, part: string, id: string, text: string, voice?: boolean): void {
  if (!text.trim()) return dropAskNote(ask, part, id);
  setStore((s) => ({ ...s, [key(ask, part)]: (s[key(ask, part)] ?? []).map((n) => (n.id === id ? spokenAs({ ...n, text }, voice) : n)) }));
}

/** A note with its mark set as `voice` says (left out: as it was). */
function spokenAs(n: PendingNote, voice: boolean | undefined): PendingNote {
  if (voice === undefined) return n;
  const out: PendingNote = { ...n };
  if (voice) out.voice = true;
  else delete out.voice;
  return out;
}

export function dropAskNote(ask: string, part: string, id: string): void {
  setStore((s) => ({ ...s, [key(ask, part)]: (s[key(ask, part)] ?? []).filter((n) => n.id !== id) }));
}

export function clearAskNotes(ask: string, part: string): void {
  setStore((s) => {
    const { [key(ask, part)]: _gone, ...rest } = s;
    return rest;
  });
}

/** A shape in words, as the hub writes them: "a box from 10% across, 20% down, 30% wide and 10% high". */
export function shapeWords(s: Shape): string {
  const p = (v: number) => `${Math.round(v * 100)}%`;
  switch (s.shape) {
    case "pin":
      return `a pin at ${p(s.x)} across, ${p(s.y)} down`;
    case "box":
      return `a box from ${p(s.x)} across, ${p(s.y)} down, ${p(s.w)} wide and ${p(s.h)} high`;
    case "circle":
      return `a circle around ${p(s.cx)} across, ${p(s.cy)} down, radius ${p(s.r)}`;
    case "path":
      return `a line drawn through ${s.points.length} points`;
  }
}

/** A name that is a hash or an id the hub keeps, never said. */
const RAW = /^(sha256:[0-9a-f]{16,}|pill-att:\/\/|att_[0-9A-Z]{26})/i;

/** Where a note on a change is, for the asker to find its line: the file's own line, its side, and the line's words
 * (at most 60 characters): `src/a.rs:122 (after) “const x = 1;”`. */
function diffWhere(a: Extract<Anchor, { on: "diff" }>): string {
  const side = a.side === "old" ? " (before)" : a.side === "new" ? " (after)" : "";
  return `${placeOf(a)}${side}${quoteWords(a.quote)}`;
}

/** Words picked out, quoted at most 60 characters long: ` “const x = 1;”`; nothing when none were. */
function quoteWords(q: string | undefined): string {
  const words = Array.from((q ?? "").replace(/\s+/g, " ").trim());
  return words.length ? ` “${words.length > 60 ? `${words.slice(0, 59).join("")}…` : words.join("")}”` : "";
}

/** Where a note is, for the asker: what it is on, and the shape on it. */
export function whereWords(n: PendingNote): string {
  if (n.anchor.on === "diff") return diffWhere(n.anchor);
  const shape = n.anchor.on === "image" || n.anchor.on === "pdf" || n.anchor.on === "media" ? n.anchor.shape : undefined;
  const named = placeOf(n.anchor, n.title);
  const on = RAW.test(named) ? "Picture" : named;
  // The words picked out on a PDF's page, quoted as a change's line is, so the asker finds them.
  const quote = n.anchor.on === "pdf" ? quoteWords(n.anchor.quote) : "";
  if (shape && shape.shape === "box" && shape.x <= 0 && shape.y <= 0 && shape.w >= 1 && shape.h >= 1) return on === "Picture" ? "The whole picture" : `${on}, the whole picture${quote}`;
  return shape ? `${on}, ${shapeWords(shape)}${quote}` : `${on}${quote}`;
}

/** The notes as the asker reads them in the answer's comment: numbered, each where it is and what it says. */
export function askNotesText(notes: PendingNote[]): string {
  if (!notes.length) return "";
  const lines = notes.map((n, i) => `${i + 1}. ${whereWords(n)}: ${n.text.replace(/\s+/g, " ").trim()}`);
  return `${notes.length === 1 ? "A note" : `${notes.length} notes`} on what the ask brings:\n${lines.join("\n")}`;
}
