// A proposal's edit kept and sent (Interactive Asks, slice 2; `askEdits.ts` says what an edit is). The draft is held with
// what the part holds (`held.ts`: `edit`), so it outlives the card that drew it and goes with the part's other holds.
// Confirming flushes it first: one `ask.edit` per edited part, with the revision the part was read at (`expect_rev`),
// before the yes is sent. Refused, nothing is answered, the draft stays as the member left it, and why is said where the
// part is answered; a part rewritten by its asker meanwhile is said changed, as any answer's refusal says it.

import { createSignal } from "solid-js";
import type { Row } from "@pill/sync";
import { send, the } from "../sync";
import { askEditPatch, draftOf, editRefusalWords, proposalOf } from "./askEdits";
import type { Draft, Proposal } from "./askEdits";
import { heldNow, heldOf, hold, refusedAsRewritten } from "./held";
import { expectRev } from "./expect";
import { REWRITTEN, isRewrittenRefusal } from "./refusalWords";
import { fetchAsk } from "./askRow";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** The member's draft of a part's proposal, read tracked: none until they change something. */
export function heldDraft(ask: string, part: string): Draft | undefined {
  return heldOf(ask, part).edit?.draft as Draft | undefined;
}

/** The proposal's fields as drawn: the member's draft, else as proposed now. */
export function shownDraft(ask: string, part: Row, p: Proposal): Draft {
  return heldDraft(ask, str(part.id)) ?? draftOf(p);
}

/** Keeps the member's draft of a part's proposal: made from what is held as last written, never a stale read. */
export function putDraft(ask: string, part: Row, p: Proposal, make: (d: Draft) => Draft): void {
  const id = str(part.id);
  const was = (heldNow(ask, id).edit?.draft as Draft | undefined) ?? draftOf(p);
  hold(ask, id, { edit: { draft: make(was) }, why: "" });
}

/** Puts a part's proposal back as proposed: the member's draft let go of, and its fields put away. */
export function resetDraft(ask: string, part: string): void {
  if (heldNow(ask, part).edit) hold(ask, part, { edit: undefined, why: "" });
  closeEditor(ask, part);
}

/**
 * The proposals whose fields the member opened (Edit), by ask and part: shown as fields until put back as proposed.
 * Kept in memory only, beside what the part holds, so every place the ask is drawn shows the same.
 */
const [opened, setOpened] = createSignal<Readonly<Record<string, true>>>({}, { ownedWrite: true });
const openKey = (ask: string, part: string) => `${ask}\u0001${part}`;
/** Whether the member opened a part's proposal to edit it. Tracked. */
export const editorOpened = (ask: string, part: string): boolean => !!opened()[openKey(ask, part)];
export function openEditor(ask: string, part: string): void {
  setOpened((was) => ({ ...was, [openKey(ask, part)]: true }));
}
/** The parts whose answer, with its edit, is on its way: their fields are held still until it is taken or refused. */
const [goingNow, setGoingNow] = createSignal<Readonly<Record<string, true>>>({}, { ownedWrite: true });
/** Whether a part's answer (and the edit before it) is on its way. Tracked. */
export const editsGoing = (ask: string, part: string): boolean => !!goingNow()[openKey(ask, part)];
export function markGoing(ask: string, part: string, on: boolean): void {
  const k = openKey(ask, part);
  setGoingNow((was) => {
    if (on) return k in was ? was : { ...was, [k]: true };
    if (!(k in was)) return was;
    const { [k]: _, ...rest } = was;
    return rest;
  });
}

export function closeEditor(ask: string, part: string): void {
  const k = openKey(ask, part);
  setOpened((was) => {
    if (!(k in was)) return was;
    const { [k]: _, ...rest } = was;
    return rest;
  });
}

/** Edits on their way, by ask and part: a second confirm waits on the first's, never sends one twice. */
const going = new Map<string, Promise<string | null>>();

/**
 * Sends the member's edits of `parts` (each that holds a draft differing from what it proposes now), one `ask.edit`
 * each, in order, before their answer. None when every one was taken (or there was none), else why the first refused
 * was, said on its part. A draft taken stays held: the part then proposes what it says, so it sends nothing again, and
 * it goes once the part is answered.
 */
export async function flushEdits(ask: string, parts: readonly string[]): Promise<string | null> {
  for (const part of parts) {
    const key = `${ask}\u0001${part}`;
    const busy = going.get(key);
    const why = busy ? await busy : await (() => {
      const run = flushOne(ask, part);
      going.set(key, run);
      return run.finally(() => going.delete(key));
    })();
    if (why) return why;
  }
  return null;
}

/** Said when a draft is held and the ask can't be read to weigh it: nothing is answered, and the edit stays. */
export const EDIT_UNREAD = (): string => t("inbox.edit.unread");

const partOf = (row: Row | null | undefined, part: string): Row | undefined => ((row?.parts as Row[] | undefined) ?? []).find((x) => str(x.id) === part);

/**
 * Sends one part's held edit. A part this device's copy does not hold yet (an ask opened from a notification or a link
 * while the copy catches up, drawn from the hub's record) is read from the hub fresh, and its edit goes with the
 * revision read there: a held draft is never let past unsent. Read from nowhere, it is refused, so the yes waits.
 * Taken, the draft is let go and the fields stay open on what the hub now proposes (the member's edit, as the hub kept
 * it), so a yes refused after it never shows the draft's entries over the hub's.
 */
async function flushOne(ask: string, part: string): Promise<string | null> {
  const edit = heldNow(ask, part).edit;
  if (!edit) return null;
  let row: Row | null | undefined;
  try {
    row = the().row("ask", ask);
  } catch {
    row = null;
  }
  let p = partOf(row, part);
  let rev = expectRev(ask, part);
  if (!p) {
    try {
      row = await fetchAsk(ask, "fresh");
    } catch {
      row = null;
    }
    p = partOf(row, part);
    if (!p) {
      hold(ask, part, { why: EDIT_UNREAD() });
      return EDIT_UNREAD();
    }
    const at = Number(row?.rev);
    rev = at > 0 ? { expect_rev: at } : {};
  }
  if (!proposalOf(p)) return null;
  const patch = askEditPatch(p, edit);
  if (!patch) return null;
  let why: string | null = null;
  let rewritten = false;
  try {
    const r = await send("ask.edit", { ask, part, patch, ...rev }).answer;
    if (!r.ok) {
      rewritten = isRewrittenRefusal(r.reason) || /updated while you were editing/i.test(str(r.reason));
      why = rewritten ? REWRITTEN() : editRefusalWords(str(r.reason));
    }
  } catch (e) {
    why = editRefusalWords(e instanceof Error ? e.message : "connection");
  }
  if (why && rewritten) refusedAsRewritten(ask, part, why);
  else if (why) hold(ask, part, { why });
  else {
    // Taken: the hub's proposal is the member's now. The draft goes; the fields stay open on the hub's.
    if (heldNow(ask, part).edit === edit) hold(ask, part, { edit: undefined });
    openEditor(ask, part);
  }
  return why;
}

/** Whether a value sent for a part is the yes an edited proposal goes with (a no or words never send the edit). */
export const confirms = (value: { kind?: unknown } | null | undefined): boolean => value?.kind === "yes" || value?.kind === "always";
