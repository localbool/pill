// Pages, as asks show them: read through the hub (pages are not synced rows), by page and version, and kept until a
// note on the page changes or the page may have a new version. Reading any version also says how the page's notes
// stand (they are the page's, on every version), so the answer bar counts open notes wherever the page is drawn.
// A note added or dismissed here is drawn at once, over what was read (`mine`): on every view of the page and in its
// count of open notes, before the hub answers. Taken, it stays drawn until a read as of the hub's answer has it;
// refused, it is taken off and the screen says why.

import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import type { PageNote, PageText } from "@pill/sync";
import { link, the } from "../sync";
import { openSince } from "./askReviewNotes";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

/** Each page's reads, by version (`latest` for the newest), until the page is read again. */
const kept = new Map<string, Map<string, Promise<PageText>>>();
/** Bumped when a page is read again: its views read it once more. */
const [ticks, setTicks] = createSignal<Record<string, number>>({}, { ownedWrite: true });
/** What the newest read of each page said of its notes, and of its versions. */
const [known, setKnown] = createSignal<Record<string, { notes: PageNote[]; open: number; versions: number; title: string; rev: number; seq: number }>>({}, { ownedWrite: true });
/** Each page's reads asked for, counted: an answer to an older one never stands over a newer one's. */
const asked = new Map<string, number>();
/** The reads that have answered: a newest read kept from before is shown, and read again (`usePageText`). */
const settled = new WeakSet<Promise<PageText>>();

/** What a read of a page says of its notes, unless a newer read (asked later, or as of a later revision) said it first. */
function learn(page: string, read: PageText, seq: number): void {
  const versions = Array.isArray(read.page.versions) ? read.page.versions.length : 1;
  const rev = Number(read.rev ?? 0);
  setKnown((k) => {
    const was = k[page];
    if (was && (was.seq > seq || was.rev > rev)) return k;
    return { ...k, [page]: { notes: read.notes ?? [], open: read.open_notes ?? 0, versions, title: typeof read.page.title === "string" ? read.page.title : "", rev, seq } };
  });
  forgetRead(page, rev);
}

// ---- Drawn ahead of the hub ----------------------------------------------------------------------------------------

/** A note this device added (`add`) or dismissed (`drop`), drawn ahead of the hub: `rev` 0 while on its way, then the
 * revision the hub took it at, until a read as of it has it. `id`: the note's, the hub's once taken (an added note's
 * own until then). */
type Mine = { kind: "add"; id: string; note: PageNote; rev: number } | { kind: "drop"; id: string; rev: number };
const [mine, setMine] = createSignal<Readonly<Record<string, readonly Mine[]>>>({}, { ownedWrite: true });
let made = 0;
/** The id an added note is drawn under until the hub names it. */
const PENDING = "pending-note-";

/** Whether a note is one added here that the hub has not named yet: nothing can be done to it until it has. */
export const isPendingNote = (id: string): boolean => id.startsWith(PENDING);

/** What a read as of `rev` already has, let go of: it is drawn from the read now. */
function forgetRead(page: string, rev: number): void {
  const was = untrack(mine)[page];
  if (!was?.some((m) => m.rev > 0 && m.rev <= rev)) return;
  setMine((all) => ({ ...all, [page]: (all[page] ?? []).filter((m) => !(m.rev > 0 && m.rev <= rev)) }));
}

const change = (page: string, make: (was: readonly Mine[]) => readonly Mine[]) => setMine((all) => ({ ...all, [page]: make(all[page] ?? []) }));

/** Draws a note as added on `page` at once; its id until the hub names it (`reconcilePageNote`). */
export function optimisticAddNote(page: string, note: Pick<PageNote, "version" | "kind" | "anchor" | "body">): string {
  const id = `${PENDING}${++made}`;
  const drawn: PageNote = { ...note, id, page, state: "open", created_rev: Number.MAX_SAFE_INTEGER };
  change(page, (was) => [...was, { kind: "add", id, note: drawn, rev: 0 }]);
  return id;
}

/** Draws an open note as dismissed at once. */
export function optimisticDismissNote(page: string, note: string): void {
  change(page, (was) => [...was.filter((m) => !(m.kind === "drop" && m.id === note)), { kind: "drop", id: note, rev: 0 }]);
}

/**
 * The hub took what was drawn under `id` (`kind`: the note added, or its dismissal) at revision `rev`, an added note
 * named `named` by it: drawn until a read as of `rev` has it, and the page read again so one does.
 */
export function reconcilePageNote(page: string, id: string, rev: number, kind: Mine["kind"] = "add", named?: string): void {
  change(page, (was) =>
    was.map((m) => {
      if (m.id !== id || m.kind !== kind) return m;
      if (m.kind === "drop") return { ...m, rev: rev || 1 };
      const to = named || m.id;
      return { ...m, rev: rev || 1, id: to, note: { ...m.note, id: to } };
    }),
  );
  refreshPage(page);
}

/** The hub refused what was drawn under `id` (`kind`: the note added, or its dismissal): taken off, the page drawn as read. */
export function rollbackPageNote(page: string, id: string, kind: Mine["kind"] = "add"): void {
  change(page, (was) => was.filter((m) => !(m.id === id && m.kind === kind)));
}

/** What is drawn ahead of the hub over a read as of `rev`: what that read has already is left to it. */
const ahead = (page: string, rev: number): readonly Mine[] => (mine()[page] ?? []).filter((m) => m.rev === 0 || m.rev > rev);

/** A page's notes with what this device drew ahead of the hub over them, and how many are open then. */
function drawnOver(page: string, notes: readonly PageNote[], rev: number): { notes: PageNote[]; added: number; dropped: number } {
  const over = ahead(page, rev);
  if (!over.length) return { notes: notes as PageNote[], added: 0, dropped: 0 };
  const drops = new Set(over.filter((m) => m.kind === "drop").map((m) => m.id));
  let dropped = 0;
  const kept = notes.map((n) => {
    if (n.state !== "open" || !drops.has(n.id)) return n;
    dropped++;
    return { ...n, state: "dismissed" as const };
  });
  const have = new Set(notes.map((n) => n.id));
  // A note added here and named by the hub, which no read holds yet, is dismissed at once too.
  const adds = over.flatMap((m) => (m.kind === "add" && !have.has(m.id) ? [drops.has(m.id) ? { ...m.note, state: "dismissed" as const } : m.note] : []));
  return { notes: [...kept, ...adds], added: adds.filter((n) => n.state === "open").length, dropped };
}

/** A read with what this device drew ahead of the hub over it. */
function readOver(read: PageText | null): PageText | null {
  if (!read) return read;
  const id = String(read.page.id ?? "");
  const d = drawnOver(id, read.notes ?? [], Number(read.rev ?? 0));
  if (!d.added && !d.dropped) return read;
  return { ...read, notes: d.notes, open_notes: Math.max(0, (read.open_notes ?? 0) + d.added - d.dropped) };
}

/** What the newest read of a page says, with what this device drew ahead of the hub over it. */
function knownOver(page: string): { notes: PageNote[]; open: number; rev: number } | undefined {
  const k = known()[page];
  const d = drawnOver(page, k?.notes ?? [], k?.rev ?? 0);
  if (!k) return d.added ? { notes: d.notes, open: d.added, rev: 0 } : undefined;
  return { notes: d.notes, open: Math.max(0, k.open + d.added - d.dropped), rev: k.rev };
}

/** A page's version (the newest when none), read once until it is read again. */
export function readPage(page: string, version?: number): Promise<PageText> {
  let byVersion = kept.get(page);
  if (!byVersion) kept.set(page, (byVersion = new Map()));
  const key = version === undefined ? "latest" : String(version);
  let r = byVersion.get(key);
  if (!r) {
    const seq = (asked.get(page) ?? 0) + 1;
    asked.set(page, seq);
    r = the().page(page, version);
    byVersion.set(key, r);
    r.then((read) => {
      settled.add(r!);
      learn(page, read, seq);
    }).catch(() => byVersion!.get(key) === r && byVersion!.delete(key));
  }
  return r;
}

/** Reads a page again wherever it is drawn: after a note on it is added or dismissed, or when it may have a new version. */
export function refreshPage(page: string): void {
  kept.delete(page);
  setTicks((t) => ({ ...t, [page]: (t[page] ?? 0) + 1 }));
  // No view draws it now (a page attached, a block folded away): read here, so the count of its open notes, which
  // turns the ask's main button into Send notes, is right at once.
  if (!((drawn.get(page) ?? 0) > 0)) void readPage(page).catch(() => {});
}

/**
 * How many notes are open on a page, as last read; none before it is read. `since`: the revision the ask that shows it
 * was created at (`ask.created_rev`). A read from before the ask (the page read for an earlier ask, a version added and
 * its notes addressed since) is not taken for it: none, until a read as of the ask lands (`revalidatePages`, `openSince`).
 */
export const openNotesOf = (page: string, since?: number): number | undefined => openSince(knownOver(page), since);

/** The newest ask revision each page was read again for: each (page, revision) is read once. */
const revalidated = new Map<string, number>();

/**
 * Reads again the pages an ask shows whose last read is older than the ask (`minRev`, its revision): an Inbox row or a
 * card that draws none of them still counts their notes as they are now. Each (page, revision) once; a page never
 * read is left to the view that draws it.
 */
export function revalidatePages(pages: readonly string[], minRev: number): void {
  if (!(minRev > 0)) return;
  for (const page of pages) {
    const k = untrack(known)[page];
    if (!k || k.rev >= minRev) continue;
    if ((revalidated.get(page) ?? 0) >= minRev) continue;
    revalidated.set(page, minRev);
    refreshPage(page);
  }
}

/** A page's notes, as last read. */
export const notesOf = (page: string): PageNote[] => knownOver(page)?.notes ?? [];

/** How many views draw each page now: coming back to the app reads them again, as an agent may have added a version. */
const drawn = new Map<string, number>();
let listening = false;
function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("focus", againDrawn);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && againDrawn());
}
/** Every page drawn now, read again. */
function againDrawn(): void {
  for (const [page, n] of drawn) if (n > 0) refreshPage(page);
}
/** The line to the hub as last seen by a view: back after it dropped (a new line), every page drawn is read again. */
let lineSeen = -1;

/** A page's version, read and read again when it changes: `version` none for the newest. */
export function usePageText(page: () => string | null, version: () => number | undefined = () => undefined): { read: Accessor<PageText | null>; why: Accessor<string> } {
  const [read, setRead] = createSignal<PageText | null>(null, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  listen();
  let counted: string | null = null;
  const count = (id: string | null) => {
    if (counted) drawn.set(counted, (drawn.get(counted) ?? 1) - 1);
    counted = id;
    if (id) drawn.set(id, (drawn.get(id) ?? 0) + 1);
  };
  onCleanup(() => count(null));
  // The line came back: what changed while it was down (a new version, notes addressed) is read, once for all views.
  createEffect(
    () => link(),
    (n) => {
      if (lineSeen >= 0 && n > lineSeen) againDrawn();
      lineSeen = Math.max(lineSeen, n);
    },
  );
  /** The page this view last asked for. */
  let shownId: string | null = null;
  // Each read this view asks for, counted: only the last one asked is drawn, and never one as of an older revision
  // than what is on screen for the same version.
  let wanted = 0;
  createEffect(
    () => [page(), version(), page() ? (ticks()[page()!] ?? 0) : 0] as const,
    ([id, v]) => {
      setWhy("");
      if (id !== counted) count(id);
      if (!id) {
        setRead(null);
        return;
      }
      // What is on screen stays while it is read again; another page or version is drawn once it is read.
      if (read() && (read()!.page.id !== id || (v !== undefined && read()!.version !== v))) setRead(null);
      const mine = ++wanted;
      // The newest version of a page this view opens now, kept from an earlier read (another ask, a while ago): shown
      // at once, and read again behind it, so a version added or notes addressed since never stand as they were.
      const opened = id !== shownId;
      shownId = id;
      const kept0 = v === undefined && opened ? kept.get(id)?.get("latest") : undefined;
      if (kept0 && settled.has(kept0)) {
        kept0.then((r) => mine === wanted && page() === id && version() === v && !read() && setRead(r)).catch(() => {});
        kept.get(id)!.delete("latest");
      }
      readPage(id, v)
        .then((r) => {
          if (mine !== wanted || page() !== id || version() !== v) return;
          const now = read();
          if (now && now.page.id === id && now.version === r.version && Number(now.rev) > Number(r.rev)) return;
          setRead(r);
        })
        .catch((e: unknown) => mine === wanted && page() === id && setWhy(e instanceof Error ? e.message : String(e)));
    },
  );
  // Drawn with what this device added or dismissed ahead of the hub over it.
  const shown = createMemo(() => readOver(read()));
  return { read: shown, why };
}

/** The reasons the hub gives for a page it cannot read, as a person reads them. */
export function pageWhy(why: string): string {
  if (!why) return "";
  if (/no such page|no such version/i.test(why)) return t("inbox.page.gone");
  if (/not kept on this hub/i.test(why)) return t("inbox.page.version");
  return t("inbox.page.unread");
}
