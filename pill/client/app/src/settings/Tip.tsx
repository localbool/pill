// The app's one info tip, apart from Settings' forms (`Form.tsx`): the sidebar's Outcomes heading has one too.

import { createSignal, onCleanup } from "solid-js";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

let tips = 0;
/** An id for a tip or a label, unique in the page. */
export const uid = (base: string) => `${base}-${(++tips).toString(36)}`;

/**
 * The one info icon of the app: a toggletip (ui-sdk's popover) that says what a setting does, out of the form's way.
 * A tap or click opens it until Escape or a tap elsewhere; a mouse hovering the mark opens it too, and it stays while
 * the pointer crosses onto it (WCAG 1.4.13).
 */
export function Help(props: { id: string; label: string; children: JSX.Element; /** Extra classes: the button's, then the tip's. */ class?: [string, string]; /** The side of its mark it opens on where there is room: `top` where a field is right under the mark. */ side?: "top" | "bottom" }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  // Opened by a mouse resting on the mark: the tip shows and focus stays where it was (no ring on its "Learn more").
  // Opened by a click, a tap or the keyboard: focus moves into it as a popover's does.
  const [hovered, setHovered] = createSignal(false);
  let closing: ReturnType<typeof setTimeout> | undefined;
  const stay = () => {
    clearTimeout(closing);
    closing = undefined;
  };
  const enter = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    stay();
    setHovered(true);
    setOpen(true);
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || !hovered()) return;
    stay();
    closing = setTimeout(() => (setHovered(false), setOpen(false)), 200);
  };
  onCleanup(stay);
  return (
    <Popover open={open()} onOpenChange={(o: boolean) => (setHovered(false), stay(), setOpen(o))}>
      <PopoverTrigger class={props.class ? `inf ${props.class[0]}` : "inf"} aria-label={t("fleet.tip.help", { label: props.label })} aria-describedby={open() ? props.id : undefined} data-open={open() ? "" : undefined} onPointerEnter={enter} onPointerLeave={leave}>
        <Ic i="i-tip" />
      </PopoverTrigger>
      <PopoverContent class={props.class ? `tipp upop ${props.class[1]}` : "tipp upop"} id={props.id} initialFocus={hovered() ? "none" : "auto"} side={props.side ?? "bottom"} align="start" sideOffset={6} collisionPadding={8} aria-label={props.label} onPointerEnter={(e: PointerEvent) => e.pointerType === "mouse" && stay()} onPointerLeave={leave}>
        {props.children}
      </PopoverContent>
    </Popover>
  );
}
