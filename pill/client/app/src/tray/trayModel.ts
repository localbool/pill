// The Menu Bar popover's decisions, apart from its page so the unit tests read them (`trayModel.test.mjs`):
//
// - Which asks get a one-press answer here: only what its Inbox row would tick (`rowAnswer`) and nothing that leaves
//   the workspace, cannot be undone or spends (`noUndo`): the popover has no Undo, so those are opened instead.
// - Which rows moved under the pointer since last drawn (their place or what their button says), so the Inbox's
//   press guard (`focusQueue.ts`: `moved`, `pressCounts`) holds them for a moment.
// - Where Quick-Capture can send: the Personal Assistant on its In-app line when that is on, Home, and each project.

import type { Row } from "@pill/sync";
import { outsideOrDeleting } from "../asks/quick";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/**
 * Whether an ask is only ever opened from the popover, never answered in one press: it goes outside or deletes
 * (`outsideOrDeleting`), or it spends (a `spend` part, or the `spends` gate): the popover has no Undo.
 */
export function noUndo(ask: Row): boolean {
  if (outsideOrDeleting(ask)) return true;
  if (str(ask.gate) === "spends") return true;
  return ((ask.parts as Row[] | undefined) ?? []).some((p) => str((p?.spec as Row | undefined)?.kind) === "spend");
}

/** What a row's answer says, as far as the popover reads it. */
export type AnswerLike = { ok: true; label: string } | { ok: false; why: string };

/** Whether a row answers in one press here: its Inbox row would tick it, and it has an Undo elsewhere (`noUndo`). */
export function oneTap(answer: AnswerLike, noUndo: boolean): boolean {
  return answer.ok && !noUndo;
}

// Which rows moved under the pointer: shared with an overview's rows (`asks/rowShift.ts`).
export { rowSignature, shiftedRows } from "../asks/rowShift";

/** The value of the Personal Assistant in the destination list (not a project id). */
export const ASSISTANT_VALUE = "__assistant__";

export type CaptureTarget =
  /** The member's own line to their assistant (`sendInApp`), opened at `#/in-app`. */
  | { value: typeof ASSISTANT_VALUE; name: string; kind: "in-app" }
  /** A new thread: Home (`project` null) or a project's. */
  | { value: string; name: string; kind: "thread"; project: string | null };

/**
 * Where Quick-Capture can send, first the default: the Personal Assistant while its In-app line is on, then Home, then
 * each project by name. Home is a thread of the workspace's, never named as the assistant.
 */
export function captureTargets(inAppOn: boolean, assistantName: string, projects: ReadonlyArray<{ id: string; name: string }>): CaptureTarget[] {
  const out: CaptureTarget[] = [];
  if (inAppOn) out.push({ value: ASSISTANT_VALUE, name: assistantName, kind: "in-app" });
  out.push({ value: "", name: "Home", kind: "thread", project: null });
  for (const p of projects) if (p.id) out.push({ value: p.id, name: p.name || "Project", kind: "thread", project: p.id });
  return out;
}

/** The target a destination value names, else the first (the default). */
export function targetOf(targets: readonly CaptureTarget[], value: string): CaptureTarget | undefined {
  return targets.find((t) => t.value === value) ?? targets[0];
}

/**
 * The destination in effect: the one chosen while it is still offered, else the first (the default). A project
 * archived or the In-app line turned off since it was chosen falls back, never sends to what is gone.
 */
export function resolveDest(targets: readonly CaptureTarget[], selected: string | null): string {
  if (selected !== null && targets.some((t) => t.value === selected)) return selected;
  return targets[0]?.value ?? "";
}

/** Where Quick-Capture keeps its unsent words, so the popover's window going after a minute hidden never loses them. */
export const DRAFT_KEY = "pill.tray.draft";

type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The words kept, or none (no storage, or one the page may not touch). */
export function readDraft(store: DraftStore | null | undefined): string {
  try {
    return store?.getItem(DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Keeps the words, or lets them go when there are none (sent, or cleared). A storage the page may not touch keeps nothing. */
export function writeDraft(store: DraftStore | null | undefined, text: string): void {
  try {
    if (text.trim()) store?.setItem(DRAFT_KEY, text);
    else store?.removeItem(DRAFT_KEY);
  } catch {
    /* a storage the page may not touch: the draft lives as long as the window */
  }
}
