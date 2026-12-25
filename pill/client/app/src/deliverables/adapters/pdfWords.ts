// Words chosen on a PDF's page with a mouse or a trackpad, by `textglide` (0.1.1, MIT): it follows the page's columns and
// lines, where the browser's own choice follows the text layer's order and jumps across them. One of these for each PDF
// view, one textglide controller for each document open in it, loaded the first time a view can use it.
//
// Everything else keeps the browser's own choice of words over pdf.js's text layer, as it was: a finger, a pen, Firefox,
// an iPad (its trackpad too), a range set by a script, and every view while textglide has not loaded (or could not).
// `read()` is null then, and its callers read the browser's.
//
// textglide sets the browser's selection to the same words once a drag ends, so the context menu's Copy and Look Up
// work. It never changes the text layer (it measures it), so Find's marks stand.

import type { DocumentSelection, PdfSelectionController, RegisteredPageHandle } from "textglide";
import { clamp01, rectFrom } from "./selectors";
import type { NormalizedRect } from "./types";

/** Words chosen on a page (0-based), as textglide has them: a box for each line's run, in reading order. */
export interface GlidePick {
  page: number;
  rects: NormalizedRect[];
  text: string;
}

/** The editor's tools that work on the page's words: Select raises the words bar, the others mark on release. */
export const TEXT_PICK_TOOLS: ReadonlySet<string> = new Set(["select", "highlight", "underline", "strike"]);

/** What a press on the view is, as `ignorePress` weighs it. */
export interface GlidePress {
  type: string;
  button: number;
  primary: boolean;
  /** A Mac's Ctrl+click: it opens the context menu over the words chosen, and never lets them go. */
  menu?: boolean;
  onPage: boolean;
  /** On a note's pin, or anything the editor draws over the page. */
  onMark: boolean;
  /** On words textglide takes for a watermark or a margin's stamp: it would choose the nearest line in their place. */
  onStamp?: boolean;
  /** The editor's tool; null while the PDF is only read. */
  tool: string | null;
  /** Notes is open: a press off the words pins or boxes the page. */
  annotating: boolean;
  onWords: boolean;
}

/** Whether a press is left to the page and the browser, never taken for a choice of words. */
export function ignorePress(p: GlidePress): boolean {
  if (p.type !== "mouse" || p.button !== 0 || !p.primary || p.menu || !p.onPage || p.onMark || p.onStamp) return true;
  if (p.tool !== null) return !TEXT_PICK_TOOLS.has(p.tool);
  return p.annotating && !p.onWords;
}

/** The box around every one of `rects`, on the page; null for none. */
export function union(rects: readonly NormalizedRect[]): NormalizedRect | null {
  if (rects.length === 0) return null;
  const x = clamp01(Math.min(...rects.map((r) => r.x)));
  const y = clamp01(Math.min(...rects.map((r) => r.y)));
  return { x, y, w: clamp01(Math.max(...rects.map((r) => r.x + r.w))) - x, h: clamp01(Math.max(...rects.map((r) => r.y + r.h))) - y };
}

/** A box on screen, as the browser gives a selection's. */
export type ScreenBox = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/**
 * The browser's own choice of words as one box for each line's run on the page, so a tint is laid once. For a line wholly
 * chosen the browser gives both the text layer's span and the words in it, in no order to lean on; boxes on one line that
 * touch are one, and a column's and the next one's, with room between them, stay two.
 */
export function lineBoxes(boxes: Iterable<ScreenBox>, page: { left: number; top: number; width: number; height: number }): NormalizedRect[] {
  /** Boxes this near on a line (in screen pixels) are one run of it. */
  const NEAR = 2;
  const oneRun = (a: ScreenBox, b: ScreenBox) =>
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top) && Math.max(a.left, b.left) - Math.min(a.right, b.right) <= NEAR;
  let out: ScreenBox[] = [];
  for (const box of boxes) {
    if (box.right - box.left <= 0.5 || box.bottom - box.top <= 0.5) continue;
    let run: ScreenBox = box;
    // Grown by one, it may touch another: until it touches none.
    for (let near = out.filter((b) => oneRun(b, run)); near.length > 0; near = out.filter((b) => oneRun(b, run))) {
      const all = [run, ...near];
      run = { left: Math.min(...all.map((b) => b.left)), top: Math.min(...all.map((b) => b.top)), right: Math.max(...all.map((b) => b.right)), bottom: Math.max(...all.map((b) => b.bottom)) };
      out = out.filter((b) => !near.includes(b));
    }
    out.push(run);
  }
  return out.map((b) => rectFrom((b.left - page.left) / page.width, (b.top - page.top) / page.height, (b.right - page.left) / page.width, (b.bottom - page.top) / page.height));
}

/** Whether pdf.js made one box for each item of the page's text: textglide places words by the pair. */
export const itemsMatch = (items: readonly unknown[], textDivs: readonly unknown[]): boolean => items.length === textDivs.length;

/**
 * Whether this device has a mouse or a trackpad and a browser textglide works in, said now and each time a pointer
 * comes or goes. A phone never does, so it never loads textglide.
 *
 * An iPad is held back whatever its pointers: iOS Safari is listed as without `::selection`, which is how the browser's
 * own choice is kept from being painted under textglide's. It calls itself a Mac, but a Mac has no touch points. Until
 * someone has seen it with a trackpad.
 */
export function watchGlide(set: (ok: boolean) => void): () => void {
  if (typeof matchMedia !== "function" || /\bFirefox\//.test(navigator.userAgent)) return () => undefined;
  if (/Macintosh|iP(hone|ad|od)/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) return () => undefined;
  const fine = matchMedia("(any-pointer: fine)");
  const read = () => set(fine.matches);
  read();
  fine.addEventListener?.("change", read);
  return () => fine.removeEventListener?.("change", read);
}

/** What the view knows of a press, read as it lands. */
export interface PdfWordsHost {
  tool: () => string | null;
  annotating: () => boolean;
  onWords: (target: EventTarget | null) => boolean;
}

export interface PdfWords {
  /** Takes up a document's words in `view`, whose page is `page`; the answer lets it go. */
  open(view: HTMLElement, page: HTMLElement): () => void;
  /** The page as just drawn: words chosen on it before it was drawn again (a zoom) stay chosen. */
  show(handle: RegisteredPageHandle): void;
  /** The page is about to be drawn again: its text layer goes. */
  hide(): void;
  /** The words chosen; null for none, while a drag still chooses them, and where the browser's own choice stands. */
  read(): GlidePick | null;
  /** Whether the press held now, or the one just let go, is textglide's. */
  gliding(): boolean;
  clear(): void;
  /** Every word of the page shown; false where the browser's own Select all is left to do it. */
  selectAll(): boolean;
  /** A pointer let go of the words it chose (never keys, never `selectAll`). */
  onDone(fn: (pick: GlidePick) => void): () => void;
  /** The words chosen changed, or were let go (null). Not said while a drag still chooses them. */
  onChange(fn: (pick: GlidePick | null) => void): () => void;
}

/** A field that takes words: a copy there is its own. */
const FIELD = "input, textarea, [contenteditable]:not([contenteditable='false'])";
const MARKS = ".dla-pin, .pdfe-overlay";

/** Whether a key pressed on `at` is a field's own. */
export const inField = (at: EventTarget | null): boolean => at instanceof Element && !!at.closest(FIELD);

/** The view that holds the chosen words: Compare draws two, and Copy gives one's. */
let activeHolder: PdfWords | null = null;

export function createPdfWords(host: PdfWordsHost, load: () => Promise<typeof import("textglide")> = () => import("textglide")): PdfWords {
  let ctl: PdfSelectionController | null = null;
  let viewEl: HTMLElement | null = null;
  /** The page as last drawn, null while it is drawn again; and which page textglide last took. */
  let drawn: RegisteredPageHandle | null = null;
  let taken: number | null = null;
  /**
   * The press on the view: held now, or let go in this turn (its `mouseup` still asks whose it was). Let go, it takes
   * nothing more: other words chosen before the turn ends are someone else's. `said`: its own words were told already.
   */
  let press: { ignored: boolean; glide: boolean; held: boolean; said: boolean } | null = null;
  let letGo: ReturnType<typeof setTimeout> | undefined;
  /** Where the browser's selection stood as textglide last set it: any other is someone else's. */
  let synced: { a: Node | null; ao: number; f: Node | null; fo: number } | null = null;
  /** The last press landed outside the file's surface: if the browser lets its selection go for it, these go too. */
  let away = false;
  const done = new Set<(pick: GlidePick) => void>();
  const changed = new Set<(pick: GlidePick | null) => void>();
  const on = <T>(all: Set<T>, fn: T) => {
    all.add(fn);
    return () => void all.delete(fn);
  };

  const pickOf = (sel: DocumentSelection | null): GlidePick | null => {
    if (!sel || sel.isDragging || sel.incompletePages.length > 0) return null;
    const slice = sel.pages.find((p) => p.page === taken);
    const text = slice?.text.trim();
    if (!slice || !text) return null;
    return { page: slice.page - 1, rects: slice.rects.map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })), text };
  };
  const native = () => (typeof getSelection === "function" ? getSelection() : null);
  /** The press ends once every listener of its release has run (the page's `mouseup` follows `pointerup` at once). */
  const endPress = () => {
    if (press) press.held = false;
    clearTimeout(letGo);
    letGo = setTimeout(() => (press = null), 0);
  };

  /** Whether `at` holds words textglide keeps out of a choice (`itemsMatch`: a box's place is its item's). */
  const isStamp = (at: Element): boolean => {
    const i = drawn?.textDivs?.findIndex((d) => d.contains(at)) ?? -1;
    const layout = i >= 0 && drawn ? ctl?.getPageLayout(drawn.page) : null;
    const run = layout?.itemToRun.get(i);
    return run !== undefined && !!layout?.runs[run]?.isBackground;
  };

  const words: PdfWords = {
    open(view, page) {
      let live = true;
      const stop = new AbortController();
      const { signal } = stop;
      viewEl = view;
      const mac = /Mac|iPhone|iPad/.test(navigator.platform);

      // Heard on the window as the press goes down, so it is weighed before textglide's own listeners ask.
      const down = (e: PointerEvent) => {
        const at = e.target instanceof Element ? e.target : null;
        if (!e.isPrimary) return;
        clearTimeout(letGo);
        away = e.button === 0 && !!at && !(view.closest(".dlv") ?? view.closest(".dla") ?? view).contains(at);
        if (!at || !view.contains(at)) return void (press = null);
        const onMark = !!at.closest(MARKS);
        const menu = mac && e.ctrlKey;
        const ignored = ignorePress({ type: e.pointerType, button: e.button, primary: e.isPrimary, menu, onPage: page.contains(at), onMark, onStamp: isStamp(at), tool: host.tool(), annotating: host.annotating(), onWords: host.onWords(at) });
        press = { ignored, glide: !ignored && !!ctl && !!drawn, held: true, said: false };
        // A press left to the page lets the words go, as the browser's own would: not one on the bar over them, the
        // context menu's, or the scrollbar's.
        const bar = at === view && (e.offsetX >= view.clientWidth || e.offsetY >= view.clientHeight);
        if (ignored && !onMark && !menu && !bar && (e.pointerType !== "mouse" || e.button === 0)) words.clear();
      };
      window.addEventListener("pointerdown", down, { capture: true, signal });
      for (const type of ["pointerup", "pointercancel"] as const) window.addEventListener(type, (e) => e.isPrimary && endPress(), { capture: true, signal });

      // The browser's own choice of other words (a finger's, the context menu's word, a script's, or anywhere else in the
      // app) takes over: textglide's goes, and the browser's stays as it was made.
      const chosenElsewhere = () => {
        if ((press?.glide && press.held) || !ctl?.getSelection()) return;
        const s = native();
        if (!s || s.isCollapsed || s.rangeCount === 0) {
          // `synced` is null while the page is drawn again: that collapse is the text layer's, not the reader's.
          if (away && synced && !host.annotating()) words.clear();
          return;
        }
        if (synced && s.anchorNode === synced.a && s.anchorOffset === synced.ao && s.focusNode === synced.f && s.focusOffset === synced.fo) return;
        const { anchorNode, anchorOffset, focusNode, focusOffset } = s;
        const here = view.contains(s.getRangeAt(0).commonAncestorContainer);
        words.clear();
        if (here && anchorNode && focusNode) s.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      };
      document.addEventListener("selectionchange", chosenElsewhere, { signal });
      // A field that takes the keys takes Copy too. With Notes open the words are the note's place, and stay as it is
      // written: a copy in the field is the field's own even so.
      document.addEventListener("focusin", (e) => e.target instanceof Element && e.target.matches(FIELD) && !host.annotating() && words.clear(), { signal });

      load()
        .then(({ createPdfSelection }) => {
          if (!live) return;
          ctl = createPdfSelection({
            scroller: view,
            enableTouch: false,
            dehyphenate: false,
            marginMarkers: false,
            probeVectorInk: false,
            // No press held: a finger's or a pen's `mousedown`, sent once its press has ended, which textglide would
            // cancel (moving no focus, letting go of no words). A mouse's own press is always known by then.
            shouldIgnoreTarget: () => press?.ignored ?? true,
            onChange: (sel) => {
              if (sel) {
                if (activeHolder && activeHolder !== words) activeHolder.clear();
                activeHolder = words;
                if (sel.isDragging) return;
              } else if (activeHolder === words) activeHolder = null;
              // The browser's selection was set to these words just before this.
              const s = sel ? native() : null;
              synced = s && !s.isCollapsed ? { a: s.anchorNode, ao: s.anchorOffset, f: s.focusNode, fo: s.focusOffset } : null;
              const pick = pickOf(sel);
              for (const fn of [...changed]) fn(pick);
            },
            onComplete: (sel) => {
              // Keys, `selectAll` and a zoom complete too, even in the turn a press lets go: a pointer's is the first of
              // its press.
              if (!press?.glide || press.said) return;
              press.said = true;
              endPress();
              const pick = pickOf(sel);
              if (pick) for (const fn of [...done]) fn(pick);
            },
          });
          if (drawn) words.show(drawn);
        })
        // Not loaded: the browser's own choice of words stands.
        .catch(() => undefined);

      return () => {
        live = false;
        stop.abort();
        clearTimeout(letGo);
        press = null;
        const had = !!ctl?.getSelection();
        ctl?.destroy();
        ctl = null;
        viewEl = null;
        taken = null;
        synced = null;
        if (activeHolder === words) activeHolder = null;
        if (had) for (const fn of [...changed]) fn(null);
      };
    },

    show(handle) {
      drawn = handle;
      if (!ctl) return;
      try {
        // Another page: textglide forgets the last one, whose words would else still answer Select all and Shift+End.
        if (taken !== null && taken !== handle.page) ctl.reset();
        taken = handle.page;
        ctl.registerPage(handle);
        // Drawn again under chosen words (a zoom): the browser's selection went with the old text layer, and is set again
        // for the context menu, unless it is someone else's by now or a field has the keys.
        const sel = ctl.getSelection();
        const s = native();
        if (sel && !sel.isDragging && (!s || s.isCollapsed) && !document.activeElement?.matches(FIELD)) ctl.setSelection(sel.anchor, sel.focus);
      } catch {
        // A page it can't measure keeps the browser's own choice of words.
        drawn = null;
        ctl.unregisterPage(handle.page);
      }
    },

    hide() {
      if (drawn) ctl?.unregisterPage(drawn.page);
      drawn = null;
      synced = null;
    },

    read: () => pickOf(ctl?.getSelection() ?? null),
    gliding: () => !!press?.glide,
    clear() {
      if (ctl && (ctl.getSelection() || press?.glide)) ctl.clear();
    },
    selectAll() {
      const tool = host.tool();
      if (!ctl || !drawn || !viewEl || (tool !== null && !TEXT_PICK_TOOLS.has(tool))) return false;
      ctl.selectAll();
      return words.read() !== null;
    },
    onDone: (fn) => on(done, fn),
    onChange: (fn) => on(changed, fn),
  };
  return words;
}
