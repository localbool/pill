// A page an ask brings, opened from its card (B66): the ask opens on its own screen (`openAsk`) with that page open in
// it, its Back returning to the ask. Kept here, not in `AskView.tsx`, so the card's strip (`AskAttached.tsx`) needs no
// import of the screen, which loads in a chunk of its own.

import { createSignal } from "solid-js";
import { openAsk } from "./openAsk";

const [asked, setAsked] = createSignal<{ ask: string; page: string } | null>(null, { ownedWrite: true });

/**
 * Opens `ask` with its page `page` open. Asked for only as the move is taken: one a leave guard holds or drops leaves no
 * page behind to open the next time the ask is read.
 */
export function openAskPage(ask: string, page: string): void {
  openAsk(ask, { taken: () => setAsked({ ask, page }) });
}

/** The page asked to be open in `ask`, if one is: read by the ask's screen, which takes it (`tookAskPage`). */
export const askedPage = (ask: string): string | null => {
  const a = asked();
  return a && a.ask === ask ? a.page : null;
};

/** The ask's screen has opened the page asked for. */
export function tookAskPage(): void {
  setAsked(null);
}
