// The long lists of models in Settings (a provider's 460, pill-router's, a harness's on one source or several): only the
// rows near what is on screen are on the page, between spacers as tall as the rows left out. A list of `VIRTUAL_ABOVE`
// rows or fewer is drawn whole, with no spacer. And the search over one (`createFind`).
//
// A row's height is measured once it is drawn; until then it is taken to be as tall as those measured are on average. The
// page scrolls natively and is never written to while it does: a write mid-fling is what an iPhone draws as the list
// yanked back. Rows met from below (after a jump down) may come out other than guessed: the spacer over them takes that
// up (`shift`), so the row being read stays put, and gives it back with one write once the scroll has rested.

import { For, createEffect, createMemo, createSignal, flush, onCleanup, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

/** The most rows a list has and is still drawn whole. */
export const VIRTUAL_ABOVE = 50;
/** Drawn beyond the screen on each side (px), and never fewer rows than this. */
const OVERSCAN = 600;
const SIDE = 8;
/** The most rows drawn, unless the screen itself and `SIDE` on each side are more. */
const MOST = 40;
/** Rows no longer wanted that may stay drawn at each end: see `steady`. */
const SLACK = 2;
/** Times the window is found again within one frame, as what it drew is measured. */
const TRIES = 4;
/** Drawn before the list knows where it stands. */
const FIRST = 20;
/** A row's height before any is measured (px). */
const GUESS = 76;
const GUESS_PHONE = 108;
/** With no scroll for this long, and no finger on it, the list is at rest. */
const REST_MS = 320;
/** Typed in a long list, how long the filter waits for the next letter. */
const TYPING_MS = 50;

// ------------------------------------------------------------ where the rows are: pure

/** Where each row starts, and after the last one the height of them all. */
export function offsetsOf(keys: readonly string[], sizes: ReadonlyMap<string, number>, guess: number): Float64Array {
  const off = new Float64Array(keys.length + 1);
  for (let i = 0; i < keys.length; i++) off[i + 1] = off[i]! + (sizes.get(keys[i]!) ?? guess);
  return off;
}

/** The row `y` falls in: the first or the last where it is past either end. */
export function rowAt(off: Float64Array, y: number): number {
  let [lo, hi] = [0, Math.max(0, off.length - 2)];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (off[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The rows to draw (`end` not among them) for a screen that shows `lo` to `hi` of the list. */
export function windowOf(off: Float64Array, lo: number, hi: number): { start: number; end: number } {
  const last = off.length - 2;
  const [first, final] = [rowAt(off, lo), rowAt(off, hi)];
  // What is always drawn, then as much of the overscan as `MOST` leaves room for, the same on both sides.
  const [least, most] = [Math.max(0, first - SIDE), Math.min(last, final + SIDE)];
  const room = Math.max(0, Math.floor((MOST - (most - least + 1)) / 2));
  return {
    start: Math.max(Math.min(least, rowAt(off, lo - OVERSCAN)), least - room, 0),
    end: Math.min(Math.max(most, rowAt(off, hi + OVERSCAN)), most + room, last) + 1,
  };
}

/**
 * `want`, but for an end of `now` that draws a row or two more: that one stays. Drawing a row can move the page by itself (a
 * row met taller than guessed, at the end of the scroll), which must not be what drops the row again.
 */
export function steady(now: { start: number; end: number }, want: { start: number; end: number }, n: number): { start: number; end: number } {
  return {
    start: now.start <= want.start && want.start - now.start <= SLACK ? now.start : want.start,
    end: now.end >= want.end && now.end - want.end <= SLACK && now.end <= n ? now.end : want.end,
  };
}

export interface Span {
  start: number;
  end: number;
  /** What the spacer over `start` holds beyond the rows it stands for (px). */
  shift: number;
}
export type Part = { row: number } | { gap: number; id: string };

/** The list from its top: its rows drawn, `pins` among them wherever they are, and a spacer for each run left out. */
export function partsOf(off: Float64Array, span: Span, pins: readonly number[]): Part[] {
  const n = off.length - 1;
  const [start, end] = [Math.min(span.start, n), Math.min(span.end, n)];
  const out: Part[] = [];
  let next = 0;
  let gaps = 0;
  const gapTo = (to: number) => {
    const px = off[to]! - off[next]! + (to === start && to > 0 ? span.shift : 0);
    // Named by its side and its place there, so a spacer is one element however the rows by it change.
    if (to > next && px > 0) out.push({ gap: px, id: `${to <= start ? "above" : "below"}-${gaps++}` });
    next = to;
  };
  const draw = (i: number) => {
    gapTo(i);
    out.push({ row: i });
    next = i + 1;
  };
  const kept = [...new Set(pins)].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
  for (const i of kept) if (i < start) draw(i);
  gapTo(start);
  gaps = 0;
  for (let i = start; i < end; i++) draw(i);
  for (const i of kept) if (i >= end) draw(i);
  gapTo(n);
  return out;
}

// ------------------------------------------------------------ the list

type Piece<T> = { key: string; item: T } | { key: string; gap: number };

/** `rows` (plain data, all of them), each the object it was in `was` where it says the same. */
export function asBefore<T extends object>(rows: readonly T[], was: readonly T[], by: (row: T) => string): readonly T[] {
  const old = new Map(was.map((row) => [by(row), row] as const));
  return rows.map((row) => {
    const o = old.get(by(row));
    return o && (o === row || JSON.stringify(o) === JSON.stringify(row)) ? o : row;
  });
}

/** Written only where it says something else: a row that stays as it is is left alone. */
const say = (el: Element, name: string, to: string | null) => {
  if (el.getAttribute(name) === to) return;
  if (to === null) el.removeAttribute(name);
  else el.setAttribute(name, to);
};

const sameList = (a: readonly string[], b: readonly string[]) => a === b || (a.length === b.length && a.every((k, i) => k === b[i]));

/**
 * The rows of a `<ul>`, each an `<li>` that `children` draws. `keepKey` names a row that stays drawn wherever the screen is
 * (its editor is open); so does the row with the keyboard in it.
 */
export function VirtualRows<T extends object>(props: { each: readonly T[]; by: (item: T) => string; keepKey?: string; children: (item: Accessor<T>) => JSX.Element }): JSX.Element {
  const by = untrack(() => props.by);
  const draw = untrack(() => props.children);
  // What the hub writes of one row comes back as a new object for each: only those that differ are told of it.
  const each = createMemo((was?: readonly T[]) => asBefore(props.each, was ?? [], by));
  const keys = createMemo(() => each().map(by), { equals: sameList });
  const places = createMemo(() => new Map(keys().map((k, i) => [k, i] as const)));

  const sizes = new Map<string, number>();
  /** Counts each change to `sizes`: what is drawn from them is drawn again. */
  let heights = 0;
  let known: { keys: readonly string[]; heights: number; off: Float64Array } | null = null;
  const offsets = (list: readonly string[]) => {
    if (known?.keys !== list || known.heights !== heights) {
      let sum = 0;
      sizes.forEach((h) => (sum += h));
      const guess = sizes.size ? sum / sizes.size : document.documentElement.dataset.uAt === "phone" ? GUESS_PHONE : GUESS;
      known = { keys: list, heights, off: offsetsOf(list, sizes, guess) };
    }
    return known.off;
  };

  type Now = Span & { focus: string; heights: number };
  let now: Now = { start: 0, end: FIRST, shift: 0, focus: "", heights: 0 };
  const [span, setSpan] = createSignal<Now>(now, { ownedWrite: true });
  const put = (next: Now) => {
    if ((Object.keys(next) as Array<keyof Now>).every((k) => next[k] === now[k])) return;
    now = next;
    setSpan(next);
  };

  // A model's piece is one object for as long as the model is, so a scroll tells the rows that stay nothing.
  const held = new WeakMap<T, Piece<T>>();
  const pieceOf = (item: T): Piece<T> => {
    let p = held.get(item);
    if (!p) held.set(item, (p = { key: by(item), item }));
    return p;
  };
  const pieces = createMemo((): Piece<T>[] => {
    const all = each();
    if (all.length <= VIRTUAL_ABOVE) return all.map(pieceOf);
    const s = span();
    const pins = [props.keepKey, s.focus].map((k) => (k ? (places().get(k) ?? -1) : -1));
    return partsOf(offsets(keys()), s, pins).map((p) => ("row" in p ? pieceOf(all[p.row]!) : { key: `\u0000${p.id}`, gap: p.gap }));
  });

  // ---------------------------------------------------------- measured, and moved as the page scrolls

  const drawn = new Map<string, HTMLElement>();
  const keyOf = new WeakMap<Element, string>();
  const watched = new Set<Element>();
  let list: HTMLElement | null = null;
  /** Everything around the list that may cut it off: the pane that scrolls it among them. */
  let cuts: HTMLElement[] = [];
  /** The row at the top of the screen, and where in the list it stands (px): it stays there whatever is measured. */
  let reading: { key: string; at: number } | null = null;
  let width = 0;
  let frame = 0;
  /** Looks since the last frame, each brought on by what the one before it drew. */
  let tries = 0;
  let resting: ReturnType<typeof setTimeout> | undefined;
  let touched = false;
  let giving = false;

  const measured = (key: string, h: number) => {
    if (h <= 0 || Math.abs((sizes.get(key) ?? 0) - h) < 0.05) return;
    sizes.set(key, h);
    heights++;
  };
  const measure = (el: HTMLElement, key: string) => measured(key, el.getBoundingClientRect().height);
  /** Another width wraps every row anew: what was measured at the last one says nothing. */
  const rewrapped = () => {
    if (!list?.clientWidth || list.clientWidth === width) return;
    width = list.clientWidth;
    sizes.clear();
    drawn.forEach(measure);
  };
  /** What the spacer above has to take up for the row being read to stay where it is. */
  const shiftFor = (off: Float64Array) => {
    const i = reading && untrack(places).get(reading.key);
    return now.start > 0 && i !== undefined && i !== null ? reading!.at - off[i]! : 0;
  };
  /** Finds the rows to draw for where the screen is now. */
  const look = () => {
    const all = untrack(keys);
    if (giving || all.length <= VIRTUAL_ABOVE || !list?.isConnected) return;
    const box = list.getBoundingClientRect();
    if (!box.width) return;
    let [top, bottom] = [0, innerHeight];
    for (const el of cuts) {
      const b = el.getBoundingClientRect();
      [top, bottom] = [Math.max(top, b.top), Math.min(bottom, b.bottom)];
    }
    rewrapped();
    const off = offsets(all);
    let shift = shiftFor(off);
    const [lo, hi] = [top - box.top, Math.max(top, bottom) - box.top];
    const { start, end } = steady(now, windowOf(off, lo - shift, hi - shift), all.length);
    shift = start ? Math.max(shift, -off[start]!) : 0;
    const at = rowAt(off, lo - shift);
    reading = { key: all[at]!, at: off[at]! + shift };
    let row: Element | null = document.activeElement;
    while (row && row.parentElement !== list) row = row.parentElement;
    put({ start, end, shift, focus: (row && keyOf.get(row)) ?? "", heights });
  };
  const soon = () => {
    frame ||= requestAnimationFrame(() => {
      frame = tries = 0;
      look();
    });
  };
  /** At rest, what the spacer took up is given back: it and the scroll change together, so nothing moves on screen. */
  const rest = () => {
    const el = reading && drawn.get(reading.key);
    if (!now.shift || !el) return;
    if (touched) return wait();
    const was = el.getBoundingClientRect().top;
    reading!.at -= now.shift;
    // The rows stay as they are until the scroll is written: it brings the next look.
    giving = true;
    put({ ...now, shift: 0 });
    flush();
    giving = false;
    const by = el.getBoundingClientRect().top - was;
    const pane = cuts.find((c) => c.scrollHeight > c.clientHeight + 1) ?? document.scrollingElement;
    if (pane && Math.abs(by) >= 0.5) pane.scrollTop += by;
  };
  const wait = () => {
    clearTimeout(resting);
    resting = setTimeout(rest, REST_MS);
  };

  const sizer = new ResizeObserver((seen) => {
    const was = heights;
    rewrapped();
    for (const e of seen) {
      const key = keyOf.get(e.target);
      if (key === undefined || !e.contentRect.width) continue;
      measured(key, e.borderBoxSize?.[0]?.blockSize ?? e.target.getBoundingClientRect().height);
    }
    if (heights === was) return;
    // The spacers now, before this frame is painted; other rows in the next one, as an observer never sees those it adds.
    const off = offsets(untrack(keys));
    put({ ...now, shift: Math.max(shiftFor(off), -(off[now.start] ?? 0)), heights });
    soon();
    if (now.shift) wait();
  });

  const onScroll = (e: Event) => {
    if (!list || !(e.target as Node).contains(list)) return;
    soon();
    wait();
  };
  const cutsOf = (el: HTMLElement) => {
    const out: HTMLElement[] = [];
    for (let x = el.parentElement; x && x !== document.body; x = x.parentElement) if (getComputedStyle(x).overflowY !== "visible") out.push(x);
    return out;
  };
  const onResize = () => {
    if (list) cuts = cutsOf(list);
    soon();
  };
  // Its end is told to what was touched alone, which may have left the page by then: heard there, never from the window.
  const onLift = (e: TouchEvent) => {
    touched = e.touches.length > 0;
    if (!touched) for (const k of ["touchend", "touchcancel"] as const) (e.currentTarget as HTMLElement).removeEventListener(k, onLift);
  };
  const onTouch = (e: TouchEvent) => {
    touched = true;
    for (const k of ["touchend", "touchcancel"] as const) (e.target as HTMLElement).addEventListener(k, onLift, { passive: true });
  };
  const passive = { passive: true, capture: true } as const;
  /** Heard only once the list is long, from the page the rows are in. */
  const listen = (el: HTMLElement) => {
    if (!list) {
      addEventListener("scroll", onScroll, passive);
      addEventListener("resize", onResize, { passive: true });
      window.visualViewport?.addEventListener("resize", onResize, { passive: true });
      addEventListener("touchstart", onTouch, passive);
    }
    list = el;
    cuts = cutsOf(el);
  };
  onCleanup(() => {
    sizer.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(resting);
    removeEventListener("scroll", onScroll, passive);
    removeEventListener("resize", onResize);
    window.visualViewport?.removeEventListener("resize", onResize);
    removeEventListener("touchstart", onTouch, passive);
  });

  // Another list (searched, or one more found): the row being read is no measure of where this one stands.
  createEffect(keys, () => {
    reading = null;
    put({ ...now, shift: 0 });
  });
  // Drawn: what is new is measured before it is painted, and the window found again from what it came to.
  createEffect(
    () => [pieces(), keys().length] as const,
    ([, n]) => {
      const long = n > VIRTUAL_ABOVE;
      const ul = drawn.values().next().value?.parentElement;
      if (long && ul && ul !== list) listen(ul);
      const at = untrack(places);
      drawn.forEach((el, key) => {
        if (long && !watched.has(el)) {
          watched.add(el);
          sizer.observe(el);
        }
        // Which of how many it is, for a screen reader: the page holds only some of them.
        say(el, "aria-posinset", long ? `${(at.get(key) ?? 0) + 1}` : null);
        say(el, "aria-setsize", long ? `${n}` : null);
      });
      // Measured once all is written, so the page is laid out once and not again for each row.
      if (long) drawn.forEach((el, key) => sizes.has(key) || measure(el, key));
      // Found again at once, before the paint; should it still not settle, in the next frame, so it can never hold up the page.
      if (tries++ < TRIES) look();
      else if (long) soon();
    },
  );

  return (
    <For each={pieces()} keyed={(p) => p.key}>
      {(p) => {
        const first = untrack(p);
        if ("gap" in first) return <li class="acx-vpad" role="presentation" aria-hidden="true" style={{ height: `${(p() as { gap: number }).gap}px` }} />;
        const el = draw(() => (p() as { item: T }).item);
        if (el instanceof HTMLElement) {
          drawn.set(first.key, el);
          keyOf.set(el, first.key);
          onCleanup(() => {
            if (drawn.get(first.key) === el) drawn.delete(first.key);
            watched.delete(el);
            sizer.unobserve(el);
          });
        }
        return el;
      }}
    </For>
  );
}

// ------------------------------------------------------------ its search

/**
 * The search over a list: `q` is what the field shows, at once; `asked` what the rows are found by, a moment after the last
 * letter in a long list, so fast typing never queues one filter behind another; `found` the rows.
 */
export function createFind<T>(rows: Accessor<readonly T[]>, words: (row: T) => string) {
  const [q, setQ] = createSignal("");
  const [asked, setAsked] = createSignal("");
  // Each row's words once, and only while something is asked for.
  const indexed = createMemo(() => rows().map((row) => ({ row, words: words(row).toLowerCase() })), { lazy: true });
  const found = createMemo((): readonly T[] => {
    const w = asked().trim().toLowerCase();
    return w ? indexed().filter((r) => r.words.includes(w)).map((r) => r.row) : rows();
  });
  let typing: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(typing));
  const type = (text: string) => {
    setQ(text);
    clearTimeout(typing);
    if (!text.trim() || untrack(rows).length <= VIRTUAL_ABOVE) setAsked(text);
    else typing = setTimeout(() => setAsked(text), TYPING_MS);
  };
  return { q, type, asked: createMemo(() => asked().trim()), found };
}
