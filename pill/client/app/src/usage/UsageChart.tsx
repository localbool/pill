// "Over time" (UNIFIED_SPEC 7.13): the range's buckets as stacked bars, one lane for each of at most three groups and
// one for the rest, told apart by where a lane sits, by the key beside the plot and by a step of the text colour,
// never by a hue. The key says the range, or the bar under the pointer, the finger or the keys. The plot takes the
// focus as a group: Left and Right step, Home and End jump, Escape lets go, and the key is what is read out. The same
// figures stand as a table, always there for a screen reader and on screen once asked for; on the phone that table is
// rows, when and total, and a row opens a sheet with what each lane held then.

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Facts, List, Row, Sheet } from "../kit";
import { barWidth, bucketTotals, money, moneyAxis, peakIndex, scaleOf, stepPick, tickIndexes, tok } from "./price";
import { sumCents } from "./cents";
import type { Lane } from "./price";
import "../i18n/catalogs/en/usage";
import { letters } from "../i18n/spacing";
import { t } from "../i18n/t";

export interface Bucket {
  /** The name under its bar: "8 Dec", "14:00". */
  tick: string;
  /** Said in the key and the table: "Tue 8 Dec", "1 Dec to 7 Dec". */
  long: string;
  /** The last bucket, still running: "so far". */
  part: boolean;
}

/** A lane as the chart draws it: with its name. */
export type NamedLane = Lane & { name: string };

const TOP = 20;
const FOOT = 24;

export function UsageChart(props: {
  lanes: NamedLane[];
  buckets: Bucket[];
  measure: "usd" | "tokens";
  /** "API value by model, last 30 days" */
  label: string;
  /** "day", "hour" or "week": what the arrow keys read. */
  step: string;
  /** The key's head while no bar is picked: "Last 30 days". */
  head: string;
  table: boolean;
  phone: boolean;
}): JSX.Element {
  const [width, setWidth] = createSignal(0);
  const [pick, setPick] = createSignal<number | null>(null);
  const [day, setDay] = createSignal<number | null>(null);
  const say = (v: number) => (props.measure === "usd" ? money(v) : tok(v));
  const axis = (v: number) => (props.measure === "usd" ? moneyAxis(v) : tok(v));
  const n = () => props.buckets.length;
  const totals = createMemo(() => bucketTotals(props.lanes, n()));
  // The range's total is its lanes' totals: in value those are whole cents (cents.ts), so the key and the table's foot
  // say the figure at the top to the cent, never a sum of each bar's own rounding.
  const whole = createMemo(() => (props.measure === "usd" ? sumCents(props.lanes.map((l) => l.total)) : props.lanes.reduce((a, l) => a + l.total, 0)));
  const when = (i: number) => {
    const b = props.buckets[i];
    return b ? b.part ? t("usage.usageChart.soFar", { long: b.long }) : b.long : "";
  };

  const geo = createMemo(() => {
    const W = Math.max(260, width());
    const high = props.phone ? 196 : 236;
    const lead = props.phone ? 40 : 48;
    const count = Math.max(1, n());
    const slot = (W - lead) / count;
    const wide = barWidth(slot);
    const sc = scaleOf(Math.max(0, ...totals()));
    const y = (v: number) => TOP + high - (v / sc.top) * high;
    const longest = Math.max(1, ...props.buckets.map((b) => b.tick.length));
    const room = Math.max(2, Math.min(props.phone ? 4 : count > 20 ? 8 : 7, Math.floor((W - lead) / (longest * 7 + 20))));
    return { W, high, lead, slot, wide, sc, y, ticks: tickIndexes(n(), room), peak: peakIndex(totals()) };
  });
  const r1 = (v: number) => Math.round(v * 10) / 10;
  /** A bar's lanes, bottom up: 2px of the ground parts two lanes, and only the bar's free end is rounded. */
  const bars = createMemo(() => {
    const g = geo();
    return props.buckets.map((_, i) => {
      const x = g.lead + g.slot * i + (g.slot - g.wide) / 2;
      const amounts = props.lanes.map((l) => l.values[i] ?? 0);
      const last = amounts.reduce((k, a, j) => (a > 0 ? j : k), -1);
      let base = g.y(0);
      const parts: Array<{ tone: number; d: string }> = [];
      amounts.forEach((amount, j) => {
        if (amount <= 0) return;
        const full = (amount / g.sc.top) * g.high;
        const gap = j === last ? 0 : Math.min(2, full / 2);
        const tall = Math.max(0.5, full - gap);
        const yy = base - full + gap;
        const r = j === last ? Math.min(4, g.wide / 2, tall) : 0;
        const arc = (dx: number, dy: number) => (r ? `a${r} ${r} 0 0 1 ${dx} ${dy}` : "");
        parts.push({ tone: props.lanes[j]!.tone, d: `M${r1(x)} ${r1(yy + tall)}V${r1(yy + r)}${arc(r, -r)}H${r1(x + g.wide - r)}${arc(r, r)}V${r1(yy + tall)}Z` });
        base -= full;
      });
      return { x, parts };
    });
  });

  const at = (e: PointerEvent, el: Element) => {
    const g = geo();
    const box = el.getBoundingClientRect();
    const px = ((e.clientX - box.left) / Math.max(1, box.width)) * g.W;
    return Math.max(0, Math.min(n() - 1, Math.floor((px - g.lead) / g.slot)));
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && pick() !== null) {
      e.stopPropagation();
      setPick(null);
      return;
    }
    const to = stepPick(e.key, pick(), n());
    if (to === undefined) return;
    e.preventDefault();
    setPick(to);
  };
  // The key: the range's totals, or the bar picked; top to bottom as a bar is stacked, so the rest comes first.
  const values = () => {
    const i = pick();
    return i === null ? props.lanes.map((l) => l.total) : props.lanes.map((l) => l.values[i] ?? 0);
  };
  const keyTotal = () => {
    const i = pick();
    return i === null ? whole() : (totals()[i] ?? 0);
  };
  const stack = () => props.lanes.map((l, j) => ({ l, v: values()[j] ?? 0 })).reverse();

  let ro: ResizeObserver | undefined;
  onCleanup(() => ro?.disconnect());
  const measure = (el: HTMLElement) => {
    ro?.disconnect();
    ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
  };

  const twin = () => (
    <table class="uu-t" aria-label={props.label}>
      <thead>
        <tr>
          <th scope="col">{t("usage.usageChart.when")}</th>
          <For each={props.lanes}>{(l) => <th scope="col" class="num">{l.name}</th>}</For>
          <th scope="col" class="num">
            {t("usage.usageLedger.total2")}
          </th>
        </tr>
      </thead>
      <tbody>
        <For each={props.buckets}>
          {(_, i) => (
            <tr>
              <th scope="row">{when(i())}</th>
              <For each={props.lanes}>{(l) => <td class="num">{say(l.values[i()] ?? 0)}</td>}</For>
              <td class="num">{say(totals()[i()] ?? 0)}</td>
            </tr>
          )}
        </For>
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">{t("usage.usageLedger.total2")}</th>
          <For each={props.lanes}>{(l) => <td class="num">{say(l.total)}</td>}</For>
          <td class="num">{say(whole())}</td>
        </tr>
      </tfoot>
    </table>
  );

  return (
    <div class="uu-over" data-table={props.table ? "" : undefined}>
      <Show when={!props.table}>
        <Show when={whole() > 0} fallback={<p class="uu-none">{t("usage.usageLedger.nothingWasUsedRange")}</p>}>
          <div class="uu-chart">
            <div
              class="uu-plot"
              tabindex="0"
              role="group"
              aria-label={t("usage.usageChart.arrowKeysReadEach", { label: props.label, step: t(props.step === "hour" ? "usage.usageChart.stepHour" : props.step === "day" ? "usage.usageChart.stepDay" : "usage.usageChart.stepWeek") })}
              ref={measure}
              onKeyDown={keys}
              onBlur={() => setPick(null)}
              onPointerDown={(e) => {
                const i = at(e, e.currentTarget);
                setPick(e.pointerType !== "mouse" && i === pick() ? null : i);
              }}
              onPointerMove={(e) => (e.pointerType === "mouse" || e.buttons) && setPick(at(e, e.currentTarget))}
              onPointerLeave={(e) => e.pointerType === "mouse" && setPick(null)}
            >
              <Show when={width() > 0}>
                <svg class="uu-svg" viewBox={`0 0 ${geo().W} ${TOP + geo().high + FOOT}`} width={geo().W} height={TOP + geo().high + FOOT} aria-hidden="true" data-pick={pick() !== null ? "" : undefined}>
                  <For each={Array.from({ length: geo().sc.parts + 1 }, (_, i) => i)}>
                    {(i) => (
                      <>
                        <line class={i ? "uu-grid" : "uu-base"} x1={0} x2={geo().W} y1={geo().y(geo().sc.step * i) + 0.5} y2={geo().y(geo().sc.step * i) + 0.5} />
                        <Show when={i > 0}>
                          <text class="uu-tick" x={0} y={geo().y(geo().sc.step * i) - 5}>
                            {axis(geo().sc.step * i)}
                          </text>
                        </Show>
                      </>
                    )}
                  </For>
                  <For each={bars()}>
                    {(b, i) => (
                      <g class="uu-col" data-on={pick() === i() ? "" : undefined}>
                        <For each={b.parts}>{(p) => <path class="uu-bar" data-tone={p.tone} d={p.d} />}</For>
                      </g>
                    )}
                  </For>
                  <For each={geo().ticks}>
                    {(i) => {
                      const label = () => props.buckets[i]?.tick ?? "";
                      const half = () => letters(label()) * 3.4;
                      return (
                        <text class="uu-tick" text-anchor="middle" x={Math.min(geo().W - half(), Math.max(half(), (bars()[i]?.x ?? 0) + geo().wide / 2))} y={TOP + geo().high + 17}>
                          {label()}
                        </text>
                      );
                    }}
                  </For>
                  <Show when={geo().peak >= 0}>
                    {(() => {
                      const label = () => say(totals()[geo().peak] ?? 0);
                      const half = () => letters(label()) * 3.5;
                      const cx = () => geo().lead + geo().slot * geo().peak + geo().slot / 2;
                      return (
                        <text class="uu-peak" text-anchor="middle" x={Math.min(geo().W - half(), Math.max(geo().lead + half(), cx()))} y={geo().y(totals()[geo().peak] ?? 0) - 6}>
                          {label()}
                        </text>
                      );
                    })()}
                  </Show>
                </svg>
              </Show>
            </div>
            {/* Read out only while a bar is picked: with none, the range's totals move with every live tick, and those are said
                once in ten seconds by the page's own status line (P2-1). */}
            <div class="uu-key" aria-live={pick() !== null ? "polite" : "off"} aria-atomic="true">
              <p class="uu-key-h">{pick() === null ? props.head : when(pick()!)}</p>
              <ul>
                <For each={stack()}>
                  {(s) => (
                    <li>
                      <i class="uu-sw" data-tone={s.l.tone} aria-hidden="true" />
                      <span class="uu-key-n">{s.l.name}</span>
                      <span class="uu-key-v">{say(s.v)}</span>
                    </li>
                  )}
                </For>
              </ul>
              <p class="uu-key-t">
                <span class="uu-key-n">{t("usage.usageLedger.total2")}</span>
                <span class="uu-key-v">{say(keyTotal())}</span>
              </p>
            </div>
          </div>
        </Show>
      </Show>
      <Show
        when={props.phone && props.table}
        fallback={
          <div class={props.table ? "uu-twin" : "uu-twin u-sr"} data-scroll-x>
            {twin()}
          </div>
        }
      >
        <div class="uu-twin">
          <List label={props.label}>
            <For each={props.buckets}>
              {(_, i) => (
                <li>
                  <Row name={when(i())} trail={say(totals()[i()] ?? 0)} {...((totals()[i()] ?? 0) > 0 ? { onClick: () => setDay(i()) } : {})} />
                </li>
              )}
            </For>
          </List>
          <Sheet open={day() !== null} title={day() === null ? "" : when(day()!)} onClose={() => setDay(null)}>
            <Show when={day() !== null}>
              <Facts facts={[...props.lanes.map((l) => ({ k: l.name, v: say(l.values[day()!] ?? 0) })).reverse(), { k: t("usage.usageLedger.total2"), v: say(totals()[day()!] ?? 0) }]} />
            </Show>
          </Sheet>
        </div>
      </Show>
    </div>
  );
}
