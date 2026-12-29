// The thread's Deliverables and files (Wave N13, waves/active #38323 §3.B): one press in the thread's head lists every
// deliverable it made, the charts, tables and views its replies drew, and the PDFs, pictures and files that went back
// and forth in it, newest first. It stands in the thread's one side region (`AssetsFrame`, ThreadLayout.tsx). A row
// opens what it lists as its own card or chip would; its trailing control brings its turn into sight. Counts, kinds and
// times are tokens in tabular figures, never sentences; no id is ever drawn.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic, now } from "../ui";
import { agoSaid } from "./agoSaid";
import { FILTER_FIELD_FROM, assetFilters, assetsLabel, filterAssets } from "./threadAssetsModel";
import type { Asset, AssetCategory, AssetFilter } from "./threadAssetsModel";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "./thread-ergonomics.css";

const ICON: Readonly<Record<AssetCategory, string>> = { deliverable: "i-doc", chart: "i-chart", pdf: "i-doc", image: "i-image", file: "i-clip" };
const iconOf = (a: Asset): string => (a.open.kind === "viz" && a.open.viz === "table" ? "i-tbl" : ICON[a.category]);

/**
 * The head's control: shown once the thread has anything to list, with how many. Its icon is not the phone's Lineage
 * control's (`i-layers`), so the two read apart in the same head.
 */
export function ThreadAssetsButton(props: { count: number; open: boolean; onPress: (e: MouseEvent) => void; ref?: (el: HTMLButtonElement) => void; controls?: string }): JSX.Element {
  return (
    <button
      type="button"
      class={props.open ? "ib te-ab on" : "ib te-ab"}
      ref={(el: HTMLButtonElement) => props.ref?.(el)}
      aria-label={assetsLabel(props.count)}
      aria-pressed={props.open ? "true" : "false"}
      aria-controls={props.open ? props.controls : undefined}
      title={t("thread.assets.title")}
      onClick={(e) => props.onPress(e)}
    >
      <Ic i="i-folder" />
      <span class="te-ab-n num" aria-hidden="true">
        {props.count}
      </span>
    </button>
  );
}

export interface ThreadAssetsDrawerProps {
  assets: readonly Asset[];
  onClose: () => void;
  onOpen: (a: Asset) => void;
  onJump: (a: Asset) => void;
  /** Whether the asset's turn is read in, so Jump to turn has somewhere to go. */
  canJump: (a: Asset) => boolean;
}

export function ThreadAssetsDrawer(props: ThreadAssetsDrawerProps): JSX.Element {
  const [filter, setFilter] = createSignal<AssetFilter>("all", { ownedWrite: true });
  const [query, setQuery] = createSignal("", { ownedWrite: true });
  const pills = createMemo(() => assetFilters(props.assets));
  // A pill whose category emptied (a file deleted) falls back to All.
  const shownFilter = () => (pills().some((p) => p.id === filter()) ? filter() : "all");
  const fieldOn = () => props.assets.length >= FILTER_FIELD_FROM;
  const rows = createMemo(() => filterAssets(props.assets, shownFilter(), fieldOn() ? query() : ""));
  return (
    <div class="lnp-in te-in">
      <div class="lnp-hd te-hd">
        <h2 class="lnp-t te-t" tabindex="-1">
          {t("thread.assets.title")}
        </h2>
        <button type="button" class="ib te-x" aria-label={t("thread.assets.closeAll")} title={t("thread.assets.close")} onClick={() => props.onClose()}>
          <Ic i="i-x" class="ic s" />
        </button>
      </div>
      <Show when={pills().length > 2}>
        <div class="te-fl" data-scroll-x="" role="toolbar" aria-label={t("thread.assets.show")}>
          <For each={pills()} keyed={(p) => p.id}>
            {(p) => (
              <button type="button" class="te-pill" aria-pressed={shownFilter() === p().id ? "true" : "false"} onClick={() => setFilter(p().id)}>
                <span>{p().label}</span>
                <span class="te-pill-n num">{p().count}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={fieldOn()}>
        <div class="te-qw">
          <Ic i="i-search" class="ic s te-qi" />
          <input class="te-q" type="search" placeholder={t("thread.assets.filter")} aria-label={t("thread.assets.filterAll")} spellcheck="false" autocorrect="off" autocomplete="off" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
        </div>
      </Show>
      <div class="lnp-bd te-bd">
        <Show when={rows().length > 0} fallback={<p class="te-none">{t("thread.assets.noMatches")}</p>}>
          <ul class="te-list" aria-label={t("thread.assets.title")}>
            <For each={rows()} keyed={(a) => a.key}>
              {(a) => (
                <li class="te-r" data-category={a().category}>
                  <button type="button" class="te-rb" title={a().name} onClick={() => props.onOpen(a())}>
                    <Ic i={iconOf(a())} class="ic s te-ri" />
                    <span class="te-rt">
                      <span class="te-rn one">{a().name}</span>
                      <span class="te-rm">
                        <span class="te-tk">{a().type}</span>
                        <For each={a().tokens}>{(t) => <span class="te-tk num">{t}</span>}</For>
                        <Show when={a().at > 0}>
                          <span class="te-tk te-ago num">{agoSaid(a().at, now())}</span>
                        </Show>
                      </span>
                    </span>
                  </button>
                  <Show when={props.canJump(a())}>
                    <button type="button" class="ib te-rj" aria-label={t("thread.assets.jumpNamed", { name: a().name })} title={t("thread.assets.jump")} onClick={() => props.onJump(a())}>
                      <Ic i="i-go" class="ic s" />
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  );
}
