// A vault item as it is told apart from the rest (VUX-1), drawn the same wherever one is named: Settings' table on a phone
// and its panel, the ask that picks one, `/vault` in the composer, and the asks that name one (a lease, an unlock, a
// purchase's card). Its mark, what a person calls it, then whose or which it is as separate facts. Metadata alone.

import { For, Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { KIND_NAMES, PROVIDER_INFO, entryFacts, entryTitle, fromManager } from "@pill/sync";
import type { SecretKind, VaultEntry, VaultSource } from "@pill/sync";
import { Ic } from "../ui";
import { toast } from "../kit/Toast";
import { EntryMark, ManagerGlyph } from "./vaultMarks";
import { agentMade, namedEntry } from "./vaultParts";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { syncSaid } from "./syncSaid";

/** One fact under an item's name: `code`, the name agents ask for it by; `num`, figures. */
export interface ItemFact {
  text: string;
  code?: boolean;
  num?: boolean;
}

/** What stands under an item's name: a login's username and site, a card's number's end and date, a key's own name. */
export function itemFacts(e: VaultEntry): ItemFact[] {
  const f = entryFacts(e);
  const name: ItemFact[] = e.name !== entryTitle(e) ? [{ text: e.name, code: true }] : [];
  const both = (num: boolean): ItemFact[] => [e.kind === "card" ? syncSaid(f.account) : f.account, f.detail].filter(Boolean).map((text) => ({ text, num }));
  if (e.kind === "card" && f.account) return both(true);
  if (e.kind === "password" && (f.account || f.detail)) return both(false);
  if (e.kind === "totp" && f.account) return [{ text: f.account }];
  // Nothing more is known of it: what it is, then the name it is asked for by. A key's name says what it is.
  if (e.kind === "card" || e.kind === "password" || e.kind === "totp" || !name.length) return [{ text: syncSaid(KIND_NAMES[e.kind]) }, ...name];
  return name;
}

/** Who an item belongs to and which it is, in one line under its name. `made`: first, that an agent made it, where one did. */
export const ItemFacts = (props: { e: VaultEntry; made?: boolean }): JSX.Element => (
  <span class="vi-s">
    <Show when={props.made && agentMade(props.e)}>
      <span class="vi-made">{t("settingsInline.vaultList.agentCreated")}</span>
    </Show>
    <For each={itemFacts(props.e)}>{(f) => (f.code ? <code>{f.text}</code> : <span class={f.num ? "num" : undefined}>{f.text}</span>)}</For>
  </span>
);

/** An item's mark and its two lines. `tag`: a word beside its name (`Asked for`); `made` as `ItemFacts`'. What holds it lays the two in a row. */
export function VaultItem(props: { e: VaultEntry; size?: 28 | 32 | 36; tag?: string; made?: boolean }): JSX.Element {
  return (
    <>
      <EntryMark entry={props.e} size={props.size ?? 28} />
      <span class="vi">
        <span class="vi-n">
          <span class="vi-t">{entryTitle(props.e)}</span>
          <Show when={props.tag}>
            <span class="vi-tag">{props.tag}</span>
          </Show>
        </span>
        <ItemFacts e={props.e} made={props.made} />
      </span>
    </>
  );
}

/** The item an ask names (a purchase's card, one to unlock), as the vault has it where this screen may say so (`namedEntry`). */
export const AskItem = (props: { name: string; kind: SecretKind; label?: string }): JSX.Element => (
  <span class="vi-row" data-item={props.name}>
    <VaultItem e={namedEntry(props.name, props.kind, props.label)} size={32} />
  </span>
);

/** What an item from a password manager is said to come from: that source's own label, else the manager's name. */
export const sourceLabel = (e: Pick<VaultEntry, "source_id" | "provider">, sources: readonly VaultSource[]): string => sources.find((s) => s.id === e.source_id)?.label ?? (e.provider ? PROVIDER_INFO[e.provider].name : "");

/** The manager an item came from, by its mark alone: nothing for the owner's own. */
export const FromMark = (props: { e: VaultEntry; sources: readonly VaultSource[] }): JSX.Element => (
  <Show when={fromManager(props.e) && props.e.provider}>
    <span class="vi-from" title={sourceLabel(props.e, props.sources)}>
      <ManagerGlyph provider={props.e.provider!} />
      <span class="u-sr">{sourceLabel(props.e, props.sources)}</span>
    </span>
  </Show>
);

/** One press copies `text`: a pill that says so, or (`icon`) the mark alone. Said on itself for a moment, never in a toast. */
export function CopyBtn(props: { text: string; label: string; icon?: boolean }): JSX.Element {
  const [done, setDone] = createSignal(false, { ownedWrite: true });
  let one: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(one));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
    } catch {
      return void toast({ text: t("settingsInline.vaultItem.notCopied"), tone: "fault" });
    }
    setDone(true);
    clearTimeout(one);
    one = setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" class={props.icon ? "u-ib vi-copy" : "u-btn vi-copy"} aria-label={done() ? t("settingsInline.auth.copied") : props.label} title={props.label} onClick={() => void copy()}>
      <Ic i={done() ? "i-check" : "i-copy"} class="u-ic" />
      <Show when={!props.icon}>
        <span>{done() ? t("settingsInline.auth.copied") : t("settingsInline.form.copy")}</span>
      </Show>
    </button>
  );
}
