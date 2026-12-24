// Whether this hub offers the Terminal (`feat:terminal`), and so which terminal a member has: the screen of its own, or
// a thread's drawer (`jobs/Terminal.tsx`) where it does not. A leaf that imports nothing of the app, as
// `asks/historyOffered.ts` is: `features.ts`, which holds the hub's word, tells it here as it loads.

import type { Screen } from "../route";

let offered: () => boolean = () => false;

/** Says how to ask whether the hub offers the Terminal; until it is said, it does not. */
export function terminalOfferedBy(ask: () => boolean): void {
  offered = ask;
}

/** Whether the hub offers the Terminal's screen. Read as it draws, so it follows the hub's next welcome. */
export const terminalOffered = (): boolean => offered();

/**
 * Whether `screen` is the Terminal's address on a hub that does not offer it (or has not said yet): Home is drawn in its
 * place, and everything that tells the two apart asks here. The address is left as it is, so a reload on it shows the
 * Terminal once the hub's welcome says it may.
 */
export const terminalAway = (screen: Screen): boolean => screen.kind === "terminal" && !offered();
