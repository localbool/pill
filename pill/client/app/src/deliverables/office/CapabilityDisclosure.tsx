// One calm icon when a file holds things the built-in editor keeps but does not edit (charts, pivot tables, macros,
// animations, a protected file…): it opens a short list of what is editable here and what is kept as it is. Its words
// ("View only", "Some parts view only") are its name and its tip, and head the list it opens; on a phone, where no tip
// shows, they stand beside the icon. Nothing is drawn when everything in the file is editable.

import { For, Show } from "solid-js";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import { Ic } from "../../ui";
import type { DisclosureItem } from "./officeOps";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export interface CapabilityDisclosureProps {
  items: readonly DisclosureItem[];
  /** The whole file opens read-only here (protected, encrypted): said first. */
  readOnlyWhy?: string | null;
}

/** The disclosure's words: its name, its tip and the head of its list. */
export function disclosureLabel(items: readonly DisclosureItem[], readOnlyWhy?: string | null): string | null {
  if (readOnlyWhy) return t("deliverables.grid.viewOnly");
  return items.length ? t("deliverables.office.somePartsViewOnly") : null;
}

export function CapabilityDisclosure(props: CapabilityDisclosureProps) {
  const label = () => disclosureLabel(props.items, props.readOnlyWhy);
  return (
    <Show when={label()}>
      {(word) => (
        <Popover>
          {/* What it says is view only, for the stylesheet: the file as a whole, or some parts of it. Its words may change. */}
          <PopoverTrigger class="dlv-tool is-icon dlv-cap-pill" data-cap-scope={props.readOnlyWhy ? "whole" : "partial"} aria-label={t("deliverables.office.canEditWhat", { word: word() })} title={word()}>
            <Ic i="i-eye" />
            {/* A finger gets no tip: on a phone the words stand beside the glyph (office.css). */}
            <span class="dlv-cap-word">{word()}</span>
          </PopoverTrigger>
          <PopoverContent class="upop u-on-float dlv-cap-pop" side="bottom" align="end" sideOffset={6} collisionPadding={8} aria-label={t("deliverables.office.whatCanBeEdited")}>
            <p class="dlv-cap-head">{word()}</p>
            <Show when={props.readOnlyWhy}>
              <p class="dlv-cap-lead">{props.readOnlyWhy}</p>
            </Show>
            <Show when={props.items.length > 0}>
              <p class="dlv-cap-lead">{props.readOnlyWhy ? t("deliverables.office.itAlsoHolds") : t("deliverables.office.keptAsIs")}</p>
              <ul class="dlv-cap-list">
                <For each={props.items}>
                  {(item) => (
                    <li data-level={item.level}>
                      {/* A line of the list is a grid: how many stands in the label, or it takes a row of its own. */}
                      <strong>
                        {item.label}
                        <Show when={item.count > 1}>
                          <span class="dlv-cap-n"> ({item.count})</span>
                        </Show>
                      </strong>
                      <Show when={item.reason}>
                        <span class="dlv-cap-why">{item.reason}</span>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </PopoverContent>
        </Popover>
      )}
    </Show>
  );
}
