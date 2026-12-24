// A thread held at its end while its last turn streams, for test/webkit-qa/phone-stream-clamp.mjs: the app's own follow
// (thread/follow.ts) and long list (thread/virtual.ts) on a phone's frame and pane, each drawn as `?cq=` says
// (index.html). `P.st()` reads the scroller and whether the follow still holds the end; `P.tok` grows the last turn by
// a line, as a streamed word does; `P.age` relabels a turn above (a clock's "now" to "1 min").

import { render } from "@solidjs/web";
import { For, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { createThreadFollow } from "../../../src/thread/follow";
import { useVirtual } from "../../../src/thread/virtual";

type Turn = { key: string; me: boolean; age: string; lines: string[] };
const mk = (n: number): Turn[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `t${i}`,
    me: i % 2 === 0,
    age: "now",
    lines: Array.from({ length: i % 2 === 0 ? 3 : i === n - 1 ? 4 : 18 }, (_, j) => `T${i} L${j} lorem ipsum dolor sit amet consectetur adipiscing elit.`),
  }));

function App() {
  const p = new URLSearchParams(location.search);
  const n = Number(p.get("n") || 4);
  const cq = p.get("cq") || "base";
  const aside = p.get("aside") === "1";
  const [turns, setTurns] = createSignal(mk(n));
  const [away, setAway] = createSignal(false);
  let el: HTMLDivElement | undefined;
  let th: HTMLElement | undefined;
  const f = createThreadFollow({
    scroller: () => el,
    list: () => l,
    onStuckChange: (s) => {
      if (away() === s) setAway(!s);
    },
  });
  const l = useVirtual({ items: turns, key: (t) => t.key, scroller: () => el, atEnd: f.atEnd, follow: f.follows, streaming: () => true, onAdjust: (t, h, v) => f.noteTop(t, h, v), onMeasure: f.noteMeasure, hand: f.hand });
  const shown = createMemo(() => turns().slice(l.span().start, l.span().end));
  createEffect(
    () => [turns()],
    () => {
      if (el && f.follows()) f.toEnd(false);
      f.watchEnd();
    },
  );
  onSettled(() => {
    // As shell/viewport.ts `watchPane` marks a pane that is no query container: its height as `--th-h`.
    if (th && cq !== "base") new ResizeObserver(([e]) => th!.style.setProperty("--th-h", `${e!.contentRect.height}px`)).observe(th);
    f.opened(50);
    return f.mount({ end: true });
  });
  (window as unknown as { P: unknown }).P = {
    st: () => ({ top: Math.round(el!.scrollTop), sh: Math.round(el!.scrollHeight), ch: Math.round(el!.clientHeight), gap: Math.round(el!.scrollHeight - el!.scrollTop - el!.clientHeight), stuck: f.stuck, away: away(), frame: getComputedStyle(th!.parentElement!).containerType, pane: getComputedStyle(th!).containerType }),
    stuck: () => f.stuck,
    tok: (s: string) =>
      setTurns((a) => {
        const b = a.slice();
        const x = b[b.length - 1]!;
        b[b.length - 1] = { ...x, lines: [...x.lines, s] };
        return b;
      }),
    age: (i: number, v: string) => setTurns((a) => a.map((x, k) => (k === i ? { ...x, age: v } : x))),
  };
  return (
    <div class={`app phn cq-${cq}${aside ? " aside" : ""}`}>
      {aside ? <aside /> : null}
      <section class="th" ref={(x) => (th = x)}>
        <header class="thh" />
        <div class="msgs" ref={(x) => (el = x)} onScroll={() => f.onScroll()}>
          {l.span().start > 0 ? <div class="vsp" style={{ height: `${l.span().spacer}px` }} /> : null}
          <For each={shown()} keyed={(t) => t.key}>
            {(t) => (
              <article class={t().me ? "turn me" : "turn"} data-k={t().key}>
                <b>
                  {t().key} <span class="age">{t().age}</span> <span class="tools">tools</span>
                </b>
                {t().lines.map((x) => (
                  <p>{x}</p>
                ))}
              </article>
            )}
          </For>
        </div>
        {away() ? <div class="desk">Thinking ↓</div> : null}
        <div class="cmp">
          <div class="rte" />
        </div>
      </section>
    </div>
  );
}

render(() => <App />, document.getElementById("r")!);
