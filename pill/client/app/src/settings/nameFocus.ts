// The keyboard given to a page's name (Settings' pages and a project's settings), where the name may not take it at once.

/** An open popover, dialog, confirm (an alertdialog) or menu keeps the focus: one taken from a menu closes it. */
export const overlayOpen = () =>
  !!document.querySelector("[data-slot=popover-content][data-open], [role=dialog][data-open], [role=alertdialog][data-open], [data-slot=menu-content][data-open], [data-slot=menu-content]:popover-open:not([data-closed])");

/**
 * The name may not take it yet: a page whose code came in part way through a phone's slide is not seen for a frame or two
 * (`data-tx-in=wait`), and under the first sync's screen or the App lock the frame is inert. Asked for on each frame for a
 * while (longer while inert), until the name holds it, and only while its page is `still` shown, no overlay is open and
 * the focus is where it was (`on`, before the name was first asked): one the member moved is theirs. `onFrame` keeps the
 * one frame waited for, so whoever draws the page can call it off.
 */
export function keepAsking(name: () => HTMLElement | undefined, on: Element | null, still: () => boolean, onFrame: (fn: () => void) => void): void {
  if (document.activeElement === name()) return;
  const start = performance.now();
  let end = start + 1500;
  const hold = () => {
    const el = name();
    const at = document.activeElement;
    if (at === el || !still() || !el?.isConnected || overlayOpen()) return;
    if (at && at !== document.body && at.isConnected && at !== on) return;
    el.focus({ preventScroll: true });
    const now = performance.now();
    if (el.closest("[inert]")) end = Math.min(start + 15_000, Math.max(end, now + 1500));
    if (document.activeElement !== el && now < end) onFrame(hold);
  };
  onFrame(hold);
}
