// Whether a Vault password locks the vault, for what reads an ask and knows no engine (`quick.ts`, `ownParts.ts`): a leaf,
// told by `settings/vaultLock.ts`, as `historyOffered.ts` is by `features.ts`. Until it is told, no.
//
// While it is on, a plain yes to a purchase on a vault card is refused by the hub: it takes the password with it
// (`vault.unlock_for_ask`), so such a part is answered by its own controls and never in passing.

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

let on: () => boolean = () => false;
export const vaultLockedBy = (says: () => boolean): void => void (on = says);
/** Whether a Vault password is on: read as it draws, so it follows the workspace's row. */
export const vaultLockOn = (): boolean => on();

/** What a row says of a part the Vault password answers, in its answer's place: it has no tick. */
export const UNLOCK_ROW = "Vault password";

/** A `vault_unlock` part: one item, unlocked for one use. */
export const isVaultUnlockPart = (part: unknown): boolean => s(o(o(part).spec).kind) === "vault_unlock";

/** A purchase on a vault card still to answer, while a Vault password is on; never one approved in Link, which has no vault card. */
export function isLockedSpendPart(part: unknown): boolean {
  const spec = o(o(part).spec);
  return s(spec.kind) === "spend" && !!s(spec.card) && !o(part).answer && vaultLockOn();
}

/** Whether a part's yes is the Vault password. */
export const takesVaultPassword = (part: unknown): boolean => isVaultUnlockPart(part) || isLockedSpendPart(part);
