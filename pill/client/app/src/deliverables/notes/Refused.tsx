// What the hub refused, where the member is looking (Wave E2): a change to a note is drawn at once and taken back when
// the hub refuses it, so this says what did not happen, then why. One callout for Notes' foot (over the field) and the
// tray's: a flat tint of the fault over the ground (refused.css), its mark and its first words the fault's own
// colour, the reason in full ink. Dismiss puts it away; the next change does too.

import { Show } from "solid-js";
import { Ic } from "../../ui";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";
import "./refused.css";

export interface Refusal {
  /** What did not happen, in two or three words ("Note not discarded"); none for a field that can't be sent as it is. */
  what?: string;
  /** Why, in the hub's words made plain (`deliverableRefusalWords`). */
  why: string;
}

export function Refused(props: Refusal & { /** `keys`: put away from the keyboard, so the focus needs somewhere to go. */ onDismiss: (keys: boolean) => void }) {
  return (
    <div class="dlv-refused">
      <Ic i="i-fault" />
      <p class="dlv-refused-t" role="alert">
        <Show when={props.what}>
          <strong class="dlv-refused-what">{props.what}</strong>{" "}
        </Show>
        <span class="dlv-error">{props.why}</span>
      </p>
      <button type="button" class="dlv-refused-x" aria-label={t("deliverables.dismiss")} title={t("deliverables.dismiss")} onClick={(e) => props.onDismiss(e.detail === 0)}>
        <Ic i="i-x" />
      </button>
    </div>
  );
}
