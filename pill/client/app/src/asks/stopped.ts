// The one change that kept its ask's others from being made (`refusalWords.ts` `stoppedPart`): why is said on it alone, where
// it is answered, and the ask's own page goes to it as soon as it is drawn (`AskView.tsx`), whichever screen sent the
// answers. Kept outside the page, as what a part holds is (`held.ts`): the ask leaves the screen as it is answered and
// comes back when the hub refuses it.

import { createSignal } from "solid-js";
import { hold } from "./held";
import { THIS_STOPPED } from "./refusalWords";

const [stopped, setStopped] = createSignal<{ ask: string; part: string } | null>(null, { ownedWrite: true });

/** Says why on the change that stopped the others, and leaves it to be gone to. */
export function stopAt(ask: string, part: string): void {
  hold(ask, part, { why: THIS_STOPPED() });
  setStopped({ ask, part });
}

/** The change of this ask its page has still to go to. */
export const stoppedIn = (ask: string): string | null => ((s) => (s?.ask === ask ? s.part : null))(stopped());

/** Gone to, or the ask answered again: nothing is left to go to. */
export function stopSeen(ask: string): void {
  setStopped((s) => (s?.ask === ask ? null : s));
}
