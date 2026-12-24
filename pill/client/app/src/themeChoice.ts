// The theme choice's pure parts, with no page: what a choice draws, and which choice names what is drawn. theme.ts holds
// the signals and the page; this is what a test can load alone (UX-37, Wave B M14).

export type Theme = "dark" | "light" | "system";
export type Mode = "ink" | "paper";

/** The mode a choice draws: Light is Paper, Dark Ink, System whatever the device asks (`system`). */
export const resolveMode = (t: Theme, system: Mode): Mode => (t === "light" ? "paper" : t === "dark" ? "ink" : system);

/**
 * The choice that names what the page shows, for a Theme picker: the kept one while it draws what is on screen, else
 * the one that does. Opened with `?mode=paper` over a kept Dark, a picker reads Light, as drawn, never a stale Dark.
 */
export function shownThemeFor(kept: Theme, drawn: Mode, system: Mode): Theme {
  if (resolveMode(kept, system) === drawn) return kept;
  return drawn === "paper" ? "light" : "dark";
}
