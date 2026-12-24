// A wait whose length is unknown, as every screen draws it: a hairline sweep (`shell/sync.css` `.syt`, still with
// reduced motion), never a dot or a spinner. `Making` holds it in the frame the thing being made will fill (a pairing
// code's, a join command's), with what is being made said once to a screen reader (no `aria-busy`, which would mute
// that live region), so the wait reads at once and nothing moves when it comes.

import type { JSX } from "@solidjs/web";
import "../shell/sync.css";
import "../design/making.css";

/** A hairline sweep across its box: how far unknown. */
export function Sweep(props: { class?: string }): JSX.Element {
  return (
    <span class={props.class ? `syt mks ${props.class}` : "syt mks"} aria-hidden="true" data-hairline="">
      <span class="sytf ind" />
    </span>
  );
}

/**
 * Something being made, in the frame it will fill (`class` gives the frame its measure): a sweep across it, and its
 * words. `pending` names what (`link`, `join`), for tests and pictures.
 */
export function Making(props: { label: string; class: string; id?: string; pending?: string }): JSX.Element {
  return (
    <div class={`mk ${props.class}`} id={props.id} role="status" aria-live="polite" data-pending={props.pending ?? ""}>
      <Sweep />
      <span class="mkl">{props.label}</span>
    </div>
  );
}
