// `Include linked` in the Side Panel (Locked Option A): the threads linked to the origin that matched, grouped by how
// they are linked (`This thread`, `Parent`, `Child / Helper`, `Handoff`, `Past thread`), each with its matches as
// snippets, newest first. A press on a match in this thread steps onto it; one in another thread opens that thread in
// the main canvas with the search kept the origin's. Counts are tokens, never sentences.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../../ui";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/thread";
import { snippetParts, viewingDate } from "./model";
import type { FindHit, FoundThread } from "./model";
import type { ThreadSearch } from "./useThreadSearch";
import "./search.css";

/** Matches shown per thread before `N more`. */
const SHOWN = 4;

function Snippet(props: { hit: FindHit }): JSX.Element {
  return (
    <For each={snippetParts(props.hit.snippet, props.hit.snippet_matches)}>
      {(p) => (p.mark ? <mark class="tf-mk">{p.text}</mark> : <>{p.text}</>)}
    </For>
  );
}

function Found(props: { t: FoundThread; find: ThreadSearch; current: string | null }): JSX.Element {
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.t.hits : props.t.hits.slice(0, SHOWN));
  const more = () => props.t.hits.length - SHOWN;
  return (
    <li class="tf-pt" data-current={props.t.thread === props.current ? "" : undefined}>
      <div class="tf-pt-h">
        <span class="tf-pt-t one">{props.t.title || t("thread.search.untitled")}</span>
        <span class="u-chip num">{props.t.matches}</span>
      </div>
      <ul class="tf-ph-l">
        <For each={shown()} keyed={(h) => `${h.thread_id}:${h.seq}:${h.block}`}>
          {(h) => (
            <li>
              <button type="button" class="tf-ph" onClick={() => props.find.openHit(h())}>
                <span class="tf-ph-1">
                  <span class="tf-ph-s one">{h().speaker}</span>
                  <time class="tf-ph-at num">{viewingDate(h().at)}</time>
                </span>
                <span class="tf-ph-x">
                  <Snippet hit={h()} />
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
      <Show when={!all() && more() > 0}>
        <button type="button" class="lk tf-pt-more" onClick={() => setAll(true)}>
          <span class="num">{more()}</span> {t("thread.search.moreHits")}
        </button>
      </Show>
    </li>
  );
}

/** The matches grouped by how their threads are linked: the Side Panel's body, and a task's list in place. */
export function FoundList(props: { find: ThreadSearch; thread: string | null }): JSX.Element {
  const f = props.find;
  return (
    <Show
      when={f.groups().length > 0}
      fallback={<p class="tf-panel-nil">{!f.query().trim() ? t("thread.search.type") : f.busy() ? t("thread.search.finding") : f.failed() ? t("thread.search.findFailed") : t("thread.search.none")}</p>}
    >
      <For each={f.groups()} keyed={(g) => g.id}>
        {(g) => (
          <section class="tf-pg" aria-label={g().label}>
            <h3 class="lnb-h tf-pg-h">
              <span>{g().label}</span>
              <span class="num">{g().matches}</span>
            </h3>
            <ul class="tf-pl">
              <For each={g().threads} keyed={(t) => t.thread}>
                {(t) => <Found t={t()} find={f} current={props.thread} />}
              </For>
            </ul>
          </section>
        )}
      </For>
    </Show>
  );
}

export function SearchSidePanel(props: { find: ThreadSearch; thread: string | null; onClose: () => void; id?: string }): JSX.Element {
  const f = props.find;
  const threads = createMemo(() => f.groups().reduce((n, g) => n + g.threads.length, 0));
  const linkedCount = () => f.page()?.linked_thread_count ?? 0;
  return (
    <div class="lnp-in tf-panel" id={props.id} data-find-skip="">
      <div class="lnp-hd">
        <h2 class="lnp-t" tabindex="-1">
          {t("thread.search.results")}
        </h2>
        <Show when={f.page()}>
          <span class="tf-panel-n num">
            <span class="sr">{t("thread.search.matched", { n: String(threads()), all: String(linkedCount() + 1) })}</span>
            <span aria-hidden="true">{`${threads()} / ${linkedCount() + 1}${f.page()?.linked_truncated ? "+" : ""}`}</span>
          </span>
        </Show>
        <button type="button" class="u-ib" aria-label={t("thread.search.closeResults")} onClick={() => props.onClose()}>
          <Ic i="i-x" class="u-ic" />
        </button>
      </div>
      <div class="lnp-bd">
        <FoundList find={f} thread={props.thread} />
      </div>
    </div>
  );
}
