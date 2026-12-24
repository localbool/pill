// Focus kept in the lineage when the row it was on leaves the page (Review 1 #19377, m1). A row moves between "Running"
// and "Idle" when its state crosses live (`isLive`), and goes when its thread is archived; either way its element is
// drawn anew or not at all, and focus would fall to the page's body. It goes instead to the same row (its link or button,
// else its disclosure), else the nearest row above it still drawn, else the heading of the group it is in now (or was
// in, when it went), else the first group's heading, else the "Started from here" section itself (no visible heading of
// its own). Pure: `Lineage.tsx` holds the spot, moves it through `spotOnFocusIn`, `spotOnFocusOut`, `spotOnGroups` and
// `spotAfterRedraw`, and calls `restoreLineageFocus`.

/** As much of a lineage row as finding it needs. */
export interface FocusNode {
  key: string;
  children: readonly FocusNode[];
}

/** The row focus was on, which of its two targets, and the group it was drawn in (none in "Started by"). */
export interface FocusSpot {
  key: string;
  part: "row" | "toggle";
  group?: string;
}

/** Where focus goes: the rows to try, the row itself first and then the ones above it; then the headings to try. */
export interface FocusPlan {
  rows: string[];
  groups: string[];
}

/** The keys from a top row down to `key`, or null when no row in `nodes` holds it. */
export function pathTo(key: string, nodes: readonly FocusNode[]): string[] | null {
  for (const n of nodes) {
    if (n.key === key) return [n.key];
    const below = pathTo(key, n.children);
    if (below) return [n.key, ...below];
  }
  return null;
}

/** `drawn` with `first` ahead of the rest when it is drawn; as it is otherwise. */
const ahead = (first: string | undefined, drawn: readonly string[]): string[] =>
  first !== undefined && drawn.includes(first) ? [first, ...drawn.filter((o) => o !== first)] : [...drawn];

/**
 * Where focus goes for `spot`, by the groups as they are now (`order`: the groups as drawn; an empty one is not drawn).
 * A row no group holds (archived, or gone) has no rows to try: its heading is the head of the group it was in, when
 * that is still drawn (an archived Idle row lands on Idle's head, never Running's), else the first group still drawn.
 */
export function focusPlan(spot: FocusSpot, groups: Readonly<Record<string, readonly FocusNode[]>>, order: readonly string[]): FocusPlan {
  const drawn = order.filter((g) => (groups[g]?.length ?? 0) > 0);
  for (const g of drawn) {
    const path = pathTo(spot.key, groups[g]!);
    if (path) return { rows: path.reverse(), groups: ahead(g, drawn) };
  }
  return { rows: [], groups: ahead(spot.group, drawn) };
}

// ── The spot's lifecycle (Step 3 audit #23914, P2-1) ────────────────────────────────────────────────────────────────
// `Lineage.tsx` holds one spot and moves it through these four steps; each is pure, so the rules are run in tests.

/** A row's own targets: its link or button, its disclosure, its "N more inside". Never a level's "Show N more". */
export const SPOT_TARGETS = ".lnr-b, .lnr-x, .lnr-more";

/** As much of a focused element as the lifecycle reads: the page's `HTMLElement` is one. */
export interface SpotEl {
  readonly isConnected: boolean;
  matches(selector: string): boolean;
  closest<E extends Element = Element>(selectors: string): E | null;
  readonly classList: { contains(name: string): boolean };
}

/** The spot as `Lineage.tsx` holds it: with the element focus was on, to know when that leaves the page. */
export interface HeldSpot<E extends SpotEl = SpotEl> extends FocusSpot {
  el: E;
}

/**
 * Focus came to `el` in the lineage: a spot when it is one of a row's own targets, else null (a "Show N more" inside a
 * row's `<li>`, or anything else, holds no spot: its row is not where focus is).
 */
export function spotOnFocusIn<E extends SpotEl>(el: E): HeldSpot<E> | null {
  if (!el.matches(SPOT_TARGETS)) return null;
  const key = el.closest<HTMLElement>("li.lnr[data-key]")?.dataset.key;
  if (!key) return null;
  const group = el.closest<HTMLElement>(".lnb-grp")?.dataset.group;
  return { key, part: el.classList.contains("lnr-x") ? "toggle" : "row", el, ...(group ? { group } : {}) };
}

/**
 * Focus left `el`, read once it has landed (`inBody`: it landed in the lineage). Let go when it left the spot's element
 * for somewhere outside while that is still on the page; kept when the element was taken off the page.
 */
export function spotOnFocusOut<S extends HeldSpot>(spot: S | null, el: SpotEl, inBody: boolean): S | null {
  return spot && spot.el === el && el.isConnected && !inBody ? null : spot;
}

/**
 * The groups changed (`atBody`: focus is on the page's body, or nowhere). A spot whose element is gone is always used up
 * here, wherever focus is, so it never fires on a later change; it is given back to put focus back only when focus fell
 * to the body, never taken from where the member put it.
 */
export function spotOnGroups<S extends HeldSpot>(spot: S | null, atBody: boolean): { spot: S | null; restore: S | null } {
  if (!spot || spot.el.isConnected) return { spot, restore: null };
  return { spot: null, restore: atBody ? spot : null };
}

/**
 * A row was folded or a level showed all: the groups are as they were, so nothing is put back, and a spot whose element
 * went with it (focus left on a row inside the one folded, as Safari does) is let go.
 */
export function spotAfterRedraw<S extends HeldSpot>(spot: S | null): S | null {
  return spot && !spot.el.isConnected ? null : spot;
}

/** What `restoreLineageFocus` asks of the page: the lineage's body, and what it finds in it. */
export interface FocusRoot {
  querySelector(selector: string): { focus(): void } | null;
}

/** An attribute value in a selector, quoted: a key holds an id, and never a quote, but nothing is assumed. */
const quoted = (v: string): string => `"${v.replace(/["\\]/g, "\\$&")}"`;

/** The selectors tried, in order, for a plan: each row's link or button (its disclosure first for "toggle"), then the headings, then the section. */
export function focusSelectors(spot: FocusSpot, plan: FocusPlan): string[] {
  const out: string[] = [];
  plan.rows.forEach((key, i) => {
    const row = `li.lnr[data-key=${quoted(key)}] > .lnr-r`;
    const own = `${row} > :is(a, button).lnr-b`;
    const toggle = `${row} > button.lnr-x`;
    // The disclosure only on the row focus was on: the rows above it are reached by their own target.
    out.push(...(i === 0 && spot.part === "toggle" ? [toggle, own] : i === 0 ? [own, toggle] : [own]));
  });
  for (const g of plan.groups) out.push(`.lnb-grp[data-group=${quoted(g)}] > .lnb-gh`);
  out.push(`.lnb-sec[data-sec="from"]`);
  return out;
}

/** Puts focus on the first of the plan's targets on the page; returns the selector it used, or null when none is drawn. */
export function restoreLineageFocus(root: FocusRoot, spot: FocusSpot, plan: FocusPlan): string | null {
  for (const sel of focusSelectors(spot, plan)) {
    const el = root.querySelector(sel);
    if (!el) continue;
    // Scrolled into sight: a row that moved to the other group may now be far from where it was.
    el.focus();
    return sel;
  }
  return null;
}
