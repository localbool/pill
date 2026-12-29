// Which terminals stay mounted: those on screen, and the last few shown, so a tab gone back to is there at once, its
// screen, its scrollback and its place in it as they were left, with nothing drawn again. Pure.

/** The most mounted at once, those on screen among them. */
export const PANES_MOST = 6;

/**
 * The terminals to keep mounted, the last shown first: `shown` (on screen now), then what was kept (`was`) while it is
 * still open (`open`), `most` at most. Those on screen are kept however many they are.
 */
export function keepPanes(was: readonly string[], shown: readonly string[], open: (key: string) => boolean, most = PANES_MOST): string[] {
  const on = [...new Set(shown.filter(Boolean))];
  const rest = was.filter((k) => !on.includes(k) && open(k));
  const next = [...on, ...rest.slice(0, Math.max(0, most - on.length))];
  return next.length === was.length && next.every((k, i) => k === was[i]) ? (was as string[]) : next;
}
