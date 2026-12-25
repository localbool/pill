// The `secrets.pill.link` form that sets the Vault password for the first time (VP-2; wiki
// `security/vault-password-unlock`): the new password twice, then the recovery key, which the hub tells this page once
// and never again. The page is done only once its owner says it is saved; until then the browser asks before it goes.

import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { SecretIntakeError } from "@pill/sync/secretIntake";
import { Ic } from "./bits";
import { NewPasswordFields, RecoveryKey } from "./VaultPassword";
import type { NewPasswordHandle } from "./VaultPassword";
import { vaultRefusal } from "./vaultWords";

export function VaultPasswordSetupForm(props: {
  send: (password: string) => Promise<{ recoveryKey: string }>;
  /** The link is good no more: why, in a title's words. */
  onOver: (word: string) => void;
}): JSX.Element {
  let fields: NewPasswordHandle | undefined;
  let gone = false;
  const [busy, setBusy] = createSignal(false);
  const [filled, setFilled] = createSignal(false);
  const [why, setWhy] = createSignal("");
  // Sent, and no answer came: the hub may have set it all the same, and its key was told to nobody.
  const [unsure, setUnsure] = createSignal(false);
  const [key, setKey] = createSignal("");
  const [saved, setSaved] = createSignal(false);
  const [done, setDone] = createSignal(false);
  onCleanup(() => {
    gone = true;
    fields?.wipe();
    setKey("");
  });
  createEffect(
    () => !!key() && !done(),
    (holding) => {
      if (!holding) return;
      const ask = (e: BeforeUnloadEvent) => e.preventDefault();
      window.addEventListener("beforeunload", ask);
      return () => window.removeEventListener("beforeunload", ask);
    },
  );

  const go = async () => {
    if (busy()) return;
    const password = fields?.read() ?? null;
    if (password === null) return;
    fields?.wipe();
    setWhy("");
    setBusy(true);
    try {
      const { recoveryKey } = await props.send(password);
      if (!gone) setKey(recoveryKey);
    } catch (e) {
      if (gone) return;
      if (!(e instanceof SecretIntakeError) || !e.refused) setUnsure(true);
      else if (/on already/i.test(e.message)) props.onOver("Vault password is already on");
      else if (/expired|was used/i.test(e.message)) props.onOver("Link expired");
      else {
        const no = vaultRefusal(e.message);
        setWhy(no.why === "wait" ? no.words : "Not set. Enter it again");
      }
    } finally {
      if (!gone) setBusy(false);
    }
  };

  const focused = (el: HTMLElement) => requestAnimationFrame(() => el.isConnected && el.focus({ preventScroll: true }));
  return (
    <Show
      when={!unsure()}
      fallback={
        <section class="vf-card u-on-panel" data-state="fault" data-mode="vault_password_setup" aria-labelledby="vf-h">
          <h1 class="vf-t vf-fault" id="vf-h">
            <Ic i="i-fault" class="u-ic" />
            No answer from your hub
          </h1>
          <p class="vf-what">The password may be on. Check Vault in Pill's settings, and make a new recovery key there if it is.</p>
        </section>
      }
    >
      <Show
        when={!done()}
        fallback={
          <section class="vf-card u-on-panel" data-state="done" data-mode="vault_password_setup" aria-labelledby="vf-h" tabindex="-1" ref={focused}>
            <div class="vf-done-mk" aria-hidden="true">
              <Ic i="i-check" class="u-ic" />
            </div>
            <h1 class="vf-t" id="vf-h">
              Vault password on
            </h1>
          </section>
        }
      >
        <Show
          when={key()}
          fallback={
            <section class="vf-card u-on-panel" data-state="form" data-mode="vault_password_setup" aria-labelledby="vf-h">
              <h1 class="vf-t" id="vf-h">
                Set a Vault password
              </h1>
              <p class="vf-what">Agents will need it each time they use something in your vault.</p>
              <form
                class="vf-form"
                novalidate
                autocomplete="off"
                onSubmit={(e) => {
                  e.preventDefault();
                  void go();
                }}
              >
                <NewPasswordFields id="vf-np" busy={busy()} onFilled={setFilled} onEnter={() => void go()} handleRef={(h) => (fields = h)} />
                <p class="u-note fault vf-err" role="alert" hidden={!why()}>
                  <Ic i="i-fault" class="u-ic" />
                  <span>{why()}</span>
                </p>
                <div class="vf-acts vf-send">
                  <button type="submit" class="u-btn pri wide vpf-pri" aria-disabled={busy() || !filled() ? "true" : undefined} aria-busy={busy() ? "true" : undefined}>
                    <Ic i="i-lock" class="u-ic" />
                    <span>{busy() ? "Enabling" : "Enable Vault password"}</span>
                  </button>
                </div>
              </form>
            </section>
          }
        >
          <section class="vf-card u-on-panel" data-state="recovery" data-mode="vault_password_setup" aria-labelledby="vf-h" tabindex="-1" ref={focused}>
            <h1 class="vf-t" id="vf-h">
              Recovery key
            </h1>
            <RecoveryKey id="vf-rk" value={key()} saved={saved()} onSaved={setSaved} />
            <div class="vf-acts vf-send">
              <button
                type="button"
                class="u-btn pri wide vpf-pri"
                aria-disabled={saved() ? undefined : "true"}
                onClick={() => {
                  if (!saved()) return;
                  setDone(true);
                  setKey("");
                }}
              >
                <span>Done</span>
              </button>
            </div>
          </section>
        </Show>
      </Show>
    </Show>
  );
}
