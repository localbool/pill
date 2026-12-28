// The assistant's name as typed on the setup guide's assistant step, and saving it (`workspace.name_assistant`). Kept
// here, outside the step, so closing the guide can save a name typed and not saved yet, and hold the guide open on a
// refusal.

import { createSignal } from "solid-js";
import { send } from "../sync";
import { plainWords } from "../shell/refusals";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";

/**
 * The assistant's name, as typed and as the workspace carries it. Saved on Enter, on leaving the field, on Continue,
 * and before the guide closes: a refusal stays on screen beside the field with the name as typed, and holds the guide
 * open. A saved name stays in the field until the workspace carries it, so the field never flashes back.
 */
export const [draft, setDraft] = createSignal<string | null>(null, { ownedWrite: true });
export const [nameState, setNameState] = createSignal<"idle" | "saving" | "saved" | "failed">("idle", { ownedWrite: true });
export const [nameWhy, setNameWhy] = createSignal("", { ownedWrite: true });
let inflight: Promise<boolean> | null = null;
/** The name the workspace carries, as setup last read it (`useSetup` keeps it current while the guide is open). */
let carried = "";
/** The last name the hub took from here. */
let saved: string | null = null;
/**
 * The workspace carries this name now. A draft the hub already took is dropped once the workspace moves (to it, or on
 * past it, renamed by an agent, Settings or another device): it stays in the field until then, so it never flashes back.
 */
export function setCarried(name: string): void {
  carried = name;
  if (saved !== null && draft() !== null && draft()!.trim() === saved) setDraft(null);
}

/**
 * Saves the typed name; true once saved (or when nothing needed saving), false with the hub's words shown. Once the hub
 * takes it, the name is what the workspace carries and the draft is dropped (unless typed on since), so a later close
 * never sends it again over a rename made elsewhere. A name typed on while one was on its way is saved after it.
 */
export function saveName(): Promise<boolean> {
  if (inflight) return inflight.then((ok) => (ok && nameDirty() ? saveName() : ok));
  const v = (draft() ?? carried).trim();
  if (draft() === null || !v) {
    setDraft(null);
    return Promise.resolve(true);
  }
  if (v === carried) {
    setDraft(null);
    return Promise.resolve(true);
  }
  const sent = v;
  setNameState("saving");
  setNameWhy("");
  inflight = send("workspace.name_assistant", { name: sent })
    .answer.catch((e: unknown) => ({ ok: false, reason: e }) as const)
    .then((a) => {
      inflight = null;
      if (a.ok) {
        // Taken: never dirty again, even before the workspace's row says so.
        carried = sent;
        saved = sent;
        setNameState("saved");
        return true;
      }
      setNameWhy(plainWords((a as { reason?: unknown }).reason, t("onboarding.name.failed")));
      setNameState("failed");
      return false;
    });
  // Typed on while it was on its way: the newer name goes next.
  return inflight.then((ok) => (ok && nameDirty() ? saveName() : ok));
}
/** Whether a typed name waits to be saved. */
export const nameDirty = (): boolean => draft() !== null && draft()!.trim() !== "" && draft()!.trim() !== carried;

/** Forgets the typed name and how its save went: the guide closed, or started over. */
export function resetName(): void {
  saved = null;
  setDraft(null);
  setNameState("idle");
  setNameWhy("");
}
