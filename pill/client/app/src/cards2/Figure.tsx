// A card's big figure, its digits rolling to the next value (NumberFlow, MIT) when a choice changes it: a part pointed
// at, a finger let go. While a hand moves along the line (`live`) it changes at once: a digit mid-roll cannot be read.
// It asks no motion of someone who asked for none (`lessMotion`), and says its value to a screen reader as one figure, never as digits. It is as large as its place takes it whole (`--big`, `--small`, cards2.css).

import { Show, createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import "number-flow";
import type NumberFlow from "number-flow";
import { lessMotion } from "../appearance/motion";
import type { Num } from "./model";
import { HUGE, digits, ems, said, signOf, worded, wordedSaid } from "./model";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** `words`: the figure as its card wrote it, drawn so in a figure's place. */
export function Figure(props: { num: Num; value?: number; words?: string; class?: string; live?: boolean }): JSX.Element {
  let el: NumberFlow | undefined;
  const value = () => props.value ?? props.num.value;
  const at = () => signOf(props.num.currency);
  const own = () => (props.words ? worded(props.num, props.words) : null);
  const wide = () => ems(own() ?? { code: at().code, text: `${value() < 0 ? "\u2212" : ""}${at().sign}${digits(value(), props.num.decimals)}${props.num.scale ?? ""}`, unit: props.num.unit });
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
