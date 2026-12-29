// A window jumped to, away from the live tail (`Window.detached`, @pill/sync): a calm floating pill at the foot of the
// thread. What is on screen (`Viewing <date>`) reads as a quiet label; the way back (`Jump to latest`) is its own
// stepped pill with a trailing arrow, so status and action are told apart at a glance.

import { Show, createEffect, createMemo } from "solid-js";
import { announce } from "../../shell/Announcer";
import type { JSX } from "@solidjs/web";
import { Ic } from "../../ui";
import { viewingDate } from "./model";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/thread";
import "./search.css";

export function HistoricalJumpBanner(props: { detached: boolean; at: number; busy?: boolean; onLatest: () => void }): JSX.Element {
  const day = () => viewingDate(props.at);
  // Said once as the window leaves the live tail, through the app's announcer (never a live region by a button).
  const away = createMemo(() => props.detached);
  createEffect(away, (on, was) => {
    if (on && !was && day()) announce(t("thread.search.viewingDay", { day: day() }));
  });
  return (
    <Show when={props.detached}>
      <div class="tf-jump u-on-float" data-find-skip="">
        <Show when={day()}>
          <span class="tf-jump-d">
            {t("thread.search.viewing")} <span class="num">{day()}</span>
          </span>
        </Show>
        <button type="button" class="tf-jump-b" aria-busy={props.busy ? "true" : undefined} onClick={() => props.onLatest()}>
          {t("thread.search.latest")}
          <Ic i="i-down" class="u-ic" />
        </button>
      </div>
    </Show>
  );
}
