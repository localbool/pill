// Replies typed on a notification to the assistant's In-app message: on a phone's lock screen (iOS
// `UNTextInputNotificationAction`, Android `RemoteInput`) or the desktop's banner. Each is kept on the device under an id
// chosen when it was typed (`clientMsgId`) until the hub has it, and is sent as `channel.in_app_send` under the command
// id `qr_<clientMsgId>`: sent again (a retry, a second drain, a page that loaded anew), the hub's record answers the
// first result and keeps it once. The same bounds are kept by `PushPayload.swift`, `PushPayload.kt` and the shells.

import type { QuickReply } from "./types";

/** The longest reply button label, in UTF-16 code units (as a quick-approve label). */
export const MAX_REPLY_LABEL = 64;
/** The longest reply field placeholder, in UTF-16 code units. */
export const MAX_REPLY_PLACEHOLDER = 128;
/** The longest In-app channel name a reply names, in UTF-16 code units. */
export const MAX_REPLY_CHANNEL = 64;
/** The longest reply kept on a device, in UTF-16 code units: a longer one is written in the app. */
export const MAX_REPLY_TEXT = 4000;
/** The most replies a device keeps waiting. */
export const MOST_REPLIES = 50;
/** A reply's own id: as the shells make it (`qr` and 32 hex), with room for a later form. */
export const CLIENT_MSG_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** The hub a reply was typed for, as a push registration names it. */
export const REPLY_HUB_ID = /^[\x21-\x7e]{1,128}$/;
/**
 * After a refusal that may pass (or no answer at all), how long until the replies waiting are handed again: doubled
 * after each further round that passes nothing, up to `REPLY_RETRY_MOST_MS` (a paused channel, a hub not set up or
 * signed out is not asked every 30 seconds for as long as it lasts).
 */
export const REPLY_RETRY_MS = 30_000;
/** The longest wait between two rounds of handing the replies again. */
export const REPLY_RETRY_MOST_MS = 300_000;

/** The wait before round `round` (1 for the first after a refusal) of handing the replies again. */
export function replyRetryMs(round: number): number {
  const n = Math.max(1, Math.floor(Number.isFinite(round) ? round : 1));
  return Math.min(REPLY_RETRY_MOST_MS, REPLY_RETRY_MS * 2 ** Math.min(n - 1, 16));
}

/**
 * Why the hub refused a command (`rejected.why`) that means a reply never goes as it is: it is malformed, names no
 * In-app channel of this member's, or its id was used for another command. Any other refusal may pass (the store
 * failed, the record is full, the channel is paused, signed out for now): the reply waits on the device, to be handed
 * again.
 */
const REFUSED_FOR_GOOD = new Set(["invalid", "not_found", "not_allowed", "members_only", "hub_only", "role_may_not", "id_reused", "not_yet", "unencodable", "too_large"]);

/** Whether a refusal (`rejected.why`) is for good: the reply is let go of and the person told. */
export function replyRefusedForGood(why: unknown): boolean {
  return typeof why === "string" && REFUSED_FOR_GOOD.has(why);
}

/**
 * The In-app channel a reply is sent on: non-empty, at most 64 units, no control character (C0, DEL, C1) and not only
 * spaces; else null, and no reply is offered (a name cut short or cleaned up would name another channel).
 */
export function replyChannel(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_REPLY_CHANNEL) return null;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(v) || /^ +$/.test(v)) return null;
  return v;
}

/** Words worth sending: something besides white space, at most `MAX_REPLY_TEXT` units. */
export function replyTextOk(text: unknown): text is string {
  return typeof text === "string" && text.trim().length > 0 && text.length <= MAX_REPLY_TEXT;
}

/** The command id a reply is sent under: the same each time it is sent. */
export function replyCommandId(clientMsgId: string): string {
  return `qr_${clientMsgId}`;
}

/** A new reply id, as the shells make one: `qr` and 32 lowercase hex characters. */
export function newClientMsgId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `qr${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Replies handed over by native code (`{ replies: [...] }`), each checked; anything malformed is dropped, and so is one
 * that does not say the hub it was typed for (it could go to whichever hub is paired now).
 */
export function checkReplies(v: unknown): QuickReply[] {
  if (!v || typeof v !== "object" || !Array.isArray((v as { replies?: unknown }).replies)) return [];
  const out: QuickReply[] = [];
  const seen = new Set<string>();
  for (const r of ((v as { replies: unknown[] }).replies).slice(0, MOST_REPLIES)) {
    if (!r || typeof r !== "object") continue;
    const { clientMsgId, channel, text, at, hubId } = r as Record<string, unknown>;
    if (typeof clientMsgId !== "string" || !CLIENT_MSG_ID.test(clientMsgId) || seen.has(clientMsgId)) continue;
    if (typeof hubId !== "string" || !REPLY_HUB_ID.test(hubId)) continue;
    const name = replyChannel(channel);
    if (name === null || !replyTextOk(text)) continue;
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0) continue;
    seen.add(clientMsgId);
    out.push({ clientMsgId, channel: name, text, at, hubId });
  }
  return out;
}

/**
 * When the chat is read up to once a reply is taken: when it was typed (`typedAt`, on the device's clock), put on the
 * hub's clock with the offset the hub's answer gives (`channel_in_app_sent`'s `at` against `now`, when it came), never
 * later than the hub took it. Never when it was taken: a reply that went late (behind the App lock, offline, retried)
 * must not mark read what the assistant said after it was typed. A replayed answer (`again`: its `at` is the first
 * send's) or one without an `at` reads the typed time as it is. Never negative.
 */
export function replyReadAt(typedAt: number, output: unknown, again: boolean, now: number): number {
  const typed = Math.max(0, Math.round(typedAt));
  const at = output && typeof output === "object" ? (output as { at?: unknown }).at : undefined;
  if (again || typeof at !== "number" || !Number.isFinite(at) || at < 0 || !Number.isFinite(now)) return typed;
  return Math.max(0, Math.min(at, Math.round(typedAt + (at - now))));
}
