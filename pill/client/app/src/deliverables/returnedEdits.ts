// The member's own "Dismiss edits notice" (`#19158`): held edits they made for themselves and do not want to send,
// marked seen on this device up to a revision, so the tray stops offering them. What was sent is the hub's to say
// (`held_edits` reads only what was not returned yet); this is the dismissal alone. Kept per deliverable across reloads,
// and shared with the app's other open tabs as they change (`storage`, `#19158` m2). Read reactively.
//
// Only revision ids and numbers are kept (never a body, a token or a file), at most `MOST` deliverables, newest kept.

import { createSignal } from "solid-js";
import { mintedAfter } from "./surfaceModel";
import type { DeliverableId, DeliverableRevisionId } from "./types";

const KEY = "pill.dlv.returned";
const MOST = 300;

/**
 * Where a dismissal reaches: a revision and its number. A later save is offered again: one numbered higher, or another
 * revision at the same number (the hub replaces a held autosave with the next in its slot, a new id at the same seq).
 */
export interface Dismissed {
  revision: DeliverableRevisionId;
  seq: number;
}

type Marks = ReadonlyMap<DeliverableId, Dismissed>;

function parse(raw: string | null): Marks {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return new Map();
    const out = new Map<DeliverableId, Dismissed>();
    for (const e of parsed.slice(-MOST)) {
      if (!Array.isArray(e) || typeof e[0] !== "string") continue;
      const v = e[1] as unknown;
      // An older mark kept the revision alone: it still hides exactly that revision.
      if (typeof v === "string") out.set(e[0], { revision: v, seq: 0 });
      else if (v && typeof v === "object" && typeof (v as Dismissed).revision === "string") out.set(e[0], { revision: (v as Dismissed).revision, seq: Number((v as Dismissed).seq) || 0 });
    }
    return out;
  } catch {
    return new Map();
  }
}

function load(): Marks {
  return kept() ?? new Map();
}

/** What storage keeps now, other tabs' marks with it; null where it cannot be read (the marks then this tab's alone). */
function kept(): Marks | null {
  try {
    return typeof localStorage !== "undefined" ? parse(localStorage.getItem(KEY)) : null;
  } catch {
    return null;
  }
}

/** Writes the marks; whether storage took them. */
function store(marks: Marks): boolean {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify([...marks.entries()].slice(-MOST)));
    return true;
  } catch {
    // A full or refused store keeps the mark for this session only (`unstored`).
    return false;
  }
}

/** Deliverables whose mark this tab could not store (a full or refused store): kept for the session, over storage's. */
const unstored = new Set<DeliverableId>();

/**
 * Whether `a` reaches further than `b`: a higher number or, at the same one, the save that replaced the other in its
 * slot (a squashed autosave's newer id).
 */
function further(a: Dismissed, b: Dismissed): boolean {
  return a.seq > b.seq || (a.seq === b.seq && mintedAfter(a.revision, b.revision));
}

/**
 * Storage's marks with this session's unstored ones laid over them, the one reaching further (`further`) kept: a mark
 * storage never took is not lost when the marks are read from storage again, and none is ever lowered. Only those:
 * a mark storage let go past `MOST` (another tab's newer ones) is not brought back from this tab's memory.
 */
function withUnstored(base: Marks, all: Marks): Marks {
  let out: Map<DeliverableId, Dismissed> | null = null;
  for (const d of unstored) {
    const mine = all.get(d);
    const theirs = base.get(d);
    if (!mine || (theirs && further(theirs, mine))) continue;
    out ??= new Map(base);
    out.delete(d);
    out.set(d, mine);
  }
  return out ?? base;
}

/** The marks as storage keeps them now (this session's unstored ones over them); `fallback` (an event's value) or memory where storage cannot be read. */
function fresh(all: Marks, fallback?: string | null): Marks {
  const k = kept();
  if (k) return withUnstored(k, all);
  return fallback !== undefined ? parse(fallback) : all;
}

const [marks, setMarks] = createSignal<Marks>(load(), { ownedWrite: true });

// Another tab dismissed (or the store was cleared): this one follows at once, with what storage keeps now (an event
// may come after this tab's own later write, its value older than what it wrote). Back from the back-forward cache
// (`pageshow`, persisted), which hears no `storage` while away, it reads storage again too.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) setMarks((all) => fresh(all, e.newValue));
  });
  window.addEventListener("pageshow", (e: PageTransitionEvent) => {
    if (e.persisted) setMarks((all) => fresh(all));
  });
}

/** How far the member dismissed their held edits on `deliverable`; null when never. */
export function returnedRevision(deliverable: DeliverableId): Dismissed | null {
  return marks().get(deliverable) ?? null;
}

/** Marks the member's held edits on `deliverable` seen up to `revision` (numbered `seq`): the tray leaves them out. */
export function markEditsReturned(deliverable: DeliverableId, revision: DeliverableRevisionId, seq = 0): void {
  setMarks((all) => {
    // Written over what storage keeps now, never only what this tab last heard: a tab that missed another's writes (its
    // page frozen in the back, or back from the back-forward cache, which hears no `storage`) drops none of their
    // marks, and a dismissal reaching less far than one kept (a tab that had not heard it) never lowers it.
    const base = fresh(all);
    const was = base.get(deliverable);
    const asked = { revision, seq };
    const mark = was && further(was, asked) ? was : asked;
    if (base === all && was && was.revision === mark.revision && was.seq === mark.seq) return all;
    const grown = new Map(base);
    // Newest last, so the oldest are the ones let go past `MOST`: here as in storage, so this tab reads what the others do.
    grown.delete(deliverable);
    grown.set(deliverable, mark);
    const next: Marks = grown.size > MOST ? new Map([...grown].slice(-MOST)) : grown;
    // Stored, every mark this tab holds is in storage now; refused, this one is kept for the session over storage's.
    if (store(next)) unstored.clear();
    else unstored.add(deliverable);
    return next;
  });
}
