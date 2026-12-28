// The member's notes on what an ask brings, counted as one (`waves/active #18052`): open notes on every page the ask
// or a part of it shows (a page part, a page block, one inside a comparison, an option's blocks, a page attached),
// notes made in Review on a picture, a PDF or a change (`askNotes.ts`), and drafts and replies on a pinned file
// (`AskPin`). Once there is any, sending them back is the main thing: the filled button reads "Send notes", and a yes
// steps down. Pure: the counts come in as functions, so the tests need no page.

import type { Row } from "@pill/sync";
import type { Held } from "./held";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Row[]) : []);
const specOf = (p: Row) => (p.spec ?? {}) as Row;
const kindOf = (p: Row) => str(specOf(p).kind);

/** The main button once there are notes: "Send notes", or "Send notes (3)". */
export function sendNotesLabel(count: number): string {
  return count <= 1 ? t("inbox.notes.send") : t("inbox.notes.sendN", { n: count });
}

/**
 * A page's open notes as last read (`open`, as of hub revision `rev`), taken for an ask created at `since`
 * (`ask.created_rev`): a read from before the ask was raised (another ask's, the page changed since) is not taken
 * (undefined) until a read as of the ask lands. A read after it stands, however often the hub rewrites the open ask
 * (its `rev` moves with `behind`, its project, its Always scope): never blanked by that.
 */
export function openSince(read: { open: number; rev: number } | undefined, since?: number): number | undefined {
  if (read && since && since > 0 && read.rev > 0 && read.rev < since) return undefined;
  return read?.open;
}

/** The bar's next line while notes wait. */
export const NOTES_NEXT = (): string => t("inbox.notes.next");

/** The words a choice is answered in when it sends notes alone: they live on a page or a pinned file. */
export const LEFT_NOTES = "Left notes on the deliverable.";

/** The kinds a yes or a no answers: their no sends the member's notes back. Shared by every surface that answers one. */
export const VERDICT_KINDS: ReadonlySet<string> = new Set(["approve", "change", "sign_off", "spend", "draft", "page"]);
/** The one kind whose recommendation notes set aside: a choice (a `pick` of several is left as it is). */
const CHOICE = "choice";

/** The pages in some blocks: a page block, and those inside a comparison, however deep. */
function blockPages(blocks: unknown, into: Set<string>): void {
  for (const b of rowsOf(blocks)) {
    const k = str(b.kind);
    if (k === "page" && str(b.page)) into.add(str(b.page));
    else if (k === "compare") blockPages(rowsOf(b.items).map((i) => i.block), into);
  }
}

/** The pages one part shows: a page part, its blocks, its options' blocks. */
function partPages(part: Row, into: Set<string>): void {
  const s = specOf(part);
  if (kindOf(part) === "page" && str(s.page)) into.add(str(s.page));
  blockPages(part.blocks, into);
  if (kindOf(part) === "choice") for (const o of rowsOf(s.options)) blockPages(o.blocks, into);
}

/**
 * Every page an ask shows, once each: its blocks and its attached pages, and the pages of `part` (or, with none, of
 * every part). `askWide` false leaves out the ask's own blocks and attachments: they go with its first open part only.
 */
export function askPageIds(ask: Row | null | undefined, part?: Row | null, askWide = true): string[] {
  const into = new Set<string>();
  if (ask && askWide) {
    blockPages(ask.blocks, into);
    for (const a of rowsOf(ask.attachments)) if (str(a.kind) === "page" && str(a.page)) into.add(str(a.page));
  }
  if (part) partPages(part, into);
  else for (const p of rowsOf(ask?.parts)) partPages(p, into);
  return [...into];
}

/**
 * How the counts are read: open notes on a page, notes made in Review on a part, drafts and replies on pinned files.
 * `askWide`: the part is the ask's first open one, so what the ask shows as a whole (its blocks, its attached pages,
 * its pinned files) counts with it, as Review's notes on the ask's blocks go with it (`AskView`'s `noteTo`). Any other
 * part counts only its own pages. Left out: true.
 */
export interface NoteCounts {
  pageNotes: (page: string) => number;
  blockNotes?: (part: string) => number;
  pinned?: number;
  askWide?: boolean;
}

/** The member's notes that go with `part`'s answer, all told. */
export function reviewNotes(ask: Row | null | undefined, part: Row, c: NoteCounts): number {
  const wide = c.askWide !== false;
  const pages = askPageIds(ask, part, wide).reduce((n, pg) => n + Math.max(0, c.pageNotes(pg) || 0), 0);
  return pages + Math.max(0, c.blockNotes?.(str(part.id)) ?? 0) + (wide ? Math.max(0, c.pinned ?? 0) : 0);
}

/**
 * The first part asked now and still open: what the ask shows as a whole counts with it (`NoteCounts.askWide`). Parts
 * are in order; `asked` says which are asked now (a follow-up not yet brought in is not).
 */
export function firstOpenPart(parts: readonly Row[], asked?: (id: string) => boolean): Row | null {
  return parts.find((p) => !p.answer && (!asked || asked(str(p.id)))) ?? null;
}

/**
 * How notes change what a part sends while the member has not picked an answer for it themselves: a part a yes or a
 * no answers sends a no (the notes, sent back); a choice sends the notes in words, never the recommendation picked for
 * them. Null when there are no notes, the member picked or wrote an answer, or the part is answered some other way.
 */
export function notesAnswer(part: Row, held: Pick<Held, "picked" | "open">, notes: number): "no" | "words" | null {
  if (notes <= 0 || held.picked !== undefined || held.open) return null;
  const k = kindOf(part);
  if (VERDICT_KINDS.has(k)) return "no";
  if (k === CHOICE) return "words";
  return null;
}

/** The words a choice sends with its notes: the member's comment, or nothing (said as `LEFT_NOTES` when sent). */
export const notesText = (comment: string | undefined): string => (comment ?? "").trim();
