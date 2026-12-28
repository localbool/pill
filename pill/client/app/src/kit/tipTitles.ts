// The browser's own tooltip, kept from coming beside Pill's: as Pill's opens by pointer, each `title` from there up is
// blanked, and put back as it closes (wiki design-system-and-ux/tooltips, section 4); one that only repeats the screen
// is blanked as the pointer lands. Blanked, never taken off: with it off the browser shows the next one up, and one the
// app takes off meanwhile (`Select.tsx`) could not be told from it.

export interface Titled {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  readonly parentElement: Titled | null;
}

export function titleKeeper<E extends Titled>() {
  const kept = new Map<E, string>();
  /** What the pointer rests on, up to the page. */
  let line = new Set<E>();
  const take = (el: E): boolean => {
    const title = el.getAttribute("title");
    if (!title) return false;
    kept.set(el, title);
    el.setAttribute("title", "");
    return true;
  };
  const giveBack = (el: E): void => {
    const title = kept.get(el);
    kept.delete(el);
    // Blank still: the app wrote nothing of its own there meanwhile.
    if (title !== undefined && el.getAttribute("title") === "") el.setAttribute("title", title);
  };
  return {
    /** Blanks every `title` from `from` up, and gives back those kept that are not on the way. */
    quiet(from: E): void {
      line = new Set<E>();
      for (let el: E | null = from; el; el = el.parentElement as E | null) line.add(el);
      for (const el of [...kept.keys()]) if (!line.has(el)) giveBack(el);
      for (const el of line) take(el);
    },
    /** An element's `title` as the app has it, whether it is blanked now or not. */
    of: (el: E): string | null => el.getAttribute("title") || (kept.get(el) ?? null),
    /**
     * The app wrote these meanwhile (never this file's own writes): a new `title` is kept and blanked in turn, one taken
     * off or emptied is forgotten.
     */
    heed(wrote: Iterable<E>): void {
      for (const el of wrote) if (line.has(el) && !take(el)) kept.delete(el);
    },
    /** Puts back all it blanked. */
    release(): void {
      for (const el of [...kept.keys()]) giveBack(el);
      line.clear();
    },
  };
}
