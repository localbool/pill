// The secret form's few words (VC-3): titles and tokens, never a sentence for a state.

import { BRAND_NAMES, cardLabel } from "@pill/sync/vault";
import type { CardMeta, SecretKind } from "@pill/sync/vault";
import { TARGET_MOST } from "./assistant";
import { say } from "./say";
import type { Word } from "./say";

/** What a kind is called where it is asked for, sent and saved. */
const WHAT = { card: "card", password: "password", totp: "key", api_key: "apiKey", generic: "secret", custom: "secret" } as const satisfies Record<SecretKind, string>;

const KINDS: Readonly<Record<SecretKind, Word>> = { card: "kind.card", password: "kind.password", totp: "kind.code", api_key: "kind.apiKey", generic: "kind.secret", custom: "kind.custom" };
/** A kind in a word, as a chip says it (`KIND_NAMES`). */
export const kindWord = (kind: SecretKind): string => say(KINDS[kind]);

/** A card as `Visa 4242` (`cardLabel`), one of no known brand by the word for a card. */
export function cardWords(meta: Pick<CardMeta, "brand" | "last4">): string {
  if (meta.brand !== "card" && BRAND_NAMES[meta.brand]) return cardLabel(meta);
  return /^\d{4}$/.test(meta.last4 ?? "") ? say("cardEnding", { last4: meta.last4 }) : say("kind.card");
}

/** The `/secret` page's title where the hub gives none. */
export const addWord = (kind: SecretKind): string => say(`add.${WHAT[kind]}`);

/**
 * The primary's word by kind on the `/secret` page: the page sends to the assistant its hub names, and keeps nothing.
 * With no name (an older hub) it says the hub; a name too long for a button is left to the band over the form, which
 * says it whole: never the hub under an assistant's name.
 */
export function sendWord(kind: SecretKind, target?: string | null): string {
  const name = target?.trim() || say("hub.inSentence");
  return [...name].length <= TARGET_MOST ? say(`sendTo.${WHAT[kind]}`, { name }) : say(`send.${WHAT[kind]}`);
}

/** The primary's word by kind in the app (a `secret` part), where the member's own hub saves it. */
export const saveWord = (kind: SecretKind): string => say(`save.${WHAT[kind]}`);

/** The time a link has left, as a token: `14 min left`, `Expired`. */
export function expiresWords(at: number, now = Date.now()): string {
  const left = Math.floor((at - now) / 60_000);
  if (left < 0) return say("left.expired");
  if (left < 1) return say("left.underAMinute");
  if (left < 60) return say("left.minutes", { n: String(left) });
  return say("left.hours", { n: String(Math.floor(left / 60)) });
}

/**
 * A link that is over with nothing gone wrong: its words, and its quiet mark; any other end keeps the fault's own.
 * "Already handled" is never a check: the page is not told how it was answered.
 */
export const OVER = {
  handled: { word: "fault.handled", icon: "i-tip" },
  used: { word: "fault.used", icon: "i-tip" },
  expired: { word: "fault.expired", icon: "i-clock" },
  expiredOrUsed: { word: "fault.expiredOrUsed", icon: "i-clock" },
  cancelled: { word: "fault.cancelled", icon: "i-x" },
} as const satisfies Record<string, { word: Word; icon: string }>;
export type Over = keyof typeof OVER;

/** Why a link is good no more: one of those ends, or else what went wrong, in a title's words. */
export type LinkEnd = { over: Over } | { word: string };
