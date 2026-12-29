// Which threads the primary pane keeps mounted (Thread.tsx `parked`): the one on screen and those opened most lately,
// parked out of sight, so going back to one draws what is already there. Bounded, the one shown longest ago let go of
// first. Pure: SplitWorkspace.tsx draws it, and tests drive it.

/** The most panes kept, the one on screen among them: a desktop's (an iPad's too), and a phone's. */
export const KEEP_ALIVE_DESKTOP = 6;
export const KEEP_ALIVE_PHONE = 3;

export interface KeptPanes {
  /**
   * The panes in the page's order, the newest made first. A pane never moves while it is kept: moved in the page, it
   * would lose its scroll and load its frames again. Made first, a new pane comes before the parked ones, so what looks a
   * part up by its class finds the live one.
   */
  order: readonly string[];
  /** The same threads by when each was last on screen, the latest first. */
  recent: readonly string[];
}

export const NO_PANES: KeptPanes = { order: [], recent: [] };

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The panes kept once `active` is on screen (null: a screen that is no thread's, so every one is parked). `beside`: the
 * second split pane's thread, never kept here too: a thread is mounted once. The same object while nothing changed.
 */
export function keepPanes(was: KeptPanes, active: string | null, cap: number, beside: string | null = null): KeptPanes {
  const most = Math.max(1, cap);
  const out = beside !== null && beside !== active ? beside : null;
  const recent = [...(active ? [active] : []), ...was.recent.filter((id) => id !== active && id !== out)].slice(0, most);
  const held = new Set(recent);
  const order = was.order.filter((id) => held.has(id));
  if (active && !order.includes(active)) order.unshift(active);
  return same(order, was.order) && same(recent, was.recent) ? was : { order, recent };
}

/** The pane on screen alone: every parked one let go of (another hub, a sign-out). */
export function dropParked(was: KeptPanes, active: string | null): KeptPanes {
  const only = active && was.order.includes(active) ? [active] : [];
  return same(only, was.order) ? was : { order: only, recent: only };
}
