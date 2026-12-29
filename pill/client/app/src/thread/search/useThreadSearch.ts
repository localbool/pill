// One Find for every thread-like screen (wiki engineering/in-thread-search §1): the query asked of the hub
// (`thread.find`, debounced), its matches stepped through newest first with `↑` older and `↓` newer, each match put on
// screen by the screen itself (`FindHost.locate`: the pieces read in, a fold opened, the virtual list scrolled), and
// every match drawn painted (highlight.ts). A screen with no transcript of its own (a sub-agent's run) finds in what it
// drew (`local`). `Include linked` lists the threads linked to it in the Side Panel; a press on one of them opens it
// with the search anchored to the origin (session.ts).

import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import { read } from "../../sync";
import { DEBOUNCE_MS, NO_SWITCHES, askable, chatHits, chatOccurrences, countLabel, findArgs, foldText, groupHits, indexOfOccurrence, insertionPoint, isFindKey, mergePages, occurrencesOf, originTotal, readsOn, searchesMore, snippetParts, stepIndex, stepThread, threadOrder } from "./model";
import type { FindHit, FindPage, FindSwitches, FoundGroup, Occurrence, OwnThreads } from "./model";
import { paint, rangesIn, revealRange, unpaint } from "./highlight";
import { endLinked, linked, sessionMoves, setLinked, tookOwnMove, updateLinked } from "./session";
import { announce } from "../../shell/Announcer";
import { onLeave } from "../../route";
import { ownsFindKey } from "../../kit/findInDoc";
import { onPark, whileShown } from "../parked";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/thread";

/** The most matches painted at once in what is drawn: past it, the rest are still stepped onto one by one. */
const PAINT_MOST = 2000;
/** The least time between two paints while what is drawn keeps changing (a turn streaming in). */
const PAINT_EVERY = 120;
/**
 * Pages Find reads on by itself while they hold nothing the screen draws, before `Search more` is left to the reader:
 * pages read entry by entry (`scanned`), index walks their budget cut before any hit (`unfound`), and a chat's pages of
 * hits it does not draw (`chatHits`); with linked threads, also pages of a busy origin's own hits before any linked
 * thread's (`readsOn`). The index walk and the scan it falls back to each have their own: the first scanned page after
 * an index page starts the count again. An Older press past the last match stepped through reads on as many by itself
 * while the pages it reads add nothing older to step onto, each press its own count: a chat's events, a page of only
 * linked threads' hits (a thread's own Find with `Include linked`, or a linked thread looked at reading through the
 * origin's pages), or a page of only hits in earlier edits with `N in earlier edits` off.
 */
const AUTO_SCANS = 4;

export interface FindHost {
  /** The pane's own name for what it paints (two panes on screen paint apart). */
  key: string;
  /** The thread whose matches are stepped through here: the origin, or a linked thread looked at. */
  thread: Accessor<string | null | undefined>;
  /** Its title, for the Origin Return Strip once it is left. */
  title?: Accessor<string>;
  /** More threads searched beside it (a task's past claims, a contact's other threads). */
  extra?: Accessor<readonly string[]>;
  /** The thread the hub searches when it is not `thread` (a task searches its claim's thread, and shows none). */
  origin?: Accessor<string | null | undefined>;
  /** The threads whose matches are stepped through here, newest first among them all (a contact's chat). */
  threads?: Accessor<readonly string[]>;
  /** The count is every match found, not a place among them (a list of matches, not stepped through). */
  countAll?: boolean;
  /** Of the hub's hits, those the screen draws (a contact's chat draws the messages said on the channel only). */
  keep?: (hit: FindHit) => boolean;
  /** Matches the screen found in what it drew and the hub does not index (a channel's sends), for `threads` hosts. */
  drawn?: (query: string) => FindHit[];
  /** What is painted: the matches in it (null: nothing on this screen is painted). */
  scroller: () => HTMLElement | undefined;
  /** What scrolls a match into view, when it is not `scroller` itself (a list that grows inside a scrolling page). */
  revealIn?: () => HTMLElement | null | undefined;
  /** The words changed: a screen with folds whose words are not drawn opens those that hold them (a run's steps). */
  onQuery?: (query: string) => void;
  /** The screen's own root: Cmd+F is this screen's while the focus is in it, or nowhere and it is the first shown. */
  root: () => HTMLElement | undefined;
  /** Whether this screen takes Cmd+F now (a screen pushed over it takes it instead). */
  active?: Accessor<boolean>;
  /** The screen is kept mounted out of sight (`parked.ts`): it hears no key at all. */
  parked?: Accessor<boolean>;
  /** Finds in what the screen drew, not the hub: a sub-agent's run. */
  local?: boolean;
  /** Puts a hit on screen and gives the element it is drawn in (null: it cannot be shown here). */
  locate?: (hit: FindHit, alive: () => boolean) => Promise<Element | null>;
  /** Whether a hit is drawn without a jump: the first match stepped onto as the query is typed is the newest of these. */
  isLoaded?: (hit: FindHit) => boolean;
  /** How much of the scroller's top and foot the bar and the banner cover, kept clear as a match is brought into view. */
  clear?: () => { top: number; bottom: number };
  /** Find is about to scroll a match into view: a thread held at its end lets go of it, so it stays on the match. */
  beforeReveal?: () => void;
  /** The Side Panel's `Include linked` turned on or off: the screen opens or closes its panel. */
  onLinked?: (on: boolean) => void;
  /** Whether the screen's linked results are up now (they may be put away with `Include linked` still on). */
  panelOpen?: () => boolean;
  /** Whether the linked results lie over the thread (a phone's sheet, a narrow pane's cover): a pick puts them away. */
  panelOverlays?: () => boolean;
  /** Opens a linked thread in the main canvas. */
  openThread?: (thread: string) => void;
  /** Back to this screen, from a linked thread: where the search began. */
  here?: () => () => void;
}

export interface ThreadSearch {
  open: Accessor<boolean>;
  query: Accessor<string>;
  switches: Accessor<FindSwitches>;
  page: Accessor<FindPage | null>;
  busy: Accessor<boolean>;
  failed: Accessor<string>;
  /** The match stepped onto, by its place among `occurrences` (0: the newest), or null. */
  at: Accessor<number | null>;
  occurrences: Accessor<Occurrence[]>;
  /** `3 / 18`. */
  count: Accessor<string>;
  /** Hits in versions an edit superseded, for `N in earlier edits`. */
  earlierHits: Accessor<number>;
  /**
   * `Search more`: the hub has more to read, and read each entry (a scanned page), found nothing this screen draws yet
   * (an index walk cut before any hit, a chat's page of hits it does not draw), lists in place past its first page, or
   * has linked threads still behind the origin's own hits. Shown once Find stops reading on by itself (`AUTO_SCANS`).
   */
  canSearchMore: Accessor<boolean>;
  groups: Accessor<FoundGroup[]>;
  /** The search is the origin's and this screen shows a linked thread (the Origin Return Strip). */
  preview: Accessor<boolean>;
  /** The origin, while a linked thread is looked at. */
  origin: Accessor<{ thread: string; title: string } | null>;
  /** `Thread 2 / 5`: the thread looked at among the origin and the linked ones. */
  threadPlace: Accessor<{ at: number; of: number }>;
  show: (focus?: boolean) => void;
  close: () => void;
  setQuery: (q: string) => void;
  toggle: (which: keyof FindSwitches) => void;
  step: (older: boolean) => void;
  searchMore: () => void;
  /** Opens a linked thread's match in the main canvas, the search kept the origin's. */
  openHit: (hit: FindHit) => void;
  stepThread: (forward: boolean) => void;
  returnToOrigin: () => void;
  /** The input, so Cmd+F gives it the focus. */
  bindInput: (el: HTMLInputElement) => void;
}

/** What holds one message's words, on every screen that finds: a turn's words, a turn, a chat's message. */
const MESSAGE = "[data-b],[data-k],[data-key],[data-seq],.run-say,.run-msg,.bu,.abub,article,li";

const said = (e: unknown) => String((e as Error)?.message ?? e ?? "");

/** The snippet's words just before its first match, letters and digits only, folded: where the match is in a turn. */
function leadOf(hit: FindHit): string {
  const parts = snippetParts(hit.snippet, hit.snippet_matches);
  const first = parts.findIndex((p) => p.mark);
  if (first < 0) return "";
  const before = parts
    .slice(0, first)
    .map((p) => p.text)
    .join("");
  return alnum(before).slice(-16);
}
const alnum = (s: string) => foldText(s).folded.replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Which of the matches drawn in `el` is a hit's `k`th: the one whose words before it end as the snippet's do, then
 * `k` on from it; else the `k`th.
 */
export function pickRange(ranges: Range[], el: Element, hit: FindHit, k: number): Range | null {
  if (!ranges.length) return null;
  const lead = leadOf(hit);
  let base = -1;
  if (lead && ranges.length > 1) {
    const doc = el.ownerDocument;
    for (let j = 0; j < ranges.length; j++) {
      // The words before it in its own message, not the whole screen's: a long chat reads each match's alone.
      const start = ranges[j]!.startContainer;
      const own = (start.nodeType === 1 ? (start as Element) : start.parentElement)?.closest(MESSAGE);
      const from = own && el.contains(own) ? own : el;
      const r = doc.createRange();
      r.setStart(from, 0);
      r.setEnd(start, ranges[j]!.startOffset);
      if (alnum(r.toString()).endsWith(lead)) {
        base = j;
        break;
      }
    }
  }
  const i = base >= 0 ? base + k : k;
  return ranges[Math.min(Math.max(0, i), ranges.length - 1)]!;
}

export function useThreadSearch(host: FindHost): ThreadSearch {
  let alive = true;
  onCleanup(() => (alive = false));
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [query, setQueryNow] = createSignal("", { ownedWrite: true });
  const [switches, setSwitches] = createSignal<FindSwitches>(NO_SWITCHES, { ownedWrite: true });
  const [page, setPage] = createSignal<FindPage | null>(null, { ownedWrite: true });
  /** Whether the page on screen was asked with `Include linked`: the Side Panel lists only a page that was. */
  const [pageLinked, setPageLinked] = createSignal(false, { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [failed, setFailed] = createSignal("", { ownedWrite: true });
  const [at, setAt] = createSignal<number | null>(null, { ownedWrite: true });
  /** The match stepped onto could not be put on screen (a jump that failed): the count says so. */
  const [missed, setMissed] = createSignal(false, { ownedWrite: true });
  // A local Find's matches, read from what is drawn.
  const [localCount, setLocalCount] = createSignal(0, { ownedWrite: true });
  let input: HTMLInputElement | undefined;

  const thread = createMemo(() => host.thread() || null);
  const extra = createMemo(() => [...(host.extra?.() ?? [])], { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });
  // The session this screen shows a linked thread of, or is the origin of.
  const session = createMemo(() => {
    const s = linked();
    const t = thread();
    return s && t && (s.viewing === t || s.origin === t) ? s : null;
  });
  const preview = createMemo(() => {
    const s = session();
    return !!s && s.origin !== thread() && s.viewing === thread();
  });
  // The thread the hub is asked of: never a screen's own name for itself (a task's), only a real thread.
  const originId = () => (preview() ? session()!.origin : host.origin ? host.origin() || null : thread());

  /** The threads a chat stitched of several steps through as one (null: one thread's screen, or a linked one looked at). */
  const stitched = () => (preview() ? null : (host.threads?.() ?? null));
  /** A hit in a version an edit superseded is stepped through only with `N in earlier edits` on. */
  const unsuperseded = (hits: readonly FindHit[]) => hits.filter((h) => switches().earlier || !h.superseded);
  /** The screen's own threads, as `readsOn` and `searchesMore` tell them from linked ones: a chat's are all its own. */
  const own = (origin: string | null): OwnThreads => {
    const many = stitched();
    return many ? new Set(origin ? [origin, ...many] : many) : origin;
  };
  /**
   * A page as this screen finds in it, for reading on and `Search more`: a chat's holds only the hits it draws, so a page
   * of the hub's other hits (a check-in's events, a tool's lines) is nothing found yet, never a `0+` with nothing to step
   * through. Every other screen draws each hit and takes the page as it is. Asked with linked threads, their hits are
   * found too (the Side Panel lists them): only the chat's own are judged by what it draws, so a busy origin's events
   * never hide a linked thread's hit (no chat offers `Include linked` yet).
   */
  const shown = (p: FindPage, withLinked: boolean): FindPage => {
    const many = stitched();
    if (!many) return p;
    const chat = new Set(many);
    const hits = unsuperseded(p.hits);
    const drawn = chatHits(hits, chat, host.keep ?? (() => true));
    return { ...p, hits: withLinked ? [...drawn, ...hits.filter((h) => !chat.has(h.thread_id))] : drawn };
  };

  const occurrences = createMemo<Occurrence[]>(() => {
    const p = page();
    const t = thread();
    if (host.local || !p || !t) return [];
    const hits = unsuperseded(p.hits);
    const many = stitched();
    if (!many) return occurrencesOf(hits, t);
    // Several threads stepped through as one, as the chat draws them: newest first, whichever thread said it, the
    // sends the client found itself among them.
    return chatOccurrences(hits, new Set(many), host.keep ?? (() => true), host.drawn?.(query()) ?? []);
  });
  const total = createMemo(() => {
    if (host.local) return localCount();
    const p = page();
    const t = thread();
    if (!t) return null;
    // A linked thread looked at: its own matches, as the origin's page listed them.
    if (preview()) return occurrences().length;
    if (host.countAll) return p ? (p.total_exact === false || p.has_more ? null : p.total_matches) : null;
    if (host.threads) return p && !p.has_more && p.total_exact !== false ? occurrences().length : null;
    return originTotal(p, t, switches().linked, occurrences().length);
  });
  // Nothing counted until this query's answer is in: never the last query's page, nor a `0+` while it is asked.
  const count = createMemo(() =>
    missed() ? t("thread.search.cantOpen") : !host.local && !page() ? "" : countLabel({ at: host.countAll ? null : at(), loaded: host.local ? localCount() : host.countAll ? (page()?.total_matches ?? 0) : occurrences().length, total: total(), query: query() }),
  );
  const groups = createMemo(() => {
    const p = page();
    const o = originId();
    // A list in place (a task's) is always grouped; the Side Panel only for an answer asked with linked threads.
    return p && o && (host.countAll || (switches().linked && pageLinked())) ? groupHits(p.hits, o) : [];
  });
  const order = createMemo(() => {
    const o = originId();
    return o ? threadOrder(groups(), o) : [];
  });

  // ------------------------------------------------------------------------------------------ painting

  /** The match stepped onto: the element its hit is drawn in, and which of its matches. */
  let current: { el: Element; hit: FindHit; k: number } | null = null;
  /**
   * The match `at` stands on, by who it is (its hit and which of its matches), from the moment it is stepped onto: `at` is
   * a place among `occurrences`, and a page read in (`Search more`, an Older press) or a send drawn live may set matches
   * before it, so `at` is found again by it each time they change. Not `current`, which waits for the match to be drawn.
   */
  let stepped: Occurrence | null = null;
  /** Each step's own number: a step still putting its match on screen ends once another, or a close, comes. */
  let stepping = 0;
  /**
   * Each Older press's own number, past the last match read: the pages it reads on end once another press, or a switch
   * turned (`Include linked` too, which keeps a step being put on screen), comes.
   */
  let olderPress = 0;
  /** A local Find's match stepped onto, by its place in reading order. */
  let painting = 0;
  let revealNext = false;
  /** When the matches were last painted: a thread that streams paints them again at most every PAINT_EVERY ms. */
  let paintedAt = -Infinity;
  let later: ReturnType<typeof setTimeout> | undefined;
  const repaint = (reveal = false) => {
    revealNext ||= reveal;
    // A step waits for no throttle: a paint held back for a streaming turn (`later`) gives way, and the step is painted
    // and brought into view on the next frame (an offscreen jump in a virtual list stalled behind it before).
    if (revealNext && later && !painting) {
      clearTimeout(later);
      later = undefined;
    }
    if (painting || later) return;
    const wait = paintedAt + PAINT_EVERY - performance.now();
    if (wait > 0 && !revealNext) {
      later = setTimeout(() => {
        later = undefined;
        repaint();
      }, wait);
      return;
    }
    painting = requestAnimationFrame(() => {
      painting = 0;
      paintedAt = performance.now();
      const reveal = revealNext;
      revealNext = false;
      if (!alive) return;
      const root = host.scroller();
      const q = untrack(query);
      if (!untrack(open) || !askable(q) || !root) return unpaint(host.key);
      const all = rangesIn(root, q);
      let cur: Range | null = null;
      if (host.local) {
        if (untrack(localCount) !== all.length) setLocalCount(all.length);
        let i = untrack(at);
        // The newest match is stepped onto as soon as there is one, as the hub's first step does: `1 / 3`, set apart.
        if (i === null && all.length) setAt((i = 0));
        // Newest (the last drawn) first, as the hub's.
        cur = i === null ? null : (all[all.length - 1 - Math.min(i, all.length - 1)] ?? null);
      } else if (current?.el.isConnected) {
        cur = pickRange(rangesIn(current.el, q), current.el, current.hit, current.k);
      }
      paint(host.key, all.slice(0, PAINT_MOST), cur);
      // A step said aloud: "Match 3 of 18" (the bar draws `3 / 18`).
      if (reveal && cur) {
        const c = untrack(count);
        if (c) announce(c.includes(" / ") ? t("thread.search.matchOf", { at: c.slice(0, c.indexOf(" / ")), of: c.slice(c.indexOf(" / ") + 3) }) : t("thread.search.matches", { n: c }));
      }
      if (reveal && cur) {
        const c = host.clear?.() ?? { top: 0, bottom: 0 };
        revealRange(cur, host.revealIn?.() ?? root, c.top, c.bottom, host.beforeReveal);
      }
    });
  };
  onCleanup(() => {
    if (painting) cancelAnimationFrame(painting);
    clearTimeout(later);
    unpaint(host.key);
  });
  // While Find is open, what the screen draws again is painted again: a turn streamed, a page read in, a fold opened.
  const watching = createMemo(() => open() && askable(query()));
  createEffect(watching, (on) => {
    if (!on) {
      unpaint(host.key);
      return;
    }
    const root = host.scroller();
    repaint();
    if (!root || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => repaint());
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  });

  // ------------------------------------------------------------------------------------------ asking the hub

  let asked = 0;
  /** Pages read on by themselves for this query (`AUTO_SCANS` at most), counted again as the scan takes over. */
  let scans = 0;
  /** Whether the last page read was read entry by entry: the first that is, after an index page, has its own budget. */
  let scannedLast = false;
  /** The key of a page put in place by a session, not asked for: it is not asked again. */
  let adopted = "";
  const askKey = createMemo(() => (open() && !host.local && askable(query()) && originId() ? JSON.stringify([originId(), query(), switches(), extra()]) : ""));
  const ask = (cursor: string | null) => {
    const o = untrack(originId);
    if (!o) return;
    const mine = ++asked;
    setBusy(true);
    const args = findArgs(o, untrack(query), untrack(switches), untrack(extra), cursor);
    void read<FindPage>("thread.find", args).then(
      (p) => {
        if (!alive || mine !== asked) return;
        setBusy(false);
        setFailed("");
        const was = untrack(page);
        const next = cursor && was ? mergePages(was, p) : p;
        setPage(next);
        setPageLinked(!!args.include_linked);
        if (untrack(preview)) updateLinked({ page: next });
        // A page may hold nothing yet with more to read: read entry by entry (a query the index has nothing for), an
        // index walk its budget cut before any hit (its `unfound` cursor goes on to the hub's read from the start), or a
        // chat's page of hits it does not draw. With linked threads, a busy origin can fill whole pages before any linked
        // thread's hit. Each is read on a few pages by itself before `Search more` is left to the reader; the index walk
        // and the scan it falls back to each get their own few, so a long thread is scanned as far as a short one.
        if (!cursor) {
          scans = 0;
          scannedLast = false;
        }
        if (p.scanned && !scannedLast) scans = 0;
        scannedLast = !!p.scanned;
        const withLinked = !!args.include_linked;
        if (untrack(() => readsOn(shown(next, withLinked), own(o), withLinked)) && scans++ < AUTO_SCANS) return ask(next.next_cursor!);
        // Reads lag writes until the flush: the matches of the page just set are read once it has run.
        if (untrack(at) === null) queueMicrotask(() => alive && mine === asked && firstStep());
      },
      (e) => {
        if (!alive || mine !== asked) return;
        setBusy(false);
        setFailed(said(e) || t("thread.search.findFailed"));
      },
    );
  };
  createEffect(askKey, (k) => {
    if (!k) {
      asked++;
      setBusy(false);
      if (!untrack(open) || !askable(untrack(query))) {
        // A match still being put on screen is no longer wanted: its jump ends where it is.
        stepping++;
        setPage(null);
        setAt(null);
        current = null;
        stepped = null;
      }
      return;
    }
    if (k === adopted) return;
    adopted = "";
    const t = setTimeout(() => ask(null), DEBOUNCE_MS);
    return () => clearTimeout(t);
  });

  /** The first match stepped onto as the query is typed: the newest one drawn without a jump, else none yet. */
  const firstStep = () => {
    const occ = untrack(occurrences);
    const i = occ.findIndex((o) => host.isLoaded?.(o.hit) ?? true);
    if (i < 0) {
      // Nothing stepped onto: nothing failed to open either.
      setAt(null);
      setMissed(false);
      current = null;
      stepped = null;
      repaint();
      return;
    }
    void goTo(i, false);
  };

  // ------------------------------------------------------------------------------------------ stepping

  const goTo = async (i: number, reveal = true) => {
    const occ = untrack(occurrences)[i];
    if (!occ) return;
    setAt(i);
    stepped = occ;
    setMissed(false);
    const mine = ++stepping;
    const live = () => alive && mine === stepping;
    const el = host.locate ? await host.locate(occ.hit, live) : null;
    if (!live()) return;
    current = el ? { el, hit: occ.hit, k: occ.k } : null;
    // A match that could not be put on screen says so where the count is, and aloud; never "Match 3 of 18".
    if (!el && host.locate) {
      setMissed(true);
      announce(t("thread.search.cantOpenMatch"));
    }
    repaint(reveal || !!el);
  };

  // The matches changed (a page read in, a send drawn live, a page asked again): `at` stays on the match it was on, found
  // by who it is, never on whatever now stands at its old place. One that is gone stands where it would be among them now
  // (`insertionPoint`, by its own order: matches set before it move it on, #51794 M1), on the next older match's place
  // (the next Older steps onto it: `stepsFrom`), while there is one; with none older read (a first page asked again,
  // `Include linked` turned or the threads asked of changed, without the later page's match stood on; the last match no
  // longer drawn), Find steps afresh as a new answer does, never `121 / 50+` nor a step wrapped from it.
  createEffect(occurrences, (occ) => {
    const i = untrack(at);
    if (i === null || !stepped || host.local) return;
    const j = indexOfOccurrence(occ, stepped);
    if (j >= 0) {
      if (j !== i) setAt(j);
      return;
    }
    const p = insertionPoint(occ, stepped, !!untrack(stitched));
    if (p < occ.length) {
      if (p !== i) setAt(p);
      return;
    }
    // A match still being put on screen is gone with it: its jump never lands nor says "Can't open".
    stepping++;
    current = null;
    stepped = null;
    firstStep();
  });

  /**
   * The next older and newer matches' places among `occ` from the match stood on (`was`, `at`'s place): the ones after and
   * before it, found by who it is. When it is gone (a send no longer drawn), `at` already stands where it would be now
   * (the effect above keeps it on its `insertionPoint` as the matches change, and reads lag writes until that has run):
   * the older is the one at it, the first of those older than the one gone, and the newer the one before it (#51343
   * M3), so one that came in newer than it since (in the same change, or a later `Search more`) is never stepped onto
   * going older (#51794 M1). The older may be past the last read (`occ.length`: read on, or round to the newest), the
   * newer -1 (round to the last).
   */
  const stepsFrom = (occ: readonly Occurrence[], was: number): { older: number; newer: number } => {
    const j = stepped ? indexOfOccurrence(occ, stepped) : -1;
    if (j >= 0) return { older: j + 1, newer: j - 1 };
    return stepped ? { older: was, newer: was - 1 } : { older: was + 1, newer: was - 1 };
  };

  const step = (older: boolean) => {
    if (!askable(untrack(query))) return;
    if (host.local) {
      const n = untrack(localCount);
      if (!n) return;
      const was = untrack(at);
      setAt(was === null ? 0 : stepIndex(was, n, older));
      repaint(true);
      return;
    }
    const occ = untrack(occurrences);
    const n = occ.length;
    const was = untrack(at);
    const p = untrack(page);
    const to = was === null ? null : stepsFrom(occ, was);
    // Past the oldest read, with more to read: the next page first, then on to it. A match stood on that is gone with an
    // older one read steps onto that, nothing read on first.
    if (older && to && n && to.older >= n && p?.has_more && p.next_cursor && !p.scanned) {
      // The next page already on its way: this press joins it, never wraps round to the newest.
      if (untrack(busy)) return;
      ask(p.next_cursor);
      // Closed, typed again, a switch turned or stepped again while the page is read: this step is not taken. Nor is it
      // once Older is pressed again (a key held down) after the page lands and before this press reads on.
      const waitStep = stepping;
      const mine = ++olderPress;
      /** The page this press last asked past, and the pages it read on by itself (`AUTO_SCANS` at most). */
      let last = p;
      let reads = 0;
      const wait = () => {
        if (!alive || waitStep !== stepping || mine !== olderPress) return;
        if (untrack(busy)) return void requestAnimationFrame(wait);
        // On to the first match older than the one pressed on, from its place now (`at`, found again as the page landed):
        // a hub hit the page added newer than a chat's own send pressed on stands before it, the next Newer, never landed
        // back on. Nothing older read yet: the match pressed on stays, and this press reads on.
        const j = untrack(at);
        const now = untrack(occurrences);
        const next = j === null ? -1 : stepsFrom(now, j).older;
        if (next >= 0 && next < now.length) return void goTo(next);
        // The page read added nothing older to step onto (a chat's events, only linked threads' hits, only earlier
        // edits'): the earlier matches it is merged with keep it from being read on by itself, so this press reads on,
        // a few pages at most, never on a page that did not land.
        const q = untrack(page);
        if (!q || q === last || !q.has_more || !q.next_cursor || q.scanned || reads++ >= AUTO_SCANS) return;
        last = q;
        ask(q.next_cursor);
        requestAnimationFrame(wait);
      };
      requestAnimationFrame(wait);
      return;
    }
    if (!n) return;
    // Round the ends: past the oldest read (none more to read) onto the newest, before the newest onto the oldest.
    void goTo(!to ? 0 : older ? (to.older >= n ? 0 : to.older) : to.newer < 0 ? n - 1 : Math.min(to.newer, n - 1));
  };

  // ------------------------------------------------------------------------------------------ the bar

  /** The words last told to the screen's folds (`onQuery`), waiting for typing to rest. */
  let queried: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(queried));
  /** What had the focus before Find took it: it has it back as Find closes. */
  let opener: HTMLElement | null = null;
  const show = (focus = true) => {
    const was = typeof document !== "undefined" ? document.activeElement : null;
    if (was instanceof HTMLElement && !was.closest(".tf-bar") && was !== document.body) opener = was;
    if (!untrack(open)) setOpen(true);
    if (!focus) return;
    const focusIn = () => {
      input?.focus({ preventScroll: true });
      input?.select();
    };
    // The bar is drawn once the flush has run: at once after it, or a frame on when it was not drawn yet.
    queueMicrotask(() => (input?.isConnected ? focusIn() : requestAnimationFrame(focusIn)));
  };
  const close = () => {
    clearTimeout(queried);
    host.onQuery?.("");
    const hadFocus = !!input && input.isConnected && input.ownerDocument.activeElement === input;
    setOpen(false);
    setQueryNow("");
    // A match still being put on screen (`host.locate`) is let go at once: it never says "Can't open" after the bar is gone;
    // nor does a page still asked for land.
    stepping++;
    asked++;
    setBusy(false);
    setPage(null);
    setAt(null);
    setMissed(false);
    current = null;
    stepped = null;
    // The bar goes from under the focus: back to what had it (its opener), else the screen's own Find control drawn
    // again as the bar goes (a task's), else its composer; never dropped to the page's body (Review 2 Minor 5).
    if (hadFocus) {
      const back = opener;
      const land = () => (back?.isConnected ? back : host.root()?.querySelector<HTMLElement>(".tf-open, .cmp [contenteditable='true'], .cmp textarea"))?.focus({ preventScroll: true });
      queueMicrotask(() => requestAnimationFrame(land));
    }
    opener = null;
    unpaint(host.key);
    if (untrack(switches).linked) host.onLinked?.(false);
    setSwitches(NO_SWITCHES);
    if (untrack(session)) endLinked();
  };
  const setQuery = (q: string) => {
    setQueryNow(q);
    // The last query's matches are not this one's: none are counted, painted or stepped onto until it is answered, and
    // one still being put on screen, or a page still asked for the old words, is let go.
    stepping++;
    asked++;
    setBusy(false);
    setPage(null);
    setAt(null);
    setMissed(false);
    current = null;
    stepped = null;
    setLocalCount(0);
    // Folds opened for the words once typing rests, never at every key; at once when the words are cleared.
    clearTimeout(queried);
    if (!q.trim()) host.onQuery?.(q);
    else queried = setTimeout(() => alive && host.onQuery?.(q), DEBOUNCE_MS);
    // What is drawn is painted for the new words at once; the hub's answer then steps onto one.
    repaint();
    // A search typed again on a linked thread looked at is that thread's own.
    if (untrack(preview)) endLinked();
  };
  const toggle = (which: keyof FindSwitches) => {
    const next = { ...untrack(switches), [which]: !untrack(switches)[which] };
    setSwitches(next);
    // Every switch asks the first page again: an Older press still reading on would read on from it with the old place.
    olderPress++;
    // `Tool output` and `earlier edits` change what is matched: the page asked before them is not this one's.
    if (which !== "linked") {
      stepping++;
      asked++;
      setBusy(false);
      setPage(null);
      setAt(null);
      setMissed(false);
      current = null;
      stepped = null;
    }
    if (which === "linked") host.onLinked?.(next.linked);
  };
  /** `Include linked` pressed: on with its results put away, they come back up; else it turns on or off. */
  const toggleSwitch = (which: keyof FindSwitches) => {
    if (which === "linked" && untrack(switches).linked && host.panelOpen && !host.panelOpen()) return host.onLinked?.(true);
    toggle(which);
  };
  const searchMore = () => {
    const p = untrack(page);
    if (p?.has_more && p.next_cursor) ask(p.next_cursor);
  };

  // ------------------------------------------------------------------------------------------ linked threads

  const openHit = (hit: FindHit) => {
    const o = untrack(originId);
    if (!o) return;
    // Results lying over the thread are put away as a match is picked, so the match is seen at once; `Include
    // linked` stays on, and pressing it brings them back (Step 4b V-P2-1).
    const overlay = !!host.panelOverlays?.();
    if (overlay) host.onLinked?.(false);
    if (hit.thread_id === untrack(thread)) {
      const i = untrack(occurrences).findIndex((x) => x.hit === hit);
      if (i >= 0) void goTo(i);
      return;
    }
    if (hit.thread_id === o && untrack(preview)) return returnToOrigin();
    const s = untrack(session);
    const openIt = s?.openThread ?? host.openThread;
    if (!openIt) return;
    setLinked({
      origin: o,
      originTitle: s?.originTitle ?? host.title?.() ?? "",
      query: untrack(query),
      switches: untrack(switches),
      extra: untrack(extra),
      page: untrack(page),
      viewing: hit.thread_id,
      pending: hit,
      panel: untrack(switches).linked && !overlay,
      returnTo: s?.returnTo ?? host.here?.() ?? (() => undefined),
      openThread: openIt,
    });
    sessionMoves();
    openIt(hit.thread_id);
  };
  const stepThreadTo = (forward: boolean) => {
    const t = untrack(thread);
    const next = t ? stepThread(untrack(order), t, forward) : null;
    if (!next) return;
    if (next === untrack(originId)) return returnToOrigin();
    const first = untrack(page)?.hits.find((h) => h.thread_id === next);
    if (first) openHit(first);
  };
  const returnToOrigin = () => {
    const s = untrack(session);
    if (!s) return;
    updateLinked({ viewing: s.origin, pending: null });
    sessionMoves();
    s.returnTo();
  };
  const threadPlace = createMemo(() => {
    const o = order();
    const t = thread();
    return { at: t ? Math.max(0, o.indexOf(t)) + 1 : 1, of: Math.max(1, o.length) };
  });

  // A screen opened on a session's thread takes its search: a linked thread looked at, or the origin returned to.
  // Keyed on words (effects never compare, a memo does): the session changing in place (its page, its pending match
  // taken) takes nothing again.
  const takes = createMemo(() => {
    const s = linked();
    const t = thread();
    const o = host.origin?.();
    if (s && o && s.origin === o && s.viewing === o) return `${o}\u0001${s.origin}`;
    return s && t && s.viewing === t ? `${t}\u0001${s.origin}` : "";
  });
  /** The thread a session's search was last taken for: opening it is no other thread opened. */
  let tookFor: string | null = null;
  createEffect(takes, (k) => {
    if (!k) return;
    // The session's search replaces whatever this screen was stepping or asking: neither lands over it, nor does a
    // "Can't open" from a step before it (a linked thread's match, on the origin returned to before it is drawn).
    stepping++;
    asked++;
    setBusy(false);
    setMissed(false);
    // Nor is the match stepped onto before it found again among the session's: its frame below steps.
    stepped = null;
    const takeStep = stepping;
    const s = untrack(linked)!;
    const t = s.viewing;
    tookFor = t;
    setOpen(true);
    setQueryNow(s.query);
    setSwitches(s.switches);
    setPage(s.page);
    setPageLinked(s.switches.linked);
    adopted = JSON.stringify([s.origin, s.query, s.switches, untrack(extra)]);
    const pending = s.pending;
    if (s.origin === t) {
      // Back at the origin: the search is this screen's own again, its panel as it was.
      if (s.switches.linked) host.onLinked?.(true);
      endLinked();
    } else {
      if (pending) updateLinked({ pending: null });
      // The linked results stay beside the thread looked at, as they were beside the origin: `Include linked` shows
      // pressed only with its panel up.
      host.onLinked?.(s.panel ?? s.switches.linked);
    }
    requestAnimationFrame(() => {
      if (!alive || takeStep !== stepping) return;
      const occ = untrack(occurrences);
      const i = pending ? occ.findIndex((o) => o.hit.seq === pending.seq && o.hit.thread_id === pending.thread_id) : -1;
      if (i >= 0) void goTo(i);
      else firstStep();
    });
  });
  // A linked thread looked at, left by anything but the session's own moves (Back, the sidebar, a link): the session
  // ends there, so a later visit to that thread never takes up the old search.
  createEffect(preview, (on) => {
    if (!on) return;
    const off = onLeave((next) => {
      if (tookOwnMove()) return;
      // Still on the thread looked at (a run opened in it, the phone's Lineage): the session stays (Review 2 Minor 1).
      const s = untrack(linked);
      if (s && next.screen.kind === "thread" && next.screen.id === s.viewing) return;
      endLinked();
    });
    return () => void off();
  });
  // Another thread opened in the same pane, outside the session: this one's Find starts closed. A chat stitched of
  // several threads keeps its Find as a new newest thread comes.
  createEffect(thread, (t, was) => {
    if (was === undefined || host.threads || untrack(session) || t === tookFor) return;
    tookFor = null;
    close();
  });
  // Put out of sight (`parked`), it is closed as when its screen was unmade: its thread is none of a search's then, so a
  // search across threads that goes on from here is not ended by it.
  onPark(host.parked ?? (() => false), () => {
    tookFor = null;
    close();
  });

  // ------------------------------------------------------------------------------------------ Cmd+F

  const mine = (e: KeyboardEvent): boolean => {
    const root = host.root();
    if (!root?.isConnected) return false;
    const t = e.target instanceof Element ? e.target : null;
    // A file or deliverable beside the thread finds in itself (findInFile.ts), or leaves the key to the browser.
    if (t?.closest(".dlp, .dlv, .dlv-find")) return false;
    // One screen takes each press (kit/findInDoc.ts): the one the focus is in, else the one over the rest, else the first shown.
    return ownsFindKey(root, t, host.active?.() !== false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isFindKey(e) || !mine(e)) return;
    e.preventDefault();
    show(true);
  };
  whileShown(host.parked ?? (() => false), () => {
    if (typeof document === "undefined") return;
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  return {
    open,
    query,
    switches,
    page,
    busy,
    failed,
    at,
    occurrences,
    count,
    earlierHits: () => page()?.other_versions_hits ?? 0,
    canSearchMore: () => {
      const p = page();
      // Judged by the `Include linked` the page on screen was asked with (`pageLinked`), not the switch as it is now: until
      // the page asked after it was turned lands, the one on screen is read as it was asked, its linked threads' hits (or
      // their absence) with it.
      const l = pageLinked();
      return searchesMore(p && shown(p, l), own(originId()), l, !!host.countAll);
    },
    groups,
    preview,
    origin: () => (preview() ? { thread: session()!.origin, title: session()!.originTitle } : null),
    threadPlace,
    show,
    close,
    setQuery,
    toggle: toggleSwitch,
    step,
    searchMore,
    openHit,
    stepThread: stepThreadTo,
    returnToOrigin,
    bindInput: (el) => void (input = el),
  };
}
