// What xterm.js draws, told from the rest of the page by whoever watches the page for something else. Its DOM renderer
// writes rows at every key and every line of output, so a watch over the whole frame hears it many times a second, and
// what that watch looks for (a sheet, a screen's header) never stands in a terminal's pane.

/** A change inside a terminal's pane (`terminal.css` `.tm-panes`): never a sheet, nor a screen's header. */
export const inTerminal = (r: Pick<MutationRecord, "target">): boolean => !!(r.target as Partial<Element>).closest?.(".tm-panes");
