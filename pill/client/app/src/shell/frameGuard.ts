// A sandboxed frame's own document, vouched for: the guard an html-view (viz/view.ts) and the diagram frame
// (wiki/diagramFrame.ts) put in the page they hand the sandbox host page (`sandboxFrame.ts`), and the app's side of it.
// A Sidebar View's bootstrap holds the same guard in its own words (sidebar-pages/frame.ts, `bootFrame`).
//
// A frame's loads are two: the sandbox host page, then the page the app made written in its place. Any other is a
// document the app did not put there. `document.open()` wipes the written page and every listener on it and its window
// (its leave guard with them), so a page could wipe itself and navigate before its own load and have its new document
// taken for the second load. So the second load counts only once the page's guard vouches for it over the frame's port
// (which only the document the app made holds: a document the frame navigated to cannot answer at all): its own window's
// trusted `load` heard, its document never reset. The wipe takes the document's children away (`<html>` with them): a
// `MutationObserver` on the document itself, its getters taken before the page ran, sees that and says `reset` at once,
// before a navigation queued after it can load. A page never removes the document's own direct children (its doctype,
// `<html>`, or any other node at the top level), in parsing or after; only the wipe does.

/** What the guard says over the frame's port. */
export type GuardWord = "loaded" | "reset";

/**
 * The guard, run inside the frame before any of the page: serialized with `Function.prototype.toString` (`guardSource`),
 * so it names nothing outside itself. `say` is how it speaks over the frame's port (taken by the caller before the page
 * ran). Returns the answer to the app's `vouch`: `loaded` once its own window's trusted `load` was heard and its document
 * was never reset, else `reset`. `reset` is said at most once, whichever comes first: unasked, as it sees the wipe, or
 * as the answer to a `vouch` it cannot vouch for. After it, a `vouch` is answered with nothing (no second `reset`, and
 * never `loaded`).
 */
export function frameGuard(say: (word: GuardWord) => void): () => void {
  "use strict";
  const win = window;
  const rapply = Reflect.apply;
  const rdesc = Reflect.getOwnPropertyDescriptor;
  let loaded = false;
  let reset = false;
  // A capture listener on the window, added before any of the page's: a page cannot stop it, nor stand a load of its
  // own (`dispatchEvent`, never trusted) in for the browser's.
  win.addEventListener(
    "load",
    (e) => {
      if (e.isTrusted) loaded = true;
    },
    true,
  );
  const wiped = () => {
    if (reset) return;
    reset = true;
    try {
      say("reset");
    } catch {
      /* the app is gone */
    }
  };
  const wobj = win as unknown as Record<string, unknown>;
  const Watch = typeof win.MutationObserver === "function" ? win.MutationObserver : null;
  const getter = (C: unknown, name: string) => {
    const d = typeof C === "function" ? rdesc((C as { prototype: object }).prototype, name) : undefined;
    return d && typeof d.get === "function" ? d.get : null;
  };
  const removedOf = getter(wobj.MutationRecord, "removedNodes");
  const countOf = getter(wobj.NodeList, "length");
  if (Watch && removedOf && countOf) {
    try {
      const watch = new Watch((records: MutationRecord[]) => {
        for (let i = 0; i < records.length; i++) if ((rapply(countOf, rapply(removedOf, records[i], []), []) as number) > 0) return wiped();
      });
      rapply(Watch.prototype.observe, watch, [document, { childList: true }]);
    } catch {
      /* no watch: the vouch alone still catches it */
    }
  }
  return () => {
    if (!loaded || reset) return wiped();
    try {
      say("loaded");
    } catch {
      /* the app is gone */
    }
  };
}

/** The guard's source, for a bridge script that calls it: `(${guardSource()})(say)`. */
export function guardSource(): string {
  return frameGuard.toString();
}

/**
 * How long a frame's guard has to vouch for its second load before the frame is taken down. As long as the host page's
 * own start (HtmlView's and the diagram frame's `START_MOST_MS`): the answer is one round trip, but a busy or slow page's
 * event loop may hold it, and a frame that never vouches is taken down all the same, only later.
 */
export const LOADED_MS = 20_000;

export interface GuardClock {
  set(fn: () => void, ms: number): unknown;
  clear(t: unknown): void;
}

const realClock: GuardClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/** Why a frame's loads end it. */
export const LOAD_ENDS = {
  another: "the frame loaded another document",
  unvouched: "the frame loaded a document its page did not vouch for",
  reset: "the page reset its document",
} as const;

export interface LoadWatch {
  /** The frame fired `load`. */
  load(): void;
  /** The frame's port opened: a vouch asked before it is asked now. */
  opened(): void;
  /** The guard's word, heard over the port. */
  heard(word: GuardWord): void;
  /** Hears no more; its wait is cleared. */
  stop(): void;
}

/**
 * The app's side of a frame's loads. The first is the sandbox host page's; at the second the guard is asked to vouch
 * (`ask`, which answers false while the frame's port is not open yet: asked again at `opened`), and the frame is ended
 * (`end`) unless `loaded` comes back within `ms`. A third load, or `reset` (asked or not), ends it at once. Ended once.
 */
export function watchLoads(o: { ask: () => boolean; end: (detail: string) => void; ms?: number; clock?: GuardClock }): LoadWatch {
  const clock = o.clock ?? realClock;
  let loads = 0;
  let vouching = false;
  let early = false;
  let timer: unknown = null;
  let done = false;
  const clear = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
  };
  const stop = () => {
    done = true;
    early = false;
    vouching = false;
    clear();
  };
  const end = (detail: string) => {
    if (done) return;
    stop();
    o.end(detail);
  };
  return {
    load() {
      if (done) return;
      loads += 1;
      if (loads > 2) return end(LOAD_ENDS.another);
      if (loads !== 2) return;
      clear();
      timer = clock.set(() => {
        timer = null;
        end(LOAD_ENDS.unvouched);
      }, o.ms ?? LOADED_MS);
      vouching = true;
      early = !o.ask();
    },
    opened() {
      if (done || !early) return;
      early = !o.ask();
    },
    heard(word) {
      if (done) return;
      if (word === "reset") return end(LOAD_ENDS.reset);
      // Only an answer to the app's own ask: a page cannot make one up early, and the guard says it only when asked.
      if (!vouching) return;
      vouching = false;
      clear();
    },
    stop,
  };
}
