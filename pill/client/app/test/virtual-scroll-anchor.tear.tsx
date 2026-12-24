// TEAR-W13: the long thread's list (src/thread/virtual.ts, the real `useVirtual`) in real Chromium layout while a reply
// streams into its last turn and the reader goes back and forth between following the end and reading further up.
//
// What runs is the real `useVirtual` over real DOM: each turn's height is Chromium's own text layout (words wrapped at
// the pane's width), the spacers are what the list says, `scrollHeight`/`scrollTop` are the browser's, and the turns
// are watched by a real `ResizeObserver`, so every correction lands where the browser puts it (after layout, before
// paint) on tear's virtual clock and BeginFrame. Thread.tsx (4000+ lines, the whole app and sync engine) cannot mount on
// its own, so what of it drives the list is mounted here as Thread.tsx mounts it: the real follow (thread/follow.ts:
// `stuck`/`follows`/`goingUp`, `endNow`, `toEnd`, `onScroll`, the wheel's `reader`, and the resize watch,
// `follows() ? endNow() : list.resized()`, with its mutation watches, listeners and teardown), wired to the real
// `useVirtual` with Thread.tsx's hooks, its follow effect on the turns, over `.msgs`' own layout rules from
// board9a.css/app.css (grid gap 12, a turn's 8 margin, `overflow-anchor: none`). The thread here has been open a while
// (its opening hold over) and is read with a wheel.
//
// A component test's clock only moves on `env.advance`, and tear begins a frame only when one is asked for
// (`requestAnimationFrame`): a browser begins one whenever the page changed. So each act, scroll and resize asks for a
// few frames (`pump`, harness only, no app logic) so a scroll written in one frame is told in the next, as on a screen.
//
// Invariants (named):
//   anchor-drift         scrolled up, the turn at the top of the screen (the first not wholly above it) stays within 1px
//                        of where the reader left it across tokens streamed below, new replies, pictures loaded above,
//                        and turns drawn/measured/let go as the list moves its range, at every frame drawn.
//   pinned-at-bottom     a thread held at its end is at its end at every frame drawn; held there by the reader (opened
//                        at the end, Jump to latest), streaming never lets go of it.
//   no-span-oscillation  between two things that move it (the reader's input, the turns changing), the range drawn never
//                        goes A -> B -> A -> B (virtual.ts FRAMES/TRAIL: a cycle is seen and frozen at its first return).
//
// Also, live at its end as a long thread is (wave thread-scroll-anchor-stability): the window's oldest turns let go of
// as the run keeps to its bound (`trim`, its `after` rising, the spacer above drawn shorter), and a WebKit rubber band
// past the end springing back (`bounce`, the reader's finger on it): neither moves the turn read, nor lets go of the end.
//
// Planted bug `resize-not-held`: the resize watch's scrolled-up case is never told to the list (the follow's `resized()`
// a no-op, in the list handed to it here), so a turn above the screen redrawn taller (a picture loaded) pushes what is
// read down; only a real ResizeObserver tells it.

import { assert, choice, env, test, type Choice } from "@anomaly/tear/mbt";
import { browser, type MountContext } from "@anomaly/tear-browser";
import { render } from "@solidjs/web";
import { For, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { createThreadFollow, type FollowList } from "../src/thread/follow";
import { useVirtual } from "../src/thread/virtual";

type Ui =
  | { kind: "token"; n: number }
  | { kind: "reply" }
  | { kind: "up"; dy: number; first: "wheel" | "scroll" }
  | { kind: "down"; dy: number }
  | { kind: "end" }
  | { kind: "jump" }
  | { kind: "grow"; key: string; px: number }
  | { kind: "trim"; n: number }
  | { kind: "bounce"; px: number };
type Act = { ui: Ui } | { env: { kind: "advance"; by: { ms: number } } };

interface Snap {
  stuck: boolean;
  gap: number;
  top: number;
  view: number;
  /** Drawn turns: key, top and bottom relative to the top of what scrolls on screen. */
  turns: Array<[string, number, number]>;
  n: number;
  /** The first turn's number still held (the window's oldest let go of before it). */
  first: number;
  epoch: number;
  log: Array<[string, number]>;
}

interface State {
  /** Held at the end by the reader (true), let go by them (false), or not known (a scroll down to the end). */
  pinned: boolean | null;
  /** The turn at the top of the screen as the reader last saw it (scrolled up), at a frame drawn or their own scroll. */
  ref: { key: string; top: number } | null;
  /** The kind of the step now: what `check` reads. */
  prev: "boot" | "reader" | "content" | "advance";
  /** A rubber band past the end since the last frame drawn. */
  bounced?: boolean;
  /** What changed the turns since `ref` was taken. */
  since: Array<"token" | "reply" | "grow" | "trim">;
}

const anchorOf = (s: Snap) => {
  const t = s.turns.find((x) => x[2] > 0);
  return t ? { key: t[0], top: t[1] } : null;
};

/** Repeated alternation A B A B within one epoch (nothing moved it in between). */
function oscillation(log: ReadonlyArray<readonly [string, number]>): string | null {
  const byEpoch = new Map<number, string[]>();
  for (const [k, e] of log) {
    const seq = byEpoch.get(e) ?? [];
    if (seq[seq.length - 1] !== k) seq.push(k);
    byEpoch.set(e, seq);
  }
  for (const [e, seq] of byEpoch) {
    for (let i = 3; i < seq.length; i++) {
      if (seq[i] === seq[i - 2] && seq[i - 1] === seq[i - 3] && seq[i] !== seq[i - 1]) return `epoch ${e}: ${seq.join(" ")}`;
    }
  }
  return null;
}

export default test<Act, State>({
  id: "virtual-scroll-anchor",
  bug: "resize-not-held",
  maxSteps: 18,
  // Floors: floor(min - 300*sqrt(p(1-p)/40)) over seeds 1..12 at --runs 40, held on seeds 13..18 (recalibrated with
  // the real follow, thread/follow.ts, mounted).
  cover: {
    "spacer-above": 100,
    "anchor-checked": 57,
    "frame-pinned": 57,
    "anchor-off-screen": 48,
    "anchor-while-streaming": 19,
    "replies-added": 16,
    "anchor-after-grow": 6,
    // Calibrated on a --runs 200 pass (job_01MAA2WBYW9MGVM2VJ93QVAX5M: 21.0%, 14.0%, 21.5%), floor(p - 300*sqrt(p(1-p)/40))
    // as above, and at least 1 (trimmed-anchor's comes out under it): each is seen at --runs 40.
    "trimmed-pinned": 1,
    "trimmed-anchor": 1,
    "bounced-pinned": 2,
  },
  hosts: {
    ui: browser<void, Ui, Snap>({
      build: { vite: { excludePlugins: ["pill-build-stamp", "pill-whats-new-feeds", "pill-brotli-assets"] } },
      viewport: { width: 420, height: 520 },
      act: async (page, a) => {
        await page.evaluate((x) => (window as unknown as { __vaAct(a: unknown): void }).__vaAct(x), a as unknown as Record<string, unknown>);
      },
      observe: (page) => page.evaluate(() => (window as unknown as { __vaRead(): unknown }).__vaRead()) as Promise<Snap>,
    }),
  },
  state: (): State => ({ pinned: true, ref: null, prev: "boot", since: [] }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots["ui"] as Snap;
    const out: Choice<Act>[] = [
      choice<Act>({ ui: { kind: "token", n: 3 } }, 3),
      choice<Act>({ ui: { kind: "token", n: 40 } }, 2),
      choice<Act>({ ui: { kind: "reply" } }, 1),
      choice<Act>(env.advance(16) as Act, 3),
      choice<Act>(env.advance(50) as Act, 2),
      choice<Act>(env.advance(400) as Act, 1),
      choice<Act>(env.advance(1600) as Act, 1),
      choice<Act>({ ui: { kind: "up", dy: 40, first: "wheel" } }, 1),
      choice<Act>({ ui: { kind: "up", dy: 320, first: "scroll" } }, 1),
      choice<Act>({ ui: { kind: "up", dy: 1400, first: "wheel" } }, 1),
      choice<Act>({ ui: { kind: "jump" } }, 1),
    ];
    // The window's oldest turns let go of (never below 30 held), and a rubber band past the end while held there.
    if (s.n - s.first >= 33) out.push(choice<Act>({ ui: { kind: "trim", n: 3 } }, 1));
    if (s.stuck) out.push(choice<Act>({ ui: { kind: "bounce", px: 36 } }, 1));
    if (!s.stuck) {
      out.push(choice<Act>({ ui: { kind: "down", dy: 200 } }, 1));
      out.push(choice<Act>({ ui: { kind: "end" } }, 1));
      const above = s.turns.filter((t) => t[2] <= 0);
      const near = above[above.length - 1];
      const far = above[0];
      if (near) out.push(choice<Act>({ ui: { kind: "grow", key: near[0], px: 48 } }, 2));
      if (far && far !== near) out.push(choice<Act>({ ui: { kind: "grow", key: far[0], px: 160 } }, 1));
    }
    return out;
  },
  act(w, a) {
    const s = w.snapshots["ui"] as Snap;
    // The screen as last seen at a frame drawn, or as the reader's own scroll just left it.
    if (w.state.prev !== "content") {
      w.state.ref = s.stuck ? null : anchorOf(s);
      w.state.since = [];
    }
    // A rubber band is counted at the frames drawn after it, until the next act after one.
    if (w.state.prev === "advance") w.state.bounced = false;
    if ("env" in a) {
      w.state.prev = "advance";
      w.env.advance(a.env.by.ms);
      return;
    }
    const u = a.ui;
    if (u.kind === "up" || u.kind === "down" || u.kind === "end" || u.kind === "jump" || u.kind === "bounce") w.state.prev = "reader";
    else w.state.prev = "content";
    if (u.kind === "up") w.state.pinned = false;
    else if (u.kind === "jump") w.state.pinned = true;
    else if (u.kind === "end" || u.kind === "down") w.state.pinned = null;
    if ((u.kind === "token" || u.kind === "reply" || u.kind === "grow" || u.kind === "trim") && !w.state.since.includes(u.kind)) w.state.since.push(u.kind);
    if (u.kind === "bounce") w.state.bounced = true;
    w.hosts.ui.send(u);
  },
  check(w) {
    const s = w.snapshots["ui"] as Snap;
    const osc = oscillation(s.log);
    assert(osc === null, "no-span-oscillation", `the range drawn went back and forth on its own: ${osc}`);
    // The list has let go of turns above what it draws: counted at every look, not only at a frame drawn (a trial
    // whose frames all came while the reader was at the thread's top drew the spacer only between them).
    if (s.turns.length && s.turns[0]![0] !== `t${s.first}`) w.collect("spacer-above");
    if (w.state.prev !== "advance") return;
    // At a frame drawn.
    if (s.stuck) assert(s.gap <= 1, "pinned-at-bottom", `held at the end, ${s.gap}px short of it (top ${s.top}, view ${s.view})`);
    if (w.state.pinned === true) assert(s.stuck, "pinned-at-bottom", `held at the end by the reader, let go of with no input of theirs (gap ${s.gap})`);
    const ref = w.state.ref;
    if (!s.stuck && ref) {
      const now = s.turns.find((t) => t[0] === ref.key);
      if (now) {
        const drift = now[1] - ref.top;
        assert(Math.abs(drift) <= 1, "anchor-drift", `scrolled up, turn ${ref.key} moved ${drift}px on screen (${ref.top} -> ${now[1]}) with no scroll of the reader's`);
      }
    }
    if (s.stuck) w.collect("frame-pinned");
    if (s.stuck && w.state.since.includes("trim")) w.collect("trimmed-pinned");
    if (!s.stuck && ref && w.state.since.includes("trim") && s.turns.some((t) => t[0] === ref.key)) w.collect("trimmed-anchor");
    if (w.state.bounced && w.state.pinned === true) w.collect("bounced-pinned");
    if (!s.stuck && ref) {
      w.collect("anchor-checked");
      if (w.state.since.includes("grow")) w.collect("anchor-after-grow");
      if (w.state.since.includes("token") || w.state.since.includes("reply")) w.collect("anchor-while-streaming");
      if (ref.top < 0 || ref.top >= s.view) w.collect("anchor-off-screen");
    }
    if (s.n > 40) w.collect("replies-added");
  },
});

// ------------------------------------------------------------------------------------------------ in the page

type Turn = { key: string; kind: "me" | "ag"; words: number; seed: number };

const WORDS = ["alpha", "be", "gamma", "de", "epsilonic", "zeta", "eta", "thetas", "io", "kappa", "lambda", "mu"];
const text = (t: Turn) => {
  const out: string[] = [];
  for (let i = 0; i < t.words; i++) out.push(WORDS[(t.seed * 7 + i * 5 + (i >> 2)) % WORDS.length]!);
  return out.join(" ");
};
const SIZES = [6, 120, 10, 60, 8, 200, 20, 90, 6, 40];

const CSS = `
html,body{margin:0}
#root{padding:20px 0 0 20px}
.msgs{position:relative;box-sizing:border-box;width:360px;height:420px;overflow-y:auto;overscroll-behavior:contain;overflow-anchor:none;display:grid;gap:12px;align-content:start;padding:8px 0 16px 8px}
.msgs>*{min-width:0}
.msgs>:is(.me,.ag):not(:first-child){margin-top:8px}
.me{justify-self:end;max-width:88%;padding:12px 16px;border-radius:12px;background:#eee}
.ag{display:grid;gap:12px}
.me p,.ag p{margin:0;font:14px/20px monospace;overflow-wrap:anywhere}
.pic{background:#cde}
`;

export function mount(root: HTMLElement, ctx: MountContext) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  const first: Turn[] = Array.from({ length: 40 }, (_, i) => ({ key: `t${i}`, kind: i % 2 ? "ag" : "me", words: SIZES[i % SIZES.length]!, seed: i }));
  const [turns, setTurns] = createSignal<Turn[]>(first, { ownedWrite: true });
  // Pictures loaded in a turn after it was drawn (its height grows with no turn changed).
  const [pics, setPics] = createSignal<Record<string, number>>({}, { ownedWrite: true });
  // The window's `after`, as Thread.tsx says it: it rises as its oldest turns are let go of.
  const [after, setAfter] = createSignal(0, { ownedWrite: true });

  // Frames asked for (harness): a browser begins a frame whenever the page changed; tear only when one is asked for.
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

  // What moved the range since (the reader's input, the turns changing): an oscillation is looked for within one.
  let epoch = 0;
  const log: Array<[string, number]> = [];

  let api: { act(a: Ui): void; read(): Snap } | null = null;

  function Harness() {
    let scroller: HTMLDivElement | undefined;
    // ---- Thread.tsx's slice: the real follow (thread/follow.ts) over the real list, wired as Thread.tsx wires them ----
    // The planted bug drops only the resize watch's scrolled-up hand-off to the list (`list.resized()`); the follow's
    // own code runs as it is.
    const told: FollowList = {
      capture: () => list.capture(),
      scrolled: () => list.scrolled(),
      resized: () => {
        if (ctx.bug !== "resize-not-held") list.resized();
      },
    };
    const follow = createThreadFollow({
      scroller: () => scroller,
      list: () => told,
      // A frame asked for after each resize the watch tells (harness).
      onResize: () => pump(3),
    });
    const list = useVirtual({
      items: turns,
      key: (t) => t.key,
      scroller: () => scroller,
      atEnd: follow.atEnd,
      follow: follow.follows,
      // Thread.tsx's `streaming: live`: a reply streams into the last turn here at any act, so the list always takes a
      // token's update while scrolled up as Thread.tsx does mid-reply (measured at the next look, before paint).
      streaming: () => true,
      onAdjust: follow.noteTop,
      onMeasure: follow.noteMeasure,
      hand: follow.hand,
      after,
    });
    const shown = createMemo(() => {
      const { start, end } = list.span();
      return turns().slice(start, end);
    });
    // The thread here has been open a while: its opening (held at its end whatever the layout does) is over.
    follow.opened(0);
    // Jump to latest, as Thread.tsx's `sentHere` (no Jump band here).
    const sentHere = () => {
      follow.stuck = true;
      follow.upAt = -Infinity;
      follow.toEnd(true);
      follow.watchEnd();
    };
    // Opened at its end, and kept there while it streams unless the reader scrolled up (Thread.tsx's send effect).
    createEffect(
      () => [turns(), pics(), after()],
      () => {
        if (follow.stuck) follow.upAt = -Infinity;
        if (scroller && follow.follows()) follow.toEnd(false);
        follow.watchEnd();
      },
    );
    onSettled(() => follow.mount());
    const onScroll = () => {
      // A frame asked for after each scroll (harness).
      pump(3);
      follow.onScroll();
    };

    // ---- the harness: what it logs and how it is driven ----
    createEffect(
      () => {
        const s = list.span();
        return `${s.start}:${s.end}`;
      },
      (k) => {
        const last = log[log.length - 1];
        if (!last || last[0] !== k || last[1] !== epoch) log.push([k, epoch]);
        if (log.length > 400) log.splice(0, log.length - 400);
      },
    );
    const wheel = (dy: number) => scroller?.dispatchEvent(new WheelEvent("wheel", { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: false }));
    api = {
      act(a) {
        const el = scroller!;
        epoch++;
        pump(4);
        switch (a.kind) {
          case "token":
            setTurns((ts) => {
              const last = ts[ts.length - 1]!;
              return [...ts.slice(0, -1), { ...last, words: last.words + a.n }];
            });
            break;
          case "reply":
            setTurns((ts) => {
              // Numbered on from every turn the thread had, the oldest let go of (`trim`) too: a key is never used twice.
              const n = ts.length + untrack(after);
              return [...ts, { key: `t${n}`, kind: "ag", words: 4, seed: n }];
            });
            break;
          case "up":
            if (a.first === "wheel") {
              wheel(-a.dy);
              el.scrollTop = Math.max(0, el.scrollTop - a.dy);
            } else {
              el.scrollTop = Math.max(0, el.scrollTop - a.dy);
              wheel(-a.dy);
            }
            break;
          case "down":
            wheel(a.dy);
            el.scrollTop = el.scrollTop + a.dy;
            break;
          case "end":
            wheel(4000);
            el.scrollTop = el.scrollHeight;
            break;
          case "jump":
            sentHere();
            break;
          case "grow":
            setPics((p) => ({ ...p, [a.key]: (p[a.key] ?? 0) + a.px }));
            break;
          case "trim":
            // As the sync engine's window does once the run keeps to its bound: the oldest go, `after` rises with them.
            setAfter((x) => x + a.n);
            setTurns((ts) => ts.slice(a.n));
            break;
          case "bounce": {
            // A WebKit rubber band past the end under the reader's finger: the finger pulls the thread past its end (no
            // way said: a touch), the scroll is read past the end, the finger lifts and it springs back to the end.
            // Chromium never scrolls past it, so the readings past it are said for those scrolls alone.
            const box = el.getBoundingClientRect();
            const finger = (type: "touchstart" | "touchend", on: boolean) => {
              const t = new Touch({ identifier: 7, target: el, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
              el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: false, touches: on ? [t] : [], targetTouches: on ? [t] : [], changedTouches: [t] }));
            };
            finger("touchstart", true);
            const max = el.scrollHeight - el.clientHeight;
            const past = (v: number) => {
              Object.defineProperty(el, "scrollTop", {
                configurable: true,
                get: () => v,
                set: (x: number) => {
                  delete (el as { scrollTop?: number }).scrollTop;
                  el.scrollTop = x;
                },
              });
              try {
                el.dispatchEvent(new Event("scroll"));
              } finally {
                delete (el as { scrollTop?: number }).scrollTop;
              }
            };
            for (const v of [max + a.px, max + Math.round(a.px / 2), max + 4]) past(v);
            finger("touchend", false);
            el.dispatchEvent(new Event("scroll"));
            break;
          }
        }
      },
      read() {
        const el = scroller!;
        const r = el.getBoundingClientRect();
        const rows: Array<[string, number, number]> = [];
        for (const n of el.querySelectorAll<HTMLElement>(":scope > [data-k]")) {
          const b = n.getBoundingClientRect();
          rows.push([n.dataset.k!, Math.round((b.top - r.top) * 100) / 100, Math.round((b.bottom - r.top) * 100) / 100]);
        }
        return {
          stuck: follow.stuck,
          gap: Math.round((el.scrollHeight - el.scrollTop - el.clientHeight) * 100) / 100,
          top: Math.round(el.scrollTop * 100) / 100,
          view: el.clientHeight,
          turns: rows,
          n: untrack(turns).length + untrack(after),
          first: untrack(after),
          epoch,
          log: log.slice(-160),
        };
      },
    };

    return (
      <div class="msgs" ref={(el) => (scroller = el)} onScroll={onScroll}>
        {list.span().start > 0 ? <div class="vsp" aria-hidden="true" style={{ height: `${list.span().spacer}px` }} /> : null}
        <For each={shown()} keyed={(t: Turn) => t.key}>
          {(t) => (
            <article class={t().kind} data-k={t().key}>
              <p>{text(t())}</p>
              {(pics()[t().key] ?? 0) > 0 ? <div class="pic" style={{ height: `${pics()[t().key]}px` }} /> : null}
            </article>
          )}
        </For>
        {list.span().below > 0 ? <div class="vsp" aria-hidden="true" style={{ height: `${Math.max(0, list.span().below - 20)}px` }} /> : null}
      </div>
    );
  }

  const w = window as unknown as { __vaAct(a: Ui): void; __vaRead(): Snap };
  w.__vaAct = (a) => api?.act(a);
  w.__vaRead = () => api!.read();
  render(() => <Harness />, root);
}
