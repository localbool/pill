// A card's big figure, its digits rolling to the next value (NumberFlow, MIT) when a choice changes it: a part pointed
// at, a finger let go. While a hand moves along the line (`live`) it changes at once: a digit mid-roll cannot be read.
// It asks no motion of someone who asked for none (`lessMotion`), and says its value to a screen reader as one figure, never as digits. It is as large as its place takes it whole (`--big`, `--small`, cards2.css).

import { Show, createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import "number-flow";
import type NumberFlow from "number-flow";
import { lessMotion } from "../appearance/motion";
import type { Num } from "./model";
import { HUGE, digits, said, signOf, worded, wordedSaid } from "./model";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** How wide a figure is drawn, a little over: its digits and what stands between them and its small words, in its own ems
 *  (`big`); and those words, its code and unit, in theirs (`small`), as they stop shrinking at 11px and it does not. */
function ems(num: Num, v: number, own: string): { big: number; small: number } {
  const { sign, code } = signOf(num.currency);
  const at = own ? worded(num, own) : { code, text: `${v < 0 ? "\u2212" : ""}${sign}${digits(v, num.decimals)}${num.scale ?? ""}`, unit: num.unit };
  const wide = [...at.text].reduce((w, c) => w + (/[.,:' ]/.test(c) ? 0.3 : /[MW@%]/.test(c) ? 0.98 : /[A-Zmw]/.test(c) ? 0.8 : c > "\u2e7f" ? 1.05 : 0.64), 0);
  const words = (t: string) => [...t].slice(0, 8).reduce((w, c) => w + (/[MW@%]/.test(c) ? 0.95 : /[A-Zmw]/.test(c) ? 0.76 : c > "\u2e7f" ? 1.05 : 0.6), 0);
  return { big: wide + (at.code ? 0.2 : 0) + (at.unit ? 0.16 : 0), small: words(at.code) + words(at.unit) };
}

/** `words`: the figure as its card wrote it, drawn so in a figure's place. */
export function Figure(props: { num: Num; value?: number; words?: string; class?: string; live?: boolean }): JSX.Element {
  let el: NumberFlow | undefined;
  const value = () => props.value ?? props.num.value;
  const at = () => signOf(props.num.currency);
  const own = () => (props.words ? worded(props.num, props.words) : null);
  const wide = () => ems(props.num, value(), props.words ?? "");
  const huge = () => Math.abs(value()) >= HUGE;
  const put = (v: number) => {
    if (!el) return;
    el.locales = "en-US";
    el.format = { minimumFractionDigits: props.num.decimals, maximumFractionDigits: props.num.decimals };
    // The minus before the currency's sign, as money is written: −$4,200.
    el.numberPrefix = `${v < 0 ? "\u2212" : ""}${at().sign}` || undefined;
    el.numberSuffix = props.num.scale || undefined;
    // The app answers for motion (the member's choice, else the device's), never the element by itself.
    el.respectMotionPreference = false;
    el.animated = !props.live && !lessMotion();
    el.transformTiming = { duration: 520, easing: EASE };
    el.spinTiming = { duration: 520, easing: EASE };
    el.opacityTiming = { duration: 240, easing: "ease-out" };
    el.update(Math.abs(v));
  };
  createEffect(
    () => (huge() || own() ? null : value()),
    (v) => void (v !== null && put(v)),
  );
  return (
    <span class={`c2-fig ${props.class ?? ""}`} role="img" aria-label={props.words ? wordedSaid(props.num, props.words) : said(props.num, value())} style={{ "--big": wide().big.toFixed(2), "--small": wide().small.toFixed(2) }}>
      <Show when={own() ? own()!.code : at().code}>{(c) => <small class="c2-code">{c()}</small>}</Show>
      <Show
        when={!huge() && !own()}
        fallback={<Show when={own()} fallback={<span>{`${value() < 0 ? "\u2212" : ""}${at().sign}${digits(value(), 0)}${props.num.scale ?? ""}`}</span>}>{(o) => <bdi>{o().text}</bdi>}</Show>}
      >
        <number-flow
          ref={(e: Element) => {
            el = e as unknown as NumberFlow;
          }}
        />
      </Show>
      <Show when={own() ? own()!.unit : props.num.unit}>{(u) => <small class={{ "c2-unit": true, "is-tight": u() === "%" }}>{u()}</small>}</Show>
    </span>
  );
}
