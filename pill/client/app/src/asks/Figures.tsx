// What was measured (`brief.figures`): label, value and note, one row each, in the ask's ledger (`Ledger` Backing).
// A real table in its own `.fg-w` box: on a phone or in a pane under
// 520px each row stacks into label, value and note (design/structured-content.css); wider, a long multi-metric value
// wraps at a readable width (`data-cell="prose"`), a short one (an amount, a time) stays whole, and a table still too
// wide scrolls inside its box, never widening the ask. Wider than its pane, the box takes the focus to be scrolled
// from the keyboard (`focusScroller`).
//
// Its roles are said outright (`table`, `rowgroup`, `row`, `rowheader`, `cell`): stacked, its rows and cells are drawn
// as `display: grid` / `block`, and older Safari/VoiceOver (iOS, iPadOS and macOS) drops a table's semantics once its
// parts stop being drawn as table parts unless the roles are named (Linux WebKit 18.2 keeps them either way). Named by
// its `<caption>` alone, read once.

import { For, onCleanup } from "solid-js";
import { render } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { cellKind, focusScroller } from "../md/Words";
import { str } from "../ui";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export function Figures(props: { figures: Row[]; caption: string; class?: string }): JSX.Element {
  // One watcher, let go when the table goes (a ref has no scope to clean up in); a box drawn again replaces it.
  let sizes: ResizeObserver | undefined;
  onCleanup(() => {
    sizes?.disconnect();
    sizes = undefined;
  });
  const watch = (box: HTMLDivElement) => {
    sizes?.disconnect();
    if (typeof ResizeObserver !== "function") return;
    sizes = new ResizeObserver(() => focusScroller(box, t("asks.figures")));
    sizes.observe(box);
    const table = box.querySelector("table");
    if (table) sizes.observe(table);
  };
  // Any value of several metrics: the values' column takes its share of the room, its values on one left edge.
  const words = () => (props.figures.some((f) => cellKind(str(f.value)) === "prose") ? "prose" : undefined);
  return (
    <div class="fg-w" data-scroll-x ref={watch}>
      <table class={props.class ? `fg num ${props.class}` : "fg num"} role="table" data-values={words()}>
        <caption class="sr">{props.caption}</caption>
        <tbody role="rowgroup">
          <For each={props.figures}>
            {(f) => (
              <tr role="row">
                <th scope="row" role="rowheader">
                  {str(f.label)}
                </th>
                <td class="fv2" role="cell" data-cell={cellKind(str(f.value))}>
                  {str(f.value)}
                </td>
                <td class="fn q" role="cell">
                  {str(f.note)}
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

// For the tests only: the figures drawn in `el` as an ask's ledger draws them; what it answers takes them away.
if ((globalThis as { __PILL_TEST__?: boolean }).__PILL_TEST__) {
  (globalThis as { __pillFigures?: unknown }).__pillFigures = {
    mount: (el: HTMLElement, props: { figures: Row[]; caption: string; class?: string }) => render(() => <Figures figures={props.figures} caption={props.caption} class={props.class} />, el),
  };
}
