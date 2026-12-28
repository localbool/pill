// The Vault password in Settings (VP-2; wiki `security/vault-password-unlock/ui-ux-and-subpages`), all of it behind the
// hub's own word (`vaultPasswordOffered`):
//
// - `VaultGate`: in the vault's place while it is shut. It says that it is locked and takes the password; nothing of
//   what the vault holds, nor how much.
// - `VaultLockBtn`: beside the list's search: Lock in one press while a password is on, and the way to `VaultLockRows`
//   (whether one is on, and what is done about it), which never stand over the list.
// - `VaultLockSheets`: set it, change it, turn it off. They stand over the gate, never in what it shuts: the recovery key
//   is told once, and is not taken away by the vault locking under it.
// - `PausedRow`: over the grants that do nothing while a password is on.
//
// A password lives in its field alone (`secret-form/VaultPassword.tsx`), emptied as it is sent. The recovery key is held
// while its sheet shows it, and let go with it.

import { Show, createEffect, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useModel } from "../model";
import { beforeLeave } from "../route";
import { onHubSwitch } from "../shell/hubSwitch";
import { Btn, IconBtn } from "../kit/Button";
import { Sheet } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { Ic } from "../ui";
import { NewPasswordFields, ProofField, RecoveryKey } from "../secret-form/VaultPassword";
import type { NewPasswordHandle, ProofHandle } from "../secret-form/VaultPassword";
import { LPage } from "./DetailParts";
import { SwitchIn } from "./Form";
import { SetRow } from "./vaultForm";
import { allowChannelUnlock, changeVaultPassword, lockVault, setVaultPassword, turnOffVaultPassword, unlockVault, vaultLockOf, vaultLockOn } from "./vaultLock";
import { noLine, lineUp, useLineAway } from "./vaultParts";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

/** The three sheets, or none. */
export type LockSheet = "" | "set" | "change" | "off";

/**
 * Over a list of grants of which one or more does nothing while a Vault password is on (`when`): said once, on a line of
 * the list's own, never under each name. Each one that waits bears the pause's mark on its choice (`data-paused` on its
 * row, vault-password.css).
 */
export function PausedRow(props: { when: boolean }): JSX.Element {
  return (
    <Show when={props.when && vaultLockOn()}>
      <SetRow name={t("settings.vaultList.vaultPassword")} data={{ "data-vault": "paused" }}>
        <span class="vt-paused">
          <Ic i="i-pause" class="u-ic" />
          <span>{t("settings.vaultLockParts.alwaysAllowPaused")}</span>
        </span>
      </SetRow>
    </Show>
  );
}

/** In the vault's place while it is shut. */
export function VaultGate(): JSX.Element {
  let proof: ProofHandle | undefined;
  let gone = false;
  onCleanup(() => {
    gone = true;
    proof?.wipe();
  });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [filled, setFilled] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  // What was typed for one hub is not left in the field for the next.
  let session = 0;
  onCleanup(
    onHubSwitch(() => {
      session++;
      proof?.wipe();
      setWhy("");
      setBusy(false);
    }),
  );
  // The caret is in it at once where there are keys to type with; on a touch screen its keyboard waits to be asked for.
  onSettled(() => {
    if (matchMedia("(pointer: fine)").matches) requestAnimationFrame(() => !gone && proof?.focus());
  });
  const unlock = async () => {
    if (busy()) return;
    const typed = proof?.read();
    if (!typed) return void proof?.focus();
    // Never held to be sent later: what was typed stays, and nothing goes out.
    if (!lineUp()) return void setWhy(noLine());
    proof?.wipe();
    setWhy("");
    setBusy(true);
    const mine = session;
    const did = await unlockVault(typed);
    if (gone || mine !== session) return;
    setBusy(false);
    if (did.ok) return;
    setWhy(did.why);
    proof?.focus();
  };
  return (
    <LPage label={t("settingsInline.detail.vault")} wide>
      <section class="vt-gate" data-vault="gate" aria-labelledby="vt-gate-h">
        <span class="vt-gate-mk" aria-hidden="true">
          <Ic i="i-lock" class="u-ic" />
        </span>
        <h2 class="vt-gate-h" id="vt-gate-h">
          {t("settingsInline.vaultLockParts.vaultLocked")}
        </h2>
        <ProofField id="vt-gate-pw" busy={busy()} why={why()} onFilled={setFilled} onEdit={() => setWhy("")} onEnter={() => void unlock()} handleRef={(h) => (proof = h)}>
          <Btn kind="pri" class="vpf-go vpf-pri" aria-busy={busy() ? "true" : undefined} aria-disabled={busy() || !filled() ? "true" : undefined} onClick={() => void unlock()}>
            {busy() ? t("settings.vaultLockParts.unlocking") : t("settings.vaultLockParts.unlock")}
          </Btn>
        </ProofField>
      </section>
    </LPage>
  );
}

/** The setting's name, and whether it is on: a fact beside the name, apart from the presses at the row's end. */
const LockName = (props: { on: boolean }): JSX.Element => (
  <span class="vt-lock-n">
    <span>{t("settings.vaultLockParts.vaultPassword")}</span>
    <span class="u-chip vt-lock-s" data-on={props.on ? "" : undefined}>
      {props.on ? t("settings.places.on") : t("settingsInline.advancedWords.off")}
    </span>
  </span>
);

/** The vault's own settings, beside its search: Lock while a password is on, and the rows behind the gear. `onSheet`: set, change or turn off, whose sheet stands over the gate too, so this one makes way for it. */
export function VaultLockBtn(props: { onSheet: (sheet: LockSheet) => void }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Show when={vaultLockOn()}>
        <Btn icon="i-lock" class="vt-lock-b" aria-label={t("settings.vaultLockParts.lockVault")} onClick={lockVault}>
          {t("settings.vaultLockParts.lock")}
        </Btn>
      </Show>
      <IconBtn icon="i-gear" class="vt-gear" label={t("settings.vaultLockParts.vaultSettings")} onClick={() => setOpen(true)} />
      <Sheet open={open()} title={t("settings.vaultLockParts.vaultSettings")} onClose={() => setOpen(false)} class="vt-sets">
        <VaultLockRows onSheet={(sheet) => (setOpen(false), props.onSheet(sheet))} />
      </Sheet>
    </>
  );
}

/** Whether a Vault password is on, and what is done about it. */
export function VaultLockRows(props: { onSheet: (sheet: LockSheet) => void }): JSX.Element {
  const m = useModel();
  const allowed = () => vaultLockOf(m.workspace()).channels_may_unlock;
  // As pressed, until the workspace's row says so too.
  const [want, setWant] = createSignal<boolean | null>(null, { ownedWrite: true });
  createEffect(allowed, () => void setWant(null));
  const allow = async (on: boolean) => {
    setWant(on);
    const did = await allowChannelUnlock(on);
    if (did === true) return;
    setWant(null);
    toast({ text: did, tone: "fault" });
  };
  return (
    <ul class="us-rows vt-set vt-lock" data-vault="password">
      <Show
        when={vaultLockOn()}
        fallback={
          <SetRow name={<LockName on={false} />} data={{ "data-lock": "off" }}>
            <Btn onClick={() => props.onSheet("set")}>{t("settings.vaultLockParts.setPassword")}</Btn>
          </SetRow>
        }
      >
        <SetRow name={<LockName on />} data={{ "data-lock": "on" }}>
          <span class="vt-lock-a">
            <Btn kind="quiet" onClick={() => props.onSheet("change")}>
              {t("settings.settings.change")}
            </Btn>
            <Btn kind="quiet" onClick={() => props.onSheet("off")}>
              {t("settings.places.turnOff2")}
            </Btn>
            <Btn icon="i-lock" onClick={lockVault}>
              {t("settings.vaultLockParts.lock")}
            </Btn>
          </span>
        </SetRow>
        <SetRow name={t("settings.vaultLockParts.allowChannelUnlockLinks")} id="vt-lock-ch">
          <SwitchIn id="vt-lock-ch" checked={want() ?? allowed()} busy={want() !== null && want() !== allowed()} onChange={(on) => void allow(on)} />
        </SetRow>
      </Show>
    </ul>
  );
}

const TITLES: Readonly<Record<Exclude<LockSheet, "">, string>> = { get set() { return t("settings.vaultLockParts.setVaultPassword"); }, get change() { return t("settings.vaultLockParts.changeVaultPassword"); }, get off() { return t("settings.vaultLockParts.turnOffVaultPassword"); } };
const GO = (): Readonly<Record<Exclude<LockSheet, "">, readonly [string, string]>> => ({ set: [t("settings.vaultLockParts.setPassword"), t("settingsInline.form.setting")], change: [t("settings.settings.change"), t("settings.vaultLockParts.changing")], off: [t("settings.places.turnOff2"), t("settings.vaultLockParts.turningOff")] });

/** Said while a recovery key is on its way and the line is gone: the only time the sheet may be left before its answer. */
const KEY_CUT = () => t("settings.vaultLockParts.connectionDroppedWhileWaitingRecovery");

/** Setting the password, changing it, turning it off; and the recovery key, where one was made. */
export function VaultLockSheets(props: { sheet: LockSheet; onClose: () => void }): JSX.Element {
  let proof: ProofHandle | undefined;
  let next: NewPasswordHandle | undefined;
  let gone = false;
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [proofed, setProofed] = createSignal(false, { ownedWrite: true });
  const [typed, setTyped] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [proofWhy, setProofWhy] = createSignal("", { ownedWrite: true });
  const [rotate, setRotate] = createSignal(false, { ownedWrite: true });
  const [key, setKey] = createSignal("", { ownedWrite: true });
  const [saved, setSaved] = createSignal(false, { ownedWrite: true });
  const [unsaved, setUnsaved] = createSignal(false, { ownedWrite: true });
  const wipe = () => {
    proof?.wipe();
    next?.wipe();
  };
  // The change on its way, to give up on.
  let going: AbortController | undefined;
  onCleanup(() => {
    gone = true;
    going?.abort();
    wipe();
    setKey("");
  });
  // While the key stands unsaved the browser asks before the page goes: it is told to nobody else, and not again.
  createEffect(
    () => !!key(),
    (holding) => {
      if (!holding) return;
      const ask = (e: BeforeUnloadEvent) => e.preventDefault();
      window.addEventListener("beforeunload", ask);
      return () => window.removeEventListener("beforeunload", ask);
    },
  );
  const reset = () => {
    wipe();
    setWhy("");
    setProofWhy("");
    setRotate(false);
    setKey("");
    setSaved(false);
    setUnsaved(false);
    setProofed(false);
    setTyped(false);
  };
  const away = useLineAway();
  const close = () => {
    // Its answer may bring a key: the sheet waits for it, unless the line is gone and it says so (`KEY_CUT`). Left then,
    // the change is given up on here: what the hub still answers opens nothing, and a new key is made in Settings.
    if (busy()) {
      if (!cut()) return;
      session++;
      going?.abort();
      telling = false;
      setBusy(false);
    } else if (held()) return void setUnsaved(true);
    reset();
    props.onClose();
  };
  // Another hub's: its key, its fields and its answer still to come are nothing of the one shown now.
  let session = 0;
  let telling = false;
  onCleanup(
    onHubSwitch(() => {
      session++;
      going?.abort();
      telling = false;
      setBusy(false);
      reset();
      props.onClose();
    }),
  );
  // Back, a link, the sidebar: the screen is not left while the key stands unsaved, nor while the answer to come tells one.
  onCleanup(
    beforeLeave(() => {
      if (untrack(held)) setUnsaved(true);
      return !telling && !untrack(held);
    }),
  );
  const what = () => props.sheet || "set";
  /** A recovery key is on its way: the password being set, or changed with a new key. */
  const keyDue = () => busy() && (what() === "set" || (what() === "change" && rotate()));
  const cut = () => keyDue() && away();
  /** The recovery key stands told and not yet said to be saved: nothing on the sheet leaves it. */
  const held = () => !!key() && !saved();
  const ready = () => (what() === "set" || proofed()) && (what() === "off" || typed());

  const go = async () => {
    const doing = what();
    if (busy()) return;
    const by = doing === "set" ? null : (proof?.read() ?? null);
    if (doing !== "set" && !by) return void proof?.focus();
    const password = doing === "off" ? null : (next?.read() ?? null);
    if (doing !== "off" && password === null) return;
    if (!lineUp()) return void setWhy(noLine());
    const turning = rotate();
    // Out of the fields as the press is taken: a refusal asks for them again.
    wipe();
    setWhy("");
    setProofWhy("");
    setBusy(true);
    const mine = session;
    const { signal } = (going = new AbortController());
    telling = doing === "set" || (doing === "change" && turning);
    const did = doing === "set" ? await setVaultPassword(password!, signal) : doing === "change" ? await changeVaultPassword(by!, password!, turning, signal) : await turnOffVaultPassword(by!);
    if (gone || mine !== session) return;
    telling = false;
    setBusy(false);
    if (!did.ok) {
      if (did.wrong) {
        setProofWhy(did.why);
        proof?.focus();
      } else setWhy(did.why);
      return;
    }
    const told = "recoveryKey" in did ? (did.recoveryKey as string) : "";
    if (told) {
      setKey(told);
      // The press that brought it is gone with its form: the next one is Copy.
      return void requestAnimationFrame(() => document.querySelector<HTMLElement>(".vt-lk .vpf-copy")?.focus({ preventScroll: true }));
    }
    reset();
    props.onClose();
    toast({ text: doing === "off" ? t("settings.vaultLockParts.vaultPasswordOff") : t("settings.vaultLockParts.vaultPasswordChanged") });
  };

  return (
    <Sheet
      open={!!props.sheet}
      title={key() ? t("settings.vaultLockParts.recoveryKey") : TITLES[what()]}
      onClose={close}
      canDrag={() => (!busy() || cut()) && !held()}
      canClose={() => !held()}
      class={held() ? "vt-add vt-lk vt-lk-held" : "vt-add vt-lk"}
      initialFocus=".vt-lk .vpf-in"
      foot={
        <Show
          when={key()}
          fallback={
            <>
              <Btn aria-disabled={busy() && !cut() ? "true" : undefined} onClick={close}>
                {t("settingsInline.form.cancel")}
              </Btn>
              <Btn kind="pri" class="vpf-pri" aria-busy={busy() ? "true" : undefined} aria-disabled={busy() || !ready() ? "true" : undefined} onClick={() => void go()}>
                {GO()[what()][busy() ? 1 : 0]}
              </Btn>
            </>
          }
        >
          <Btn kind="pri" class="vpf-pri" aria-disabled={saved() ? undefined : "true"} onClick={close}>
            {t("settingsInline.form.done")}
          </Btn>
        </Show>
      }
    >
      <Show
        when={key()}
        fallback={
          <form
            class="vt-add-f vt-lk-f"
            novalidate
            autocomplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              void go();
            }}
          >
            <Show when={what() !== "change"}>
              <p class="vt-lk-l">{what() === "set" ? t("settings.vaultLockParts.agentsWillNeedEachTime") : t("settings.vaultLockParts.whateverSetAlwaysAllowUsed")}</p>
            </Show>
            <Show when={what() !== "set"}>
              <ProofField id="vt-lk-pw" label={what() === "change" ? t("settings.vaultLockParts.currentPassword") : undefined} busy={busy()} why={proofWhy()} onFilled={setProofed} onEdit={() => (setProofWhy(""), setWhy(""))} onEnter={() => (what() === "off" ? void go() : next?.focus())} handleRef={(h) => (proof = h)} />
            </Show>
            <Show when={what() !== "off"}>
              <NewPasswordFields id="vt-lk-np" busy={busy()} onFilled={setTyped} onEnter={() => void go()} handleRef={(h) => (next = h)} />
            </Show>
            <Show when={what() === "change"}>
              <ul class="us-rows vt-set">
                <SetRow name={t("settings.vaultLockParts.rotateRecoveryKey")} id="vt-lk-rk" line={rotate() ? t("settings.vaultLockParts.oneHaveStopsWorking") : undefined}>
                  <SwitchIn id="vt-lk-rk" checked={rotate()} disabled={busy()} onChange={setRotate} />
                </SetRow>
              </ul>
            </Show>
            <p class="u-note fault" role="alert" hidden={!why() && !cut()}>
              <Ic i="i-fault" class="u-ic" />
              <span>{cut() ? KEY_CUT() : why()}</span>
            </p>
          </form>
        }
      >
        <div class="vt-add-f vt-lk-f">
          <RecoveryKey id="vt-lk-key" value={key()} saved={saved()} onSaved={(on) => (setSaved(on), setUnsaved(false))} />
          <p class="u-note fault" role="alert" hidden={!unsaved()}>
            <Ic i="i-fault" class="u-ic" />
            <span>{t("settings.vaultLockParts.saveRecoveryKeyFirst")}</span>
          </p>
        </div>
      </Show>
    </Sheet>
  );
}
