// The Inbox with a reading pane: from this width up the list stays where it is and what is opened from it (an ask, a
// notice) stands beside it, so one is read and answered without losing the others. Narrower, a phone's or a tablet's,
// the open one takes the list's place as before. Its width is the window's, never the pane's own (which the split sets).

import { createSignal } from "solid-js";

/** The window the two read well in: the sidebar, a list of about 380 and an ask of about 500 or more. */
export const INBOX_SPLIT_FROM = 1240;

const wide = typeof matchMedia === "undefined" ? null : matchMedia(`(min-width: ${INBOX_SPLIT_FROM}px)`);
const [isWide, setWide] = createSignal(!!wide?.matches, { ownedWrite: true });
wide?.addEventListener?.("change", () => setWide(wide.matches));

/** The window has room for the list and what is open from it, side by side. */
export const inboxWide = isWide;

/** Something is open beside the list now (the frame says so): it is closed, not gone back from. */
const [isBeside, setBeside] = createSignal(false, { ownedWrite: true });
export { isBeside as inboxBeside, setBeside as setInboxBeside };
