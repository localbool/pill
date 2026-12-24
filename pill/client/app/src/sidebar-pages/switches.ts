// A segmented control (`.u-seg`, kit.css) too wide for its place scrolls inside its track with no bar. This says which
// ends have more past them (`data-more`, `data-scrolled`: the kit fades those, as the app's own strips), and brings a
// choice to the middle of its track when it is pressed or reached from the keyboard, so its neighbours come into view:
// a plain mouse has no other way along.
//
// `tendSwitches` runs inside the Page's frame (serialized into its bootstrap), so it names nothing outside itself. It
// only ever scrolls a control's own track, never what the control stands in: a board or a page would move with it.

export function tendSwitches(win: Window & typeof globalThis = window): void {
  const doc = win.document;
  if (typeof win.MutationObserver !== "function" || typeof doc.getElementsByClassName !== "function") return;
  const raf = win.requestAnimationFrame.bind(win);
  // Live: a control the Page draws later is in it.
  const segs = doc.getElementsByClassName("u-seg") as HTMLCollectionOf<HTMLElement>;
  const MADE = '[aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], [data-on="true"]';
  const run = (seg: HTMLElement) => Math.max(0, seg.scrollWidth - seg.clientWidth);
  const mark = (seg: HTMLElement) => {
    const most = run(seg);
    // `scrollLeft` runs from 0 down right to left; a bounce past either edge marks nothing.
    const at = Math.min(most, Math.max(0, seg.matches(":is([dir=rtl], [dir=rtl] *)") ? -seg.scrollLeft : seg.scrollLeft));
    for (const [name, on] of [["data-more", most - at > 1], ["data-scrolled", at > 1]] as const) if (seg.hasAttribute(name) !== on) seg.toggleAttribute(name, on);
  };
  const centre = (seg: HTMLElement, choice: Element, behavior: ScrollBehavior) => {
    if (run(seg) <= 1) return;
    const s = seg.getBoundingClientRect();
    const c = choice.getBoundingClientRect();
    seg.scrollBy({ left: c.left + c.width / 2 - (s.left + s.width / 2), behavior });
  };
  const madeOf = (seg: HTMLElement) => Array.from(seg.children).find((c) => c.matches(MADE));
  // Each control's size is watched, and its choice made brought into view once, as it is first drawn with one: a Page
  // that draws its control again on every press would otherwise start over from its first choice. One shown empty (its
  // choices still to come, or on their way again) is not drawn yet.
  const watched = new WeakSet<Element>();
  const placed = new WeakSet<Element>();
  let due = false;
  const look = () => {
    due = false;
    for (const seg of Array.from(segs)) {
      if (!watched.has(seg)) {
        watched.add(seg);
        if (sizes) sizes.observe(seg);
      }
      if (!seg.childElementCount) placed.delete(seg);
      if (!seg.clientWidth) continue;
      const made = placed.has(seg) ? undefined : madeOf(seg);
      if (made) {
        placed.add(seg);
        centre(seg, made, "instant");
      }
      mark(seg);
    }
  };
  const soon = () => {
    if (due || !segs.length) return;
    due = true;
    raf(look);
  };
  const sizes = typeof win.ResizeObserver === "function" ? new win.ResizeObserver(soon) : null;
  new win.MutationObserver(soon).observe(doc, { childList: true, characterData: true, subtree: true });
  // A web font come late changes the words' widths with no node and no box of the track changing.
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(soon, () => {});

  const choiceOf = (e: Event): [HTMLElement, Element] | null => {
    const at = e.target instanceof win.Element ? e.target.closest(".u-seg > *") : null;
    return at && at.parentElement ? [at.parentElement, at] : null;
  };
  const reach = (e: Event) => {
    const hit = choiceOf(e);
    if (!hit) return;
    const [seg, choice] = hit;
    const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const nth = Array.from(seg.children).indexOf(choice);
    const said = choice.textContent;
    // After the Page's own say. A control it drew anew is placed by `look`, and this one is gone; one it filled again has
    // the choice in its old place (where several can be made, the first made may be another), or else the one made.
    raf(() => {
      if (!seg.isConnected) return;
      const again = seg.children[nth];
      const to = choice.isConnected ? choice : again && (again.matches(MADE) || again.textContent === said) ? again : madeOf(seg);
      if (!to) return;
      placed.add(seg);
      centre(seg, to, calm ? "instant" : "smooth");
    });
  };
  doc.addEventListener("click", reach, true);
  // From the keyboard alone: a mouse focuses a choice as it goes down, and a track that moved then would take the choice
  // from under it, and the click with it.
  doc.addEventListener("focusin", (e) => e.target instanceof win.Element && e.target.matches(":focus-visible") && reach(e), true);
  doc.addEventListener("scroll", (e) => e.target instanceof win.HTMLElement && e.target.classList.contains("u-seg") && mark(e.target), { capture: true, passive: true });
}
