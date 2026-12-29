// A card's line or bars, read by hand: a finger or a mouse along it moves the card's own figure to the point under it,
// and lets go back to now. Time runs left to right on any page, as a price's does everywhere, so the plot is laid so
// (`dir`) on one that reads the other way too. A keyboard walks it with the arrows. The plot takes a sideways drag alone (`touch-action:
// pan-y`), so the chat still scrolls under a finger that goes up or down.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { lessMotion } from "../appearance/motion";
import { bar, nearestAt, paths, resample, scaleOf } from "./plot";
import type { Pt, Tone } from "./model";

const STEPS = 72;
const MS = 420;
let ids = 0;

export interface PlotProps {
  pts: readonly Pt[];
  kind: "line" | "bars";
  tone: Tone;
  h: number;
  /** A level the line is read against: the close before the range (no word: the change says it), or a goal (named, with its figure, under the plot). */
  from?: number | null;
  goal?: { value: number; label: string; words: string } | null;
  at: number | null;
  onAt: (i: number | null) => void;
  label: string;
  /** What the point says, to a screen reader. */
  say: (i: number) => string;
  ends?: readonly [string, string] | null;
}

export function Plot(props: PlotProps): JSX.Element {
  const id = `c2p${(++ids).toString(36)}`;
  let box: HTMLDivElement | undefined;
  const values = createMemo(() => props.pts.map((p) => p[1]));
  /** Whether any bar goes under zero, which then has a line of its own. */
  const under = () => props.kind === "bars" && values().some((v) => v < 0);
  const levels = () => [...(props.from != null && props.kind === "line" ? [props.from] : []), ...(props.goal ? [props.goal.value] : [])];
  // Bars grow from nothing, up or down: zero is always in the plot, so their lengths are to be compared.
  const scale = createMemo(() => (props.kind === "bars" ? scaleOf(values(), [0, ...levels()], 0.06, values().some((v) => v < 0) ? 0.06 : 0) : scaleOf(values(), levels())));
  // The line as drawn, each value as its fraction from the top: it moves to a new range's line, and is then its own points.
  const target = createMemo(() => values().map((v) => scale().y(v)));
  const [drawn, setDrawn] = createSignal<number[]>([], { ownedWrite: true });
  let raf = 0;
  let last: number[] = [];
  createEffect(target, (to) => {
    cancelAnimationFrame(raf);
    const settle = () => {
      last = to;
      setDrawn(to);
    };
    if (!last.length || !to.length || lessMotion() || document.hidden) return settle();
    const a = resample(last, STEPS);
    const b = resample(to, STEPS);
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / MS);
      if (t >= 1) return settle();
      const e = 1 - Math.pow(1 - t, 4);
      last = a.map((v, i) => v + (b[i]! - v) * e);
      setDrawn(last);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  });
  onCleanup(() => cancelAnimationFrame(raf));
  const unit = { lo: 0, hi: 1, y: (v: number) => v };
  const d = createMemo(() => paths(drawn(), unit, props.h));

  const n = () => props.pts.length;
  const here = () => props.at ?? n() - 1;
  const x = (i: number) => (n() > 1 ? i / (n() - 1) : 1);
  const top = (i: number) => target()[i] ?? 0.5;
  const move = (e: PointerEvent) => {
    if (!box || !n()) return;
    const r = box.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    props.onAt(props.kind === "bars" ? Math.max(0, Math.min(n() - 1, Math.floor(f * n()))) : nearestAt(f, n()));
  };
  const key = (e: KeyboardEvent) => {
    const go = { ArrowLeft: -1, ArrowRight: 1, PageDown: -5, PageUp: 5 }[e.key];
    if (e.key === "Escape") return props.at !== null ? (e.stopPropagation(), props.onAt(null)) : undefined;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n() - 1 : go ? Math.max(0, Math.min(n() - 1, here() + go)) : null;
    if (to === null) return;
    e.preventDefault();
    props.onAt(to);
  };
  return (
    <div dir="ltr" class={{ "c2-plot": true, "is-on": props.at !== null, [`is-${props.kind}`]: true }} data-tone={props.tone || "flat"} style={{ "--h": `${props.h}px`, "--x": String(x(here())), "--y": String(top(here())) }}>
      <div
        class="c2-plot-b"
        ref={(e) => {
          box = e;
        }}
        role="slider"
        tabindex="0"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, n() - 1)}
        aria-valuenow={here()}
        aria-valuetext={props.say(here())}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse") {
            box?.setPointerCapture(e.pointerId);
            move(e);
          }
        }}
        onPointerMove={(e) => (e.pointerType === "mouse" || e.pressure > 0 || e.buttons > 0) && move(e)}
        onPointerUp={(e) => e.pointerType !== "mouse" && props.onAt(null)}
        onPointerCancel={() => props.onAt(null)}
        onPointerLeave={(e) => e.pointerType === "mouse" && props.onAt(null)}
        onKeyDown={key}
        onBlur={() => props.onAt(null)}
      >
        <Show
          when={props.kind === "line"}
          fallback={
            <>
              <Show when={under()}>
                <span class="c2-zero" aria-hidden="true" style={{ top: `${(scale().y(0) * 100).toFixed(2)}%` }} />
              </Show>
              <div class="c2-cols" aria-hidden="true" style={{ "--n": String(n()) }}>
                <For each={values()} keyed={false}>
                  {(v, i) => (
                    <i class={{ "is-lit": here() === i, "is-fall": v() < 0 }}>
                      <b style={{ top: `${(bar(v(), scale()).top * 100).toFixed(2)}%`, height: `${(bar(v(), scale()).height * 100).toFixed(2)}%` }} />
                    </i>
                  )}
                </For>
              </div>
            </>
          }
        >
          <Show when={props.from != null}>
            <span class="c2-from" aria-hidden="true" style={{ top: `${(scale().y(props.from!) * 100).toFixed(2)}%` }} />
          </Show>
          <svg viewBox={`0 0 1000 ${props.h}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="currentColor" stop-opacity="var(--c2-wash)" />
                <stop offset="1" stop-color="currentColor" stop-opacity="0" />
              </linearGradient>
            </defs>
            <path class="c2-rest" d={d().line} />
            <g class="c2-past">
              <path d={d().area} fill={`url(#${id})`} />
              <path class="c2-ln" d={d().line} />
            </g>
          </svg>
          <span class="c2-hair" aria-hidden="true" />
          <span class="c2-dot" aria-hidden="true" />
        </Show>
        <Show when={props.goal}>
          {(g) => (
            <span class="c2-goal" aria-hidden="true" style={{ top: `${(scale().y(g().value) * 100).toFixed(2)}%` }} />
          )}
        </Show>
      </div>
      <Show when={props.ends || props.goal}>
        <div class="c2-ends">
          <Show when={props.ends}>{(e) => <span aria-hidden="true">{e()[0]}</span>}</Show>
          <Show when={props.goal}>
            {(g) => (
              <span class="c2-gk">
                <i aria-hidden="true" />
                <bdi>{g().label}</bdi> <b>{g().words}</b>
              </span>
            )}
          </Show>
          <Show when={props.ends}>{(e) => <span aria-hidden="true">{e()[1]}</span>}</Show>
        </div>
      </Show>
    </div>
  );
}
