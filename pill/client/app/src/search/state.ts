// Whether Search is open, for the controls that open it (the sidebar's head, the phone's dock, the Terminal) and the
// header that reads whether it covers the screen. The palette itself is `Search.tsx`, fetched after the first screen.

import { createSignal } from "solid-js";
import { focusedComposer } from "../thread/composerHold";
import type { ComposerHold } from "../thread/composerHold";

const [open, setOpenNow] = createSignal(false, { ownedWrite: true });
/** The composer the member was writing in as the palette opened, if any: what "Add item to vault" attaches to. */
let from: ComposerHold | null = null;
export const openedFrom = (): ComposerHold | null => from;
/** Opens or closes the palette. Which composer has the focus is read first: the palette's own field takes it at once. */
const setOpen = (on: boolean): void => {
  if (on && !open()) from = focusedComposer();
  setOpenNow(on);
};
export { open as searching, setOpen as setSearching };
