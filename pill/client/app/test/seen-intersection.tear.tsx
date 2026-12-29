// TEAR-W13: what the member has seen, as a real Chromium `IntersectionObserver` tells it, under rapid scroll sweeps,
// screens mounted and left, a line that reconnects (its revision 0 while it catches up, then a jump), and `pagehide`.
//
// What runs is real: `useNearViewport` (src/deliverables/viewport.ts) on each card's crop as DeliverableCard and
// NoticeView use it (the 300px margin, with `scrollMargin` for the list's own scroller), and once more at 0px for the
// card being on screen; `readThread` and its `pagehide` flush (src/seen.ts thread marks, kept in localStorage); and
// `makeSeen()` (src/seen.ts, the Needs you mark) with `look` called from `onSettled` as NeedsYou.tsx calls it, through
// the real src/sync.ts (`status`, `useRows`, `send`). The one stand-in is the sync engine behind `the()`: `Pill.start`
// is replaced, for this page only, by a small in-page engine (status and its revision, `onLineOpen`, `until`, rows and
// lists of `seen`, `send`), and the worker sync.ts starts is a no-op for the moment it is started; everything above
// the engine is the app's own code. Which card's crop was on screen is laid out by Chromium and told by its observer
// on tear's virtual clock and BeginFrame; the screen is a list of cards in its own scroller (Inbox's shape).
//
// Where the thread marks are fed: Sidebar.tsx reads the thread on screen by route; here a card's thread is read when
// its crop comes on screen (the 0px observer), so that what is marked read is exactly what Chromium showed.
//
// A component test's clock moves only on `env.advance`, and tear begins a frame only when one is asked for: each act
// asks for a few (`pump`, harness only) so a scroll or a card mounted is laid out and observed, as on a screen.
//
// Invariants (named):
//   seen-monotonic          a card's near/on-screen never goes back while it is mounted; a thread's kept mark, the
//                           record's Needs you mark and each place's seen revision never go down (a reconnect's
//                           revision 0 included).
//   seen-not-past-unread    a card is near / read only once Chromium laid its crop out within the margin / on screen;
//                           a thread's mark is never past the line it showed on screen; the record's mark sent never
//                           passes an ask not yet looked at in its place.
//   pagehide-flushes        after `pagehide`, localStorage holds every thread mark read.
//   no-write-after-unmount  a card left (its screen unmounted) is never marked near or read after, and no look comes
//                           from a screen gone.
//   seen-record-advances    a look that leaves every ask seen in its place sends the record its own revision. Found by
//                           this model: `look` read `here()` right after `setHere`, and a Solid 2 signal read in the
//                           same task still says what it was, so the first look at a place held the record's mark
//                           below that place's own asks (fixed in src/seen.ts; test/seen-look-record.test.mjs).
//
// Planted bug `io-initial-callback`: the near latch takes any observer callback as near (the classic mistake: an
// IntersectionObserver calls back once for every target as it starts observing, intersecting or not), so every card
// mounted is read at once. Only a real observer's initial callback shows it.

import { assert, choice, env, test, type Choice } from "@anomaly/tear/mbt";
import { browser, type MountContext } from "@anomaly/tear-browser";
import { render } from "@solidjs/web";
import { For, createEffect, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { Pill } from "@pill/sync";
import type { Row } from "@pill/sync";
import * as sync from "../src/sync";
import { madeAt, makeSeen, readThread } from "../src/seen";
import { HOME_SCOPE } from "../src/asks/inboxScope";
import { useNearViewport } from "../src/deliverables/viewport";

type Ui =
  | { kind: "open"; place: string | null }
  | { kind: "close" }
  | { kind: "scroll"; to: number }
  | { kind: "sweep"; path: number[] }
  | { kind: "rev"; by: number; ask: "none" | "home" | "p1"; ahead: boolean; bump: number | null }
  | { kind: "reconnect" }
  | { kind: "caughtup"; by: number }
  | { kind: "echo" }
  | { kind: "pagehide" };
type Act = { ui: Ui } | { env: { kind: "advance"; by: { ms: number } } };

interface Card {
  /** `<gen>:<ask>`: one mount of one card. */
  id: string;
  thr: string;
  /** The crop's top and bottom on the page. */
  top: number;
  bottom: number;
  near: boolean;
  seen: boolean;
  line: number;
}
interface Snap {
  screen: { place: string | null; gen: number } | null;
  box: { top: number; bottom: number; vh: number };
  cards: Card[];
  gone: Array<{ id: string; near: boolean; seen: boolean; nearAt: boolean; seenAt: boolean }>;
  /** localStorage `pill.seen.threads`, its marks. */
  kept: Record<string, { line: number; ended: number }>;
  /** What `readThread` was given, by thread (the most), and calls from a card gone. */
  reads: Record<string, { line: number; ended: number }>;
  lateReads: number;
  here: { home: number; p1: number };
  mark: number;
  rev: number;
  looks: Array<{ place: string | null; rev: number; live: boolean }>;
  sends: Array<{ rev: number; looks: number; rows: Array<[number, string | null]> }>;
}
interface State {
  prev: "boot" | "advance" | "pagehide" | "other";
  /** Cards (by mount) that were within the margin / on screen at some layout, and the line each thread showed. */
  band: string[];
  screen: string[];
  shown: Record<string, number>;
  /** Latched cards, and the last values that may only go up. */
  latched: string[];
  kept: Record<string, number>;
  here: { home: number; p1: number };
  mark: number;
  catching: boolean;
}

const MARGIN = 300;
const overlap = (c: { top: number; bottom: number }, lo: number, hi: number) => Math.min(c.bottom, hi) - Math.max(c.top, lo);
const onScreen = (s: Snap, c: Card) => overlap(c, Math.max(s.box.top, 0), Math.min(s.box.bottom, s.box.vh));
const inBand = (s: Snap, c: Card) => overlap(c, Math.max(s.box.top - MARGIN, -MARGIN), Math.min(s.box.bottom + MARGIN, s.box.vh + MARGIN));

export default test<Act, State>({
  id: "seen-intersection",
  bug: "io-initial-callback",
  maxSteps: 14,
  // Floors: floor(min - 300*sqrt(p(1-p)/40)) over seeds 1..12 at --runs 40, held on seeds 13..18.
  cover: {
    frame: 84,
    "near-ahead": 80,
    "thread-read": 80,
    "card-not-near": 64,
    "record-sent": 51,
    "card-unmounted": 31,
    "card-left-unread": 26,
    "catching-up": 19,
    "pagehide-with-reads": 2,
  },
  hosts: {
    ui: browser<void, Ui, Snap>({
      build: { vite: { excludePlugins: ["pill-build-stamp", "pill-whats-new-feeds", "pill-brotli-assets"] } },
      viewport: { width: 400, height: 520 },
      act: async (page, a) => {
        await page.evaluate((x) => (window as unknown as { __siAct(a: unknown): void }).__siAct(x), a as unknown as Record<string, unknown>);
      },
      observe: (page) => page.evaluate(() => (window as unknown as { __siRead(): unknown }).__siRead()) as Promise<Snap>,
    }),
  },
  state: (): State => ({ prev: "boot", band: [], screen: [], shown: {}, latched: [], kept: {}, here: { home: 0, p1: 0 }, mark: 0, catching: false }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots["ui"] as Snap;
    const out: Choice<Act>[] = [
      choice<Act>(env.advance(16) as Act, 3),
      choice<Act>(env.advance(50) as Act, 2),
      choice<Act>(env.advance(1600) as Act, 1),
      choice<Act>({ ui: { kind: "open", place: null } }, s.screen ? 1 : 3),
      choice<Act>({ ui: { kind: "open", place: "p1" } }, 1),
      choice<Act>({ ui: { kind: "pagehide" } }, 1),
      choice<Act>({ ui: { kind: "echo" } }, 1),
    ];
    if (s.screen) {
      out.push(choice<Act>({ ui: { kind: "close" } }, 1));
      out.push(choice<Act>({ ui: { kind: "scroll", to: 280 } }, 2));
      out.push(choice<Act>({ ui: { kind: "scroll", to: 640 } }, 1));
      out.push(choice<Act>({ ui: { kind: "scroll", to: 0 } }, 1));
      out.push(choice<Act>({ ui: { kind: "sweep", path: [400, 900, 9999] } }, 1));
      out.push(choice<Act>({ ui: { kind: "sweep", path: [9999, 500, 0] } }, 1));
      out.push(choice<Act>({ ui: { kind: "sweep", path: [9999, 0, 450] } }, 1));
    }
    if (w.state.catching) out.push(choice<Act>({ ui: { kind: "caughtup", by: 5 } }, 3));
    else {
      out.push(choice<Act>({ ui: { kind: "rev", by: 2, ask: "home", ahead: false, bump: null } }, 2));
      out.push(choice<Act>({ ui: { kind: "rev", by: 1, ask: "p1", ahead: true, bump: 1 } }, 1));
      out.push(choice<Act>({ ui: { kind: "rev", by: 3, ask: "none", ahead: false, bump: 0 } }, 1));
      out.push(choice<Act>({ ui: { kind: "reconnect" } }, 1));
    }
    return out;
  },
  act(w, a) {
    const s = w.snapshots["ui"] as Snap;
    // What the last layout showed (every frame since was laid out as it is: only an act moves anything).
    for (const c of s.cards) {
      if (inBand(s, c) >= -1 && !w.state.band.includes(c.id)) w.state.band.push(c.id);
      if (onScreen(s, c) >= -1) {
        if (!w.state.screen.includes(c.id)) w.state.screen.push(c.id);
        w.state.shown[c.thr] = Math.max(w.state.shown[c.thr] ?? 0, c.line);
      }
      if (c.near && !w.state.latched.includes(`${c.id}/near`)) w.state.latched.push(`${c.id}/near`);
      if (c.seen && !w.state.latched.includes(`${c.id}/seen`)) w.state.latched.push(`${c.id}/seen`);
    }
    for (const [k, v] of Object.entries(s.kept)) w.state.kept[k] = Math.max(w.state.kept[k] ?? 0, v.line);
    w.state.here = { home: Math.max(w.state.here.home, s.here.home), p1: Math.max(w.state.here.p1, s.here.p1) };
    w.state.mark = Math.max(w.state.mark, s.mark);
    if ("env" in a) {
      w.state.prev = "advance";
      w.env.advance(a.env.by.ms);
      return;
    }
    w.state.prev = a.ui.kind === "pagehide" ? "pagehide" : "other";
    if (a.ui.kind === "reconnect") w.state.catching = true;
    if (a.ui.kind === "caughtup") w.state.catching = false;
    w.hosts.ui.send(a.ui);
  },
  check(w) {
    const s = w.snapshots["ui"] as Snap;
    const st = w.state;
    // seen-monotonic
    for (const c of s.cards) {
      if (st.latched.includes(`${c.id}/near`)) assert(c.near, "seen-monotonic", `card ${c.id} was near and is not any more`);
      if (st.latched.includes(`${c.id}/seen`)) assert(c.seen, "seen-monotonic", `card ${c.id} was on screen and is not any more`);
    }
    for (const [k, v] of Object.entries(s.kept)) assert(v.line >= (st.kept[k] ?? 0), "seen-monotonic", `thread ${k}'s kept mark went back: ${st.kept[k]} -> ${v.line}`);
    assert(s.here.home >= st.here.home && s.here.p1 >= st.here.p1, "seen-monotonic", `a place's seen revision went back: ${JSON.stringify(st.here)} -> ${JSON.stringify(s.here)}`);
    assert(s.mark >= st.mark, "seen-monotonic", `the record's mark went back: ${st.mark} -> ${s.mark}`);
    // seen-not-past-unread
    for (const c of s.cards) {
      if (c.near) assert(st.band.includes(c.id) || inBand(s, c) >= -1, "seen-not-past-unread", `card ${c.id} is near but its crop was never laid out within ${MARGIN}px (now at ${c.top}..${c.bottom}, box ${s.box.top}..${s.box.bottom})`);
      if (c.seen) assert(st.screen.includes(c.id) || onScreen(s, c) >= -1, "seen-not-past-unread", `card ${c.id} is read but its crop was never on screen (now at ${c.top}..${c.bottom})`);
    }
    const shown = { ...st.shown };
    for (const c of s.cards) if (onScreen(s, c) >= -1) shown[c.thr] = Math.max(shown[c.thr] ?? 0, c.line);
    for (const [k, v] of Object.entries(s.reads)) assert(v.line <= (shown[k] ?? -1), "seen-not-past-unread", `thread ${k} read up to line ${v.line}, past the ${shown[k] ?? "none"} it showed on screen`);
    s.sends.forEach((x, i) => {
      for (const [at, project] of x.rows) {
        if (at > x.rev) continue;
        const looked = s.looks.slice(0, x.looks).some((l) => l.place === project && l.rev >= at);
        const before = s.sends.slice(0, i).some((p) => p.rev >= at);
        assert(looked || before, "seen-not-past-unread", `member.seen ${x.rev} passes an ask made at ${at} in ${project ?? "Home"}, never looked at there`);
      }
    });
    // pagehide-flushes
    if (st.prev === "pagehide") {
      for (const [k, v] of Object.entries(s.reads)) {
        const kept = s.kept[k];
        assert(!!kept && kept.line === v.line && kept.ended === v.ended, "pagehide-flushes", `after pagehide thread ${k} is kept as ${JSON.stringify(kept ?? null)}, read as ${JSON.stringify(v)}`);
      }
    }
    // no-write-after-unmount
    for (const g of s.gone) {
      assert(g.near === g.nearAt && g.seen === g.seenAt, "no-write-after-unmount", `card ${g.id} changed after it was unmounted: near ${g.nearAt}->${g.near}, seen ${g.seenAt}->${g.seen}`);
    }
    assert(s.lateReads === 0, "no-write-after-unmount", `${s.lateReads} thread read(s) from a card gone`);
    assert(s.looks.every((l) => l.live), "no-write-after-unmount", "a look from a screen gone");
    if (st.prev === "advance") w.collect("frame");
    if (s.cards.some((c) => c.near && onScreen(s, c) < -1)) w.collect("near-ahead");
    if (s.cards.some((c) => !c.near)) w.collect("card-not-near");
    if (Object.keys(s.reads).length > 0) w.collect("thread-read");
    if (s.gone.length > 0) w.collect("card-unmounted");
    if (s.sends.length > 0) w.collect("record-sent");
    if (st.prev === "pagehide" && Object.keys(s.reads).length > 0) w.collect("pagehide-with-reads");
    if (s.rev === 0) w.collect("catching-up");
    if (s.gone.some((g) => !g.seen)) w.collect("card-left-unread");
    // seen-record-advances: a look that leaves every ask seen in its place (the revisions looked at only go up) sends the
    // record its own revision, never short of it.
    for (const x of s.sends) {
      const l = s.looks[x.looks - 1];
      if (!l) continue;
      const all = x.rows.every(([at, p]) => s.looks.slice(0, x.looks).some((k) => k.place === p && k.rev >= at));
      if (all) assert(x.rev === l.rev, "seen-record-advances", `every ask was seen in its place by the look at ${l.rev} (${l.place ?? "Home"}), and the record was sent ${x.rev}`);
    }
  },
});

// ------------------------------------------------------------------------------------------------ in the page

const CSS = `
html,body{margin:0}
#root{padding:40px 0 0 20px}
.list{box-sizing:border-box;width:300px;height:240px;overflow-y:auto;overflow-anchor:none;padding:0 8px}
.card{height:140px;margin:0 0 10px;border:0;background:#f4f4f4;display:grid;grid-template-rows:30px 100px;gap:0}
.card h3{margin:0;font:13px/30px monospace}
.crop{background:#dde}
`;

/** The sync engine behind `the()`, for this page: what src/sync.ts and src/seen.ts ask of it, and nothing else. */
class Engine {
  status: Record<string, unknown> = { rev: 20, caughtUp: true, sync: { phase: "ready" }, workingSetActive: true, hubKey: "hub1" };
  private statusFns = new Set<(s: Record<string, unknown>) => void>();
  private openFns = new Set<() => void>();
  private caughtFns = new Set<() => void>();
  private waiters: Array<{ test: (s: never) => boolean; done: (s: unknown) => void }> = [];
  private rows = new Map<string, Row>();
  private listFns = new Map<string, Set<(keys: string[]) => void>>();
  private rowFns = new Map<string, Set<(r: Row | null) => void>>();
  /** `member.seen` sent and not yet heard back from the hub. */
  echoes: Array<{ list: string; rev: number }> = [];
  setStatus(s: Record<string, unknown>) {
    const caught = !this.status.caughtUp && !!s.caughtUp;
    this.status = s;
    // The copy caught up again after it was not: told before the status, as the engine tells it (`onCaughtUp`).
    if (caught) for (const f of this.caughtFns) f();
    for (const f of this.statusFns) f(s);
    const ready = this.waiters.filter((x) => x.test(s as never));
    this.waiters = this.waiters.filter((x) => !ready.includes(x));
    for (const x of ready) x.done(s);
  }
  lineOpened() {
    for (const f of this.openFns) f();
  }
  until(test: (s: never) => boolean): Promise<unknown> {
    if (test(this.status as never)) return Promise.resolve(this.status);
    return new Promise((done) => this.waiters.push({ test, done }));
  }
  onLineOpen(fn: () => void) {
    this.openFns.add(fn);
    return () => this.openFns.delete(fn);
  }
  watchOtherItemCounts() {
    return () => {};
  }
  onCaughtUp(fn: () => void) {
    this.caughtFns.add(fn);
    return () => this.caughtFns.delete(fn);
  }
  onStatus(fn: (s: Record<string, unknown>) => void) {
    this.statusFns.add(fn);
    return () => this.statusFns.delete(fn);
  }
  selectRoute() {}
  private keysOf(kind: string) {
    return [...this.rows.keys()].filter((k) => k.startsWith(`${kind}\u0000`)).map((k) => k.split("\u0000")[1]!);
  }
  list(spec: { kind: string }) {
    return this.keysOf(spec.kind);
  }
  watchList(spec: { kind: string }, fn: (keys: string[]) => void) {
    const set = this.listFns.get(spec.kind) ?? new Set();
    set.add(fn);
    this.listFns.set(spec.kind, set);
    return () => set.delete(fn);
  }
  row(kind: string, key: string) {
    return this.rows.get(`${kind}\u0000${key}`) ?? null;
  }
  watchRow(kind: string, key: string, fn: (r: Row | null) => void) {
    const k = `${kind}\u0000${key}`;
    const set = this.rowFns.get(k) ?? new Set();
    set.add(fn);
    this.rowFns.set(k, set);
    return () => set.delete(fn);
  }
  picks() {
    return { keys: [], picked: {} };
  }
  watchPicks() {
    return () => {};
  }
  watchThread() {
    return () => {};
  }
  put(kind: string, key: string, row: Row) {
    const k = `${kind}\u0000${key}`;
    const fresh = !this.rows.has(k);
    this.rows.set(k, row);
    for (const f of this.rowFns.get(k) ?? []) f(row);
    if (fresh) for (const f of this.listFns.get(kind) ?? []) f(this.keysOf(kind));
  }
  send(name: string, args: Record<string, unknown>) {
    if (name === "member.seen") this.echoes.push({ list: String(args.list), rev: Number(args.rev) });
    return { answer: Promise.resolve({ ok: true }) };
  }
  /** The hub's answer to what was sent: the member's `seen` row moved up. */
  echo() {
    for (const e of this.echoes.splice(0)) {
      const was = this.row("seen", `m1:seen:${e.list}`);
      this.put("seen", `m1:seen:${e.list}`, { id: `m1:seen:${e.list}`, list: e.list, seen_rev: Math.max(Number(was?.seen_rev ?? 0), e.rev) } as Row);
    }
  }
}

class QuietWorker {
  onmessage = null;
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

type Ask = { id: string; created_rev: number; project: string | null; thr: string };

export function mount(root: HTMLElement, ctx: MountContext) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  // Frames asked for (harness): a browser begins one whenever the page changed; tear only when one is asked for.
  let pumpLeft = 0;
  let pumping = 0;
  const tick = () => {
    pumping = 0;
    if (--pumpLeft > 0) pumping = requestAnimationFrame(tick);
  };
  const pump = (n: number) => {
    pumpLeft = Math.max(pumpLeft, n);
    if (!pumping) pumping = requestAnimationFrame(tick);
  };

  const engine = new Engine();
  (Pill as unknown as { start: () => Promise<unknown> }).start = async () => engine;
  const g = globalThis as unknown as { Worker: unknown };
  const RealWorker = g.Worker;
  try {
    g.Worker = QuietWorker;
  } catch {
    // Left as it is: the worker chunk loads and waits for a message that never comes.
  }
  const base = Date.now();
  const asks0: Ask[] = Array.from({ length: 12 }, (_, i) => ({ id: `ask${i}`, created_rev: 3 + i, project: i % 3 === 2 ? "p1" : null, thr: `thr${i}` }));
  const [asks, setAsks] = createSignal<Ask[]>(asks0, { ownedWrite: true });
  const [threads, setThreads] = createSignal<Record<string, Row>>(
    Object.fromEntries(asks0.map((a, i) => [a.thr, { id: a.thr, state: "idle", last_at: base - 60_000 + i * 1000, last_turn: { at: base - 60_000 + i * 1000 } } as Row])),
    { ownedWrite: true },
  );
  const [screen, setScreen] = createSignal<{ place: string | null; gen: number } | null>(null, { ownedWrite: true });
  let gen = 0;
  /** The revision the line was at before it reconnected: a catch-up ends at or past it. */
  let before = 20;
  let scroller: HTMLDivElement | undefined;

  const instances = new Map<string, { thr: string; crop: () => HTMLElement | null; near: () => boolean; seen: () => boolean; gone: boolean; nearAt: boolean; seenAt: boolean }>();
  const reads: Record<string, { line: number; ended: number }> = {};
  let lateReads = 0;
  const looks: Snap["looks"] = [];
  const sends: Snap["sends"] = [];

  // The planted bug: any callback taken as near.
  function nearAnyCallback(target: () => Element | null | undefined, margin = "300px"): () => boolean {
    const [near, setNear] = createSignal(false, { ownedWrite: true });
    createEffect(target, (el) => {
      if (!el || untrack(near)) return;
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.length) return;
          setNear(true);
          io.disconnect();
        },
        { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit,
      );
      io.observe(el);
      return () => io.disconnect();
    });
    return near;
  }
  const near = ctx.bug === "io-initial-callback" ? nearAnyCallback : useNearViewport;

  let seen: ReturnType<typeof makeSeen> | null = null;

  function CardView(props: { ask: Ask; gen: number }) {
    const id = `${props.gen}:${props.ask.id}`;
    const thr = props.ask.thr;
    const [crop, setCrop] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const opened = useNearViewport(crop);
    const shown = near(crop, "0px");
    const me = { thr, crop, near: opened, seen: shown, gone: false, nearAt: false, seenAt: false };
    instances.set(id, me);
    createEffect(shown, (v) => {
      if (!v) return;
      const row = untrack(threads)[thr]!;
      if (me.gone) lateReads++;
      const r = reads[thr];
      const line = Number(row.last_at);
      const ended = Number((row.last_turn as Row).at);
      reads[thr] = { line: Math.max(line, r?.line ?? 0), ended: Math.max(ended, r?.ended ?? 0) };
      readThread(thr, row);
    });
    onCleanup(() => {
      me.gone = true;
      me.nearAt = untrack(opened);
      me.seenAt = untrack(shown);
    });
    return (
      <div class="card" data-ask={props.ask.id}>
        <h3>{props.ask.id}</h3>
        <div class="crop" ref={(el) => setCrop(el)} />
      </div>
    );
  }

  function Screen(props: { place: string | null; gen: number }) {
    let live = true;
    onCleanup(() => (live = false));
    // As NeedsYou.tsx: the member looked at this place's list now (Home's by its scope), every ask with the place it is in.
    // The look reaches the newest ask listed here when no status has said its revision yet; none while catching up.
    onSettled(() => {
      const told = Number(untrack(sync.status)?.rev ?? 0);
      const rev = told && Math.max(told, ...untrack(asks).filter((a) => a.project === props.place).map((a) => a.created_rev));
      looks.push({ place: props.place, rev, live });
      seen!.look("needs_you", props.place ?? HOME_SCOPE, untrack(asks).map((a) => ({ row: { id: a.id, created_rev: a.created_rev } as Row, project: a.project })));
    });
    return (
      <div class="list" ref={(el) => (scroller = el)}>
        <For each={asks().filter((a) => a.project === props.place)} keyed={(a: Ask) => a.id}>
          {(a) => <CardView ask={a()} gen={props.gen} />}
        </For>
      </div>
    );
  }

  function App() {
    seen = makeSeen();
    return (
      <For each={screen() ? [screen()!] : []} keyed={(s: { place: string | null; gen: number }) => s.gen}>
        {(s) => <Screen place={s().place} gen={s().gen} />}
      </For>
    );
  }

  const rect = (el: Element | null) => {
    const r = el?.getBoundingClientRect();
    return r ? { top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100 } : { top: 0, bottom: 0 };
  };

  const act = (a: Ui) => {
    pump(4);
    const st = engine.status as { rev: number };
    switch (a.kind) {
      case "open":
        scroller = undefined;
        setScreen({ place: a.place, gen: ++gen });
        break;
      case "close":
        scroller = undefined;
        setScreen(null);
        break;
      case "scroll":
        if (scroller) scroller.scrollTop = a.to;
        break;
      case "sweep":
        // One task, no frame between: only where it ends is ever laid out for the observer.
        if (scroller) for (const to of a.path) scroller.scrollTop = to;
        break;
      case "rev": {
        const rev = st.rev + a.by;
        if (a.ask !== "none") {
          const n = untrack(asks).length;
          const ask: Ask = { id: `ask${n}`, created_rev: a.ahead ? rev + 2 : rev, project: a.ask === "p1" ? "p1" : null, thr: `thr${n}` };
          setThreads((t) => ({ ...t, [ask.thr]: { id: ask.thr, state: "idle", last_at: Date.now(), last_turn: { at: Date.now() } } as Row }));
          setAsks((xs) => [...xs, ask]);
        }
        if (a.bump !== null) {
          const thr = `thr${a.bump}`;
          setThreads((t) => ({ ...t, [thr]: { ...t[thr]!, last_at: Date.now() + 1, last_turn: { at: Date.now() + 1 } } as Row }));
        }
        engine.setStatus({ ...engine.status, rev });
        break;
      }
      case "reconnect":
        before = Math.max(before, st.rev);
        // A catch-up that sends a collection whole reads revision 0 until it ends (writeLane.ts `settled`).
        engine.setStatus({ ...engine.status, rev: 0, caughtUp: false, sync: { phase: "catchup" } });
        engine.lineOpened();
        break;
      case "caughtup": {
        engine.setStatus({ ...engine.status, rev: before + a.by, caughtUp: true, sync: { phase: "ready" } });
        break;
      }
      case "echo":
        engine.echo();
        break;
      case "pagehide":
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        break;
    }
  };

  const read = (): Snap => {
    const box = scroller ? rect(scroller) : { top: 0, bottom: 0 };
    const cards: Card[] = [];
    const gone: Snap["gone"] = [];
    const th = untrack(threads);
    for (const [id, m] of instances) {
      if (m.gone) {
        gone.push({ id, near: untrack(m.near), seen: untrack(m.seen), nearAt: m.nearAt, seenAt: m.seenAt });
        continue;
      }
      const r = rect(untrack(m.crop));
      cards.push({ id, thr: m.thr, top: r.top, bottom: r.bottom, near: untrack(m.near), seen: untrack(m.seen), line: Number(th[m.thr]?.last_at ?? 0) });
    }
    let kept: Snap["kept"] = {};
    try {
      kept = (JSON.parse(localStorage.getItem("pill.seen.threads") ?? "null")?.at ?? {}) as Snap["kept"];
    } catch {
      kept = {};
    }
    const s = untrack(screen);
    return {
      screen: s,
      box: { ...box, vh: window.innerHeight },
      cards,
      gone,
      kept,
      reads: JSON.parse(JSON.stringify(reads)),
      lateReads,
      here: { home: seen ? untrack(() => seen!.seen("needs_you", HOME_SCOPE)) : 0, p1: seen ? untrack(() => seen!.seen("needs_you", "p1")) : 0 },
      mark: seen ? untrack(() => seen!.mark("needs_you")) : 0,
      rev: Number((engine.status as { rev: number }).rev),
      looks: looks.slice(),
      sends: sends.slice(),
    };
  };

  // Every `member.seen` the page sends, with the asks it knew then and the looks before it.
  const send = engine.send.bind(engine);
  engine.send = (name: string, args: Record<string, unknown>) => {
    if (name === "member.seen") sends.push({ rev: Number(args.rev), looks: looks.length, rows: untrack(asks).map((a) => [madeAt({ created_rev: a.created_rev } as Row), a.project] as [number, string | null]) });
    return send(name, args);
  };

  const w = window as unknown as { __siAct(a: Ui): void; __siRead(): Snap };
  w.__siAct = act;
  w.__siRead = read;
  void sync.start("http://hub.tear.localhost", "tok", null).then(() => {
    try {
      g.Worker = RealWorker;
    } catch {
      // As it was.
    }
    render(() => <App />, root);
  });
}
