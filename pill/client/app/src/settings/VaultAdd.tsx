// Adding one entry to the vault by hand (VC-3, VS-3R): its name, then the fields of its kind (`TypedSecretFields`: a
// card's, a password's, a one-time code's key, an API key), sealed and sent once (`secret.save`). The word an agent asks
// for it by is made from the name and shown under it; it is changed only by who wants to. The value typed is kept in its
// own field until the hub answers, then emptied; closing the sheet empties it too, at any time: an answer that comes
// after belongs to the sheet that closed, never to one opened since. A name kept already is never written over unasked.

import { Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { buildPayload, nameFromLabel, payloadText, secretNameOk } from "@pill/sync";
import type { SecretKind } from "@pill/sync";
import { send } from "../sync";
import { Ic, str } from "../ui";
import { Confirm, Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { toast } from "../kit/Toast";
import { TypedSecretFields } from "../secret-form/TypedSecretFields";
import type { TypedSecretHandle } from "../secret-form/TypedSecretFields";
import { plainWords } from "../shell/refusals";
import { NO_LINE, lineUp, refreshVault, vaultEntries } from "./vaultParts";
import { FieldWhy } from "./vaultForm";

const TITLES: Readonly<Partial<Record<SecretKind, { add: string; like: string }>>> = {
  password: { add: "Add password", like: "GitHub" },
  card: { add: "Add card", like: "Travel card" },
  api_key: { add: "Add API key", like: "Stripe API key" },
  totp: { add: "Add one-time code", like: "AWS root" },
};

/** The sheet that adds one entry of `kind`, open while it is given. */
export function AddSheet(props: { kind: SecretKind | null; onClose: () => void }): JSX.Element {
  const [label, setLabel] = createSignal("");
  const [name, setName] = createSignal("");
  const [named, setNamed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [why, setWhy] = createSignal("");
  const [labelWhy, setLabelWhy] = createSignal("");
  const [nameWhy, setNameWhy] = createSignal("");
  // What agents ask for it by is made from its name; the field to change it shows when asked for, or when it is wrong.
  const [naming, setNaming] = createSignal(false);
  // A name kept already, asked about before anything is sent: Replace it (`replace: true`), or keep it and rename.
  const [replacing, setReplacing] = createSignal("");
  let fields: TypedSecretHandle | undefined;
  const kindNow = (): SecretKind => props.kind ?? "password";
  const title = () => TITLES[kindNow()]?.add ?? "Add secret";
  const nameNow = () => (named() ? name() : nameFromLabel(label()));
  const reset = () => {
    fields?.wipe();
    setLabel("");
    setName("");
    setNamed(false);
    setWhy("");
    setNameWhy("");
    setLabelWhy("");
    setReplacing("");
    setNaming(false);
    setBusy(false);
  };
  // Which opening of the sheet an answer belongs to.
  let session = 0;
  const close = () => {
    session++;
    reset();
    props.onClose();
  };
  onCleanup(() => (session++, fields?.wipe()));
  const save = async (replace = false) => {
    if (busy()) return;
    setWhy("");
    setNameWhy("");
    setLabelWhy("");
    const n = nameNow().trim();
    const built = buildPayload(kindNow(), fields?.read() ?? {});
    if (!label().trim() && !n) setLabelWhy("Required");
    else if (!secretNameOk(n)) (setNaming(true), setNameWhy(n ? "Letters, digits and _ . - only" : "Required"));
    if (!built.ok) {
      fields?.show(built.problems);
      return;
    }
    if (!secretNameOk(n)) return;
    // A name kept already is never written over unasked: the fields stay as typed while the member decides.
    if (!replace && (vaultEntries() ?? []).some((e) => e.name === n)) {
      setReplacing(n);
      return;
    }
    setReplacing("");
    // `secret.save` is never kept in the device's outbox (`disk.ts` ALWAYS_SECRET): sent from memory, once. The fields
    // keep the value only until the hub answers: emptied when it is kept or refused, kept for a name taken meanwhile.
    // With the line down nothing is sent, now or later: what was typed stays.
    if (!lineUp()) return void setWhy(NO_LINE);
    const value = payloadText(built.payload);
    const mine = session;
    const called = label().trim() || n;
    setBusy(true);
    try {
      const a = await send("secret.save", { name: n, kind: kindNow(), ...(label().trim() ? { label: label().trim() } : {}), value, ...(replace ? { replace: true } : {}) }).answer;
      if (a.ok) {
        void refreshVault(true);
        // Closed while it was out: kept all the same, so it is said.
        if (mine !== session) return void toast({ text: `${called} saved` });
        close();
        return;
      }
      if (mine !== session) return;
      setBusy(false);
      const reason = str((a as { reason?: unknown }).reason);
      const rejected = str(((a as { rejected?: { why?: unknown } }).rejected ?? {}).why);
      if (/secret_exists/.test(`${reason} ${rejected}`)) {
        // Taken since the list was read: asked, with what was typed still in place.
        void refreshVault(true);
        setReplacing(n);
        return;
      }
      fields?.wipe();
      // The hub's refusal in plain words; a refusal typing again cannot change (not the owner's) says no more.
      setWhy(plainWords(reason, "Not saved") || "Not saved");
    } catch {
      if (mine !== session) return;
      setBusy(false);
      fields?.wipe();
      setWhy("Not sent. Enter it again.");
    }
  };
  return (
    <Sheet
      open={!!props.kind}
      title={title()}
      onClose={close}
      class="vt-add"
      initialFocus=".vt-add .vf-in"
      foot={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn kind="pri" aria-busy={busy() ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => void save()}>
            {busy() ? "Saving" : "Save"}
          </Btn>
        </>
      }
    >
      <form
        class="vt-add-f"
        novalidate
        autocomplete={props.kind === "card" ? "on" : "off"}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div class="u-field vf-f" data-state={labelWhy() ? "error" : undefined}>
          <label for="vt-label">Name</label>
          <div class="vf-box">
            <input id="vt-label" class="u-input vf-in" data-u-plain="" value={label()} maxlength={80} autocomplete="off" placeholder={TITLES[kindNow()]?.like ?? "Name"} readonly={busy()} aria-invalid={labelWhy() ? "true" : undefined} aria-describedby="vt-label-h" onInput={(e) => (setLabel(e.currentTarget.value), setLabelWhy(""))} />
          </div>
          <FieldWhy id="vt-label-h" why={labelWhy()} />
        </div>
        <Show
          when={naming()}
          fallback={
            <Show when={nameNow()}>
              <p class="vt-ref">
                <span>Agents ask for</span>
                <code>{nameNow()}</code>
                <Btn class="vt-ref-b" onClick={() => (setNaming(true), requestAnimationFrame(() => document.getElementById("vt-name")?.focus()))}>
                  Change
                </Btn>
              </p>
            </Show>
          }
        >
          <div class="u-field vf-f" data-state={nameWhy() ? "error" : undefined}>
            <label for="vt-name">Agents ask for</label>
            <div class="vf-box">
              <input
                id="vt-name"
                class="u-input mono vf-in"
                data-u-plain=""
                value={nameNow()}
                maxlength={128}
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                placeholder="TRAVEL_CARD"
                readonly={busy()}
                aria-invalid={nameWhy() ? "true" : undefined}
                aria-describedby="vt-name-h"
                onInput={(e) => (setNamed(true), setName(e.currentTarget.value), setNameWhy(""))}
              />
            </div>
            <FieldWhy id="vt-name-h" why={nameWhy()} />
          </div>
        </Show>
        <Show when={props.kind} keyed>
          {(k) => <TypedSecretFields kind={k} id="vt-add" busy={busy()} handleRef={(h) => (fields = h)} onEnter={() => void save()} />}
        </Show>
        <p class="u-note fault" role="alert" hidden={!why()}>
          <Ic i="i-fault" class="u-ic" />
          <span>{why()}</span>
        </p>
      </form>
      <Confirm
        open={!!replacing()}
        title={`Replace ${replacing()}?`}
        lead="The value kept under this name goes. Nothing can bring it back."
        ok="Replace"
        safe="Keep it"
        danger
        busy={busy()}
        onOk={() => void save(true)}
        onCancel={() => {
          setReplacing("");
          setNaming(true);
          requestAnimationFrame(() => document.getElementById("vt-name")?.focus());
        }}
      />
    </Sheet>
  );
}
