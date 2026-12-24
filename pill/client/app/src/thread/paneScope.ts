// Which split pane a document-level key belongs to (Wave N12 follow-up P2-7). Two threads side by side each listen on
// the document (follow.ts's scroll keys, ThreadLayout.tsx's Escape): only the pane the key is meant for acts on it. A
// pane is `[data-split-role]` (`primary`, `secondary`, or the secondary's picker), the active one `[data-split-active]`.
// One pane alone has no such attribute: every key is its own, as before. No imports: tests load it without a page.

/** A split pane's root: a thread's `section.th.pane`, or the secondary's picker (`section.sp-pick-slot`). */
export const SPLIT_PANE_SELECTOR = "[data-split-role]";

type Closest = { closest?: unknown; parentElement?: unknown };

/** The split pane `n` is in, or null: an element, or a text node by its parent (duck-typed, for a page or a test). */
function closestPane(n: unknown): Element | null {
  if (!n || typeof n !== "object") return null;
  const node = n as Closest;
  const el = typeof node.closest === "function" ? node : (node.parentElement as Closest | null | undefined);
  if (!el || typeof el.closest !== "function") return null;
  return (el.closest as (s: string) => Element | null).call(el, SPLIT_PANE_SELECTOR);
}

/** The pane the member is in now (`data-split-active`, any value but "false"). */
export function isActiveSplitPane(pane: Element): boolean {
  return pane.hasAttribute("data-split-active") && pane.getAttribute("data-split-active") !== "false";
}

/**
 * Whether a document-level key belongs to the pane `el` is in: always with one pane alone; else the pane the key was
 * pressed in, or the one holding the focus, or (pressed on the page itself) the active pane.
 */
export function paneOwnsKey(el: Element | null | undefined, e: Pick<KeyboardEvent, "target">): boolean {
  const pane = closestPane(el);
  if (!pane) return true;
  const targetPane = closestPane(e.target);
  if (targetPane) return targetPane === pane;
  const activePane = typeof document !== "undefined" ? closestPane(document.activeElement) : null;
  if (activePane) return activePane === pane;
  return isActiveSplitPane(pane);
}
