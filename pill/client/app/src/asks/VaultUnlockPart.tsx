// One vault item unlocked for one use, with the Vault password (`PartSpec::VaultUnlock`, VP-2; wiki
// `security/vault-password-unlock/ui-ux-and-subpages`): what the item is, what it is used for and where, why; then the
// password (or the recovery key) with Unlock & Allow, or Deny. The yes is the password: `vault.unlock_for_ask` unlocks
// the one item for the asking thread and answers the part in one step, and the vault stays locked.
//
// `VaultAnswer` is that step alone, shared with a purchase on a vault card (`SpendApprovalPart.tsx`, `VaultSpendPart`),
// which it approves and unlocks the card for at once: nobody is asked twice.
//
// With the password turned off since it was asked, there is nothing to type: the yes is a plain one (Allow).
//
// What is typed lives in its field alone, emptied at the press whatever comes of it, and with the part. Unlocking is the
// workspace owner's (the hub refuses anyone else); any member can deny. No sentence for a state, no status dot, no
// mid-dot.

import { Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { status, useRows } from "../sync";
import { Btn, Chip } from "../kit";
import { Ic, str } from "../ui";
import { ProofField } from "../secret-form/VaultPassword";
import type { ProofHandle } from "../secret-form/VaultPassword";
import { actionWords } from "../secret-form/vaultWords";
import { AskedName, NO_LINE, lineUp, vaultLabel } from "../settings/vaultParts";
import { unlockForAsk, vaultLockOn } from "../settings/vaultLock";
import type { BeforeSend, EnsureActive } from "./AskCard";
import { expectRev } from "./expect";
import { release } from "./held";
import { Facts, answerOnce } from "./PreflightApprovalPart";
import type { Fact } from "./preflightApproval";
import { readVaultUnlock, unlockDone, unlockHeading, unlockTitle } from "./vaultUnlock";
import "../design/ni-p3-asks.css";

let drawn = 0;

export interface VaultAnswerProps {
  ask: Row;
  part: Row;
  /** The primary's words: Unlock & Allow, Unlock & Approve. */
  yes: string;
  live: boolean;
  trail?: JSX.Element;
  beforeSend?: BeforeSend;
  ensureActive?: EnsureActive;
}

/** The password, and the two answers. */
export function VaultAnswer(props: VaultAnswerProps): JSX.Element {
  const id = `vua-${++drawn}`;
  let proof: ProofHandle | undefined;
  let gone = false;
  onCleanup(() => {
    gone = true;
    proof?.wipe();
  });
  const [busy, setBusy] = createSignal<"" | "yes" | "no">("");
  const [filled, setFilled] = createSignal(false);
  const [why, setWhy] = createSignal("");
  // What was refused: the password (said under its field), or the answer (under the answers).
  const [at, setAt] = createSignal<"proof" | "acts">("acts");
  const members = useRows("member", () => ({ kind: "member" }));
  const owner = () => {
    const me = status()?.member;
    return !!me && members().some((m) => m.id === me && m.role === "owner");
  };
  const say = (words: string, where: "proof" | "acts") => {
    setAt(where);
    setWhy(words);
  };
  const go = async (yes: boolean, e: Event) => {
    if (busy()) return;
    const locked = vaultLockOn();
    const typed = yes && locked ? (proof?.read() ?? null) : null;
    if (yes && locked && !typed) return void proof?.focus();
    // Never held to be sent later: what was typed stays, and nothing goes out.
    if (yes && locked && !lineUp()) return say(NO_LINE, "proof");
    if (props.beforeSend && !props.beforeSend(e)) return;
    proof?.wipe();
    setWhy("");
    setBusy(yes ? "yes" : "no");
    const [ask, part] = [str(props.ask.id), str(props.part.id)];
    const first = (await props.ensureActive?.({ kind: yes ? "yes" : "no" })) || "";
    if (first) {
      if (gone) return;
      setBusy("");
      return say(first, "acts");
    }
    // Its own command is the owner's, while the vault is locked; any other answer is one like any part's.
    if (!locked || !owner()) {
      const no = await answerOnce(ask, part, { kind: yes ? "yes" : "no" });
      if (gone) return;
      setBusy("");
      if (no) say(no, "acts");
      return;
    }
    const did = await unlockForAsk(ask, part, typed ?? { deny: true }, expectRev(ask, part));
    if (did.ok) release(ask, part);
    if (gone) return;
    setBusy("");
    if (did.ok) return;
    say(did.why, yes ? "proof" : "acts");
    if (did.wrong) proof?.focus();
  };
  return (
    <>
      <Show when={props.live && owner() && vaultLockOn()}>
        <div class="vua" data-vault="unlock">
          <ProofField id={id} busy={!!busy()} why={at() === "proof" ? why() : ""} onFilled={setFilled} onEdit={() => at() === "proof" && setWhy("")} onEnter={() => void go(true, new Event("submit"))} handleRef={(h) => (proof = h)} />
        </div>
      </Show>
      <Show when={props.live || props.trail}>
        <div class="nip-acts">
          <Show when={props.live}>
            <Show when={owner()} fallback={<Chip icon="i-lock">Owner unlocks</Chip>}>
              <Btn kind="pri" class="vpf-pri" icon="i-lock" aria-busy={busy() === "yes" ? "true" : undefined} aria-disabled={busy() || (vaultLockOn() && !filled()) ? "true" : undefined} onClick={(e) => void go(true, e)}>
                {vaultLockOn() ? (busy() === "yes" ? "Unlocking" : props.yes) : busy() === "yes" ? "Allowing" : "Allow"}
              </Btn>
            </Show>
            <Btn kind="quiet" aria-busy={busy() === "no" ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={(e) => void go(false, e)}>
              {busy() === "no" ? "Denying" : "Deny"}
            </Btn>
          </Show>
          {props.trail}
        </div>
      </Show>
      <Show when={at() === "acts" && why()}>
        <p class="nip-why" role="alert">
          {why()}
        </p>
      </Show>
    </>
  );
}

export interface VaultUnlockPartProps extends Omit<VaultAnswerProps, "yes"> {
  /** Inside a card (a thread's, the Inbox's): its own row's way out (Discuss, Dismiss) beside the actions. */
  inline?: boolean;
}

export function VaultUnlockPart(props: VaultUnlockPartProps): JSX.Element {
  const x = createMemo(() => readVaultUnlock(props.part.spec));
  const answered = () => !!props.part.answer;
  const done = () => unlockDone(props.part.answer);
  // Its own label, where this screen has the vault unlocked and read or the hub says it; else its name as a title.
  const label = () => vaultLabel(x().secret) || x().label;
  const item = () => unlockTitle({ secret: x().secret, label: label() });
  /** Named here on a card, and where the asker gave a question of their own: elsewhere the heading over it says it (`Unlock X?`). */
  const named = () => !!props.inline || !!str(props.part.question).trim();
  const facts = createMemo((): Fact[] => {
    const f = (label: string, value: string): Fact | null => (value ? { label, value, tone: "normal" } : null);
    return [f("Used on", x().target), f("Reason", x().reason)].filter((v): v is Fact => !!v);
  });
  return (
    <section class={{ nip: true, "nip-sl": true, "nip-inl": !!props.inline, "u-on-panel": !!props.inline }} data-part={str(props.part.id)} data-kind="vault_unlock" data-state={answered() ? done().state : "open"} aria-label={unlockHeading({ secret: x().secret, label: label() })}>
      <div class="nip-who">
        <Show when={named()}>
          <span class="nip-item">
            <Ic i="i-key" class="ic s" />
            <strong class="nip-name">{item()}</strong>
          </span>
        </Show>
        <span class="nip-states">
          <Show when={x().kind}>{(k) => <Chip>{k()}</Chip>}</Show>
          <Show when={actionWords(x().action) !== x().kind && actionWords(x().action)}>{(w) => <Chip>{w()}</Chip>}</Show>
        </span>
        <Show when={!label()}>
          <AskedName name={x().secret} />
        </Show>
      </div>
      <Facts facts={facts()} />
      <Show
        when={!answered()}
        fallback={
          <>
            <p class="nip-done">
              <Chip icon={done().state === "allowed" ? "i-check" : undefined}>{done().word}</Chip>
              <Show when={done().state === "allowed" && vaultLockOn()}>
                <Chip icon="i-lock">Vault locked</Chip>
              </Show>
            </p>
            <Show when={props.trail}>
              <div class="nip-acts">{props.trail}</div>
            </Show>
          </>
        }
      >
        <VaultAnswer ask={props.ask} part={props.part} yes="Unlock & Allow" live={props.live} trail={props.trail} beforeSend={props.beforeSend} ensureActive={props.ensureActive} />
      </Show>
    </section>
  );
}
