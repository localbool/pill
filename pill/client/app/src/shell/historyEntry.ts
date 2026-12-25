// The browser's own names for its history entries (its Navigation API), where it has them: apart from the router and from
// what reads them (`route.ts`, `asks/inboxHistory.ts`), as both do.

/**
 * The browser's own name for the history entry on screen (its Navigation API), where it has one. `ahead`: how many entries
 * the screen is from the one the browser still stands on, a Back's screen put up before the history lands (`stepAhead`).
 */
export const entryShown = (ahead = 0): string | null => {
  type Entry = { key?: string; index?: number };
  const nav = (globalThis as { navigation?: { currentEntry?: Entry | null; entries?: () => Entry[] } }).navigation;
  const at = nav?.currentEntry;
  if (!ahead) return at?.key ?? null;
  return nav?.entries?.()[(at?.index ?? NaN) + ahead]?.key ?? null;
};
