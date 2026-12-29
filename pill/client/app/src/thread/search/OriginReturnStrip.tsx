// The Origin Return Strip (Locked Option A): a linked thread is on screen and the search is still its origin's. Docked
// in the pane's flow under its head (as the offline bar is), never floating over the messages: at its start the way
// back, named by the origin's title; at its end the thread's place among those that matched and the steps between
// them (Alt+↑, Alt+↓), told apart from the Find bar's match steps by their `Thread` token.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../../ui";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/thread";
import type { ThreadSearch } from "./useThreadSearch";
import "./search.css";

export function OriginReturnStrip(props: { find: ThreadSearch }): JSX.Element {
  const f = props.find;
  return (
    <Show when={f.origin()}>
      {(o) => (
        <nav class="tf-strip" aria-label={t("thread.search.linkedThreads")} data-find-skip="">
          <button type="button" class="u-btn quiet tf-back" onClick={() => f.returnToOrigin()}>
            <Ic i="i-back" class="u-ic" />
            <span class="tf-back-t">
              {t("thread.search.returnTo")} <span class="tf-back-o">{o().title || t("thread.search.origin")}</span>
            </span>
          </button>
          <span class="tf-strip-n num">
            <span class="sr">{t("thread.search.threadOf", { at: String(f.threadPlace().at), of: String(f.threadPlace().of) })}</span>
            <span aria-hidden="true">{t("thread.search.threadAt", { at: String(f.threadPlace().at), of: String(f.threadPlace().of) })}</span>
          </span>
          <button type="button" class="u-ib tf-strip-b" aria-label={t("thread.search.previous")} title={t("thread.search.previousKey")} disabled={f.threadPlace().of < 2} onClick={() => f.stepThread(false)}>
            <Ic i="i-upc" class="u-ic" />
          </button>
          <button type="button" class="u-ib tf-strip-b" aria-label={t("thread.search.next")} title={t("thread.search.nextKey")} disabled={f.threadPlace().of < 2} onClick={() => f.stepThread(true)}>
            <Ic i="i-down" class="u-ic" />
          </button>
        </nav>
      )}
    </Show>
  );
}
