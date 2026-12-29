// A pull request's live card outside its thread (NI-W2): in Inbox's list of notices, and on an ask that pins one. The
// thread's own card shell (`ue-card dlc`), named to a reader for what it is (Pull request, or a GitLab Merge request);
// its head holds a state word where it has one, and its Open, a quiet icon at the end of the card's first line. Then the
// pull request itself, drawn by its adapter in place and pressed where it is (Refresh, Open on <forge>, its files and
// checks): never a crop that opens the file, never one faded at its foot. The file opens once the card comes near the
// screen.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { DeliverableView, type DeliverableLoaded } from "../DeliverableView";
import { useNearViewport } from "../viewport";
import { Ic } from "../../ui";
import { CropWait } from "../../thread/DeliverableCard";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";
import "./pr-card.css";

export interface PrLiveCardProps {
  deliverable: string;
  /** The revision to show; null for the head (a live pull request). */
  rev: string | null;
  /** What the head says it is (`prCardWord`). */
  word: string;
  /** A state word beside it (`Rev 2, delivered`). */
  status?: string;
  /** Opens the deliverable whole (Beside, Expanded, or a notice's Focus). */
  onOpen?: () => void;
  onLoaded?: (l: DeliverableLoaded) => void;
  class?: string;
}

export function PrLiveCard(props: PrLiveCardProps): JSX.Element {
  const [crop, setCrop] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
  const near = useNearViewport(crop);
  return (
    <article class={["ue-card", "dlc", props.class ?? ""]} aria-label={props.word} data-deliverable={props.deliverable} data-pr="true">
      <header class="dlc-head">
        <span class="dlc-name">{props.word}</span>
        <Show when={props.status}>
          <span class="dlc-rev">{props.status}</span>
        </Show>
        <Show when={props.onOpen}>
          <button type="button" class="btn dlc-act" aria-label={t("deliverables.open")} title={t("deliverables.open")} onClick={() => props.onOpen?.()}>
            <Ic i="i-full" class="u-ic" />
          </button>
        </Show>
      </header>
      <div class="dlc-crop dlc-live" ref={(el) => setCrop(el)}>
        <div class="dlc-crop-in">
          <Show when={near()} fallback={<CropWait />}>
            <DeliverableView target={{ kind: "deliverable", id: props.deliverable }} rev={props.rev} placement="inline" onLoaded={props.onLoaded} />
          </Show>
        </div>
      </div>
    </article>
  );
}
