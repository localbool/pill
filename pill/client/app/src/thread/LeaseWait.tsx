// A running turn the hub holds until its harness's account is leased (`Thread.lease_wait`): at the thread's live end,
// in place of a silent Thinking. One of the thread's cards (as a helper, an ask, a changed-files row): an outline clock,
// `Antigravity quota limit` in the name weight with its live retry countdown at the line's end, the broker's words
// under it, then the facts, each in a column of its own (no mid-dot); a Stop in a column beside them where the thread
// has no composer.
// No border, shadow, fade or pulse.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { type LeaseWaitInfo, leaseCountdown, leaseReasonShown, leaseWaitMeta, leaseWaitTitle } from "./leaseWait";
import { useParked, whileShown } from "./parked";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";

/**
 * `stop`: the thread has no composer (a task, a helper, a routine's run), so its single Stop is here; one with a
 * composer stops from there, and none is drawn here. `stopping`: its interrupt is on the way.
 */
export function LeaseWait(props: { thread: string; wait: LeaseWaitInfo | null; stop?: boolean; stopping: boolean; onStop: () => void }): JSX.Element {
  // A clock of its own, each second, only while it is drawn and the page shows: the countdown is the one thing that
  // moves, and nothing ticks for a wait no one sees.
  const [at, setAt] = createSignal(Date.now(), { ownedWrite: true });
  let timer: ReturnType<typeof setInterval> | undefined;
  const halt = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const follow = () => {
    if (document.visibilityState === "hidden") return halt();
    setAt(Date.now());
    if (timer === undefined) timer = setInterval(() => setAt(Date.now()), 1000);
  };
  whileShown(useParked(), () => {
    document.addEventListener("visibilitychange", follow);
    follow();
    return () => {
      document.removeEventListener("visibilitychange", follow);
      halt();
    };
  });
  const id = () => `lsw-${props.thread}`;
  const countdown = () => leaseCountdown(props.wait, at());
  const reason = () => leaseReasonShown(props.wait);
  // The facts but the broker's words, which have a row of their own.
  const facts = () => {
    const all = leaseWaitMeta(props.wait, at());
    return reason() ? all.slice(0, -1) : all;
  };
  return (
    <section class="live in lsw" aria-labelledby={id()} data-lease={props.wait?.kind} data-stop={props.stop ? "" : undefined}>
      {/* The words, one column: the title row (clock, title, the one countdown, no copy of it for a screen reader to
          say twice), the broker's words under it on the text rail (two lines at most, whole on hover), then the facts. */}
      <div class="lsw-b">
        <div class="lsw-top">
          <span class="lsw-i" aria-hidden="true">
            <Ic i="i-clock" class="ic s" />
          </span>
          <span class="lsw-r" id={id()} role="status">
            {leaseWaitTitle(props.wait)}
          </span>
          <Show when={countdown()}>
            <span class="lsw-t num">{countdown()}</span>
          </Show>
        </div>
        <Show when={reason()}>
          <p class="lsw-why" title={reason()}>
            {reason()}
          </p>
        </Show>
        <Show when={facts().length > 0}>
          <p class="lsw-f">
            <For each={facts()}>{(fact) => <span class="lsw-k num">{fact}</span>}</For>
          </p>
        </Show>
      </div>
      {/* Stop, a column of its own beside the words: a 44px one never makes the title row taller. */}
      <Show when={props.stop}>
        <button type="button" class="btn lsw-stop" disabled={props.stopping} aria-busy={props.stopping ? "true" : undefined} onClick={() => props.onStop()}>
          {t(props.stopping ? "composer.box.stopping" : "composer.box.stop")}
        </button>
      </Show>
    </section>
  );
}
