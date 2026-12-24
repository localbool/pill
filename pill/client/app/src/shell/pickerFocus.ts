// Where the focus goes after a pick in a title's picker (the Inbox's scope, `asks/InboxScopePicker.tsx`; where a new
// thread starts, `NewTargetPicker.tsx`). A pick draws the screen afresh (App.tsx keys it on its project), and the pill
// the focus was on goes with the old one: the new screen's pill takes it, so the keyboard and a screen reader stay where
// they were.

/** How long after a pick a screen that settles is still the one it drew. */
const PICK_MS = 2000;
/** How many more frames the pill is tried for after the first, as a closing sheet keeps the page inert. */
const FRAMES = 30;

/** One picker's own hand-over: each keeps the time of its own last pick, across the screens it is drawn on. */
export interface PillFocus {
  /** A pick, said before the address moves. */
  picked(): void;
  /** Asked by a picker as it settles: whether a pick drew it. True once for each pick. */
  arrived(): boolean;
  /** The focus to the pill, tried for a few frames; anything else that took the focus meanwhile keeps it. */
  focus(): void;
}

/** `pill`: the new screen's pill. `within`: the picker's own list and sheet, whose focus it may take over. */
export function pillFocus(pill: string, within: string): PillFocus {
  let pickedAt = -Infinity;
  const attempt = (left: number): void => {
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && !at.closest(within)) return;
      const to = document.querySelector<HTMLElement>(pill);
      if (to && !to.closest("[inert]")) to.focus({ preventScroll: true });
      if (left > 0 && (!to || document.activeElement !== to)) attempt(left - 1);
    });
  };
  return {
    picked: () => {
      pickedAt = performance.now();
    },
    arrived: () => {
      if (performance.now() - pickedAt > PICK_MS) return false;
      pickedAt = -Infinity;
      return true;
    },
    focus: () => attempt(FRAMES),
  };
}
