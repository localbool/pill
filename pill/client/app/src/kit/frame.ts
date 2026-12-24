// Which frame the kit draws on (spec 3.1): the shell's one switch, decided in JS (`phone()` in route.ts: a window 600px
// wide or less, or a finger on a screen whose short side is a phone's, a phone on its side included), written on the
// page's root as `html[data-u-at="phone"]` or `html[data-u-at="desk"]`. Every phone value of `design/unified.css` hangs
// on that attribute, so a part that floats above the app (a sheet, a popover, a toast) reads the frame as the screen
// under it does. A screen never writes its own width query and never measures the window.
//
// The attribute is written as soon as any kit part is loaded and kept in step with the switch. Nothing shipped reads
// it: it only turns the `--u-` tokens and the kit's own rules.

import { createEffect, createRoot } from "solid-js";
import { phone, place, stepInFlight } from "../route";

export { phone };

let watched = false;

/** Writes the frame on the page's root now and whenever `phone()` turns (the window crossing 600px, the pointer or the
 * screen changing). Safe to call more than once. */
export function watchFrame(): void {
  if (watched || typeof document === "undefined") return;
  watched = true;
  createRoot(() =>
    createEffect(phone, (p) => {
      document.documentElement.dataset.uAt = p ? "phone" : "desk";
    }),
  );
}

watchFrame();

/**
 * K18: what floats closes when the address changes under it: a sheet, a menu, a popover. Call it in the component
 * that owns the open state; `close` runs on every change of the app's place after this point (a press that goes
 * somewhere, Back and Forward, a typed address), and never for the one it was opened at.
 *
 * Read from the place alone, never from a `popstate` or a `hashchange`: the app's Back puts its screen up first and the
 * browser's history lands some 100ms later (`route.ts` `stepBy`), so those would close what was just opened on it.
 */
export function onAddressChange(close: () => void): void {
  if (typeof window === "undefined") return;
  let first = true;
  createEffect(place, () => {
    if (first) {
      first = false;
      return;
    }
    close();
  });
}

/**
 * The app's address now, to tell later whether it moved (`addressMoved`): what a part that floats takes as it opens.
 */
export function addressNow(): string {
  return typeof location === "undefined" ? "" : location.href;
}

/**
 * Whether the app's address moved since `at` (`addressNow`), or is about to: a step back through the history is on its
 * way (its screen is up, the address still reading as it was until the step's popstate).
 */
export function addressMoved(at: string): boolean {
  return addressNow() !== at || stepInFlight();
}
