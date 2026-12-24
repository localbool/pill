// Step 2's line picker (7.7; 8.2): the account's lines, as `channel.check` found them, when its plugin names a line
// setting. One radio group: on the desktop one panel with the mark at the start and why a line cannot be picked at its
// end; on the phone rows of 56px (ruling 28) on the gutter, the number over what it is, the mark at the row's end, and
// a line that cannot be picked says why on its second line. A line in use, pending or suspended cannot be picked. The
// picked line fills the line setting and the channel's own address (`saveCommand`).

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn } from "../../kit/Button";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { Acts } from "./Step";
import type { SetupEvent, SetupState } from "./setupModel";
import { WORDS, acceptedText, addressWords, lineReason, lineSecond, noLine, pickable, pickerHeading } from "./setupWords";
import type { Checked, Entry } from "./setupWords";

export function LinePicker(props: { entry: Entry; state: SetupState; checked: Checked | null; dispatch: (ev: SetupEvent) => void; busy?: boolean; why?: string }): JSX.Element {
  let group: HTMLDivElement | undefined;
  const lines = () => props.state.lines;
  const none = () => !lines().some(pickable);
  const heading = () => pickerHeading(props.entry);
  // "Use this line" on a channel that exists (keys changed), "Continue" while it is new or moving provider.
  const go = () => (props.state.channel && !props.state.moving ? WORDS.useThisLine : WORDS.continue);
  const focusable = (address: string) => props.state.line === address || (!props.state.line && lines().find(pickable)?.address === address);
  const move = (step: number) => {
    const can = lines().filter(pickable);
    if (!can.length) return;
    const at = can.findIndex((l) => l.address === props.state.line);
    const next = can[(at + step + can.length) % can.length]!;
    props.dispatch({ t: "pick_line", address: next.address });
    requestAnimationFrame(() => group?.querySelector<HTMLElement>(`[data-uw-line="${CSS.escape(next.address)}"]`)?.focus());
  };
  return (
    <div class="uw-linep">
      <p class="uw-ok">
        <Ic i="i-check" class="u-ic" />
        <span>{acceptedText(props.entry, props.checked ?? { ok: true })}</span>
        <Show when={!phone() && !props.busy}>
          <Btn onClick={() => props.dispatch({ t: "change", step: "connect" })}>{WORDS.changeKeys}</Btn>
        </Show>
      </p>
      <h3 class="uw-h3" tabindex={-1} data-uw-focus="line" id="uw-line-h">
        {heading()}
      </h3>
      <div
        ref={(el) => (group = el)}
        class={phone() ? "uw-lines uw-rows" : "uw-lines u-panel u-on-panel"}
        role="radiogroup"
        aria-labelledby="uw-line-h"
        onKeyDown={(e) => {
          const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          move(step);
        }}
      >
        <For each={lines()}>
          {(l) => (
            <button
              type="button"
              class="uw-line"
              role="radio"
              data-uw-line={l.address}
              aria-checked={props.state.line === l.address ? "true" : "false"}
              aria-disabled={pickable(l) ? "false" : "true"}
              tabindex={focusable(l.address) ? 0 : -1}
              onClick={() => pickable(l) && props.dispatch({ t: "pick_line", address: l.address })}
            >
              <span class="uw-line-m" aria-hidden="true">
                <Ic i="i-check" class="u-ic" />
              </span>
              <span class="uw-line-t">
                <span class="uw-line-a">{addressWords(l.address)}</span>
                <span class="uw-line-s">{phone() && lineReason(l, props.entry) ? lineReason(l, props.entry) : lineSecond(l)}</span>
              </span>
              <Show when={!phone() && lineReason(l, props.entry)}>
                <span class="uw-line-w">{lineReason(l, props.entry)}</span>
              </Show>
            </button>
          )}
        </For>
      </div>
      <Show when={none()}>
        <p class="uw-fault" role="alert">
          <Ic i="i-warn" class="u-ic" />
          <span>{noLine(props.entry)}</span>
        </p>
      </Show>
      <Show when={props.why}>
        <p class="uw-fault" role="alert">
          <Ic i="i-warn" class="u-ic" />
          <span>{props.why}</span>
        </p>
      </Show>
      <Acts>
        <Btn kind="pri" disabled={none()} aria-busy={props.busy ? "true" : undefined} aria-disabled={props.busy ? "true" : undefined} onClick={() => !props.busy && props.dispatch({ t: "use_line" })}>
          {go()}
        </Btn>
        <Show when={props.state.changing && !props.busy}>
          <Btn kind="quiet" onClick={() => props.dispatch({ t: "keep_as_is" })}>
            {WORDS.keepAsItIs}
          </Btn>
        </Show>
      </Acts>
    </div>
  );
}
