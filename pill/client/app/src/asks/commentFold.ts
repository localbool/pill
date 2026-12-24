// The answer bar's comment, folded to its icon where the bar is too narrow to hold it beside the buttons (owner, Asks S2
// visual review, itm_01MA6KNXBHR8H8844HHZ0FP6WR): under 700px of ask the field would take a row of its own over the
// buttons, so it gives way to one icon button at the head of the buttons' row, and the bar stays one line. Where it
// fits, the field stays as it is and the icon is never drawn (`asks-focus.css`, `.akb-row[data-fold]`: the container
// query decides, so nothing is measured). The icon opens the field and puts the caret in it; Escape in an empty field,
// or the icon again, folds it back. A comment that holds anything (words, a file or a reference, one still going up)
// never folds. The field the answer itself is written in (Your answer) never folds either: `can` says when it may.

import { createSignal, flush, untrack } from "solid-js";
import type { Held } from "./held";
import { heldOf } from "./held";
import { carriesNote, noteGoing } from "./noteWords";

/** Whether a part's comment holds anything: words, a file or a reference, or a file still on its way up. */
export function commentHeld(h: Held): boolean {
  return !!(h.note ?? "").trim() || carriesNote(h) || noteGoing(h);
}

export type CommentFold = {
  /** The field may give way to its icon now: it is a comment, not opened, and holds nothing. */
  folded: () => boolean;
  /** The icon is drawn (where the bar is narrow): a comment that holds nothing and is not being spoken, opened or not. */
  toggles: () => boolean;
  /** Opened (by the icon, the focus in the field, or drawn again holding something) for this ask's part. */
  open: () => boolean;
  /** The field's textarea, for the caret. */
  area: (el: HTMLTextAreaElement) => void;
  /** The icon, for the focus back. */
  button: (el: HTMLButtonElement) => void;
  /** Where the focus goes back to from the comment's chips: the field, or the icon when the field is folded away. */
  back: () => HTMLElement | undefined;
  /** The field's mic: while it records or writes down, the comment never folds and the icon is not drawn. */
  recording: (on: (() => boolean) | undefined) => void;
  /** The icon pressed: opened with the caret in it, or (opened and empty) folded back. */
  toggle: () => void;
  /** The focus landed in the comment (a Tab, a click where it shows): it stays open. Never for Your answer. */
  focused: () => void;
  /** Escape in the field: folded back to its icon, and the focus with it, when it holds nothing and the icon is on screen. */
  escape: (e: KeyboardEvent) => void;
};

export function commentFold(o: { ask: () => string; part: () => string; can: () => boolean }): CommentFold {
  const key = () => `${o.ask()}\0${o.part()}`;
  const held = () => commentHeld(heldOf(o.ask(), o.part()));
  // Open for one ask's part: another part or ask drawn in the same bar starts folded. Drawn again holding something (a
  // chip, its words), it starts open, so taking the last chip away leaves the field, and the focus, where they were.
  const [openedFor, setOpenedFor] = createSignal<string | null>(untrack(held) ? untrack(key) : null, { ownedWrite: true });
  const [mic, setMic] = createSignal<{ on: () => boolean } | null>(null, { ownedWrite: true });
  let area: HTMLTextAreaElement | undefined;
  let button: HTMLButtonElement | undefined;
  const open = () => openedFor() === key();
  const active = () => held() || !!mic()?.on();
  const toggles = () => o.can() && !active();
  // The icon is drawn only where the bar is narrow: a fold anywhere else would send the focus to nothing.
  const iconShown = () => !!button && button.isConnected && button.getClientRects().length > 0;
  const folded = () => toggles() && !open();
  const fold = () => {
    if (active()) return;
    setOpenedFor(null);
    flush();
    button?.focus();
  };
  return {
    folded,
    toggles,
    open,
    area: (el) => (area = el),
    button: (el) => (button = el),
    back: () => (folded() && iconShown() ? button : area),
    recording: (on) => setMic(on ? { on } : null),
    toggle: () => {
      if (open()) return fold();
      setOpenedFor(key());
      flush();
      area?.focus();
    },
    focused: () => {
      if (o.can() && !open()) setOpenedFor(key());
    },
    escape: (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || !toggles() || !iconShown()) return;
      e.preventDefault();
      e.stopPropagation();
      fold();
    },
  };
}
