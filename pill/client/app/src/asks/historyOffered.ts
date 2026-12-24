// Whether the screen shown is Inbox History (`InboxHistory.tsx`): its address, on a hub that offers it. A leaf that
// imports nothing of the app, so the rules that ask it (`shell/dock.ts`, `shell/backLabel.ts`, `asks/openAsk.ts`) are
// read with no engine behind them: `features.ts`, which holds the hub's word, tells it here as it loads.

import type { Screen } from "../route";

let offered: () => boolean = () => false;

/** Says how to ask whether the hub offers Inbox History; until it is said, it does not. */
export function historyOfferedBy(ask: () => boolean): void {
  offered = ask;
}

/**
 * Whether `screen` is Inbox History: its address (`#/inbox/history`), on a hub that offers it. On any other hub that
 * address is the Inbox itself, and everything that tells the two apart (what is drawn, Back's words, whose list an ask
 * was opened from, the dock) asks here. The address is left as it is, so the page comes once a welcome says it may.
 */
export const inboxHistoryActive = (screen: Screen): boolean => screen.kind === "needs" && !!screen.history && offered();
