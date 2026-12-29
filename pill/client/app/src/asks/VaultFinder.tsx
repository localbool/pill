// Answering an ask from the vault (VUX-1): the finder stands open in the ask, its search first, the kinds beside it, then
// the items the hub lets this ask use, each told apart as Settings tells it (`VaultItem`). Those the ask most likely means
// come first under Suggested. Nothing is picked for the member but the very name the ask gave (`SecretPart`).
//
// It never pushes the question away nor holds a finger. On a desktop and a tablet the list is a few rows tall and scrolls,
// and hands the wheel on at its ends. On a phone it is no scroller at all: the likely few, then one press for the rest,
// which stand in the page itself; one picked folds it again, so what is sent and Send are in sight together.
//
// While this screen has the vault shut by a Vault password the hub gives names and kinds alone: the same rows with less
// under each, and it says so. Unlocked here, what Settings reads of an item is said of it here too (`SecretPart`).
//
// The keys are the search's: Up and Down walk the rows, Enter picks, Escape empties it.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { entryInTab } from "@pill/sync";
import type { VaultEntry, VaultTab } from "@pill/sync";
import { Ic } from "../ui";
import { watchStripBoxes } from "../kit/stripBoxes";
import { phone } from "../route";
import { isImeComposing } from "../kit/ime";
import { VaultItem } from "../settings/vaultItem";
import { nearest, suggest, vaultIndex } from "../settings/vaultFind";
import type { Wanted } from "../settings/vaultFind";
import { SAY } from "./secretWords";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

const KINDS = (): ReadonlyArray<{ id: VaultTab; name: string }> => [
  { id: "all", name: t("asks.find.all") },
  { id: "passwords", name: t("asks.find.passwords") },
  { id: "keys", name: t("asks.find.keys") },
  { id: "cards", name: t("asks.find.cards") },
];
/** Rows drawn with the letter typed, a few more than the list is tall; then as many again on nearing its end. */
const FIRST = 16;
const STEP = 40;
/** A phone's rows before the rest are asked for: with nothing likely, and of what a search found. */
const FEW = 4;

export interface VaultFinderProps {
  id: string;
  entries: VaultEntry[];
  ask: Wanted;
  /** The name picked, or "". */
  picked: string;
  onPick: (name: string) => void;
  busy: boolean;
  /** Names and kinds are all the hub gives now. */
  namesOnly: boolean;
  /** In a card, where room is short: no kinds, a shorter list. */
  inline?: boolean;
}

export function VaultFinder(props: VaultFinderProps): JSX.Element {
  const [query, setQuery] = createSignal("", { ownedWrite: true });
  const [kind, setKind] = createSignal<VaultTab>("all", { ownedWrite: true });
  const [lit, setLit] = createSignal(-1, { ownedWrite: true });
  const [shown, setShown] = createSignal(FIRST, { ownedWrite: true });
  const [rest, setRest] = createSignal(false, { ownedWrite: true });
  let list: HTMLDivElement | undefined;
  const index = createMemo(() => vaultIndex(props.entries));
  const said = createMemo(() => nearest(index(), query()));
  const counts = createMemo(() => {
    const n: Record<VaultTab, number> = { all: 0, passwords: 0, keys: 0, cards: 0 };
    for (const e of said()) (n.all++, n[e.kind === "password" ? "passwords" : e.kind === "card" ? "cards" : "keys"]++);
    return n;
  });
  const kinds = createMemo(() => KINDS().filter((k) => k.id === "all" || props.entries.some((e) => entryInTab(e, k.id))));
  const found = createMemo(() => said().filter((e) => entryInTab(e, kind())));
  const likely = createMemo(() => (query().trim() || kind() !== "all" ? [] : suggest(index().map((x) => x.e), props.ask)));
  const others = createMemo(() => found().filter((e) => !likely().some((s) => s.e.name === e.name)));
  /** A phone shows the few: what is picked from further down stays among them. */
  const few = () => phone() && !rest();
  const own = createMemo(() => (few() && props.picked && !likely().some((s) => s.e.name === props.picked) ? (others().find((e) => e.name === props.picked) ?? null) : null));
  const more = createMemo(() => {
    if (!few()) return others().slice(0, shown());
    const first = likely().length ? [] : others().slice(0, FEW);
    return own() && !first.includes(own()!) ? [own()!, ...first.slice(0, FEW - 1)] : first;
  });
  const rows = createMemo(() => [...likely().map((s) => s.e), ...more()]);
  createEffect(
    () => `${query()}\n${kind()}`,
    () => {
      setLit(query().trim() ? 0 : -1);
      setShown(FIRST);
      setRest(false);
      if (list) list.scrollTop = 0;
    },
  );
  /** Which of the list's ends have more past them: there its rows go out in the panel's tone, never at a hard cut. */
  const fade = () => {
    if (!list) return;
    const max = list.scrollHeight - list.clientHeight;
    list.dataset.fade = max <= 1 ? "" : list.scrollTop <= 1 ? "end" : list.scrollTop >= max - 1 ? "start" : "both";
  };
  let unwatch: (() => void) | undefined;
  let gone = false;
  onSettled(() => {
    if (gone || !list) return;
    unwatch = watchStripBoxes(list, fade);
    fade();
  });
  onCleanup(() => {
    gone = true;
    unwatch?.();
  });
  const pick = (e: VaultEntry) => {
    props.onPick(e.name);
    setRest(false);
  };
  const keys = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setLit((i) => Math.max(0, Math.min(rows().length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
      requestAnimationFrame(() => list?.querySelector("[data-lit]")?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const at = rows()[lit()];
      if (at && !props.busy) pick(at);
    } else if (e.key === "Escape" && query()) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    }
  };
  const Row = (p: { e: VaultEntry; i: number; tag?: string }) => (
    <button type="button" class="vfd-r" role="option" id={`${props.id}-o${p.i}`} tabindex={-1} aria-selected={props.picked === p.e.name ? "true" : "false"} data-name={p.e.name} data-lit={lit() === p.i ? "" : undefined} disabled={props.busy} onClick={() => pick(p.e)}>
      <VaultItem e={p.e} size={32} tag={p.tag} made />
      <Show when={props.picked === p.e.name}>
        <Ic i="i-check" class="u-ic vfd-ok" />
      </Show>
    </button>
  );
  return (
    <div class="vfd" data-inline={props.inline ? "" : undefined}>
      <div class="vfd-h">
        <label class="vfd-f">
          <Ic i="i-search" class="u-ic" />
          <input
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${props.id}-l`}
            aria-activedescendant={lit() >= 0 && rows()[lit()] ? `${props.id}-o${lit()}` : undefined}
            aria-label={t("asks.find.search")}
            placeholder={props.entries.length === 1 ? t("asks.find.search1") : t("asks.find.searchN", { n: props.entries.length })}
            value={query()}
            disabled={props.busy}
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            enterkeyhint="done"
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={keys}
          />
          <Show when={query() && (props.inline || kinds().length < 3)}>
            <span class="vfd-n num">{found().length}</span>
          </Show>
        </label>
        <Show when={!props.inline && kinds().length > 2}>
          <div class="vfd-k" role="group" aria-label={t("asks.fact.kind")}>
            {/* By its kind: the entries may change under the button in use, which keeps its place and the focus. */}
            <For each={kinds()} keyed={(k) => k.id}>
              {(k) => (
                <button type="button" class="vfd-kb" aria-pressed={kind() === k().id ? "true" : "false"} onClick={() => setKind(k().id)}>
                  <span>{k().name}</span>
                  <span class="num">{counts()[k().id]}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div
        class="vfd-l"
        id={`${props.id}-l`}
        role="listbox"
        aria-label={t("asks.w.vault")}
        ref={(el) => (list = el)}
        onScroll={(e) => {
          fade();
          const el = e.currentTarget;
          if (others().length > shown() && el.scrollHeight - el.scrollTop - el.clientHeight < 400) setShown((n) => n + STEP);
        }}
      >
        <Show when={likely().length}>
          <p class="vfd-g" role="presentation">
            {t("asks.suggested")}
          </p>
          <For each={likely()} keyed={(s) => s.e.name}>
            {(s, i) => <Row e={s().e} i={i()} tag={s().why || undefined} />}
          </For>
          <Show when={more().length}>
            <p class="vfd-g" role="presentation">
              {few() ? t("asks.find.picked") : t("asks.find.allItems")}
            </p>
          </Show>
        </Show>
        <For each={more()} keyed={(e) => e.name}>
          {(e, i) => <Row e={e()} i={likely().length + i()} />}
        </For>
        <Show when={!rows().length}>
          <p class="vfd-0">{query().trim() ? t("asks.find.none", { query: query().trim() }) : t("asks.nothingHere")}</p>
        </Show>
      </div>
      <Show when={phone() && (rest() || found().length > rows().length)}>
        <button type="button" class="vfd-all" aria-expanded={rest() ? "true" : "false"} onClick={() => setRest(!rest())}>
          <span>{rest() ? t("asks.find.fewer") : t("asks.find.showAll", { n: found().length })}</span>
          <Ic i="i-down" class="u-ic" />
        </button>
      </Show>
      <Show when={props.namesOnly}>
        <p class="vfd-w">
          <Ic i="i-lock" class="u-ic" />
          <span>{SAY.locked}</span>
          <span>{SAY.namesOnly}</span>
        </p>
      </Show>
    </div>
  );
}
