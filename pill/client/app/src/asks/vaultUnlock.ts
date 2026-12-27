// The reading of a `vault_unlock` part (VP-2): the item by the name it is kept under, what it is used for and where, and
// why; and how it was answered. Names and words alone: no field of it ever holds a value. Pure.

import type { SecretKind } from "@pill/sync/vault";
import { clean } from "./preflightApproval";
import { actionWords, itemTitle } from "../secret-form/vaultWords";

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === "string" ? v : "");

export interface VaultUnlock {
  secret: string;
  /** Its own label, where the hub says one. */
  label: string;
  action: string;
  /** What the item is, as its use says it; "" where that says nothing (`use`). */
  kind: string;
  reason: string;
  target: string;
}

/** A use is of one kind of item alone (`VaultUnlockAction::of_kind`), so the item's kind is known with the vault shut. */
const KIND: Readonly<Record<string, string>> = { card_fill: "Card", login_fill: "Password", secret_env: "Secret" };

/** The same as the vault names a kind, for its mark. */
export const UNLOCK_KIND: Readonly<Record<string, SecretKind>> = { card_fill: "card", login_fill: "password", totp: "totp", secret_env: "api_key" };

export function readVaultUnlock(spec: unknown): VaultUnlock {
  const x = o(spec);
  const action = s(x.action) || "use";
  return { secret: clean(x.secret, 128), label: clean(x.label, 80) || clean(x.card_label, 80), action, kind: Object.hasOwn(KIND, action) ? KIND[action]! : "", reason: clean(x.reason, 200), target: clean(x.target, 253) };
}

/** What the item is called: its label, else its name as a title. */
export const unlockTitle = (x: { secret: string; label?: string }): string => x.label || itemTitle(x.secret);

/** The part's heading, wherever it is drawn. */
export const unlockHeading = (x: { secret: string; label?: string }): string => (x.secret ? `Unlock ${unlockTitle(x)}?` : "Unlock a vault item?");

/** How it was answered: unlocked for its one use, denied, or answered in words (which unlock nothing). */
export function unlockDone(answer: unknown): { state: "allowed" | "denied" | "words"; word: string } {
  const kind = s(o(o(answer).value).kind);
  if (kind === "yes") return { state: "allowed", word: "Allowed" };
  if (kind === "text") return { state: "words", word: "Answered in words" };
  return { state: "denied", word: "Denied" };
}

export { actionWords };
