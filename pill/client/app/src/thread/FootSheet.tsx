// A foot line's rows in a sheet (QueuedNext.tsx, Tray.tsx), where the thread has no room for one whole row in its foot
// (footRoom.ts): titled with the line's own words, the same rows, nothing else. It stays while rows remain and closes with
// the last, the focus back on the line, or on the composer once the line is gone too.

import { createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";

export function FootSheet(props: {
  open: boolean;
  title: string;
  /** Its rows' keys: a focused row that leaves hands the focus on inside the sheet. */
  keys: string[];
  onClose: () => void;
  /** Where the focus goes as it closes: null, back to what opened it, and never from what took it meanwhile. */
  returnTo: () => HTMLElement | null;
  children: JSX.Element;
}): JSX.Element {
  let rows: HTMLDivElement | undefined;
  createEffect(
    () => [props.open, props.keys.join(" ")] as const,
    ([open, keys]) => {
      if (!open) return;
      if (!keys) return void props.onClose();
      queueMicrotask(() => {
        const at = document.activeElement;
        if (rows?.isConnected && (!at || at === document.body)) rows.closest(".u-sheet")?.querySelector<HTMLElement>(".u-sheet-x")?.focus({ preventScroll: true });
      });
    },
  );
  return (
    <Sheet open={props.open && props.keys.length > 0} title={props.title} onClose={() => props.onClose()} returnTo={() => props.returnTo()} class="foot-sheet">
      <div class="foot-sheet-l" ref={(el) => (rows = el)}>
        {props.children}
      </div>
    </Sheet>
  );
}

/** Runs `act` once the sheet that closed has let go of the page (inert under it until then), so what it opens or focuses
 *  is never under a sheet, nor a second one over it. `line`: what the sheet was opened from. */
export function afterSheet(line: HTMLElement | undefined, act: () => void): void {
  let left = 90;
  const step = () => {
    if (line?.closest("[inert]") && left-- > 0) requestAnimationFrame(step);
    else act();
  };
  requestAnimationFrame(step);
}
