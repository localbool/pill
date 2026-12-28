// The title a trail leads to (wiki ux/structured-breadcrumbs, "visual spec" 8): the shown screen's own heading, said as the
// page the reader is on (`aria-current="page"`) while a trail stands over or beside it, and no longer. `kit/Crumbs.tsx`
// asks for it once, so no screen says it itself. Files' path bar, whose last item is the folder shown, says it there.

/** A screen's heading: a page's, a wiki doc's or its editor's, a sheet's. Never a file's in the page, which has its own bar. */
const SCREEN = ":is(h1, h2.u-bar-t, h2.wk-edt, #wk-dt, #wk-ovt, .u-sheet-h > h2):not(.dlv *, .dlv-state-shell *)";
/** A file's, in its own bar. */
const FILE = ".dlv-bar .dlv-title";
/** What a trail's title is looked for in, at most: a wiki's pane never takes the wiki's own name for its doc's. */
const WITHIN = ".wk-read, .main, .th, .u-page, .lns, .dlv, .dlv-state-shell, [role=dialog]";

/** The titles said to be current, by how many trails lead to each: one trail put in another's place never unsays it. */
const said = new Map<Element, number>();

function say(title: Element): () => void {
  const n = said.get(title) ?? 0;
  // One that says it itself is left as it is.
  if (!n && title.hasAttribute("aria-current")) return () => {};
  said.set(title, n + 1);
  title.setAttribute("aria-current", "page");
  return () => {
    const left = (said.get(title) ?? 1) - 1;
    if (left > 0) return void said.set(title, left);
    said.delete(title);
    title.removeAttribute("aria-current");
  };
}

/**
 * Marks the title nearest `nav` until the answer is called. A title not here yet (an ask still read), or another drawn in
 * its place (a name put back after a rename), is followed: only what holds the title is watched, never what a screen
 * holds under it, but while there is none.
 */
export function markTitle(nav: HTMLElement): () => void {
  const most = nav.closest(WITHIN) ?? nav.parentElement;
  if (!most) return () => {};
  const titles = most.matches(".dlv, .dlv-state-shell") ? FILE : SCREEN;
  let title: Element | null = null;
  let unsay = () => {};
  const look = (): void => {
    if (title?.isConnected && most.contains(title)) return;
    unsay();
    unsay = () => {};
    title = null;
    seen?.disconnect();
    let at: Element | null = nav.parentElement;
    while (at && !(title = at.querySelector(titles)) && at !== most) at = at.parentElement;
    if (!title) return seen?.observe(most, { childList: true, subtree: true });
    unsay = say(title);
    for (let up = title.parentElement; up; up = up.parentElement) {
      seen?.observe(up, { childList: true });
      if (up === at) break;
    }
  };
  const seen: MutationObserver | null = typeof MutationObserver === "undefined" ? null : new MutationObserver(look);
  look();
  return () => {
    seen?.disconnect();
    unsay();
  };
}
