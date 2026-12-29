// The reading of a `vault_unlock` part (VP-2): the item by the name it is kept under, what it is used for and where, and
// why; and how it was answered. Names and words alone: no field of it ever holds a value. Pure.

import type { SecretKind } from "@pill/sync/vault";
import { isSecretKind, kindName } from "./kindName";
import { clean } from "./preflightApproval";
import { actionWords, itemTitle } from "../secret-form/vaultWords";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === "string" ? v : "");

export interface VaultUnlock {
  secret: string;
  /** Its own label, where the hub says one. */
  label: string;
  action: string;
  /** What the item is, in a word: as the hub says it, else as its use does; "" where that says nothing (`use`). */
  kind: string;
  /** The same as the vault names a kind, for its mark. */
  secretKind: SecretKind;
  reason: string;
  target: string;
}

/**
 * What a use says of its item, from a hub that does not say the kind itself (`secret_kind`): a guess for `secret_env`, a
 * job's variable, which a login's password may be as well as a key.
 */
const KIND: Readonly<Record<string, string>> = { get card_fill() { return kindName("card"); }, get login_fill() { return kindName("password"); }, get secret_env() { return kindName("generic"); } };

/** The same, for its mark. */
const UNLOCK_KIND: Readonly<Record<string, SecretKind>> = { card_fill: "card", login_fill: "password", totp: "totp", secret_env: "api_key" };

export function readVaultUnlock(spec: unknown): VaultUnlock {
  const x = o(spec);
  const action = s(x.action) || "use";
  const said = s(x.secret_kind);
  // The hub's word where it is one this app knows; else what the use says.
  const [secretKind, kind]: [SecretKind, string] = isSecretKind(said)
    ? [said, kindName(said)]
    : [Object.hasOwn(UNLOCK_KIND, action) ? UNLOCK_KIND[action]! : "generic", Object.hasOwn(KIND, action) ? KIND[action]! : ""];
  return { secret: clean(x.secret, 128), label: clean(x.label, 80) || clean(x.card_label, 80), action, kind, secretKind, reason: clean(x.reason, 200), target: clean(x.target, 253) };
}

/** What the item is called: its label, else its name as a title. */
export const unlockTitle = (x: { secret: string; label?: string }): string => x.label || itemTitle(x.secret);

/** The part's heading, wherever it is drawn. */
export const unlockHeading = (x: { secret: string; label?: string }): string => (x.secret ? t("asks.unl.ask", { name: unlockTitle(x) }) : t("asks.unl.askOne"));

/** How it was answered: unlocked for its one use, denied, or answered in words (which unlock nothing). */
export function unlockDone(answer: unknown): { state: "allowed" | "denied" | "words"; word: string } {
  const kind = s(o(o(answer).value).kind);
  if (kind === "yes") return { state: "allowed", word: t("asks.unl.allowed") };
  if (kind === "text") return { state: "words", word: t("asks.unl.inWords") };
  return { state: "denied", word: t("asks.unl.denied") };
}

export { actionWords };
