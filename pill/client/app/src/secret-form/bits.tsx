// The secret form's own small parts (VC-3): the sprite's icon and the pill.dev lockup, drawn the same as `ui.tsx`
// draws them, so the form's standalone bundle (`secrets.pill.link`, `vite.secrets.config.ts`) holds none of the app.

import type { JSX } from "@solidjs/web";
import onDark from "../design/pill-dev-lockup-on-dark.svg?raw";
import onLight from "../design/pill-dev-lockup-on-light.svg?raw";

/** An icon of the sprite, by its id. */
export function Ic(props: { i: string; class?: string }): JSX.Element {
  return (
    <svg class={props.class ?? "ic"} aria-hidden="true">
      <use href={`#${props.i}`} />
    </svg>
  );
}

/** The lockup, one drawing for Dark and one for Light (their gradient ids differ, as the brand files ship them). */
export const LOCKUP = onDark + onLight;
