// The secret form's few words (VC-3): titles and tokens, never a sentence for a state.

import type { SecretKind } from "@pill/sync/vault";

/** The primary's word by kind. */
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
