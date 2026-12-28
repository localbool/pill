// One step of the wizard on the desktop (7.7): open, with its name, "N of 3" and its body; done, folded to one line
// with its result and "Change" until Done; or not started, its name alone in the quiet voice. The phone draws no
// step frame: one step is one screen, named in the bar (`ChannelSetup`). The actions' row (`Acts`) is the step's foot
// on the desktop and the kit's foot bar on the phone, which stays above the keyboard and the safe area.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn } from "../../kit/Button";
import { PhoneFoot } from "../../kit/PhoneFoot";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { stepCounter } from "./setupWords";
import type { StepView } from "./setupModel";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";

export function Step(props: { view: StepView; onChange: () => void; children?: JSX.Element }): JSX.Element {
  const v = () => props.view;
  return (
    <section class="uw-step" data-state={v().state === "not_started" ? "todo" : v().state} data-step={v().id} aria-label={v().label}>
      <Show when={v().state === "done"}>
        <div class="uw-step-d">
          <Ic i="i-check" class="u-ic uw-step-c" />
          <p class="uw-step-r">
            <span class="u-sr">{v().label.replace(/:.*$/, ": ")}</span>
            {v().result}
          </p>
          <Show when={v().change}>
            <Btn aria-label={v().changeName} class="uw-change" onClick={() => props.onChange()}>
              {t("assistant.change")}
            </Btn>
          </Show>
        </div>
      </Show>
      <Show when={v().state !== "done"}>
        <div class="uw-step-h">
          <h2 class="uw-step-t" tabindex={v().state === "open" ? -1 : undefined} data-uw-focus={v().state === "open" ? "step" : undefined}>
            <span class="u-sr">{t(v().state === "open" ? "assistant.set.srStep" : "assistant.set.srStepNot", { counter: stepCounter(v().id) })}{" "}</span>
            {v().heading}
          </h2>
          <span class="uw-step-n" aria-hidden="true">
            {stepCounter(v().id)}
          </span>
        </div>
        <Show when={v().state === "open"}>
          <div class="uw-step-b">{props.children}</div>
        </Show>
      </Show>
    </section>
  );
}

/**
 * A step's actions. Desktop: one row that starts on the column's edge, the primary first. Phone: the kit's foot bar
 * (K20), full-width 44px buttons, the primary first in reading order and last on screen, above the keyboard.
 */
export function Acts(props: { label?: string; children: JSX.Element }): JSX.Element {
  return (
    <Show when={phone()} fallback={<div class="uw-acts">{props.children}</div>}>
      <PhoneFoot label={props.label ?? t("assistant.set.actions")} class="uw-foot">
        {props.children}
      </PhoneFoot>
    </Show>
  );
}
