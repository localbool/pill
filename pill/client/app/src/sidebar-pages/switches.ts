// A segmented control (`.u-seg`, kit.css) too wide for its place scrolls inside its track with no bar. This says which
// ends have more past them (`data-more`, `data-scrolled`: the kit fades those, as the app's own strips), and brings a
// choice to the middle of its track when it is pressed or reached from the keyboard, so its neighbours come into view:
// a plain mouse has no other way along. `data-rtl` says the control runs right to left, for the fades to mirror by.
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
    // Its own direction as drawn: a control may run the other way from the page round it.
    const rtl = win.getComputedStyle(seg).direction === "rtl";
    // `scrollLeft` runs from 0 down right to left; a bounce past either edge marks nothing.
    const at = Math.min(most, Math.max(0, rtl ? -seg.scrollLeft : seg.scrollLeft));
    for (const [name, on] of [["data-rtl", rtl], ["data-more", most - at > 1], ["data-scrolled", at > 1]] as const) if (seg.hasAttribute(name) !== on) seg.toggleAttribute(name, on);
  };
  const centre = (seg: HTMLElement, choice: Element, behavior: ScrollBehavior) => {
    if (run(seg) <= 1) return;
    const s = seg.getBoundingClientRect();
    const c = choice.getBoundingClientRect();
    seg.scrollBy({ left: c.left + c.width / 2 - (s.left + s.width / 2), behavior });
  };
  const madeOf = (seg: HTMLElement) => Array.from(seg.children).find((c) => c.matches(MADE));
  /** What tells a control from the Page's others once it is drawn anew: its id and its name. */
  const nameOf = (seg: HTMLElement) => `${seg.id} ${seg.getAttribute("aria-label")}`;
  const alone = (name: string) => Array.from(segs).filter((s) => nameOf(s) === name).length < 2;
  /** The places of the choices made. */
  const madeIn = (seg: HTMLElement) => Array.from(seg.children).flatMap((c, i) => (c.matches(MADE) ? [i] : []));
  /** A choice reached: its control, which of the Page's that is, its place in it, its words, of how many; pressed, or
   *  come to from the keyboard alone; the choices made as it was last looked at; and whether it was then one of them, not
   *  known while the Page has yet to answer the press. */
  type Reached = { seg: HTMLElement; which: number; name: string; nth: number; said: string | null; of: number; press: boolean; made: number[]; on?: boolean };
  /** The last one, while it says where its control is to open. */
  let last: Reached | null = null;
  /** That choice in a control drawn again: the one with its words, in its old place first; or, its words changed with
   *  the press (a count, say), the one in its old place, if that is made or there are as many choices as there were. */
  const again = ({ nth, said, of }: Reached, seg: HTMLElement): Element | undefined => {
    const kids = Array.from(seg.children);
    const there = kids[nth];
    if (there && there.textContent === said) return there;
    return (said && kids.find((c) => c.textContent === said)) || (there && (there.matches(MADE) || kids.length === of) ? there : undefined);
  };
  /** The Page's answer to a press, as its control stands now. */
  const settle = (r: Reached, seg: HTMLElement, to: Element) => {
    const on = to.matches(MADE);
    // Pressed while made and made still: turned off once the Page's answer comes, or only one can be made.
    if (r.on !== undefined || !on || !r.made.includes(r.nth)) r.on = on;
    r.seg = seg;
    r.made = madeIn(seg);
  };
  /** Where a control not placed yet opens: at the choice reached, if it stands in for the control that was reached in;
   *  else at its choice made. That too where the one reached is not made and another is, unless the press alone took it
   *  away: the Page has chosen since (a Reset, what its data says), and the choice reached is let go. */
  const opensAt = (seg: HTMLElement, which: number): Element | undefined => {
    const made = madeOf(seg);
    if (!last || last.which !== which || last.name !== nameOf(seg) || (last.seg !== seg && last.seg.isConnected) || !alone(last.name)) return made;
    const to = again(last, seg);
    if (to && made && !to.matches(MADE)) {
      // As its old control was left, marked in place since or not.
      const was = last.seg !== seg && last.seg.childElementCount ? madeIn(last.seg) : last.made;
      if (last.on || !last.press || to.matches('[role="radio"], [role="tab"]') || madeIn(seg).some((i) => !was.includes(i))) {
        last = null;
        return made;
      }
    }
    if (!to) return made;
    settle(last, seg, to);
    return to;
  };
  // Each control's size is watched, and its choice brought into view once, as it is first drawn with one: a Page that
  // draws its control again on every press would otherwise start over from its first choice. One shown empty (its
  // choices still to come, or on their way again) is not drawn yet.
  const watched = new WeakSet<Element>();
  const placed = new WeakSet<Element>();
  let due = false;
  const look = () => {
    due = false;
    for (const [which, seg] of Array.from(segs).entries()) {
      if (!watched.has(seg)) {
        watched.add(seg);
        if (sizes) sizes.observe(seg);
      }
      if (!seg.childElementCount) placed.delete(seg);
      if (!seg.clientWidth) continue;
      const to = placed.has(seg) ? undefined : opensAt(seg, which);
      if (to) {
        placed.add(seg);
        centre(seg, to, "instant");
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
  new win.MutationObserver(soon).observe(doc, { childList: true, characterData: true, subtree: true, attributeFilter: ["dir"] });
  // A web font come late changes the words' widths with no node and no box of the track changing.
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(soon, () => {});

  const choiceOf = (e: Event): [HTMLElement, Element] | null => {
    const at = e.target instanceof win.Element ? e.target.closest(".u-seg > *") : null;
    return at && at.parentElement ? [at.parentElement, at] : null;
  };
  const reach = (e: Event, press: boolean) => {
    const hit = choiceOf(e);
    if (!hit) return;
    const [seg, choice] = hit;
    const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const [which, name, nth] = [Array.from(segs).indexOf(seg), nameOf(seg), Array.from(seg.children).indexOf(choice)];
    // A Page that draws its control anew on a press may put the keyboard back on the choice pressed.
    const same = !!last && last.press && last.which === which && last.name === name && last.nth === nth;
    const r: Reached = { seg, which, name, nth, said: choice.textContent, of: seg.childElementCount, press: press || same, made: madeIn(seg) };
    // One of several of one name (a switch in each row of a table) is not told from the rest once it is drawn anew.
    last = alone(name) ? r : null;
    // After the Page's own say. A control it drew anew is placed by `look`, and this one is gone; one it filled again has
    // the choice still (where several can be made, the first made may be another), or else the one made.
    raf(() => {
      if (!seg.isConnected) return;
      const back = choice.isConnected ? choice : again(r, seg);
      const to = back || madeOf(seg);
      if (!to) return;
      if (back) settle(r, seg, back);
      placed.add(seg);
      centre(seg, to, calm ? "instant" : "smooth");
    });
  };
  doc.addEventListener("click", (e) => reach(e, true), true);
  // From the keyboard alone: a mouse focuses a choice as it goes down, and a track that moved then would take the choice
  // from under it, and the click with it.
  doc.addEventListener("focusin", (e) => e.target instanceof win.Element && e.target.matches(":focus-visible") && reach(e, false), true);
  doc.addEventListener("scroll", (e) => e.target instanceof win.HTMLElement && e.target.classList.contains("u-seg") && mark(e.target), { capture: true, passive: true });
}
