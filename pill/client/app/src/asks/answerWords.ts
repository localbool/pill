// One question's answer in words, and whose it is, wherever several are read together before one press sends them: the
// ask's summary and its answer bar (`AskView.tsx`, `Questions.tsx`) and the card in a thread (`AskCard.tsx`). One wording
// for all three, so what a press sends is always what the row above it says.

import type { Row } from "@pill/sync";
import { str } from "../ui";
import { sendNotesLabel } from "./askReviewNotes";
import { createProjectLabel, editedByMember, initialOf, isProjectSetup, modelAnswerWords, suggestedOf } from "./askEdits";
import { filesLabel } from "./fileWords";
import { heldOf } from "./held";
import type { HeldFile } from "./held";
import { primaryLabel } from "./native";
import { choicesOf } from "./quick";
import { rowWords, stagedValue } from "./rowAnswer";
import type { Value } from "./when";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";
import { joinList } from "../i18n/join";

const kindOf = (p: Row) => str(((p.spec ?? {}) as Row).kind);

/**
 * What a yes and a no read as for a part that acts, as its buttons name them. With notes of the member's waiting
 * (`notes`, `askReviewNotes.ts`), the no sends them back: "Send notes", "Send notes (3)".
 */
export function verdictLabels(p: Row, notes = 0, ask?: string): { yes: string; no: string } {
  const l = verdictWords(p, ask);
  return notes > 0 ? { yes: l.yes, no: sendNotesLabel(notes) } : l;
}

function verdictWords(p: Row, ask?: string): { yes: string; no: string } {
  const k = kindOf(p);
  if (k === "approve") return { yes: primaryLabel(p, t("asks.w.approve")), no: t("asks.w.decline") };
  // A proposed project says whether the member edited it: "Create project (edited)".
  if (k === "change" && isProjectSetup(p)) return { yes: createProjectLabel(editedByMember(p, ask ? heldOf(ask, str(p.id)).edit : undefined)), no: t("asks.w.notNow") };
  if (k === "change") return { yes: primaryLabel(p, t("asks.makeIt")), no: t("asks.w.notNow") };
  if (k === "sign_off") return { yes: t("asks.signOff"), no: t("asks.w.notNow") };
  if (k === "draft") return { yes: t("asks.w.send"), no: t("asks.w.notNow") };
  if (k === "page") return { yes: t("asks.w.approve"), no: t("asks.requestChanges") };
  return { yes: t("asks.w.approve"), no: t("asks.w.notNow") };
}

/**
 * One question's state as the bar reads it: its value, whether it was skipped, whether it is written in words; for a
 * `file` part, the files uploaded for it and how many are still on their way; the member's notes that go with its
 * answer (`notes`), and whether, with nothing picked by the member, it sends them back (`sendsNotes`).
 */
export type QState = { part: Row; value: Value | null; skipped: boolean; words: boolean; files: HeldFile[]; uploading: number; noteUploading: number; notes: number; sendsNotes: boolean };

export function stateOf(ask: string, part: Row, notes = 0): QState {
  const h = heldOf(ask, part.id as string);
  const st = stagedValue(part, h, notes);
  return { part, ...st, files: h.files ?? [], uploading: h.uploading ?? 0, noteUploading: h.noteUploading ?? 0, notes };
}

/** How one answer reads back in the bar: the option, the verdict, the words, Skipped, Optional, or No answer yet. */
export function readBack(q: QState): string {
  if (q.skipped) return t("asks.skipped");
  if (q.sendsNotes) return sendNotesLabel(q.notes);
  const v = q.value;
  // One that need not be answered is not missing: said as the summary says it.
  if (!v) return q.part.required === false ? t("asks.gl.optional") : t("asks.ques.none");
  // On one line: a draft's paragraphs read as one run of words.
  if (v.kind === "text") return str(v.text).replace(/\s+/g, " ").trim();
  if (v.kind === "model") return modelAnswerWords(v as Row);
  if (v.kind === "files") return filesLabel(q.files.map((f) => f.name), ((v.files as unknown[] | undefined) ?? []).length);
  if (v.kind === "chosen") {
    const cs = choicesOf(q.part);
    return joinList(((v.options as string[] | undefined) ?? []).map((id) => cs.find((c) => c.id === id)?.label ?? id));
  }
  const l = verdictLabels(q.part, q.notes);
  return v.kind === "no" ? l.no : l.yes;
}

/**
 * Whether the member answered a part themselves: a pick, words, files or a model held on it. Read through the signal, so
 * the recommended option pressed (the same answer as before) turns it into theirs at once.
 */
export function chosenHere(ask: string, part: Row): boolean {
  const h = heldOf(ask, str(part.id));
  return h.picked !== undefined || !!h.words?.trim() || !!h.files?.length || h.model !== undefined;
}

/** Whether the asker gave a part an answer to start with: a recommendation, a model suggested, or words filled in. */
export const hasDefault = (part: Row): boolean => !!str(part.recommended) || (kindOf(part) === "model" && !!suggestedOf(part)) || (kindOf(part) === "text" && !!initialOf(part).trim());

/** Whether the answer a question stands at is still the asker's own: theirs to start with, nothing of the member's on it. */
export const askersOwn = (ask: string, q: QState): boolean => !q.skipped && !q.sendsNotes && hasDefault(q.part) && !chosenHere(ask, q.part);

export type GlanceState = "recommended" | "yours" | "open" | "optional" | "below" | "answered" | "none";

/** One question still open as a summary's row says it: the answer Send would give it now (written words cut to a line), and whose. */
export function glanceOf(ask: string, q: QState): { answer: string; state: GlanceState } {
  if (!q.value && !q.skipped) return { answer: readBack(q), state: q.part.required === false ? "optional" : "open" };
  const words = !q.skipped && !q.sendsNotes && q.value?.kind === "text" ? rowWords(str(q.value.text)) : readBack(q);
  return { answer: words, state: askersOwn(ask, q) ? "recommended" : "yours" };
}

/** What sending `n` answers says: that they are the asker's own recommendations, while none is the member's. */
export const sendLabel = (n: number, recommended: boolean): string => (recommended && n > 0 ? t("asks.gl.sendRecommended", { n }) : n === 1 ? t("asks.ques.send1") : t("asks.bundle.send", { n }));

/** Whether every answer that would be sent is still the asker's own. */
export const allAskers = (ask: string, qs: readonly QState[]): boolean => qs.every((q) => !q.value || askersOwn(ask, q));

/** What sending several answers says: that they are the asker's own recommendations, until the member picks any. */
export function sendWords(ask: string, qs: readonly QState[]): string {
  return sendLabel(qs.filter((q) => q.value).length, allAskers(ask, qs));
}
