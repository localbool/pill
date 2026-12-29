// Where a thread went on in another harness, model, effort, place or account (`EntryBody::Handoff`; NH-4): a quiet
// seam between turns, as a session divider is (`SessionDivider`, `.tdiv`). Folded, one line: where it went and how it was
// carried (`Pi DeepSeek v4.1 · Condensed`), on one line even on a phone. Pressed, one more quiet line under it, centred,
// with no box: where it came from, the context carried against the new window, whether the full history is kept, and
// the time (`From Codex GPT 6.3 Astra · 64K / 128K · Full history kept · 20:30`). Tokens, never sentences (owner rule).

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useRow } from "../sync";
import { Ic, clock, fullTime, isoTime, now, str } from "../ui";
import { RAW_ID } from "../shell/refusals";
import type { HandoffEndOf, HandoffTurn } from "./blocks";
import { seamDetail, seamLine, seamMode, seamTarget } from "./handoffHints";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";

/** The name a place or account end is known by, from its row; none for a model end, or one not known here. */
function useEndName(end: () => HandoffEndOf): () => { place?: string; account?: string } {
  const place = useRow("place", () => {
    const e = end();
    return e.kind === "place" ? e.place : null;
  });
  const account = useRow("account", () => {
    const e = end();
    return e.kind === "account" ? e.account : null;
  });
  const named = (r: Row | null | undefined, raw: string) => str(r?.name) || (RAW_ID.test(raw) ? "" : raw);
  return () => {
    const e = end();
    if (e.kind === "place") return { place: named(place(), e.place) };
    if (e.kind === "account") return { account: named(account(), e.account) };
    return {};
  };
}

/** The line's divider, held to the token after it so a wrapped line never ends on it. */
const Dot = () => (
  <span class="hseam-d" aria-hidden="true">
    ·
  </span>
);

/**
 * `open` and `onToggle` are the pane's (`ThreadPane`'s `openHandoffs`), as a run of work's and a system line's are: the
 * row pressed stays where it is on screen as it opens (`keepRowInPlace`), and it stays open as the list draws it again.
 */
export function HandoffSeam(props: { turn: HandoffTurn; open: boolean; onToggle: () => void }): JSX.Element {
  const open = () => props.open;
  const panel = () => `hseam-${props.turn.key}`;
  const from = useEndName(() => props.turn.from);
  const to = useEndName(() => props.turn.to);
  const at = () => props.turn.at;
  const detail = () => seamDetail(props.turn, { from: from(), to: to() });
  return (
    <div class="hseam" data-k={props.turn.key} data-state={props.turn.state} data-open={open() ? "" : undefined}>
      <div class="hseam-h">
        <span class="hseam-r" aria-hidden="true" />
        <button type="button" class="hseam-btn" aria-expanded={open() ? "true" : "false"} aria-controls={panel()} aria-label={t("thread.handoff.named", { line: seamLine(props.turn) })} onClick={() => props.onToggle()}>
          <span class="hseam-l">
            <span class="hseam-e">{seamTarget(props.turn)}</span>
            <Show when={seamMode(props.turn)}>
              {(mode) => (
                <span class="hseam-m">
                  <Dot />
                  {mode()}
                </span>
              )}
            </Show>
          </span>
          <Ic i="i-chev" class="ic s chv" />
        </button>
        <span class="hseam-r" aria-hidden="true" />
      </div>
      {/* Always there, hidden while folded: the button's `aria-controls` always names a panel that is in the page. */}
      <div class="hseam-p num" id={panel()} hidden={!open()}>
        <For each={detail()}>
          {(w, i) => (
            <span class="hseam-t" title={w}>
              <Show when={i() > 0}>
                <Dot />
              </Show>
              {w}
            </span>
          )}
        </For>
        <Show when={at() > 0}>
          <span class="hseam-t">
            <Dot />
            <time datetime={isoTime(at())} title={fullTime(at())}>
              {clock(at(), now())}
            </time>
          </span>
        </Show>
      </div>
    </div>
  );
}
