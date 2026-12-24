// What a sideways strip's end fades hear besides its scroll, shared by every strip that marks its ends (ChromeTools'
// `watchScrollEnds`, which the PDF editor's `ScrollRow` marks through too, and the hive's `moreEnds`): the strip's own
// size, each of its children's boxes, and its children and their words coming, going and changing. Each caller keeps
// its own marks and its own timing; this only says when to mark again, and (`stripEnds`) which ends have more past
// them. Pure DOM, so the node tests read it with stand-in observers.

/**
 * Which ends of a sideways strip have more past them, in either direction of writing: `near` (where it starts: the
 * left, or the right when right to left) and `far`. How far along it is reads from `scrollLeft`, which runs 0 up left
 * to right and 0 down to negative right to left; it is held to the strip's own run, so a rubber-band bounce past
 * either edge (WebKit reports the overshoot) never marks an end that is not there. Its direction is read by the
 * same test the fades' stylesheets mirror by, so a mark and its fade agree; a strip that cannot say (a stand-in with
 * no `matches`) reads it from the sign. That test reads the `dir` attribute, not the computed `direction`: a strip
 * never stands inside a `dir="ltr"` or `dir="auto"` island, nor is turned by CSS alone. Self-contained (no module
 * names), so a browser test can run its source.
 */
export function stripEnds(row: HTMLElement): { near: boolean; far: boolean } {
  const run = Math.max(0, row.scrollWidth - row.clientWidth);
  const rtl = typeof row.matches === "function" ? row.matches(":is([dir=rtl],[dir=rtl] *)") : row.scrollLeft < 0;
  const at = Math.min(run, Math.max(0, rtl ? -row.scrollLeft : row.scrollLeft));
  return { near: at > 1, far: run - at > 1 };
}

/**
 * Watches what moves a strip's ends with no scroll: its own size (a turned tablet, a resized panel); each child's
 * border box, so a child changing width in place with no node added or taken is heard (a font's name under the caret,
 * a late web font's reflow, a padding or border changing); and, below it, nodes coming and going and words changing.
 * A child drawn as `display: contents` has no box: its own children are watched in its place. Which children are
 * boxless is read again only when a child of the strip (or of a boxless one) comes or goes, never on a class or a
 * container query turning `display: contents` on or off in place. Only `resized` and `mutated` are called (a size
 * and a mutation, each the caller's to mark at once or later); nothing is ever written, so a watch never wakes itself.
 * Returns what takes every watch off again.
 */
export function watchStripBoxes(row: HTMLElement, resized: () => void, mutated: () => void = resized): () => void {
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => resized()) : null;
  ro?.observe(row);
  /** The children's boxes watched now; and the boxless (`display: contents`) children whose own children stand for them. */
  const watched = new Set<Element>();
  const unboxed = new Set<Element>();
  const boxless = (el: Element) => typeof getComputedStyle === "function" && getComputedStyle(el).display === "contents";
  /** Watches the boxes the strip's children are now, and lets go of the ones that left it. */
  const sync = () => {
    if (!ro) return;
    const now = new Set<Element>();
    unboxed.clear();
    const walk = (parent: Element) => {
      for (const el of Array.from(parent.children)) {
        if (boxless(el)) {
          unboxed.add(el);
          walk(el);
        } else now.add(el);
      }
    };
    walk(row);
    for (const el of watched) {
      if (now.has(el)) continue;
      ro.unobserve(el);
      watched.delete(el);
    }
    for (const el of now) {
      if (watched.has(el)) continue;
      ro.observe(el, { box: "border-box" });
      watched.add(el);
    }
  };
  sync();
  const mo =
    typeof MutationObserver === "function"
      ? new MutationObserver((records) => {
          // Only a child of the strip (or of a boxless one) coming or going changes which boxes stand in it.
          if (records.some((r) => r.type === "childList" && (r.target === row || unboxed.has(r.target as Element)))) sync();
          mutated();
        })
      : null;
  mo?.observe(row, { childList: true, subtree: true, characterData: true });
  return () => {
    ro?.disconnect();
    mo?.disconnect();
    watched.clear();
    unboxed.clear();
  };
}
