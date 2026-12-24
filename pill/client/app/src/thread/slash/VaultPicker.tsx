// The composer's `/vault` picker: what the vault holds, found by a few letters, one entry put into the words as a chip.
// The `/` list's own popover, on the composer's box, with a field of its own over the rows; its last row adds an entry
// (`openVaultAdd`), which goes in once saved. It reads what Settings' vault reads (`vaultEntries`, `secrets.list`):
// names, kinds and a card's last four, never what an entry holds.
//
// The keys are the field's: Up and Down walk the rows, Enter takes one, Escape closes and gives the words the focus back.

import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { Portal } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/solid/command";
import { Popover, PopoverContent } from "@ui-sdk/solid/popover";
import { KIND_NAMES, VAULT_PAGE, byTitle, cardMetaOf, entryTitle, filterEntries, searchIndex } from "@pill/sync";
import type { SecretKind, VaultEntry } from "@pill/sync";
import { Ic } from "../../ui";
import { Btn, Spin } from "../../kit/Button";
import { looksSecret } from "../../asks/secretGuard";
import { EntryMark } from "../../settings/vaultMarks";
import { refreshVault, useLineAway, useVaultOwner, vaultEntries, vaultFault } from "../../settings/vaultParts";
import { attachable } from "./vaultItems";

/** What the picker gives back: an entry by what names it. */
export interface PickedEntry {
  name: string;
  label: string;
  kind: SecretKind;
}

export interface VaultPickerProps {
  open: boolean;
  /** The composer's box, which it stands on. */
  anchor: () => HTMLElement | undefined;
  onPick: (e: PickedEntry) => void;
  /** Add an entry. `called`: what was looked for and not found, to name it by; empty otherwise. */
  onAdd: (called: string) => void;
  /** Let go of with nothing picked. `back`: by Escape, so the words take the focus; a press elsewhere keeps its own. */
  onClose: (back: boolean) => void;
}

/** The last row's value: no entry's name holds a space. */
const ADD = "add item";

export function VaultPicker(props: VaultPickerProps): JSX.Element {
  // On the screen, apart from the composer, as a quote's popover: its keys are never the field's, nor the form's.
  const screen = () => (document.querySelector(".bd > .scr") as HTMLElement | null) ?? document.body;
  return (
    <Show when={props.open}>
      <Portal mount={screen()}>
        <Picker {...props} />
      </Portal>
    </Show>
  );
}

function Picker(props: VaultPickerProps): JSX.Element {
  const [query, setQuery] = createSignal("");
  let box: HTMLElement | undefined;
  // What was read before shows at once; what the vault holds now takes its place.
  void refreshVault(true);
  const all = createMemo(() => attachable(vaultEntries()).sort(byTitle));
  const index = createMemo(() => searchIndex(all()));
  const found = createMemo(() => filterEntries(index(), query(), "all"));
  const loaded = () => vaultEntries() !== null;
  const away = useLineAway();
  const owner = useVaultOwner();
  /** In the rows' place, when there are none: why. */
  const state = (): "rows" | "none" | "fault" | "away" | "reading" => (loaded() ? (found().length ? "rows" : "none") : vaultFault() ? "fault" : away() ? "away" : "reading");
  const pick = (value: string) => {
    if (value === ADD) {
      // Never a value pasted in the wrong field: a name is kept, and shown, as it is.
      const sought = state() === "none" ? query().trim() : "";
      return props.onAdd(looksSecret(sought) ? "" : sought);
    }
    const e = all().find((x) => x.name === value);
    if (e) props.onPick({ name: e.name, label: entryTitle(e), kind: e.kind });
  };
  // The row Enter takes: the first found, until the member moves to another (a list read again leaves them there). Never
  // Add by default while the vault is still read: it stands alone then, and the first entry takes its place.
  const [lit, setLit] = createSignal<string | null>(null, { ownedWrite: true });
  let moved = false;
  let was = "";
  createEffect(
    () => ({ q: query(), reading: state() === "reading", rows: [...found().slice(0, VAULT_PAGE).map((e) => e.name), ...(owner() ? [ADD] : [])] }),
    ({ q, reading, rows }) => {
      if (q !== was) moved = false;
      was = q;
      const now = untrack(lit);
      if (moved && now !== null && rows.includes(now)) return;
      moved = false;
      setLit(reading ? null : (rows[0] ?? null));
    },
  );
  // Words typed start again at the top. Never returned: `scrollTo` gives a promise in current browsers, and what an
  // effect returns is its cleanup, called as the next letter is typed or the picker closes (Solid throws, and halts).
  createEffect(query, () => {
    void box?.querySelector<HTMLElement>(".vpk-s")?.scrollTo({ top: 0 });
  });
  return (
    <Popover
      open={true}
      onOpenChange={(open: boolean, details?: { reason?: string }) => {
        if (!open) props.onClose(details?.reason === "escape-key");
      }}
    >
      <PopoverContent
        class="mnp upop slp vpk"
        anchor={props.anchor()}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        initialFocus=".vpk-f input"
        finalFocus="none"
        aria-label="Attach from vault"
        ref={(el: HTMLElement) => {
          box = el;
          // Under a finger the popover takes the focus itself; the keys are up already (the `/` was typed), so the field has it.
          requestAnimationFrame(() => el.isConnected && el.querySelector<HTMLElement>(".vpk-f input")?.focus({ preventScroll: true }));
          // Escape closes at once, whatever is typed: heard before the field, which would only empty itself.
          el.addEventListener(
            "keydown",
            (e) => {
              if (e.key !== "Escape" || e.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              props.onClose(true);
            },
            true,
          );
        }}
      >
        <Command
          class="vpk-c"
          value={lit()}
          onValueChange={(v: string | null, details: { reason: string }) => {
            if (details.reason !== "list-navigation" && details.reason !== "item-hover") return;
            moved = true;
            setLit(v);
          }}
          query={query()}
          onQueryChange={(q: string) => setQuery(q)}
          filter={() => true}
          onAction={(v: string) => pick(v)}
        >
          <div class="vpk-f">
            <span class="vpk-m">
              <Ic i="i-search" class="ic s" />
            </span>
            <CommandInput aria-label="Search vault" placeholder="Search vault" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" />
            <Show when={found().length > VAULT_PAGE}>
              <span class="vpk-n num">{`${VAULT_PAGE} of ${found().length}`}</span>
            </Show>
          </div>
          <CommandList class="vpk-l" aria-label="Vault">
            <div class="vpk-s" role="presentation">
              <Show when={state() === "rows"}>
                <For each={found().slice(0, VAULT_PAGE)} keyed={(e) => e.name}>
                  {(e) => <EntryRow e={e()} />}
                </For>
              </Show>
            </div>
            <Show when={owner()}>
              <CommandItem class="mni vpk-r vpk-add" value={ADD} label="Add item to vault">
                <span class="vpk-m">
                  <Ic i="i-plus" class="ic s" />
                </span>
                <span class="pkn">Add item to vault</span>
              </CommandItem>
            </Show>
          </CommandList>
          <Show when={state() !== "rows"}>
            <div class="vpk-x" data-vault={state()} role={state() === "fault" ? "alert" : "status"}>
              <Show when={state() === "reading"}>
                <Spin label="Reading vault" />
              </Show>
              <Show when={state() === "none"}>
                <span>{query().trim() ? "No match" : "Vault empty"}</span>
              </Show>
              <Show when={state() === "away"}>
                <span>Hub offline</span>
              </Show>
              <Show when={state() === "fault"}>
                <span>Vault unavailable</span>
                <Btn onClick={() => void refreshVault(true)}>Retry</Btn>
              </Show>
            </div>
          </Show>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** An entry: its mark, what it is called, then what it is in tokens: its kind, a card's end, the name asked for by. */
function EntryRow(props: { e: VaultEntry }): JSX.Element {
  const title = () => entryTitle(props.e);
  const last4 = () => (props.e.kind === "card" ? (cardMetaOf(props.e.meta)?.last4 ?? "") : "");
  return (
    <CommandItem class="mni vpk-r" value={props.e.name} label={title()} data-secret={props.e.name}>
      <EntryMark entry={props.e} size={28} />
      <span class="vpk-t">
        <span class="pkn">{title()}</span>
        <span class="vpk-k">
          <span>{KIND_NAMES[props.e.kind]}</span>
          <Show when={last4()}>
            <span class="num">{`•••• ${last4()}`}</span>
          </Show>
          <Show when={props.e.name !== title()}>
            <code>{props.e.name}</code>
          </Show>
        </span>
      </span>
    </CommandItem>
  );
}
