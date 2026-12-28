// Whether a Vault password locks the vault, for what reads an ask and knows no engine (`quick.ts`, `ownParts.ts`): a leaf,
// told by `settings/vaultLock.ts`, as `historyOffered.ts` is by `features.ts`. Until it is told, no.
//
// While it is on, a plain yes to a purchase on a vault card is refused by the hub: it takes the password with it
// (`vault.unlock_for_ask`), so such a part is answered by its own controls and never in passing.

import { createSignal } from "solid-js";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// Each model on the page says it (the app's, the Menu Bar's beside it): the latest one still there is asked. `rev` moves as
// one comes or goes, so what read through a model that is gone reads the one under it.
const locked: Array<() => boolean> = [];
const [rev, setRev] = createSignal(0, { ownedWrite: true });

/** Says how to ask whether a Vault password is on. Gives what takes it back: whoever said it before is asked again. */
export function vaultLockedBy(says: () => boolean): () => void {
  const entry = () => says();
  locked.push(entry);
  setRev((n) => n + 1);
  return () => {
    const at = locked.indexOf(entry);
    if (at < 0) return;
    locked.splice(at, 1);
    setRev((n) => n + 1);
  };
}
/** Whether a Vault password is on: read as it draws, so it follows the workspace's row. */
export const vaultLockOn = (): boolean => (rev(), (locked.length ? locked[locked.length - 1]! : () => false)());

/** What a row says of a part the Vault password answers, in its answer's place: it has no tick. */
export const UNLOCK_ROW = (): string => t("inbox.lease.vaultPassword");

/** A `vault_unlock` part: one item, unlocked for one use. */
export const isVaultUnlockPart = (part: unknown): boolean => s(o(o(part).spec).kind) === "vault_unlock";

/** What a row says of a card to save on file while no password is on: no tick either, its risk is read on the ask. */
export const CARD_SAVE_ROW = (): string => t("inbox.row.cardSave");

/** A `card_save` part: a vault card put on file with a merchant. */
export const isCardSavePart = (part: unknown): boolean => s(o(o(part).spec).kind) === "card_save";

/** A purchase on a vault card still to answer, while a Vault password is on; never one approved in Link, which has no vault card. */
export function isLockedSpendPart(part: unknown): boolean {
  const spec = o(o(part).spec);
  return s(spec.kind) === "spend" && !!s(spec.card) && !o(part).answer && vaultLockOn();
}

/** Whether a part's yes is the Vault password. */
export const takesVaultPassword = (part: unknown): boolean => isVaultUnlockPart(part) || isLockedSpendPart(part) || (isCardSavePart(part) && vaultLockOn());
