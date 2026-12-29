// Notes on a file that is no deliverable (an ask's attachment, a file a thread names, a picture in a page) made in the
// Deliverable Surface, kept where that file's notes have always gone: with an ask's answer (`askNotes`), or on a
// thread's draft (`attach/batch`). The surface reads and writes notes as the hub's (`DeliverableNoteRecord`, the
// `deliverable.note_*` commands); this bridge stands in for the hub, so the Notes drawer, the canvas's own pins and
// boxes and the Ask's `Send notes (N)` all show the same notes.
//
// A note's place goes both ways between the surface's selectors and the anchors an ask or a message carries: a PDF's
// page (with its box and quote), a picture's pin or box, a moment of a recording, a line of code, words chosen, or
// the whole file. A selector made here is kept as it was made, so the surface draws it back exactly.

import { addAskNote, askNotesFor, changeAskNote, dropAskNote } from "../asks/askNotes";
import { notesOf } from "../asks/pageCache";
import { addPageNote, dismissPageNote, shownOf } from "../asks/pageNotes";
import { addNote, changeNote, dropNote, notesFor } from "../attach/batch";
import type { Anchor, PendingNote, Shape } from "../attach/format";
import { TEXT_UNSENT } from "./holdCompat";
import { isWholeRegion } from "./types";
import { imageNoteLabel } from "./imageNoteLabel";
export { imageNoteLabel };
import type { Actor, DeliverableCommandName, DeliverableNoteRecord, DeliverableSelector, NormalizedRect } from "./types";
import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

/**
 * Where notes on a file that is no deliverable go. `subjectName`: what they are on, as the anchor names it (a path, a
 * kept picture's address, the name a block gives); `title`: what it is called on screen, kept with each note so the
 * ask's chips and the answer's words never show a hash.
 */
export type DeliverableNoteSink =
  | { kind: "ask"; ask: string; part: string; subjectName: string; title?: string }
  | { kind: "draft"; thread: string; subjectName: string; title?: string }
  /** A picture in a page of the record (an ask's page, read live with no part to answer): each note kept on the page. */
  | { kind: "page"; page: string; version: number; onChanged?: () => void; subjectName: string; title?: string }
  /** A picture inside a Markdown deliverable: each note kept on the deliverable itself, on that picture (`label`). */
  | ({ subjectName: string; title?: string; label: string } & DeliverableImageNotes);

/**
 * A Markdown deliverable lending its notes to the pictures inside it (`DeliverableHost.imageNotes`): a note made on one
 * goes on the deliverable as a `geometry` selector named by the picture (`label`), so it is listed in the
 * deliverable's own Notes, and the picture opened again shows it where it was made.
 */
export interface DeliverableImageNotes {
  kind: "deliverable";
  /** The deliverable (`del_…`) and the revision shown, as its own notes are made on. */
  deliverable: string;
  revision?: string | null;
  /** Its notes as its surface reads them now (drafts, open and resolved). */
  notes: () => readonly DeliverableNoteRecord[];
  /** Its own commands (`deliverable.note_*`), sent as its surface sends them. */
  send: (name: DeliverableCommandName, args: unknown) => Promise<unknown>;
}

/** The notes a sink keeps, read and written as its own store says. */
export interface NoteStore {
  list(): PendingNote[];
  add(anchor: Anchor, text: string, title?: string, voice?: boolean): string | Promise<string>;
  change(id: string, text: string, voice?: boolean): void | Promise<void>;
  drop(id: string): void | Promise<void>;
}

/** A refusal said in plain words, as the surface shows a refused command. */
const refused = async (why: Promise<string | null>): Promise<void> => {
  const r = await why;
  if (r) throw new Error(r);
};

/** The store behind a page's picture: the page's own open notes on it, in the version noted, each kept at once. */
function pageStore(sink: Extract<DeliverableNoteSink, { kind: "page" }>): NoteStore {
  const list = (): PendingNote[] =>
    shownOf(notesOf(sink.page))
      .filter((n) => n.version === sink.version && n.state === "open" && n.anchor?.on === "image")
      .map((n) => ({ id: n.id, anchor: n.anchor!, text: n.text, ...(n.title ? { title: n.title } : {}) }));
  const add = async (anchor: Anchor, text: string, title?: string, voice?: boolean): Promise<string> => {
    // What the picture is called goes with its anchor, so the page's notes name it (`placeWords`), never its address.
    const kept = { ...anchor, title: title || imageNoteLabel(undefined, sink.subjectName) } as unknown as Anchor;
    await refused(addPageNote(sink.page, sink.version, kept, text, !!voice));
    sink.onChanged?.();
    const raw = JSON.stringify(kept);
    const mine = notesOf(sink.page).filter((n) => n.anchor === raw && (n.body ?? "").trim() === text.trim());
    return mine[mine.length - 1]?.id ?? "";
  };
  const drop = async (id: string): Promise<void> => {
    await refused(dismissPageNote(sink.page, id));
    sink.onChanged?.();
  };
  return {
    list,
    add,
    // A page's note is never rewritten: its words changed are the old note dismissed and a new one in its place.
    change: async (id, text, voice) => {
      const was = list().find((n) => n.id === id);
      if (!was) return;
      await drop(id);
      if (text.trim()) await add(was.anchor, text.trim(), was.title, voice);
    },
    drop,
  };
}

/** The store behind a sink: an ask's part, a thread's draft, or a page's picture. A deliverable's is its own commands. */
export function noteStoreOf(sink: DeliverableNoteSink): NoteStore {
  if (sink.kind === "page") return pageStore(sink);
  if (sink.kind === "deliverable") {
    // Read through the deliverable's notes; written only through its commands (`bridgeSendCommand`).
    return { list: () => [], add: () => "", change: () => undefined, drop: () => undefined };
  }
  if (sink.kind === "ask") {
    return {
      list: () => askNotesFor(sink.ask, sink.part),
      add: (anchor, text, title, voice) => addAskNote(sink.ask, sink.part, anchor, text, !!voice, title),
      change: (id, text, voice) => changeAskNote(sink.ask, sink.part, id, text, voice),
      drop: (id) => dropAskNote(sink.ask, sink.part, id),
    };
  }
  return {
    list: () => notesFor(sink.thread),
    add: (anchor, text, title, voice) => addNote(sink.thread, anchor, text, !!voice, title),
    change: (id, text, voice) => changeNote(sink.thread, id, text, voice),
    drop: (id) => dropNote(sink.thread, id),
  };
}

/** A sink as words: the same place gives the same key. */
export function noteSinkKey(sink: DeliverableNoteSink | null | undefined): string {
  if (!sink) return "";
  switch (sink.kind) {
    case "ask":
      return `ask:${sink.ask}:${sink.part}:${sink.subjectName}`;
    case "draft":
      return `draft:${sink.thread}:${sink.subjectName}`;
    case "page":
      return `page:${sink.page}:${sink.version}:${sink.subjectName}`;
    case "deliverable":
      return `deliverable:${sink.deliverable}:${sink.revision ?? ""}:${sink.label}:${sink.subjectName}`;
  }
}

/** A note on a picture as the deliverable keeps it: a pin or a box on it, or all of it, named by the picture. */
export function toDeliverableSelector(sel: DeliverableSelector, label: string): DeliverableSelector {
  if (sel.kind === "geometry") return { kind: "geometry", x: sel.x, y: sel.y, w: sel.w, h: sel.h, label };
  // All of the picture (never `whole`, which is all of the document the picture is in).
  return { kind: "geometry", x: 0, y: 0, w: 1, h: 1, label };
}

/** A deliverable's note on a picture as the picture's own surface draws it: all of it is `whole` (no box over it). */
export function fromDeliverableSelector(sel: DeliverableSelector): DeliverableSelector {
  if (sel.kind !== "geometry") return sel;
  if (isWholeRegion(sel)) return { kind: "whole" };
  return { kind: "geometry", x: sel.x, y: sel.y, w: sel.w, h: sel.h };
}

/**
 * Whose reply queue a reply on a bridged note waits in (`DeliverableSurface` `replyKey`): a picture's note kept on a
 * Markdown deliverable waits with that deliverable, so its Send takes it; elsewhere, the file's own (left out).
 */
export const replyKeyOf = (sink: DeliverableNoteSink | null | undefined): string | undefined => (sink?.kind === "deliverable" ? sink.deliverable : undefined);

/** Whether a deliverable's note is on the picture named `label`. */
export const onImage = (n: DeliverableNoteRecord, label: string): boolean => n.selector.kind === "geometry" && (n.selector.label ?? "") === label;

/** Who wrote a note here when the app does not know the member yet: the surface lists it as theirs all the same. */
export const LOCAL_AUTHOR: Actor = { kind: "member", member: "local" };

/** The selector a note was made with here and the file it is on, by its id: drawn back exactly as made. */
const made = new Map<string, { selector: DeliverableSelector; name: string }>();

const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
const round = (v: number) => Math.round(unit(v) * 10000) / 10000;

/** A rectangle in shares of the page or picture as a shape: a pin when it has no size, else a box. */
function shapeOfRect(r: { x: number; y: number; w: number; h: number }): Shape {
  const x = round(r.x);
  const y = round(r.y);
  if (!(r.w > 0) && !(r.h > 0)) return { shape: "pin", x, y };
  return { shape: "box", x, y, w: round(Math.min(r.w, 1 - x)), h: round(Math.min(r.h, 1 - y)) };
}

/** The rectangle around a shape (a pin's has no size). */
function rectOfShape(s: Shape): NormalizedRect {
  switch (s.shape) {
    case "pin":
      return { x: round(s.x), y: round(s.y), w: 0, h: 0 };
    case "box":
      return { x: round(s.x), y: round(s.y), w: round(s.w), h: round(s.h) };
    case "circle":
      return { x: round(s.cx - s.r), y: round(s.cy - s.r), w: round(2 * s.r), h: round(2 * s.r) };
    case "path": {
      const xs = s.points.map((p) => p[0]);
      const ys = s.points.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x: round(x), y: round(y), w: round(Math.max(...xs) - x), h: round(Math.max(...ys) - y) };
    }
  }
}

/** The most characters a quote carries into an anchor (the hub's `TEXT_MOST` for an attached note's quote is larger). */
const QUOTE_MOST = 4000;
const quoted = (q: string | undefined | null) => {
  const t = (q ?? "").trim();
  return t ? Array.from(t).slice(0, QUOTE_MOST).join("") : undefined;
};

/** A box over all of a picture: what an ask's answer reads as "The whole picture". */
const WHOLE_PICTURE: Shape = { shape: "box", x: 0, y: 0, w: 1, h: 1 };

/**
 * Where a note made in the surface is, as an ask or a message carries it, on the file named `name`. `picture`: the file
 * is a picture, so a note on all of it is a box over all of it (an answer then reads "The whole picture", as it did).
 */
export function selectorToAnchor(sel: DeliverableSelector, name: string, picture = false): Anchor {
  switch (sel.kind) {
    case "page": {
      const quote = quoted(sel.text_quote);
      return { on: "pdf", name, page: Math.max(0, Math.floor(sel.page_index)) + 1, ...(sel.rect ? { shape: shapeOfRect(sel.rect) } : {}), ...(quote ? { quote } : {}) };
    }
    case "geometry":
      return { on: "image", name, shape: shapeOfRect(sel) };
    case "time":
      return { on: "media", name, at_ms: Math.max(0, Math.round(sel.start_us / 1000)) };
    case "code": {
      const line = Math.max(1, Math.floor(sel.start_line));
      const end = Math.floor(sel.end_line);
      return { on: "diff", path: sel.path || name, line, ...(end > line ? { end_line: end } : {}) };
    }
    case "text": {
      const quote = quoted(sel.exact);
      return quote ? { on: "element", name, selector: sel.block_id ? `[data-block="${sel.block_id.replace(/"/g, "")}"]` : "body", quote } : { on: "image", name };
    }
    case "dom": {
      const quote = quoted(sel.text_quote);
      return { on: "element", name, selector: sel.css_selector || "body", ...(quote ? { quote } : {}) };
    }
    case "slide":
      return { on: "pdf", name, page: Math.max(0, Math.floor(sel.slide_index)) + 1, ...(sel.rect ? { shape: shapeOfRect(sel.rect) } : {}) };
    default:
      // The whole file (and a cell, a model's point or a record, which an ask's notes have no anchor for): a note on
      // the file by its name; on a picture, a box over all of it.
      return picture ? { on: "image", name, shape: WHOLE_PICTURE } : { on: "image", name };
  }
}

/** Where a note an ask or a draft keeps is, as the surface draws it. */
export function anchorToSelector(a: Anchor): DeliverableSelector {
  switch (a.on) {
    case "pdf": {
      const rect = a.shape ? rectOfShape(a.shape) : null;
      return { kind: "page", page_index: Math.max(0, a.page - 1), ...(rect && (rect.w > 0 || rect.h > 0) ? { rect } : {}), ...(a.quote ? { text_quote: a.quote } : {}) };
    }
    case "image": {
      if (!a.shape) return { kind: "whole" };
      const r = rectOfShape(a.shape);
      return r.x <= 0 && r.y <= 0 && r.w >= 1 && r.h >= 1 ? { kind: "whole" } : { kind: "geometry", ...r };
    }
    case "media":
      return { kind: "time", start_us: Math.max(0, Math.round(a.at_ms)) * 1000 };
    case "diff":
      return { kind: "code", path: a.path, start_line: a.line, end_line: a.end_line ?? a.line };
    case "element":
      return a.quote ? { kind: "text", exact: a.quote } : { kind: "whole" };
    default:
      return { kind: "whole" };
  }
}

/** Whether a note a sink keeps is on the file named `name` (an ask's part, or a draft, holds notes on others too). */
export function anchorOn(n: PendingNote, name: string): boolean {
  const m = made.get(n.id);
  return m ? m.name === name : anchorName(n.anchor) === name;
}

function anchorName(a: Anchor): string | null {
  switch (a.on) {
    case "image":
    case "pdf":
    case "media":
    case "element":
      return a.name;
    case "diff":
      return a.path;
    default:
      return null;
  }
}

/** What the surface is told of the file the notes are on. */
export interface BridgeContext {
  deliverable: string;
  revision?: string | null;
  /** The member, as the surface knows them: a note made here is theirs (`partitionNotes` lists only their drafts). */
  me: Actor;
}

/**
 * A sink's notes on its file as the surface reads notes: the member's drafts, oldest first, each where it is. A note's
 * place from a code selector names its own path: a note made on this file is kept as made.
 */
export function bridgedNotes(sink: DeliverableNoteSink, ctx: BridgeContext, store: NoteStore = noteStoreOf(sink)): DeliverableNoteRecord[] {
  // A deliverable's notes on this picture are its own records, as they are, drawn on the picture.
  if (sink.kind === "deliverable") return sink.notes().filter((n) => onImage(n, sink.label)).map((n) => ({ ...n, selector: fromDeliverableSelector(n.selector) }));
  const name = sink.subjectName;
  return store
    .list()
    .filter((n) => anchorOn(n, name))
    .map((n, i) => ({
      id: n.id,
      deliverable: ctx.deliverable,
      revision: ctx.revision ?? "",
      selector: made.get(n.id)?.selector ?? anchorToSelector(n.anchor),
      body: n.text,
      author: ctx.me,
      ...(n.voice ? { voice: true } : {}),
      status: "open",
      batch_state: "draft",
      remap_state: "exact",
      created_at: i + 1,
      updated_at: i + 1,
      rev: 0,
      created_rev: 0,
    }));
}

/** Why a command that needs the hub's own notes is refused here. */
export const notHere = (): string => t("deliverables.refused.notHere");

/**
 * The surface's commands, kept in the sink instead of the hub: a note added, its words changed, a draft discarded.
 * The one send is the host's (the ask's answer, the thread's message), so a batch send keeps them where they are.
 */
export function bridgeSendCommand(sink: DeliverableNoteSink, store: NoteStore = noteStoreOf(sink), opts: { picture?: boolean } = {}): (name: DeliverableCommandName, args: unknown) => Promise<unknown> {
  if (sink.kind === "deliverable") return deliverableSend(sink);
  return async (name, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (name) {
      case "deliverable.note_add": {
        const sel = a.selector as DeliverableSelector | undefined;
        const body = typeof a.body === "string" ? a.body : "";
        if (!sel || !body.trim()) throw new Error(t("deliverables.note.aNoteNeedsWords"));
        // Spoken words keep their mark where the note goes (the ask's answer, the thread's message: "(said aloud)").
        const id = await store.add(selectorToAnchor(sel, sink.subjectName, !!opts.picture), body.trim(), sink.title, a.voice === true);
        if (id) made.set(id, { selector: sel, name: sink.subjectName });
        return { note: { id } };
      }
      case "deliverable.note_update": {
        const id = typeof a.note === "string" ? a.note : "";
        if (id && typeof a.body === "string") {
          // A new body says whether it was spoken, as the hub's `note_update` does: rewritten by hand, the mark goes.
          await store.change(id, a.body, a.voice === true);
          if (!a.body.trim()) made.delete(id);
        }
        return { note: { id } };
      }
      case "deliverable.note_discard": {
        const id = typeof a.note === "string" ? a.note : "";
        if (id) {
          await store.drop(id);
          made.delete(id);
        }
        return {};
      }
      case "deliverable.note_send_batch":
        // Sent with the ask's answer, or the thread's next message: nothing leaves from here. Words typed with it did
        // not go either (`TEXT_UNSENT`): the surface sends them on their own, never dropped.
        return { notes: [], by_kind: {}, summary: "", ...(typeof a.text === "string" && a.text.trim() ? { [TEXT_UNSENT]: true } : {}) };
      default:
        throw new Error(notHere());
    }
  };
}

/**
 * A picture's commands kept on the deliverable it is in: a note added there on the picture (`toDeliverableSelector`),
 * and its words, status or discard as the deliverable's own. Sent with the deliverable's own notes (its Notes' Send),
 * never from the picture: a batch send here keeps them where they are.
 */
function deliverableSend(sink: Extract<DeliverableNoteSink, { kind: "deliverable" }>): (name: DeliverableCommandName, args: unknown) => Promise<unknown> {
  const mine = (id: unknown) => typeof id === "string" && sink.notes().some((n) => n.id === id && onImage(n, sink.label));
  return async (name, args) => {
    const a = { ...((args ?? {}) as Record<string, unknown>) };
    switch (name) {
      case "deliverable.note_add": {
        const sel = a.selector as DeliverableSelector | undefined;
        if (!sel) throw new Error(t("deliverables.note.aNoteNeedsAPlace"));
        const out: Record<string, unknown> = { ...a, deliverable: sink.deliverable, selector: toDeliverableSelector(sel, sink.label) };
        if (sink.revision) out.revision = sink.revision;
        else delete out.revision;
        return sink.send(name, out);
      }
      case "deliverable.note_update":
      case "deliverable.note_discard":
        // Only a note on this picture, never another of the deliverable's.
        if (!mine(a.note)) throw new Error(notHere());
        return sink.send(name, { ...a, ...(a.deliverable !== undefined ? { deliverable: sink.deliverable } : {}) });
      case "deliverable.note_send_batch":
        return { notes: [], by_kind: {}, summary: "", ...(typeof a.text === "string" && a.text.trim() ? { [TEXT_UNSENT]: true } : {}) };
      default:
        throw new Error(notHere());
    }
  };
}

/** How many of a sink's notes are on its file: the overlay's own count. */
export function noteCount(sink: DeliverableNoteSink, store: NoteStore = noteStoreOf(sink)): number {
  // Every note on this picture not yet resolved (sent or waiting): as many as the deliverable's Notes lists for it.
  if (sink.kind === "deliverable") return sink.notes().filter((n) => onImage(n, sink.label) && n.status !== "resolved").length;
  return store.list().filter((n) => anchorOn(n, sink.subjectName)).length;
}
