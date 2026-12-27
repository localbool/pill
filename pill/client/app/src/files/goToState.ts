// Whether Go to file is open, for what opens it (⌘P, Files' bar, a folder's search button) and the palette itself
// (`GoTo.tsx`), which comes after the first screen: asked for sooner, it opens as it lands.

import { createSignal } from "solid-js";

/** Go to file is open: on which machine (left out, the one Files last showed) and with what typed. */
const [asked, setAsked] = createSignal<{ node?: string; query?: string } | null>(null, { ownedWrite: true });
export { asked };

/** Opens Go to file: Files' bar button, the phone root's search field, a folder's search button. */
export function openGoTo(opts: { node?: string; query?: string } = {}): void {
  setAsked({ ...opts });
}
export function closeGoTo(): void {
  setAsked(null);
}
export const goToOpen = () => asked() !== null;

/** ⌘P (Ctrl+P): opens Go to file and closes it. */
export const isGoToShortcut = (e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key">): boolean => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "p";
