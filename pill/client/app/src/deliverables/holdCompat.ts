// Held edits on a hub that predates them (`#19158` P1-2). A client bundled into the phone app, or opened against an
// older hub, sends `hold_wake` (each save), `edits_from` ("Send updates to thread") and `return_edits` (an ask's
// answer); an older hub refuses each as an unknown field (`deny_unknown_fields`). Such a refusal is taken once: the
// command is sent again without them, and the hub is known not to hold edits for the rest of the session on that line
// (no field is sent again, and no edits are offered: that hub told the thread of every save already).
//
// Pure but for one signal, so it is tested with no page.

import { createSignal } from "solid-js";
import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

/** The fields an older hub does not know. */
export const HOLD_FIELDS = ["hold_wake", "edits_from", "return_edits"] as const;

/** The field a refusal names as unknown, when it is one of `HOLD_FIELDS`; else null. */
export function unknownHoldField(reason: string): string | null {
  const m = /unknown field [`'"]?(hold_wake|edits_from|return_edits)[`'"]?/i.exec(reason);
  return m ? m[1]! : null;
}

/**
 * A command's arguments without the fields an older hub does not know; null when nothing is left to send (a batch of
 * edits alone: that hub woke the thread for each save already).
 */
export function withoutHoldFields(name: string, args: Record<string, unknown>): Record<string, unknown> | null {
  const has = HOLD_FIELDS.some((f) => f in args);
  if (!has) return args;
  const out: Record<string, unknown> = { ...args };
  for (const f of HOLD_FIELDS) delete out[f];
  if (/note_send_batch$/.test(name) && Array.isArray(out.notes) && out.notes.length === 0) return null;
  return out;
}

/** Whether the hub on this line holds edits: null not yet known, true once it took a field, false once it refused one. */
export interface HoldState {
  holds: () => boolean | null;
  set: (on: boolean) => void;
}

export function holdState(): HoldState {
  const [holds, setHolds] = createSignal<boolean | null>(null, { ownedWrite: true });
  return { holds, set: (on) => setHolds(on) };
}

/**
 * Sends a command through `send`, holding fields and all; on a hub that refuses one as unknown, once more without them
 * (and never with them again on this line). Resolves null when nothing was left to send.
 */
export async function sendHoldAware<T>(name: string, args: unknown, send: (name: string, args: unknown) => Promise<T>, state: HoldState): Promise<T | null> {
  const a = (args ?? {}) as Record<string, unknown>;
  const carries = HOLD_FIELDS.some((f) => f in a);
  if (!carries) return send(name, args);
  if (state.holds() === false) {
    const bare = withoutHoldFields(name, a);
    return bare ? send(name, bare) : null;
  }
  try {
    const out = await send(name, a);
    state.set(true);
    return out;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!unknownHoldField(reason)) throw e;
    state.set(false);
    const bare = withoutHoldFields(name, a);
    return bare ? send(name, bare) : null;
  }
}

// ------------------------------------------------------------------------------------- a batch's own words

// The steer words with "Send" (`text` on `deliverable.note_send_batch`, DL-2C follow-up R2): one message, one wake.
// A hub that predates it refuses the field as unknown (`deny_unknown_fields`): the batch goes again without it, that
// hub is not sent it again on this line, and the output says so (`TEXT_UNSENT`) so the words go on their own instead,
// never lost.

/** Set on a batch's output when its `text` did not go with it: the caller sends the words on their own. */
export const TEXT_UNSENT = "text_unsent";

/** Whether a refusal of `name` says `text` is a field the hub does not know. */
export function unknownTextField(name: string, reason: string): boolean {
  return /note_send_batch$/.test(name) && /unknown field [`'"]?text\b[`'"]?/i.test(reason);
}

/** Whether the hub on this line takes a batch's `text`: null not yet known. */
export interface TextState {
  takes: () => boolean | null;
  set: (on: boolean) => void;
}

export function textState(): TextState {
  let takes: boolean | null = null;
  return { takes: () => takes, set: (on) => void (takes = on) };
}

/** Whether a command's output says its `text` did not go (`TEXT_UNSENT`), or nothing was sent at all. */
export function textUnsent(out: unknown): boolean {
  return out === null || out === undefined || (typeof out === "object" && (out as Record<string, unknown>)[TEXT_UNSENT] === true);
}

/**
 * Sends a batch with its `text`; on a hub that refuses the field, once more without it (and never with it again on this
 * line), its output then marked `TEXT_UNSENT`. Any other command, or one with no `text`, is sent as it is.
 */
export async function sendTextAware(name: string, args: unknown, send: (name: string, args: unknown) => Promise<unknown>, state: TextState): Promise<unknown> {
  const a = (args ?? {}) as Record<string, unknown>;
  if (!/note_send_batch$/.test(name) || !("text" in a)) return send(name, args);
  const bare = { ...a };
  delete bare.text;
  const unsent = (out: unknown) => (out && typeof out === "object" ? { ...(out as Record<string, unknown>), [TEXT_UNSENT]: true } : out);
  if (state.takes() === false) return unsent(await send(name, bare));
  try {
    const out = await send(name, a);
    if (out !== null && out !== undefined) state.set(true);
    return out;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!unknownTextField(name, reason)) throw e;
    state.set(false);
    return unsent(await send(name, bare));
  }
}

// ------------------------------------------------------------------------------------- a note's spoken mark

// Words spoken into a note, a reply or a draft's edit go marked (`voice` on `deliverable.note_add` and
// `deliverable.note_update`), never signed. A hub that predates the mark refuses the field as unknown
// (`deny_unknown_fields`): the command goes again without it, once, and that hub is not sent it again on this line. The
// words always go; only the mark is left behind (that hub keeps none).

/** Whether a refusal of `name` says `voice` is a field the hub does not know. */
export function unknownVoiceField(name: string, reason: string): boolean {
  return /note_(add|update)$/.test(name) && /unknown field [`'"]?voice\b[`'"]?/i.test(reason);
}

/** Whether the hub on this line takes a note's `voice`: null not yet known. */
export interface VoiceState {
  takes: () => boolean | null;
  set: (on: boolean) => void;
}

export function voiceState(): VoiceState {
  let takes: boolean | null = null;
  return { takes: () => takes, set: (on) => void (takes = on) };
}

/**
 * Sends a note with its `voice`; on a hub that refuses the field, once more without it (and never with it again on this
 * line). Any other command, or one with no `voice`, is sent as it is; any other refusal is the caller's.
 */
export async function sendVoiceAware<T>(name: string, args: unknown, send: (name: string, args: unknown) => Promise<T>, state: VoiceState): Promise<T> {
  const a = (args ?? {}) as Record<string, unknown>;
  if (!/note_(add|update)$/.test(name) || !("voice" in a)) return send(name, args);
  const bare = { ...a };
  delete bare.voice;
  if (state.takes() === false) return send(name, bare);
  try {
    const out = await send(name, a);
    state.set(true);
    return out;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!unknownVoiceField(name, reason)) throw e;
    state.set(false);
    return send(name, bare);
  }
}

// ------------------------------------------------------------------------------------- a batch's replies

// Replies the member queued on sent notes go in the same batch as the drafts, the edits and the words
// (`replies` on `deliverable.note_send_batch` and `deliverable.answer_review`): ONE event, ONE wake, a resolved thread
// reopened with its reply in that same event. A hub that predates the field refuses it as unknown: each reply is then
// written on its own (`deliverable.note_update { note, reply }`, a reopen first as `status: "open"`), and the batch
// goes again without them, once, never with them again on this line. A batch that held nothing but replies is done
// once they are written.

/** One reply in a batch, as the hub reads it (`NoteBatchReply`). */
export interface BatchReply {
  note: string;
  body: string;
  voice?: boolean;
  reopen?: boolean;
  /** Kept files and references the reply carries (`files`, `refs`), as a reply of its own. */
  files?: string[];
  refs?: Array<{ kind: string; id: string }>;
}

/** Whether a refusal of `name` says `replies` is a field the hub does not know. */
export function unknownRepliesField(name: string, reason: string): boolean {
  return /(note_send_batch|answer_review)$/.test(name) && /unknown field [`'"]?replies\b[`'"]?/i.test(reason);
}

/** Whether the hub on this line takes a batch's `replies`: null not yet known. */
export interface RepliesState {
  takes: () => boolean | null;
  set: (on: boolean) => void;
}

export function repliesState(): RepliesState {
  let takes: boolean | null = null;
  return { takes: () => takes, set: (on) => void (takes = on) };
}

/** Whether a batch without its replies still carries something to send: drafts, edits or words. */
export function batchHasMore(name: string, args: Record<string, unknown>): boolean {
  if (/answer_review$/.test(name)) return (Array.isArray(args.attached_note_ids) && args.attached_note_ids.length > 0) || typeof args.edited_revision === "string" || args.return_edits === true;
  return (Array.isArray(args.notes) && args.notes.length > 0) || typeof args.edits_from === "string" || (typeof args.text === "string" && args.text.trim() !== "");
}

/** Told of each reply an older hub took on its own (`replyQueue.ts::replyWritten`): set once by the queue. */
let replyWrittenHook: (note: string, body: string) => void = () => undefined;
export function setReplyWrittenHook(fn: (note: string, body: string) => void): void {
  replyWrittenHook = fn;
}

/**
 * Sends a batch with its `replies`; on a hub that refuses the field, each reply on its own and then the batch without
 * them (when anything is left), and never with them again on this line. Any other command, or a batch with no
 * replies, is sent as it is.
 */
export async function sendRepliesAware(
  name: string,
  args: unknown,
  send: (name: string, args: unknown) => Promise<unknown>,
  state: RepliesState,
  // Each reply the fallback wrote, as the hub took it: it leaves its queue at once, so a later failure in the same send
  // (another reply, the batch itself) never has it posted again on a retry.
  onWritten: (note: string, body: string) => void = replyWrittenHook,
): Promise<unknown> {
  const a = (args ?? {}) as Record<string, unknown>;
  const replies = Array.isArray(a.replies) ? (a.replies as BatchReply[]) : [];
  if (!/(note_send_batch|answer_review)$/.test(name) || replies.length === 0) return send(name, args);
  const one = async () => {
    // No hub takes files or references on a reply without taking a batch's replies: said in plain words before
    // anything is written, never a reopen or a plain reply left behind with what it carried dropped.
    if (replies.some((r) => r.files?.length || r.refs?.length)) throw new Error(attachUntaken());
    for (const r of replies) {
      if (r.reopen) await send("deliverable.note_update", { note: r.note, status: "open" });
      await send("deliverable.note_update", { note: r.note, reply: r.body, ...(r.voice ? { voice: true } : {}) });
      onWritten(r.note, r.body);
    }
    const bare = { ...a };
    delete bare.replies;
    return batchHasMore(name, bare) ? send(name, bare) : {};
  };
  if (state.takes() === false) return one();
  try {
    const out = await send(name, a);
    state.set(true);
    return out;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    // A hub that takes a batch's replies but not what they carry: said in plain words, never sent again without them.
    if (replies.some((r) => r.files?.length || r.refs?.length) && unknownAttachField(name, reason)) throw new Error(attachUntaken());
    if (!unknownRepliesField(name, reason)) throw e;
    state.set(false);
    return one();
  }
}

// ------------------------------------------------------------------------------------- whole threads on a notes read

// A notes read asks for whole threads (`include_replies`, `note`). An older hub reads with plain serde and IGNORES the
// fields (no `deny_unknown_fields` on reads): it never refuses them, so support is told only by the page itself. A hub
// that honours `include_replies` says it back (`"include_replies": true`); a page without it, or with a note that counts
// replies but carries none, is an older hub's, and the caller keeps its short reads for reply bodies.

/** Whether the hub on this line reads notes whole: null until a read with `include_replies` says. */
export interface ThreadingState {
  takes: () => boolean | null;
  set: (on: boolean) => void;
}

export function threadingState(): ThreadingState {
  let takes: boolean | null = null;
  return { takes: () => takes, set: (on) => void (takes = on) };
}

/** Whether a page read with `include_replies` was read whole: its own word for it, and no note's replies left out. */
export function pageThreaded(page: unknown): boolean {
  if (!page || typeof page !== "object") return false;
  const p = page as { include_replies?: unknown; notes?: unknown };
  if (p.include_replies !== true) return false;
  const notes = Array.isArray(p.notes) ? (p.notes as Array<{ reply_count?: unknown; replies?: unknown }>) : [];
  return !notes.some((n) => typeof n.reply_count === "number" && n.reply_count > 0 && !Array.isArray(n.replies));
}

/** Whether a refusal says `include_replies` or `note` is a field the hub does not know (a hub that refuses them). */
export function unknownThreadingField(reason: string): boolean {
  return /unknown field [`'"]?(include_replies|note)\b[`'"]?/i.test(reason);
}

/**
 * Reads notes, asking for whole threads where `args` does: the page decides whether the hub honoured it
 * (`pageThreaded`), never a refusal alone. On this line, once a hub said no, the fields are left out of later reads.
 */
export async function readNotesThreadAware<T>(args: Record<string, unknown>, read: (args: Record<string, unknown>) => Promise<T>, state: ThreadingState): Promise<T> {
  const asks = args.include_replies === true;
  const threads = asks || args.note !== undefined;
  const bare = () => {
    const b = { ...args };
    delete b.include_replies;
    delete b.note;
    return b;
  };
  if (!threads) return read(args);
  if (state.takes() === false) return read(bare());
  try {
    const out = await read(args);
    if (asks) state.set(pageThreaded(out));
    return out;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!unknownThreadingField(reason)) throw e;
    state.set(false);
    return read(bare());
  }
}

// ------------------------------------------------------------------------------------- a note's attachments

// Files and references on a note, a reply or a draft's edit (`files` and `refs` on `deliverable.note_add` and
// `deliverable.note_update`). Unlike the fields above, nothing is sent again without them: a note that carries a file
// and goes without it would say less than the member wrote. A hub that predates them refuses the field as unknown
// (`deny_unknown_fields`); that refusal is said in plain words, and the note, its words and its attachments stay where
// they were written. Empty lists are never sent (an older hub takes a typed note as it always did), but for a draft's
// edit that took its last file or reference off (`[]` clears them).

/** Said when the hub on this line does not take files or references on a note. */
export const attachUntaken = (): string => t("deliverables.refused.attachments");

/**
 * Whether a refusal of `name` says `files`, `refs` or `stored` is a field the hub does not know: on a note or a reply,
 * or on a batch's replies (`note_send_batch`, `answer_review`).
 */
export function unknownAttachField(name: string, reason: string): boolean {
  return /(note_(add|update)|note_send_batch|answer_review)$/.test(name) && /unknown field [`'"]?(files|refs|stored)\b[`'"]?/i.test(reason);
}

/**
 * A note's arguments with its empty `files` and `refs` left out, so an older hub takes a note that carries none.
 * `clear`: a draft's edit that took the last of them off, whose `[]` is kept (it is what clears them).
 */
export function withoutEmptyAttach<A extends Record<string, unknown>>(args: A, clear: { files?: boolean; refs?: boolean } = {}): A {
  const out: Record<string, unknown> = { ...args };
  for (const f of ["files", "refs"] as const) {
    const v = out[f];
    if (v === undefined) continue;
    if (!Array.isArray(v) || (v.length === 0 && !clear[f])) delete out[f];
  }
  // Never sent: the hub fills it from `files`.
  delete out.stored;
  return out as A;
}

/** Whether a note's arguments carry files or references (a `[]` that clears them too). */
export function carriesAttach(args: unknown): boolean {
  const a = (args ?? {}) as Record<string, unknown>;
  return Array.isArray(a.files) || Array.isArray(a.refs);
}

/**
 * Sends a note as it is; a hub that refuses its `files` or `refs` as unknown is said in plain words (`attachUntaken`),
 * never sent the note again without them. Any other refusal, or any other command, is the caller's as it was.
 */
export async function sendAttachAware<T>(name: string, args: unknown, send: (name: string, args: unknown) => Promise<T>): Promise<T> {
  try {
    return await send(name, args);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (carriesAttach(args) && unknownAttachField(name, reason)) throw new Error(attachUntaken());
    throw e;
  }
}
