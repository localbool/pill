// The trail in a file's bar: its host's own (`shell/ScreenTrail.tsx`), handed to the surface as a function of the room the
// bar has. The surface reads nothing of the app's structure, and draws a trail again only when the host hands another.

import { Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";

/** What a file's bar has for a trail: its parent and `…`, or `…` alone. */
export type FileTrail = (room: () => "tight" | "one") => JSX.Element;

/** A bar this wide or less has a phone's room, whatever the file is open as (deliverables.css, the same step). */
const NARROW_BAR = 560;

/**
 * That room, by where the file stands and the bar's width (0: not measured yet). A phone's bar, Compare's too, holds the name, the revision and the tools beside it: a parent named
 * there too was cut to three letters, and the file's name with it. `…` alone, whose sheet names every screen above; the
 * one screen above is still named where there is but one.
 */
export const fileTrailRoom = (placement: string, width = 0): "tight" | "one" => (placement === "mobile" || (width > 0 && width <= NARROW_BAR) ? "one" : "tight");

export function fileTrail(props: { trail?: FileTrail }, room: () => "tight" | "one"): JSX.Element {
  const trail = createMemo(() => props.trail ?? null);
  return (
    <Show when={trail()} keyed>
      {(draw) => draw(room)}
    </Show>
  );
}
