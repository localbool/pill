// Adding one entry to the vault by hand (VC-3, VS-3R): its name, then the fields of its kind (`TypedSecretFields`: a
// card's, a password's, a one-time code's key, an API key), sealed and sent once (`secret.save`). The word an agent asks
// for it by is made from the name and shown under it; it is changed only by who wants to. The value typed is kept in its
// own field until the hub answers, then emptied; closing the sheet empties it too, at any time: an answer that comes
// after belongs to the sheet that closed, never to one opened since. A name kept already is never written over unasked.
//
// Settings opens it for one kind. Opened from anywhere else (`openVaultAdd`: the ⌘K palette, the composer's `/vault`),
// it stands over the screen shown and its kind is picked in it; from a composer, what was saved goes in there as a
// chip: its name, what it is called and its kind, and nothing of what it holds.

import { Show, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { buildPayload, nameFromLabel, payloadText, secretNameOk } from "@pill/sync";
import type { SecretKind } from "@pill/sync";
import { send } from "../sync";
import { Ic, str } from "../ui";
import { Confirm, Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { Seg } from "../kit/Field";
import { toast } from "../kit/Toast";
import { TypedSecretFields } from "../secret-form/TypedSecretFields";
import type { TypedSecretHandle } from "../secret-form/TypedSecretFields";
import { plainWords } from "../shell/refusals";
import { vaultChip } from "../thread/composerModel";
import type { ComposerHold } from "../thread/composerHold";
import { NO_LINE, lineUp, refreshVault, vaultEntries } from "./vaultParts";
import { FieldWhy } from "./vaultForm";

const TITLES: Readonly<Partial<Record<SecretKind, { add: string; like: string }>>> = {
  password: { add: "Add password", like: "GitHub" },
  card: { add: "Add card", like: "Travel card" },
  api_key: { add: "Add API key", like: "Stripe API key" },
  totp: { add: "Add one-time code", like: "AWS root" },
};

/** The kinds picked between, where the sheet was opened for none. */
const KINDS: ReadonlyArray<{ value: SecretKind; name: string }> = [
  { value: "password", name: "Password" },
  { value: "card", name: "Card" },
  { value: "api_key", name: "API key" },
  { value: "totp", name: "One-time code" },
];

/** An entry just saved, by what names it alone. */
export interface SavedEntry {
  name: string;
  label: string;
  kind: SecretKind;
}

export interface AddSheetProps {
  /** Open while it is given: the kind added, or (`pick`) the one it opens on. */
  kind: SecretKind | null;
  /** The kind is picked in the sheet. */
  pick?: boolean;
  /** What is saved goes into the composer it was opened from: said by its title. */
  attaches?: boolean;
  /** What it opens named, until the member types another. */
  called?: string;
  /** The hub took it, the sheet still open: told before `onClose`. */
  onSaved?: (saved: SavedEntry) => void;
  onClose: () => void;
}

/** The sheet that adds one entry of `kind`, open while it is given. */
export function AddSheet(props: AddSheetProps): JSX.Element {
  const [typed, setLabel] = createSignal<string | null>(null);
  const label = () => typed() ?? props.called ?? "";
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
  // The kind picked in the sheet (`pick`), until it closes.
  const [picked, setPicked] = createSignal<SecretKind | null>(null);
  const kindNow = (): SecretKind => (props.pick ? picked() : null) ?? props.kind ?? "password";
  const title = () => (props.pick ? "Add to vault" : (TITLES[kindNow()]?.add ?? "Add secret"));
  /** Another kind picked: its own fields, empty. What was typed in the last one's is emptied, never carried over. */
  const pickKind = (k: SecretKind) => {
    if (busy()) return;
    fields?.wipe();
    setWhy("");
    setPicked(k);
  };
  const nameNow = () => (named() ? name() : nameFromLabel(label()));
  const reset = () => {
    fields?.wipe();
    setLabel(null);
    setName("");
    setNamed(false);
    setWhy("");
    setNameWhy("");
    setLabelWhy("");
    setReplacing("");
    setNaming(false);
    setBusy(false);
    setPicked(null);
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
    const kind = kindNow();
    const built = buildPayload(kind, fields?.read() ?? {});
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
      const a = await send("secret.save", { name: n, kind, ...(label().trim() ? { label: label().trim() } : {}), value, ...(replace ? { replace: true } : {}) }).answer;
      if (a.ok) {
        void refreshVault(true);
        // Closed while it was out: kept all the same, so it is said.
        if (mine !== session) return void toast({ text: props.onSaved ? `${called} saved to vault` : `${called} saved` });
        props.onSaved?.({ name: n, label: called, kind });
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
      title={
        <Show when={props.attaches} fallback={title()}>
          <span class="vt-add-h">
            <span>{title()}</span>
            <span class="u-chip vt-att">
              <Ic i="i-clip" class="u-ic" />
              Attaches to composer
            </span>
          </span>
        </Show>
      }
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
        autocomplete={kindNow() === "card" ? "on" : "off"}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Show when={props.pick}>
          <Seg label="Kind" class="vt-seg vt-kinds" value={kindNow()} options={KINDS} onChange={pickKind} disabled={busy()} />
        </Show>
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
        <Show when={props.kind ? kindNow() : null} keyed>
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

// ---- Opened from anywhere (the ⌘K palette, the composer's /vault) ----

/** Open while set: with the composer it was opened from, or none, and what it opens named. */
const [asked, setAsked] = createSignal<{ hold: ComposerHold | null; called: string } | null>(null, { ownedWrite: true });

/**
 * Opens the sheet over the screen shown. `hold`: the composer what is saved goes into. Asked for again while it is open
 * (⌘K works over it), it stays as it was opened: what is typed in it, and the composer it goes into.
 */
export const openVaultAdd = (hold: ComposerHold | null, called = ""): void => void setAsked((now) => now ?? { hold, called });

/** The one sheet `openVaultAdd` opens, mounted by the app's frame. */
export function VaultAddHost(): JSX.Element {
  return (
    <AddSheet
      kind={asked() ? "password" : null}
      pick
      attaches={!!asked()?.hold}
      called={asked()?.called}
      onSaved={(e) => {
        // The chip in the words says it went in there; the toast, what was kept.
        untrack(asked)?.hold?.attach(vaultChip(e.name, e.label, e.kind));
        toast(`${e.label} saved to vault`);
      }}
      onClose={() => {
        const hold = untrack(asked)?.hold;
        setAsked(null);
        // The words, the caret where it was or after the chip.
        hold?.focus();
      }}
    />
  );
}
