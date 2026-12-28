// On-demand pages of a working set (Wave S3b): a device that holds a bounded working set (`workingSet`, and the hub
// said `working_set`) reads the rest a page at a time (`threadsPage`, `noticesPage`, `itemsPage`) or by id
// (`fetchThreads`, `fetchItems`). This module is the pure half: what is asked, when, and what each page left to ask,
// with no page and no signal. `sync.ts` wires it to the engine and to the screens.
//
// Nothing is read until the line is *ready* (`sync.phase === "ready"` on the engine's own status: welcomed, no
// catch-up going, caught up). Before that the copy cannot take a page or a row by id (it would answer `held: false`, or
// drop the rows outright), so a read asked then waits for the ready edge (`ready()`), where every list and row still
// wanted is read. On a copy that holds every row (an older hub, or no working set) every call here is a no-op.

import { t } from "./i18n/t";
import { isThreadId, isTypedId } from "./ids";
import type { ItemsPageQuery, NoticesPageQuery, PageResult, Row, ThreadsPageQuery } from "@pill/sync";

/** Rows a page asks for: at most 50, so a hub's in-order answer stays well under 64 KiB and deflates on a cellular line. */
export const PAGE_LIMIT = 50;
/** Most items one `fetchItems` asks for: the hub answers items by id in order with its batches, 200 at most. */
export const FETCH_CHUNK = 200;
/**
 * Most threads one `fetchThreads` asks for: the hub answers 8 by id in order with its batches (`THREADS_IN_ORDER_MOST`);
 * a larger ask is answered off the line, and its rows are usually older than the copy by then, so never taken.
 */
export const THREADS_CHUNK = 8;
/** How long single-row asks gather before they go as one batch. */
export const HYDRATE_DELAY_MS = 16;
/** How many times a page the copy could not take (`held === false`) is asked again between two ready edges. */
export const HELD_RETRIES = 2;
/** How many times a row asked by id that did not come into the copy (or whose ask failed) is asked again on a line. */
export const ROW_RETRIES = 2;
/** Most pages one "Load more" reads to get past the rows the screen already shows. */
export const CHASE_PAGES = 10;
/** How many pages a deep link to a row the working set does not hold reads before it says the row is not found. */
export const SEEK_PAGES = 8;
/** Most pages a list a screen still shows reads again on a new line, once its first page says the list grew. */
export const RELINK_PAGES = 4;
/**
 * Most lists keyed by a typed `query` (⌘K's title search) kept once no screen listens: each word typed is a list of its
 * own, so the oldest of those nobody listens to are let go past this many, and a long session never grows the map.
 */
export const QUERY_ENTRIES_MOST = 32;

export type PageKind = "threads" | "notices" | "items";
export type PageQuery = ThreadsPageQuery | NoticesPageQuery | ItemsPageQuery;

/** The row kind a page is of: its other rows (a thread's `seen`, a notice's thread, an item's links) go with them. */
export const PAGE_ROW: Record<PageKind, string> = { threads: "thread", notices: "notice", items: "item" };

/** Where one list's pages stand. */
export interface PageState {
  /** A page is being read. */
  loading: boolean;
  /** The first page was asked on this line. */
  started: boolean;
  /** The hub has more after the last page read. */
  hasMore: boolean;
  /** How many rows match in all, once a page said; else null. */
  total: number | null;
  /** The cursor the next page starts after. */
  nextCursor: string | null;
  /** Rows of the list's own kind read so far on this line. */
  loaded: number;
  /**
   * Their ids, as the pages gave them. A page the copy took has its rows told to the screens' lists before its answer
   * (`@pill/sync`'s engine); rows asked for by id later, or a page not taken (`stale`), come after: a screen that
   * waits on a page's rows checks for them by these.
   */
  ids: readonly string[];
  /** The last read failed (offline, refused, the line's queue full): asked again at the next ready edge or a press. */
  error: string | null;
  /** The last page could not be taken into the copy: it is asked again at the next ready edge. */
  stale: boolean;
}

export const IDLE: PageState = Object.freeze({ loading: false, started: false, hasMore: false, total: null, nextCursor: null, loaded: 0, ids: Object.freeze([]), error: null, stale: false });

/** What the pages ask through. */
export interface PagingWire {
  /** The copy is a bounded working set: false on an older hub, where nothing is asked. */
  active(): boolean;
  /** The line is ready: welcomed, no catch-up going, caught up (`sync.phase === "ready"` on the engine's own status). */
  ready(): boolean;
  /** Counts the hub's lines: a new one forgets every page read on the last. */
  epoch(): number;
  page(kind: PageKind, query: PageQuery): Promise<PageResult>;
  /** Run `fn` a moment later (a page the copy could not take while the line was ready). */
  later?(fn: () => void, ms: number): void;
}

/** Whether a list is keyed by a typed `query` (⌘K's title search): one list a word typed. */
function isQuery(e: { query: PageQuery }): boolean {
  const q = (e.query as { query?: unknown }).query;
  return typeof q === "string" && q !== "";
}

/** One list's key: the same for queries that ask the same list whatever their fields' order; never the cursor or the limit. */
export function pageKey(kind: PageKind, query: PageQuery): string {
  const q = query as Record<string, unknown>;
  const parts: string[] = [kind];
  for (const k of Object.keys(q).sort()) {
    if (k === "after" || k === "limit") continue;
    const v = q[k];
    // `hiddenHub: false` (all but the hidden check-ins) is a list of its own, never the one that leaves it out (both).
    if (v === undefined || v === null || v === "" || (v === false && k !== "hiddenHub")) continue;
    parts.push(`${k}=${String(v)}`);
  }
  return parts.join("\u0001");
}

/**
 * "Load more", with how many are left once a page said how many there are: a count, never a sentence. `held`: the rows
 * the device holds already of the same list (a working set holds some before any page), so the count is what a press can
 * add. `count: false`: the words alone, for a list whose total is not what the screen shows (Agent Activity).
 */
export function loadMoreLabel(state: Pick<PageState, "total" | "loaded">, held = 0, count = true): string {
  const left = state.total === null ? 0 : state.total - Math.max(state.loaded, held);
  return count && left > 0 ? t("common.kit.loadMoreOf", { n: left }) : t("common.kit.loadMore");
}

/**
 * Whether "Load more" is offered: the list is paged, the device does not hold every row the hub says it has (`held`),
 * and the hub has more, or a page waits to be read again (taken too early, or failed: a press asks it again). Still
 * offered while a page is read: the button keeps the focus and says it is busy, and a second press asks nothing more
 * (`more` gives back the read under way).
 */
export function offersMore(active: boolean, state: PageState, held = 0): boolean {
  if (!active || !state.started) return false;
  if (state.total !== null && held >= state.total) return false;
  return state.hasMore || state.stale || state.error !== null;
}

/**
 * A paged fold's count, kept current as its rows come and go on the device after a page was read (Settled: one
 * restored, or settled anew). A page's `total` is the hub's count as that page was read; the hub says it again only at
 * the next read, and the page's state outlives the screen that asked for it (another project opened and this one again,
 * the list drawn anew). So the count is worked out afresh each time from what the device holds now, never remembered:
 * a row the pages gave that the device holds (`held`) but the fold no longer does has left it (restored, here or on
 * another device) and is taken off the total; a row the pages gave that has not reached the device yet is still
 * counted, so the count never dips while a page's rows arrive; and never fewer than the fold holds, so a row the total
 * already counted that comes in later (asked for by id) is never counted twice. With no total yet (no page read, a new
 * line), the rows the fold holds.
 */
export function foldCount(state: Pick<PageState, "total" | "ids"> | null | undefined, keys: readonly string[], held: (id: string) => boolean): number {
  if (!state || state.total === null) return keys.length;
  const here = new Set(keys);
  let left = 0;
  for (const id of new Set(state.ids)) if (!here.has(id) && held(id)) left++;
  return Math.max(keys.length, state.total - left);
}

interface Entry {
  kind: PageKind;
  query: PageQuery;
  state: PageState;
  /** The line the state was read on. */
  epoch: number;
  /** The cursor the page being read (or to be read again) starts after. */
  asking: string | null;
  inflight: Promise<void> | null;
  /** Pages read (and taken) on this line. */
  pages: number;
  /** Read on, on its own, until this many pages are read (`ensure` with `pages`). */
  drainTo: number;
  /** A press reads on until this many of the list's rows are read (`more` with `atLeast`), `CHASE_PAGES` at most. */
  atLeast: number;
  chased: number;
  /** Pages the copy could not take, asked again since the last ready edge. */
  retries: number;
  /** A read was asked while the line was not ready: it goes at the ready edge. */
  pending: boolean;
  /** Asked on this line by a screen: read again when a new line opens. */
  wanted: boolean;
  /**
   * Read again on a new line (`relink`): its first page alone, then on to this many pages only if that page says the
   * list grew past `relinkTotal` (or none was known). 0 once weighed, or on a list not read again.
   */
  relinkDrainTo: number;
  relinkTotal: number | null;
  /** When it was last asked or listened to (a `query` list's turn to be let go, `QUERY_ENTRIES_MOST`). */
  touched: number;
  listeners: Set<(s: PageState) => void>;
}

/**
 * Every list's pages, keyed by what they ask (`pageKey`). A list is read from its first page once per line (`ensure`),
 * then a page more at each `more`; one request at a time per list, so presses and screens asking the same list at once
 * send one. Nothing goes before the line is ready: a read asked then waits for `ready()`. A page the copy could not take
 * (`held === false`) is not counted as read: it is asked again at the next ready edge (or, the line being ready, a moment
 * later, `HELD_RETRIES` times at most between two edges). A failed read is asked again at the next ready edge or a press.
 * A new line (`relink`) forgets every page; the lists a screen still shows read their first page again once it is ready.
 */
export function createPaging(wire: PagingWire) {
  const entries = new Map<string, Entry>();
  let clock = 0;

  /** Lets go of the oldest `query` lists no screen listens to and none reads, past `QUERY_ENTRIES_MOST`. */
  const prune = () => {
    const idle: Array<[string, Entry]> = [];
    for (const [key, e] of entries) if (isQuery(e) && e.listeners.size === 0 && !e.inflight) idle.push([key, e]);
    if (idle.length <= QUERY_ENTRIES_MOST) return;
    idle.sort((a, b) => a[1].touched - b[1].touched);
    for (const [key] of idle.slice(0, idle.length - QUERY_ENTRIES_MOST)) entries.delete(key);
  };

  const reset = (e: Entry) => {
    e.epoch = wire.epoch();
    e.state = IDLE;
    e.asking = null;
    e.inflight = null;
    e.pages = 0;
    e.drainTo = 0;
    e.atLeast = 0;
    e.chased = 0;
    e.retries = 0;
    e.pending = false;
    e.relinkDrainTo = 0;
    e.relinkTotal = null;
  };

  const entryOf = (kind: PageKind, query: PageQuery): Entry => {
    const key = pageKey(kind, query);
    let e = entries.get(key);
    if (!e) {
      e = {
        kind,
        query,
        state: IDLE,
        epoch: wire.epoch(),
        asking: null,
        inflight: null,
        pages: 0,
        drainTo: 0,
        atLeast: 0,
        chased: 0,
        retries: 0,
        pending: false,
        wanted: false,
        relinkDrainTo: 0,
        relinkTotal: null,
        touched: ++clock,
        listeners: new Set(),
      };
      entries.set(key, e);
      // The newest is never the one let go: it is the last touched.
      if (isQuery(e)) prune();
    }
    e.touched = ++clock;
    // A list read on an earlier line starts again from its first page.
    if (e.epoch !== wire.epoch()) reset(e);
    return e;
  };

  const put = (e: Entry, next: Partial<PageState>) => {
    e.state = { ...e.state, ...next };
    for (const fn of e.listeners) fn(e.state);
  };

  /** Whether the list wants another page on its own: drained to `pages`, or chased past the rows already shown. */
  const goesOn = (e: Entry) => e.state.hasMore && (e.pages < e.drainTo || (e.state.loaded < e.atLeast && e.chased < CHASE_PAGES));

  /** Reads the list's next page now, or (the line not ready) once it is. */
  const ask = (e: Entry): Promise<void> => {
    if (e.inflight) return e.inflight;
    if (!wire.active()) return Promise.resolve();
    if (!wire.ready()) {
      e.pending = true;
      return Promise.resolve();
    }
    return read(e);
  };

  const read = (e: Entry): Promise<void> => {
    e.pending = false;
    const epoch = e.epoch;
    const after = e.asking;
    const query = { ...e.query, limit: PAGE_LIMIT, ...(after ? { after } : {}) } as PageQuery;
    // A failed read's error stays until the answer lands: a first page asked again never takes "Load more" away mid-read.
    put(e, { loading: true, started: true });
    const p = wire
      .page(e.kind, query)
      .then(
        (page) => {
          // A page of a line already gone is dropped: the new line reads its own.
          if (e.epoch !== epoch || wire.epoch() !== epoch) return;
          e.inflight = null;
          const own = page.rows.filter((r) => r.kind === PAGE_ROW[e.kind]).map((r) => String(r.row?.id ?? ""));
          if (page.held === false) {
            // Not taken: the cursor stays, and the same page is asked again at the next ready edge; the line ready now
            // (the copy was past the page's revision), a moment later, a few times at most.
            e.pending = true;
            put(e, { loading: false, stale: true, error: null, total: page.total, hasMore: page.hasMore || e.state.hasMore });
            if (wire.ready() && e.retries < HELD_RETRIES) {
              e.retries++;
              const again = () => {
                if (e.epoch === epoch && e.pending && !e.inflight && wire.ready()) void ask(e);
              };
              if (wire.later) wire.later(again, 250);
              else queueMicrotask(again);
            }
            return;
          }
          e.asking = page.nextCursor;
          e.pages++;
          // Read again on a new line: on past the first page only when it says the list grew (rows read on the line
          // before are in the copy still).
          if (e.relinkDrainTo > 0 && e.pages === 1) {
            if (e.relinkTotal === null || page.total > e.relinkTotal) e.drainTo = Math.max(e.drainTo, e.relinkDrainTo);
            e.relinkDrainTo = 0;
            e.relinkTotal = null;
          }
          put(e, { loading: false, stale: false, error: null, hasMore: page.hasMore && !!page.nextCursor, total: page.total, nextCursor: page.nextCursor, loaded: e.state.loaded + own.length, ids: [...e.state.ids, ...own] });
          if (goesOn(e)) {
            if (e.pages >= e.drainTo) e.chased++;
            void ask(e);
          } else {
            e.atLeast = 0;
            e.chased = 0;
          }
        },
        (err: unknown) => {
          if (e.epoch !== epoch || wire.epoch() !== epoch) return;
          e.inflight = null;
          e.atLeast = 0;
          e.chased = 0;
          // Asked again at the next ready edge (or a press): never left with no way back.
          e.pending = true;
          put(e, { loading: false, error: String((err as Error)?.message ?? err ?? "failed") });
        },
      );
    e.inflight = p;
    return p;
  };

  return {
    /** Where a list's pages stand now. */
    state(kind: PageKind, query: PageQuery): PageState {
      const e = entries.get(pageKey(kind, query));
      return e && e.epoch === wire.epoch() ? e.state : IDLE;
    },

    /**
     * The list's first page, once per line, and on, on its own, to `pages` pages while the hub has more (even when
     * another screen read its first page already). Asked before the line is ready, it goes at the ready edge.
     */
    ensure(kind: PageKind, query: PageQuery, opts: { pages?: number } = {}): Promise<void> {
      if (!wire.active()) return Promise.resolve();
      const e = entryOf(kind, query);
      e.wanted = true;
      // Read again on a new line: its first page first, the pages past it only if that page says the list grew.
      if (e.relinkDrainTo > 0) e.relinkDrainTo = Math.max(e.relinkDrainTo, Math.min(opts.pages ?? 1, RELINK_PAGES));
      else e.drainTo = Math.max(e.drainTo, opts.pages ?? 1);
      if (e.inflight) return e.inflight;
      // Read already (or waiting for the ready edge): only what `pages` adds, and never a failed or untaken page again
      // until the ready edge or a press.
      if (e.state.started && (e.state.error !== null || e.state.stale)) return Promise.resolve();
      if (e.state.started && !goesOn(e)) return Promise.resolve();
      return ask(e);
    },

    /**
     * The next page, while the hub has more (or the first, never asked yet; or the one the copy could not take, or that
     * failed). `atLeast`: read on, page after page (`CHASE_PAGES` at most), until that many rows of the list are read:
     * the screen passes one more than it holds, so a press never only reads again rows a working set already held.
     */
    more(kind: PageKind, query: PageQuery, opts: { atLeast?: number } = {}): Promise<void> {
      if (!wire.active()) return Promise.resolve();
      const e = entryOf(kind, query);
      e.wanted = true;
      if (e.inflight) return e.inflight;
      if (e.state.started && !e.state.hasMore && !e.state.stale && e.state.error === null) return Promise.resolve();
      e.atLeast = Math.max(0, opts.atLeast ?? 0);
      e.chased = 0;
      e.retries = 0;
      return ask(e);
    },

    /** Hears a list's state as it changes. */
    subscribe(kind: PageKind, query: PageQuery, fn: (s: PageState) => void): () => void {
      const e = entryOf(kind, query);
      e.listeners.add(fn);
      return () => {
        e.listeners.delete(fn);
        e.touched = ++clock;
        if (isQuery(e) && e.listeners.size === 0) prune();
      };
    },

    /**
     * The line is ready (its edge, as the engine says it): every list a screen shows that waits (asked too early, a page
     * the copy could not take, a read that failed) is read now, each with a fresh retry budget.
     */
    ready(): void {
      if (!wire.active() || !wire.ready()) return;
      for (const e of entries.values()) {
        if (e.epoch !== wire.epoch()) continue;
        e.retries = 0;
        if (!e.pending || e.inflight || e.listeners.size === 0) continue;
        void read(e);
      }
    },

    /**
     * A new line opened: every list starts again; those a screen shows read their first page once the line is ready, and
     * on to the pages read before (`RELINK_PAGES` at most) only if that page says the list grew.
     */
    relink(): void {
      for (const e of entries.values()) {
        if (e.epoch === wire.epoch()) continue;
        const wanted = e.wanted && e.listeners.size > 0;
        const drainTo = e.drainTo;
        const total = e.state.total;
        reset(e);
        e.wanted = wanted;
        if (wanted) {
          e.drainTo = 1;
          e.relinkDrainTo = Math.max(1, Math.min(drainTo, RELINK_PAGES));
          e.relinkTotal = total;
        }
        for (const fn of e.listeners) fn(e.state);
        if (wanted) void ask(e);
      }
    },
  };
}
export type Paging = ReturnType<typeof createPaging>;

/** What single-row asks go through. */
export interface HydrateWire {
  active(): boolean;
  /** The line is ready (`PagingWire.ready`). */
  ready(): boolean;
  epoch(): number;
  /** Asks the hub for these rows by id: answers the ids the hub gave back (whether the copy took them or not). */
  fetch(kind: "item" | "thread", ids: string[]): Promise<string[]>;
  /** Whether the copy holds the row now (a row a screen watches: the copy says so at once). */
  held(kind: "item" | "thread", id: string): boolean;
  /** Runs `fn` once the batch window has passed. */
  schedule?(fn: () => void, ms: number): void;
  /** Runs `fn` after `ms` (the retry after a failed ask); answers how to cancel it. */
  later?(fn: () => void, ms: number): () => void;
}

/** How long after a failed ask by id (the hub's queue full, a refusal) the rows still missing are asked again, the line ready. */
export const ROW_RETRY_MS = 2_000;

/**
 * Rows a screen watches that the working set does not hold, asked for by id: gathered for a moment (`HYDRATE_DELAY_MS`)
 * and sent `FETCH_CHUNK` items or `THREADS_CHUNK` threads at a time, never before the line is ready (asked earlier, an id
 * waits for the ready edge). An id the hub left out of an answer is gone (closed, deleted, never there): never asked
 * again on that line. An id the hub gave back that the copy did not take, or whose ask failed, is asked again at the
 * next ready edge, `ROW_RETRIES` times at most a line. A new line forgets every id.
 */
export function createHydrator(wire: HydrateWire) {
  type Kind = "item" | "thread";
  let epoch = wire.epoch();
  /** The hub left it out of an answer: not asked again on this line. */
  const gone: Record<Kind, Set<string>> = { item: new Set(), thread: new Set() };
  /** Asks sent for it on this line. */
  const tries: Record<Kind, Map<string, number>> = { item: new Map(), thread: new Map() };
  /** Given back and taken into the copy: done on this line. */
  const done: Record<Kind, Set<string>> = { item: new Set(), thread: new Set() };
  /** In a batch going now, or answered: not asked again until its answer is weighed. */
  const going: Record<Kind, Set<string>> = { item: new Set(), thread: new Set() };
  /** Wanted, waiting for the batch window or the ready edge. */
  const queued: Record<Kind, Set<string>> = { item: new Set(), thread: new Set() };
  let scheduled = false;
  /** The retry after a failed ask, while one waits: cancelled when the line changes. */
  let retry: (() => void) | null = null;

  const roll = () => {
    if (epoch === wire.epoch()) return;
    epoch = wire.epoch();
    retry?.();
    retry = null;
    for (const k of ["item", "thread"] as const) {
      gone[k].clear();
      done[k].clear();
      tries[k].clear();
      going[k].clear();
      queued[k].clear();
    }
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    if (wire.schedule) wire.schedule(flush, HYDRATE_DELAY_MS);
    else setTimeout(flush, HYDRATE_DELAY_MS);
  };

  const send = (kind: Kind, ids: string[]) => {
    const line = epoch;
    for (const id of ids) {
      going[kind].add(id);
      tries[kind].set(id, (tries[kind].get(id) ?? 0) + 1);
    }
    const settle = (given: Set<string> | null) => {
      if (line !== wire.epoch()) return;
      // A failed ask on a ready line (the hub's queue full): asked again in a moment, not only at the next ready edge,
      // which a long-lived line may not see for hours. One timer at a time.
      if (!given && wire.ready() && !retry) {
        const fire = () => {
          retry = null;
          if (line === wire.epoch()) requeue();
        };
        if (wire.later) retry = wire.later(fire, ROW_RETRY_MS);
        else {
          const t = setTimeout(fire, ROW_RETRY_MS);
          retry = () => clearTimeout(t);
        }
      }
      for (const id of ids) {
        going[kind].delete(id);
        // Given back and taken: done. Left out of a whole answer: gone. Given back but not taken (the copy moved past
        // the answer, or was catching up), or the ask failed: asked again at the next ready edge while tries remain.
        if (given && !given.has(id)) gone[kind].add(id);
        else if (given && wire.held(kind, id)) done[kind].add(id);
      }
    };
    void wire.fetch(kind, ids).then(
      (got) => settle(new Set(got)),
      () => settle(null),
    );
  };

  const flush = () => {
    scheduled = false;
    roll();
    if (!wire.active() || !wire.ready()) return;
    for (const kind of ["item", "thread"] as const) {
      const ids = [...queued[kind]].filter((id) => !going[kind].has(id) && !gone[kind].has(id) && !wire.held(kind, id));
      queued[kind].clear();
      const chunk = kind === "thread" ? THREADS_CHUNK : FETCH_CHUNK;
      for (let i = 0; i < ids.length; i += chunk) send(kind, ids.slice(i, i + chunk));
    }
  };

  /** Asks again for every row asked before that is not in the copy (not taken, or the ask failed), with tries left. */
  function requeue(): void {
    if (!wire.active() || !wire.ready()) return;
    for (const kind of ["item", "thread"] as const) {
      for (const [id, n] of tries[kind]) {
        if (n <= ROW_RETRIES && !gone[kind].has(id) && !done[kind].has(id) && !going[kind].has(id) && !wire.held(kind, id)) queued[kind].add(id);
      }
    }
    if (queued.item.size || queued.thread.size) schedule();
  }

  /** Whether an id may be asked (again) on this line. */
  const askable = (kind: Kind, id: string) => !gone[kind].has(id) && !done[kind].has(id) && !going[kind].has(id) && (tries[kind].get(id) ?? 0) <= ROW_RETRIES;

  return {
    /**
     * A row a screen watches is missing: ask for it while the copy is a working set, now (the line ready) or at the
     * ready edge. False when it is not asked (no id, an older hub, gone, being asked, out of tries).
     */
    want(kind: Kind, id: string | null | undefined): boolean {
      // An id the hub cannot read (a stale draft's `thr_bad`) is never queued: asked for, it would only fail.
      if (!id || !(kind === "item" ? isTypedId("itm", id) : isThreadId(id)) || !wire.active()) return false;
      roll();
      if (!askable(kind, id) || queued[kind].has(id)) return false;
      queued[kind].add(id);
      if (wire.ready()) schedule();
      return true;
    },
    /** The line is ready (its edge): every row still wanted and missing is asked for, rows not taken before again. */
    ready(): void {
      roll();
      requeue();
    },
    /** Whether an id was left out of an answer on this line (gone). */
    gone(kind: Kind, id: string): boolean {
      roll();
      return gone[kind].has(id);
    },
    /** How many asks went for an id on this line. */
    tries(kind: Kind, id: string): number {
      roll();
      return tries[kind].get(id) ?? 0;
    },
  };
}
export type Hydrator = ReturnType<typeof createHydrator>;

/** What `itemOrFetched` reads through: the device's copy, and the hub by id. */
export interface ItemWire {
  row(kind: string, id: string): Row | null | undefined;
  readonly workingSetActive: boolean;
  fetchItems(ids: string[]): Promise<Array<{ kind: string; row: Row }>>;
}

/**
 * An item the copy holds, else (a working set) asked of the hub by id before the caller falls back: a deep link to a
 * task outside the working set still opens on its outcome. Null when neither has it.
 */
export async function itemOrFetched(p: ItemWire, id: string): Promise<Row | null> {
  let row: Row | null | undefined;
  try {
    row = p.row("item", id);
  } catch {
    row = null;
  }
  if (row) return row;
  if (!p.workingSetActive) return null;
  try {
    const got = await p.fetchItems([id]);
    return got.find((r) => r.kind === "item" && r.row?.id === id)?.row ?? null;
  } catch {
    return null;
  }
}

/** What `readLocalRow` and `threadOrFetched` read through: the device's copy (watched, or watched once), and the hub by id. */
export interface ThreadWire {
  row(kind: string, id: string): Row | null | undefined;
  /** Watches a row: told at once when it is watched elsewhere, else once the copy answers (`null`: it holds none). */
  watchRow?(kind: string, id: string, fn: (row: Row | null) => void): () => void;
  readonly workingSetActive: boolean;
  fetchThreads(ids: string[]): Promise<Row[]>;
}

/** How long `readLocalRow` waits on the copy's answer: a worker that never answers never holds a press. */
export const LOCAL_ROW_MS = 500;

/**
 * A row the copy holds, watched or not: `row` holds one only while some view watches it, so a row no view watches is
 * watched once (`watchRow`) and let go at its first answer, or after `timeoutMs`. Null when the copy holds none.
 */
export function readLocalRow(p: Pick<ThreadWire, "row" | "watchRow">, kind: string, id: string, timeoutMs = LOCAL_ROW_MS): Promise<Row | null> {
  if (!id) return Promise.resolve(null);
  let now: Row | null | undefined;
  try {
    now = p.row(kind, id);
  } catch {
    now = null;
  }
  if (now) return Promise.resolve(now);
  if (typeof p.watchRow !== "function") return Promise.resolve(null);
  return new Promise<Row | null>((resolve) => {
    let done = false;
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (row: Row | null) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      // A row watched elsewhere is told inside `watchRow`, before its stop is given back: let go once it is.
      if (stop) stop();
      resolve(row);
    };
    try {
      stop = p.watchRow!(kind, id, (row) => finish(row ?? null));
    } catch {
      finish(null);
      return;
    }
    if (done) {
      stop?.();
      return;
    }
    timer = setTimeout(() => finish(null), timeoutMs);
  });
}

/**
 * A thread the copy holds (`readLocalRow`), else (a working set) asked of the hub by id: what a press on a thread no
 * view watches reads its project, node or folder from. Null when neither has it, or the ask fails.
 */
export async function threadOrFetched(p: ThreadWire, id: string, timeoutMs = LOCAL_ROW_MS): Promise<Row | null> {
  if (!id) return null;
  const row = await readLocalRow(p, "thread", id, timeoutMs);
  if (row) return row;
  if (!p.workingSetActive) return null;
  try {
    const got = await p.fetchThreads([id]);
    return got.find((r) => r?.id === id) ?? null;
  } catch {
    return null;
  }
}

/** Counts presses of something that answers late: only the latest one's answer may act (`openEntity`'s navigation). */
export function latestGen() {
  let gen = 0;
  return {
    next(): number {
      return ++gen;
    },
    isLatest(n: number): boolean {
      return n === gen;
    },
  };
}

/**
 * The direct children of `parent` among `threads.index` entries (any depth, as `threadsUnder` gives them) that the screen
 * does not list (`listed`), at most `most`: what a sub-agent card asks for by id. Archived ones too with `archived`.
 */
export function directChildrenMissing(
  entries: ReadonlyArray<{ thread: string; parent: string | null; state: string }>,
  parent: string,
  listed: ReadonlySet<string>,
  opts: { archived?: boolean; most?: number } = {},
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const most = opts.most ?? 64;
  for (const e of entries) {
    if (out.length >= most) break;
    if (!e.thread || e.thread === parent || e.parent !== parent || seen.has(e.thread)) continue;
    seen.add(e.thread);
    if (!opts.archived && e.state === "archived") continue;
    if (!listed.has(e.thread)) out.push(e.thread);
  }
  return out;
}

/**
 * Reads pages (`read`, after each page's cursor) until one holds what is sought (`find`), the hub has no more, or
 * `most` pages were read: the row found (taken into the copy, or not when the copy could not take the page), else null.
 */
export async function seekPages(read: (after: string | null) => Promise<PageResult>, find: (rows: PageResult["rows"]) => Row | null, most = SEEK_PAGES): Promise<Row | null> {
  let after: string | null = null;
  for (let i = 0; i < most; i++) {
    const page: PageResult = await read(after);
    const hit = find(page.rows);
    if (hit) return hit;
    if (!page.hasMore || !page.nextCursor || page.nextCursor === after) return null;
    after = page.nextCursor;
  }
  return null;
}

/**
 * Whether reading on through a shared bucket's pages still brings rows for one target (a contact's conversations, a
 * routine's threads): a press that read pages (`loading` seen) and brought none of the target's rows ends the hub path
 * for that target on that line (`key`: the target and the line). Another target or a new line starts again.
 */
export function hubExhaustion() {
  let key = "";
  let done = false;
  let pending: { before: number; saw: boolean } | null = null;
  const at = (k: string) => {
    if (k === key) return;
    key = k;
    done = false;
    pending = null;
  };
  return {
    /** The hub has no more of this target's rows on this line. */
    exhausted(k: string): boolean {
      return k === key && done;
    },
    /**
     * A press asks the hub for more: `before` is how many of the target's rows were held then. A second press while the
     * first's read is still weighed (same target) changes nothing: what that read brings is weighed against the first.
     */
    pressed(k: string, before: number): void {
      if (k === key && pending) return;
      at(k);
      pending = { before, saw: false };
    },
    /** The pages' reading state as it changes: "settle" once a press's pages were read (loading seen, then over). */
    loading(k: string, on: boolean): "settle" | null {
      if (k !== key || !pending) return null;
      if (on) {
        pending.saw = true;
        return null;
      }
      return pending.saw ? "settle" : null;
    },
    /** Weighs a read press: no more of the target's rows than before, and the hub path ends for this target and line. */
    settle(k: string, now: number): boolean {
      if (k !== key || !pending) return done;
      if (now <= pending.before) done = true;
      pending = null;
      return done;
    },
  };
}
