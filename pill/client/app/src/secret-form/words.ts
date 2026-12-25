// The secret form's few words (VC-3): titles and tokens, never a sentence for a state.

import type { SecretKind } from "@pill/sync/vault";
import { TARGET_MOST } from "./assistant";

/** The `/secret` page's title where the hub gives none. */
export function addWord(kind: SecretKind): string {
  return { card: "Add a card", password: "Add a password", totp: "Add a setup key", api_key: "Add an API key", generic: "Add a secret", custom: "Add a secret" }[kind];
}

/**
 * The primary's word by kind on the `/secret` page: the page sends to the assistant its hub names, and keeps nothing.
 * With no name (an older hub) it says the hub; a name too long for a button is left to the band over the form, which
 * says it whole: never the hub under an assistant's name.
 */
export function sendWord(kind: SecretKind, target?: string | null): string {
  const what = { card: "card", password: "password", totp: "key", api_key: "API key", generic: "secret", custom: "secret" }[kind];
  const name = target?.trim() || "hub";
  return [...name].length <= TARGET_MOST ? `Send ${what} to ${name}` : `Send ${what}`;
}

/** The primary's word by kind in the app (a `secret` part), where the member's own hub saves it. */
export function saveWord(kind: SecretKind): string {
  return { card: "Save card", password: "Save password", totp: "Save key", api_key: "Save API key", generic: "Save secret", custom: "Save secret" }[kind];
}

/** The time a link has left, as a token: `14 min left`, `Expired`. */
export function expiresWords(at: number, now = Date.now()): string {
  const left = Math.floor((at - now) / 60_000);
  if (left < 0) return "Expired";
  if (left < 1) return "Under 1 min left";
  if (left < 60) return `${left} min left`;
  return `${Math.floor(left / 60)} h left`;
}
