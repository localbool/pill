// Notes on a page (`note.add`, `note.address`), as the app draws and writes them: where each is in a person's words
// (never a selector or an id), its number on the page, how it stands, and the commands that add and dismiss one.
// Pure but for the two commands, so the inline page, Review and the tests share them. Both are drawn at once, ahead
// of the hub (`pageCache.ts`), and taken back if it refuses.

import type { PageNote } from "@pill/sync";
import type { Anchor, Shape } from "../attach/format";
import { notePlace, plainReason } from "../attach/format";
import { send } from "../sync";
import { isPendingNote, optimisticAddNote, optimisticDismissNote, reconcilePageNote, rollbackPageNote } from "./pageCache";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** Said when a note added a moment ago is dismissed before the hub has it. */
export const STILL_ADDING = (): string => t("asks.pn.adding");

/** A note as the screens draw it: its number on the page, where it is, what it says and how it stands. */
export type Shown = { id: string; n: number; anchor: Anchor | null; text: string; kind: string; version: number; state: "open" | "addressed" | "dismissed"; how: string; fixedIn?: number; title?: string };

/** A note's anchor as the app wrote it, or none: a note on the whole page, or one written some other way. */
export function anchorOf(raw: string): Anchor | null {
  const t = (raw ?? "").trim();
  if (!t.startsWith("{")) return null;
  try {
    const a = JSON.parse(t) as Anchor;
    return a && typeof a === "object" && typeof (a as { on?: unknown }).on === "string" ? a : null;
  } catch {
    return null;
  }
}

/** Every note on a page, numbered oldest first: the numbers on the page and in its list are these. */
export function shownOf(notes: PageNote[]): Shown[] {
  const sorted = [...notes].sort((a, b) => (Number(a.created_rev ?? 0) - Number(b.created_rev ?? 0)) || a.id.localeCompare(b.id));
  return sorted.map((n, i) => ({
    id: n.id,
    n: i + 1,
    anchor: anchorOf(n.anchor),
    text: (n.body ?? "").trim(),
    kind: n.kind,
    version: n.version,
    state: n.state,
    how: (n.addressed?.how ?? "").trim(),
    ...(n.state === "addressed" && n.addressed ? { fixedIn: n.addressed.version } : {}),
    ...titleOf(n.anchor),
  }));
}

/** The words a picture's note carries for its name on screen (`title` in its anchor), when it has them. */
function titleOf(raw: string): { title?: string } {
  const a = anchorOf(raw) as (Anchor & { title?: unknown }) | null;
  const t = a && typeof a.title === "string" ? a.title.trim() : "";
  return t ? { title: t } : {};
}

/** A shape's name, as its mark reads. */
export const SHAPE_NAME: Record<Shape["shape"], string> = { get pin() { return t("asks.pn.pin"); }, get box() { return t("asks.pn.box"); }, get circle() { return t("asks.pn.circle"); }, get path() { return t("asks.pn.drawing"); } };

/** A box over all of what it is on: the whole picture, said as such. */
export function isWhole(s: Shape): boolean {
  return s.shape === "box" && s.x <= 0 && s.y <= 0 && s.w >= 1 && s.h >= 1;
}

/** The shape a note is drawn as, if any. */
export function shapeOfAnchor(a: Anchor | null): Shape | undefined {
  return a && (a.on === "image" || a.on === "media" || a.on === "pdf") ? a.shape : undefined;
}

/** Words cut to at most `most` characters, never in the middle of one (an emoji is one). */
export const short = (t: string, most: number) => {
  const w = Array.from(t.replace(/\s+/g, " ").trim());
  return w.length > most ? `${w.slice(0, most - 1).join("")}…` : w.join("");
};

/** A picture the hub keeps, as a note on a picture in a page names it. */
const PICTURE_ADDRESS = /^(pill-att|pill-wiki-asset):\/\//i;

/** Where a note is on its page, in a few words: its quote, the kind of element, a shape; the whole page for none. */
export function placeWords(s: Pick<Shown, "anchor" | "kind"> & { title?: string }): string {
  const a = s.anchor;
  if (!a) return s.kind === "draw" ? t("asks.pn.drawing") : s.kind === "highlight" ? t("asks.pn.highlight") : t("asks.pn.whole");
  if (a.on === "element") {
    const q = (a.quote ?? "").trim();
    if (q) return `“${short(q, 48)}”`;
    const tag = /^<([a-z0-9-]+)/i.exec(a.html ?? "")?.[1]?.toLowerCase();
    return tag ? ELEMENT[tag] ?? cap(tag) : t("asks.pn.element");
  }
  // A picture in the page (one opened from it and noted in the overlay, its name kept with it): its name and where on
  // it, as tokens. A drawing on the page itself reads as it always has.
  if (a.on === "image" && (s.title || PICTURE_ADDRESS.test(a.name))) return notePlace(a, s.title);
  const shape = shapeOfAnchor(a);
  if (shape) return isWhole(shape) ? t("asks.pn.whole") : SHAPE_NAME[shape.shape];
  if (a.on === "pdf") return t("asks.pn.page", { n: String(a.page) });
  return t("asks.pn.whole");
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const ELEMENT: Record<string, string> = { get p() { return t("asks.pn.paragraph"); }, get h1() { return t("asks.pn.heading"); }, get h2() { return t("asks.pn.heading"); }, get h3() { return t("asks.pn.heading"); }, get h4() { return t("asks.pn.heading"); }, get h5() { return t("asks.pn.heading"); }, get h6() { return t("asks.pn.heading"); }, get li() { return t("asks.pn.listItem"); }, get ul() { return t("asks.pn.list"); }, get ol() { return t("asks.pn.list"); }, get table() { return t("asks.pn.table"); }, get tr() { return t("asks.pn.tableRow"); }, get td() { return t("asks.pn.tableCell"); }, get th() { return t("asks.pn.tableCell"); }, get img() { return t("asks.picture"); }, get a() { return t("asks.pn.link"); }, get pre() { return t("asks.pn.code"); }, get code() { return t("asks.pn.code"); }, get blockquote() { return t("asks.pn.quote"); }, get div() { return t("asks.pn.block"); }, get section() { return t("asks.pn.section"); } };

/** How a note stands, in a few words: none while open. */
export function standing(s: Shown): string {
  if (s.state === "addressed") return s.fixedIn ? t("asks.pn.fixedIn", { n: String(s.fixedIn) }) : t("asks.pn.fixed");
  if (s.state === "dismissed") return t("asks.dis.dismissed");
  return "";
}

/** The kind a note is added as: a picked element is a highlight, a shape a drawing, the whole page words. */
export function kindFor(anchor: Anchor | null, voice: boolean): "highlight" | "draw" | "voice" | "text" {
  if (!anchor) return voice ? "voice" : "text";
  return anchor.on === "element" ? "highlight" : "draw";
}

/** Why a note was not taken, as a person reads it. */
function whyNoteNot(reason: unknown): string {
  const r = String(reason ?? "");
  if (/at most \d+ open notes/i.test(r)) return t("asks.pn.tooOpen");
  if (/in total/i.test(r)) return t("asks.pn.tooMany");
  if (/archived/i.test(r)) return t("asks.pn.archived");
  return plainReason(r, t("asks.pn.notAdded"));
}

/** The notes added on each page that the hub has not answered yet. */
const adding = new Map<string, Set<Promise<string | null>>>();

/** Whether a note added on any of `pages` is still on its way to the hub. */
export function notesGoing(pages: readonly string[]): boolean {
  return pages.some((p) => (adding.get(p)?.size ?? 0) > 0);
}

/**
 * Waits for every note added on `pages` that is still on its way: none when the hub took them all, else why the first
 * was not. An answer that sends notes back waits for them, so it never goes for notes the hub refused.
 */
export async function notesLanded(pages: readonly string[]): Promise<string | null> {
  const all = pages.flatMap((p) => [...(adding.get(p) ?? [])]);
  for (const why of await Promise.all(all)) if (why) return why;
  return null;
}

/**
 * Adds a note on a version of a page: drawn at once on every view of the page, and counted in its open notes, before
 * the hub answers (`pageCache.ts`). Resolves to none when the hub took it, else why not; refused, it is taken off.
 */
export function addPageNote(page: string, version: number, anchor: Anchor | null, text: string, voice: boolean): Promise<string | null> {
  const going = addNow(page, version, anchor, text, voice);
  let set = adding.get(page);
  if (!set) adding.set(page, (set = new Set()));
  set.add(going);
  const done = () => {
    set!.delete(going);
    if (!set!.size && adding.get(page) === set) adding.delete(page);
  };
  going.then(done, done);
  return going;
}

/** Sends one note, drawn at once over what was read (`addPageNote` counts it while it is on its way). */
function addNow(page: string, version: number, anchor: Anchor | null, text: string, voice: boolean): Promise<string | null> {
  const kind = kindFor(anchor, voice);
  const raw = anchor ? JSON.stringify(anchor) : "";
  const id = optimisticAddNote(page, { version, kind, anchor: raw, body: text });
  const refused = (why: string) => {
    rollbackPageNote(page, id);
    return why;
  };
  let sent: ReturnType<typeof send>;
  try {
    sent = send("note.add", { page, version, kind, anchor: raw, body: text });
  } catch (e) {
    return Promise.resolve(refused(whyNoteNot(e instanceof Error ? e.message : e)));
  }
  return sent.answer.then(
    (a) => {
      if (!a.ok) return refused(whyNoteNot((a as { reason?: unknown }).reason));
      const row = ((a.output ?? {}) as { row?: { id?: unknown } }).row;
      reconcilePageNote(page, id, Number(a.rev ?? 0), "add", typeof row?.id === "string" ? row.id : undefined);
      return null;
    },
    (e: unknown) => refused(whyNoteNot(e instanceof Error ? e.message : e)),
  );
}

/**
 * Dismisses an open note on a page: drawn dismissed at once, its open notes one fewer (`pageCache.ts`). Resolves to
 * none when the hub took it, else why not; refused, it is open again.
 */
export function dismissPageNote(page: string, note: string): Promise<string | null> {
  // Added here a moment ago and not named by the hub yet: there is nothing it could dismiss.
  if (isPendingNote(note)) return Promise.resolve(STILL_ADDING());
  optimisticDismissNote(page, note);
  const refused = (reason: unknown) => {
    rollbackPageNote(page, note, "drop");
    return plainReason(reason, t("asks.pn.notDismissed"));
  };
  let sent: ReturnType<typeof send>;
  try {
    sent = send("note.address", { note, outcome: "dismissed" });
  } catch (e) {
    return Promise.resolve(refused(e instanceof Error ? e.message : e));
  }
  return sent.answer.then(
    (a) => {
      if (!a.ok) return refused((a as { reason?: unknown }).reason);
      reconcilePageNote(page, note, Number(a.rev ?? 0), "drop");
      return null;
    },
    (e: unknown) => refused(e instanceof Error ? e.message : e),
  );
}

/** The main button of a part once notes are open: "Send notes", "Send notes (3)" (`askReviewNotes.ts`). */
export { sendNotesLabel, sendNotesLabel as sendBackLabel } from "./askReviewNotes";
