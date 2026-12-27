// An ask's `secret` part as the composer meets it: whether an ask still wants a secret, and the way words typed in a
// thread's composer move into the covered field of its open card (`SecretPart.tsx`), kept in memory alone. No card and
// no field here: the composer reads this on every screen, and a secret's card is drawn on few.

import type { Row } from "@pill/sync";
import { keyHolds } from "./secretNames";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const specOf = (p: Row) => (p.spec ?? {}) as Row;

/** Whether a part is a `secret` part. */
export const isSecretPart = (p: Row | null | undefined): boolean => str(specOf(p ?? {}).kind) === "secret";

/** Whether an ask has a `secret` part still to answer. */
export const hasOpenSecret = (ask: Row | null | undefined): boolean =>
  str(ask?.state) === "open" && ((ask?.parts as Row[] | undefined) ?? []).some((p) => isSecretPart(p) && !p.answer);

// ---- The way in from the thread's composer: an open card's field, by its thread ----

export type Fill = (text: string) => boolean;
const fills = new Map<string, Map<string, Fill>>();

/** A card's field takes words moved in from its thread's composer while it is open there. */
export function registerFill(thread: string, key: string, fill: Fill): () => void {
  let m = fills.get(thread);
  if (!m) fills.set(thread, (m = new Map()));
  m.set(key, fill);
  return () => {
    m?.delete(key);
    if (m && !m.size) fills.delete(thread);
  };
}

/**
 * Moves words typed in a thread's composer into the covered field of that thread's open secret card (the last drawn):
 * true when a field took them. Nothing is sent.
 */
export function fillSecretInThread(thread: string, text: string): boolean {
  const all = [...(fills.get(thread)?.values() ?? [])];
  for (const fill of all.reverse()) if (fill(text)) return true;
  return false;
}

/** Words moved from a thread's composer to an ask's page, by ask: taken by its open secret part once drawn (in memory). */
export const moved = new Map<string, string>();

/**
 * Hands words from a thread's composer to the ask's own page, where its secret part takes them into its covered field
 * as it is drawn: nothing is sent, nothing is written anywhere but memory.
 */
export function handOverToAsk(ask: string, text: string): void {
  moved.set(ask, text);
}

/**
 * Asks whose drawn secret part cannot save or use the asked name: no field to hand words to (in memory). Held by each
 * place drawing such a part, counted: an ask drawn twice (its card in a thread and its page) stays blocked until both
 * let go.
 */
export const blockedAsks = keyHolds();

/** Whether a drawn secret part of this ask has no field for words (its asked name blocked): the composer keeps them. */
export const secretAskBlocked = (ask: string): boolean => blockedAsks.has(ask);
