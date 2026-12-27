// A list opened from and gone back to stays where it was scrolled: the Inbox, an outcome and Routines are taken out of
// the page while what was opened from them is on screen, and drawn afresh as Back (or a swipe back) returns. Where each
// was scrolled is kept for as long as the page lives, by whose list it is, on every surface alike, and put back as the
// sidebar's column is (`sidebarScroll.ts` `holdScroll`).
//
// Only a step back (or forward) onto the history entry it was left on finds it there, as Inbox History does
// (`steppedBackTo`): opened afresh (the dock, the sidebar, Search, a link) it starts at its top, and what was kept of it
// is dropped. The entries it stood on are taken while it is on screen: by the time it goes, the browser is on another.
// A press may write a screen over an entry the list stood on, which keeps the browser's name for it: a phone's root (the
// Inbox) over the stack's first, another project's Inbox over the one shown and back again (`InboxScopePicker`). So an
// entry is known by its name and by how often it was written over (`timesWrittenOver`): the list opened on it so is
// opened afresh, and those left on any other entry are still come back to. Where the browser names no entries, a list is
// come back to only while no press has opened a screen since the browser last stepped (`pressedSinceStep`).
//
// A row the screen means to be seen (the ask Back came from, or the one stepped to since) wins over the place kept,
// however long the list is now: each time the place is put back, the row is brought into view in the same turn, so it is
// never seen elsewhere first. A list drawn afresh comes in by parts (its rows, then what stands above them), and a screen
// may scroll it meanwhile, reckoned on a list half in: until its length has been still for a few frames, a move no hand
// made is put right, not believed.
//
// A list that stays while what it opened stands beside it (the Inbox on a wide window) is narrower meanwhile: its rows
// wrap otherwise, and the row opened is brought into view. So a place is kept for each width a list was at, and as it is
// that wide again it is put back there, unless a hand scrolled it since. Closing what was open brings its row into view
// before the list is wide again, by where the row stood while it was narrow: so it is brought into view once more then.

import { createEffect, onCleanup, untrack } from "solid-js";
import { entryShown, steppedBackTo } from "../asks/inboxHistory";
import { lastTraversalAt, place, pressedSinceStep, stepAhead, timesWrittenOver } from "../route";
import { onHubSwitch } from "./hubSwitch";
import { LEAVING, holdScroll, seenOf } from "./sidebarScroll";
import type { ScrollPos } from "./sidebarScroll";
import { scrollerOf } from "./window";

/** A list as it was left. */
interface Left {
  /** The history entries it stood on (`entryNow`), where the browser names them: a set, as it may stay on screen from one to another. */
  on: Set<string>;
  /** Where it was scrolled last, and at each width it was at. */
  last?: ScrollPos;
  at: Map<number, ScrollPos>;
}

/** Each list as it was left, for as long as the page lives. Another hub's lists are other lists. */
const lists = new Map<string, Left>();
onHubSwitch(() => lists.clear());

/** Whether a list left as `left` is come back to on the entry `here`, the browser having last stepped at `stepped`. */
export function comeBackTo(left: Pick<Left, "on"> | undefined, here: string | null, stepped: number, now: number = Date.now()): boolean {
  if (!left) return false;
  return (left.on.size ? [...left.on] : [null]).some((entry) => steppedBackTo({ entry }, here, stepped, now));
}

/** The entry the screen stands on, where the browser names it: its name, and how many times it was written over. */
function entryNow(): string | null {
  const name = entryShown(stepAhead());
  return name && `${name} ${timesWrittenOver(name)}`;
}

/** A row a screen marks as the one open beside its list (the Inbox's). */
const OPEN_ROW = ".akr-op";
const SCROLLS = /(auto|scroll|overlay)/;

/** A hand scrolling: a wheel, a finger, the scrollbar (a press on the scroller itself) or a key (`SCROLL_KEYS`). */
const SCROLLED = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
/** The keys that scroll a page. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

const TOP: ScrollPos = { top: 0, left: 0 };

/** How many frames a list's length is still for before it is taken as all in. */
export const STILL_FRAMES = 4;

/** What scrolls `el`: itself, or the first ancestor that does. */
function scrollsOf(el: HTMLElement): HTMLElement | null {
  if (SCROLLS.test(getComputedStyle(el).overflowY)) return el;
  return scrollerOf(el) as HTMLElement | null;
}

/** The row the screen brought into view: the one holding the keyboard (never a head's button), else the one open beside. */
function rowMeant(scroller: HTMLElement): Element | null {
  const at = document.activeElement;
  const row = at && scroller.contains(at) ? at.closest("li") : null;
  return row && scroller.contains(row) ? row : scroller.querySelector(OPEN_ROW);
}

/** Whether any of `row` is out of the scroller's view. */
function outOfSight(row: Element, scroller: HTMLElement): boolean {
  const r = row.getBoundingClientRect();
  const s = scroller.getBoundingClientRect();
  return r.height > 0 && (r.top < s.top - 1 || r.bottom > s.bottom + 1);
}

export interface KeptList {
  /** The list's `ref`: its own element, or its scroller. Called again for another element, it follows that one. */
  (el: HTMLElement): void;
  /** Whether the list on screen was come back to, by a step through the history: else it was opened afresh, at its top. */
  back(): boolean;
  /**
   * Lets go of the place kept and puts the list at its top, as one opened afresh: the screen has something to say (the
   * Inbox's All clear). `show` finds that in the list: where the top leaves any of it out of view (it stands under the
   * notices), the list is scrolled down by the least that shows it all, at once, and that is the place kept. One not in
   * the page yet comes in so.
   */
  drop(show?: (list: HTMLElement) => Element | null): void;
}

/**
 * Keeps the place of the list `key` names (its screen, and its project or id). Called again for another element (the
 * phone's list, the desktop's) it follows that one: the same visit where the one before is still on the page, else a
 * visit of its own (an outcome whose task was open in its place).
 */
export function keepListScroll(key: string): KeptList {
  let undo: (() => void) | null = null;
  let toTop: (() => void) | null = null;
  let gone = false;
  let list: HTMLElement | null = null;
  /** What `drop` was given to show, until the list is let go of: its time ran out, or a hand took over. */
  let showing: ((list: HTMLElement) => Element | null) | null = null;
  /** The element whose visit is read already (`visit`): the entry the screen goes on to is another visit's until then. */
  let seated: HTMLElement | null = null;

  const mine = (): Left => {
    let left = lists.get(key);
    if (!left) lists.set(key, (left = { on: new Set(), at: new Map() }));
    return left;
  };
  /** The entry the list stands on now, kept with it. */
  const note = () => {
    const here = entryNow();
    if (here) mine().on.add(here);
  };
  /** Whether the entry the screen is on now is one it was left on: by the clock, only while no press came since the step. */
  const cameBack = (): boolean => comeBackTo(lists.get(key), entryNow(), pressedSinceStep() ? 0 : lastTraversalAt());
  /** A visit begins: whether it is one come back to. Afresh, nothing kept of it stands. */
  const visit = (): boolean => {
    const back = cameBack();
    if (!back) lists.delete(key);
    note();
    return back;
  };
  /** Where the screen stands: its entry, or its address where the browser names no entries. */
  const standing = () => entryNow() ?? JSON.stringify(untrack(place));
  // Only read as the screen is made, which may be without its list (an outcome made with its task open, by Back from that
  // task's thread): what is kept stands until a list is in the page, on the entry it is in the page on (`ref`).
  const made = standing();
  let back = cameBack();

  const attach = (el: HTMLElement) => {
    const scroller = scrollsOf(el);
    if (!scroller) return;
    let width = scroller.clientWidth;
    let letGo: (() => void) | null = null;
    /** Whether the list held was drawn just now, and is still coming in. */
    let fresh = false;
    let coming = false;
    /** The row it is held for, kept should it lose the keyboard. */
    let row: Element | null = null;
    const stop = () => {
      letGo?.();
      letGo = null;
      row = null;
    };
    const keep = () => {
      // A list already gone from a scroller that stays says how long the next screen is, not where the list was; one
      // changing width has not said where it stands at the new one.
      if (!el.isConnected || scroller.clientWidth !== width) return;
      const seen = seenOf(scroller);
      if (seen.width <= 0 && seen.height <= 0) return;
      const left = mine();
      left.last = { top: seen.top, left: seen.left };
      if (width > 0) left.at.set(width, left.last);
      note();
    };
    const capture = () => {
      if (!letGo) keep();
    };
    /** Brings what `drop` shows, else the row the screen means, into view, if it is out of it: whether it was. */
    const reveal = (): boolean => {
      row = showing ? showing(el) : (rowMeant(scroller) ?? (row?.isConnected ? row : null));
      if (!row || !outOfSight(row, scroller)) return false;
      row.scrollIntoView({ block: "nearest" });
      return true;
    };
    // Counted a frame at a time, its layout never read for it: the length is read as the place is put back alone.
    let length = -1;
    let still = 0;
    let frame = 0;
    const count = () => {
      frame = ++still < STILL_FRAMES && coming ? requestAnimationFrame(count) : 0;
      if (!frame) coming = false;
    };
    const watchLength = () => {
      if (!coming || scroller.scrollHeight === length) return;
      length = scroller.scrollHeight;
      still = 0;
      if (!frame) frame = requestAnimationFrame(count);
    };
    /**
     * Holds the list at `want`, the row meant to be seen in view. One drawn just now (`now`) is held for its whole time, as
     * what stands above the row may still be to come; one that was here all along has all its rows, so once the row is
     * brought into view that is where the list is.
     */
    const hold = (want: ScrollPos | undefined, now: boolean) => {
      stop();
      if (!want) return;
      fresh = coming = now;
      length = -1;
      let shown = false;
      letGo = holdScroll(
        scroller,
        want,
        (how) => {
          letGo = null;
          row = null;
          showing = null;
          if (how !== "hand") capture();
        },
        {
          hands: window,
          meant: () => !coming,
          after: () => {
            watchLength();
            const moved = reveal();
            // Kept from the first: what opens another screen may end the hold with no word of where the list was.
            if (showing) keep();
            if (!moved || fresh) return;
            shown = true;
            if (letGo) (stop(), capture());
          },
        },
      );
      if (shown) (stop(), capture());
    };
    // A row given the keyboard is the one meant until a hand scrolls the list: in view at once while the list is held,
    // before it is painted, and again as the list changes width, however long after that comes on a slow device.
    let rowGiven = false;
    const onFocus = () => {
      rowGiven = !!document.activeElement?.closest("li");
      if (letGo) reveal();
    };
    const onLeave = () => {
      stop();
      showing = null;
      capture();
    };
    // Scrolled by hand at this width: where it was at another says nothing any more.
    const onScrolled = (e: Event) => {
      if (e.type === "keydown" && !SCROLL_KEYS.has((e as KeyboardEvent).key)) return;
      if (e.type === "pointerdown" && e.target !== scroller) return;
      rowGiven = false;
      const at = lists.get(key)?.at;
      for (const w of [...(at?.keys() ?? [])]) if (w !== width) at?.delete(w);
    };
    // Told after layout and before the frame is painted, so the list is never seen at its new width in the wrong place.
    const ro = new ResizeObserver(() => {
      const now = scroller.clientWidth;
      if (!now || now === width) return;
      const holding = !!letGo;
      // One drawn just now finds its width as the screen it takes the place of goes: it is still coming in.
      const still = holding && fresh;
      width = now;
      const left = lists.get(key);
      const there = left?.at.get(width);
      if (showing) hold(TOP, true);
      else if (there) hold(there, still);
      else if (holding) hold(left?.last, still);
      else if (rowGiven && reveal()) capture();
    });
    toTop = () => {
      stop();
      rowGiven = false;
      // Held there as one drawn just now: what stands over it (the notices) may still be to come, or find its width.
      if (showing) return hold(TOP, true);
      scroller.scrollTop = 0;
      capture();
    };
    const left = lists.get(key);
    hold(showing ? TOP : (left?.at.get(width) ?? left?.last), true);
    ro.observe(scroller);
    scroller.addEventListener("scroll", capture, { passive: true });
    scroller.addEventListener("focusin", onFocus);
    for (const t of LEAVING) scroller.addEventListener(t, onLeave, { capture: true, passive: true });
    for (const t of SCROLLED) scroller.addEventListener(t, onScrolled, { capture: true, passive: true });
    undo = () => {
      stop();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      ro.disconnect();
      scroller.removeEventListener("scroll", capture);
      scroller.removeEventListener("focusin", onFocus);
      for (const t of LEAVING) scroller.removeEventListener(t, onLeave, { capture: true });
      for (const t of SCROLLED) scroller.removeEventListener(t, onScrolled, { capture: true });
    };
  };

  // On screen from one entry to the next (what it opened standing beside it): it is left on each of them.
  createEffect(
    () => place(),
    () => {
      if (seated?.isConnected) note();
    },
  );
  onCleanup(() => {
    gone = true;
    undo?.();
    undo = toTop = showing = null;
    list = seated = null;
  });

  const ref = (el: HTMLElement) => {
    // The first is the visit the screen was made for, unless the screen has gone on to another entry since; one after an
    // element gone from the page is a visit of its own.
    const again = !!list && !list.isConnected;
    list = el;
    undo?.();
    undo = toTop = null;
    // Once in the page (until then nothing scrolls it), and before it is painted.
    queueMicrotask(() => {
      if (gone || list !== el || !el.isConnected) return;
      if (again || (!seated && standing() !== made)) back = visit();
      else if (!seated) {
        if (!back) lists.delete(key);
        note();
      }
      seated = el;
      attach(el);
    });
  };
  const drop = (show?: (list: HTMLElement) => Element | null) => {
    back = false;
    showing = show ?? null;
    lists.delete(key);
    toTop?.();
  };
  return Object.assign(ref, { back: () => back, drop });
}
