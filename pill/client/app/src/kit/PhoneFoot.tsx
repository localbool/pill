// The foot of a flow's one primary action (K20; ruling 9): the wizard, the open ask, the routine form. On the desktop
// its buttons end the column, on its end edge. On the phone it is a bar pinned over the home indicator, its buttons
// full width, the primary one last on screen; the dock goes away while it is up (the screen is a focused flow), and
// the toast keeps clear of it (K19). The safe button comes first in reading order.

import { createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { phone } from "./frame";

/**
 * How many feet that hide the dock are up. The dock's room has one owner, the shell's dock (`shell/Dock.tsx`), which
 * reads this and writes `html[data-u-dock]` alone: a foot never writes the page's root itself, so a foot that goes
 * after the dock came back can never put back a stale "off".
 */
const [up, setUp] = createSignal(0, { ownedWrite: true });
export const footsUp = (): number => up();

export function PhoneFoot(props: { label?: string; /** Keep the dock while it is up. */ keepDock?: boolean; class?: string; children: JSX.Element }): JSX.Element {
  createEffect(
    () => phone() && !props.keepDock,
    (hide) => {
      if (!hide) return;
      setUp((n) => n + 1);
      return () => void setUp((n) => Math.max(0, n - 1));
    },
  );
  return (
    <div class={props.class ? `u-phone-foot ${props.class}` : "u-phone-foot"} role="group" aria-label={props.label}>
      {props.children}
    </div>
  );
}
