// "Rhythm" (UNIFIED_SPEC 7.13): thirteen weeks of days whatever the range, Monday first, each day a square in one of
// five steps of the text colour, today outlined. "Mon", "Wed" and "Fri" name the rows and a month stands over its
// first week. Under the map a line says what it is, or the day under the pointer, beside the scale "Less" to "More".
// The map takes the focus as the chart does, and the four arrow keys read each day. Three facts follow the range: the
// peak day (the peak hour for 24 hours), the streak, and the output speed. On the phone the facts are rows.

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { DAY_MS } from "@pill/sync";
import type { UsageView } from "@pill/sync";
import { List, Row } from "../kit";
import { iso } from "../ui";
import { count, money, stepDay, dateLocale } from "./price";
import type { Stat } from "./price";
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";
import { colon, factComma } from "../settings/commas";

/** A day's parts as the member's language writes them, from a date read in UTC. */
const said = (d: Date, o: Intl.DateTimeFormatOptions): string => d.toLocaleDateString(dateLocale(), { ...o, timeZone: "UTC" }).replace("Sept", "Sep");
const monthName = (m: number): string => said(new Date(Date.UTC(2026, m, 1)), { month: "short" });
/** A weekday by its number, Sunday 0 (4 January 2026 was one). */
const weekdayName = (d: number): string => said(new Date(Date.UTC(2026, 0, 4 + d)), { weekday: "short" });
/** A local day number as the hub counts it, said: "Thu 10 Dec". */
export function dayName(day: number): string {
  const d = new Date(day * DAY_MS);
  return said(d, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
}
const turns = (n: number) => (n ? t(n === 1 ? "usage.usageRhythm.turns.one" : "usage.usageRhythm.turns.many", { n: count(n) }) : t("usage.usageRhythm.noTurns"));
const TITLE = () => t("usage.usageRhythm.apiValueDayLast13");
const TOP = 18;
/** The rows named at the side, Monday's the first: the row, and its weekday. */
const ROWS: Array<[number, number]> = [
  [0, 1],
  [2, 3],
  [4, 5],
];

/**
 * The three facts of the range: its dearest day (hour, for 24 hours), the days in a row with turns, how fast the words
 * came. Peak and days active come from the series where its buckets are hours or days, and from the rhythm's days for
 * longer ranges (all time: the thirteen weeks').
 */
export function rhythmFacts(view: UsageView, buckets: { usd: number[]; tokens: number[]; long: string[] }, words: string): Stat[] {
  const r = view.rhythm;
  const grain = view.range.grain;
  let peak: [string, number] | null = null;
  let busy = 0;
  let of = 0;
  let unit = "days";
  if (grain === "hour" || grain === "day") {
    buckets.usd.forEach((v, i) => {
      if (v > 0 && (!peak || v > peak[1])) peak = [buckets.long[i] ?? "", v];
    });
    busy = buckets.tokens.filter((t) => t > 0).length;
    of = buckets.tokens.length;
    unit = grain === "hour" ? "hours" : "days";
  } else {
    const first = Math.floor(view.range.from / DAY_MS);
    r.usd.forEach((v, i) => {
      const day = r.fromDay + i;
      if (day > r.today || (view.range.name !== "all" && day < first)) return;
      of++;
      if ((r.days[i] ?? 0) > 0) busy++;
      if (v > 0 && (!peak || v > peak[1])) peak = [dayName(day), v];
    });
  }
  const p = peak as [string, number] | null;
  const speed = view.totals.genMs > 0 ? view.totals.output / (view.totals.genMs / 1000) : 0;
  return [
    { name: grain === "hour" ? t("usage.usageRhythm.peakHour") : t("usage.usageRhythm.peakDay"), value: p ? money(p[1]) : money(0), second: p ? p[0] : t("usage.usageRhythm.noValueYet") },
    { name: t("usage.usageRhythm.streak"), value: t(r.streak === 1 ? "usage.usageRhythm.days.one" : "usage.usageRhythm.days.many", { streak: r.streak }), second: t(unit === "hours" ? "usage.usageRhythm.hoursActive" : "usage.usageRhythm.daysActive", { busy, of }) },
    { name: t("usage.usageRhythm.outputSpeed"), value: speed > 0 ? t("usage.usageRhythm.tokensSecond", { n: count(Math.round(speed)) }) : t("usage.usageRhythm.noneYet"), second: words },
  ];
}

export function UsageRhythm(props: { view: UsageView; facts: Stat[]; phone: boolean }): JSX.Element {
  const r = () => props.view.rhythm;
  const [pick, setPick] = createSignal<number | null>(null);
  const [width, setWidth] = createSignal(0);
  const days = createMemo(() => {
    const peak = Math.max(1e-9, ...r().usd);
    return r().usd.map((usd, i) => {
      const day = r().fromDay + i;
      const n = r().days[i] ?? 0;
      const later = day > r().today;
      return { day, usd, n, later, level: later ? -1 : !n && usd <= 0 ? 0 : 1 + Math.min(3, Math.floor((usd / peak) * 4)) };
    });
  });
  const weeks = () => Math.max(1, Math.ceil(days().length / 7));
  const last = createMemo(() => days().reduce((k, d, i) => (d.later ? k : i), -1));
  // On the phone the days fill the width in whole pixels, and the names' column takes what is left over.
  const pitch = () => (props.phone && width() > 0 ? Math.max(14, Math.floor((width() - 29) / weeks())) : 17);
  const lead = () => (props.phone && width() > 0 ? Math.max(32, width() - (pitch() * weeks() - 3)) : 32);
  const size = () => pitch() - 3;
  const W = () => lead() + pitch() * weeks() - 3;
  const H = () => TOP + pitch() * 7 - 3;
  const months = createMemo(() => {
    const out: Array<{ col: number; name: string }> = [];
    let month = -1;
    days().forEach((d, i) => {
      if (i % 7) return;
      const m = new Date(d.day * DAY_MS).getUTCMonth();
      if (m !== month) out.push({ col: Math.floor(i / 7), name: monthName(m) });
      month = m;
    });
    // A month whose first week is too near the next one's name to be read (the range began at its end) goes unsaid.
    return out.filter((m, i) => !out[i + 1] || out[i + 1]!.col - m.col >= 2);
  });
  const said = () => {
    const i = pick();
    const d = i === null ? null : days()[i];
    return d ? `${dayName(d.day)}${colon()}${money(d.usd)}${factComma()}${turns(d.n)}` : TITLE();
  };
  const at = (e: PointerEvent, el: Element) => {
    const b = el.getBoundingClientRect();
    const col = Math.max(0, Math.min(weeks() - 1, Math.floor((e.clientX - b.left - lead()) / pitch())));
    const row = Math.max(0, Math.min(6, Math.floor((e.clientY - b.top - TOP) / pitch())));
    return Math.min(last(), col * 7 + row);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && pick() !== null) {
      e.stopPropagation();
      setPick(null);
      return;
    }
    const to = stepDay(e.key, pick(), last());
    if (to === undefined) return;
    e.preventDefault();
    setPick(to);
  };
  let ro: ResizeObserver | undefined;
  onCleanup(() => ro?.disconnect());
  const measure = (el: HTMLElement) => {
    ro?.disconnect();
    ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
  };
  return (
    <div class="uu-rh">
      <div class="uu-rh-map">
        <div
          class="uu-rh-grid"
          tabindex="0"
          role="group"
          aria-label={t("usage.usageRhythm.arrowKeysReadEachDay", { title: TITLE() })}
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
          <svg class="uu-svg" width={W()} height={H()} viewBox={`0 0 ${W()} ${H()}`} aria-hidden="true">
            <For each={ROWS}>
              {(row) => (
                <text class="uu-tick" x={0} y={TOP + row[0] * pitch() + size() / 2 + 4}>
                  {row[1]}
                </text>
              )}
            </For>
            <For each={months()}>
              {(m) => (
                <text class="uu-tick" text-anchor={m.col < weeks() - 1 ? undefined : "end"} x={lead() + m.col * pitch() + (m.col < weeks() - 1 ? 0 : size())} y={11}>
                  {m.name}
                </text>
              )}
            </For>
            <For each={days()}>
              {(d, i) => (
                <Show when={!d.later}>
                  <rect
                    class="uu-day"
                    data-l={d.level}
                    data-today={d.day === r().today ? "" : undefined}
                    data-on={pick() === i() ? "" : undefined}
                    x={lead() + Math.floor(i() / 7) * pitch()}
                    y={TOP + (i() % 7) * pitch()}
                    width={size()}
                    height={size()}
                    rx={3}
                  />
                </Show>
              )}
            </For>
          </svg>
        </div>
        <div class="uu-rh-foot">
          <p class="uu-rh-say" aria-live="polite">
            {said()}
          </p>
          <p class="uu-rh-scale" aria-hidden="true">
            {t("usage.usageRhythm.less")}
            <For each={[0, 1, 2, 3, 4]}>{(l) => <i data-l={l} />}</For>
            {t("usage.usageRhythm.more")}
          </p>
        </div>
      </div>
      <Show
        when={props.phone}
        fallback={
          <dl class="uu-stats uu-rh-facts">
            <For each={props.facts}>
              {(f) => (
                <div>
                  <dt>{f.name}</dt>
                  <dd class="uu-v">{iso(f.value)}</dd>
                  <dd class="uu-s">{iso(f.second)}</dd>
                </div>
              )}
            </For>
          </dl>
        }
      >
        <List label={t("usage.usage.rhythm")}>
          <For each={props.facts}>
            {(f) => (
              <li>
                <Row name={f.name} second={f.second} trail={iso(f.value)} />
              </li>
            )}
          </For>
        </List>
      </Show>
      <div class="u-sr">
        <table aria-label={TITLE()}>
          <thead>
            <tr>
              <th scope="col">{t("usage.usageRhythm.day")}</th>
              <th scope="col">{t("usage.usage.apiValue")}</th>
              <th scope="col">{t("usage.usageRhythm.turns2")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={days().filter((d) => !d.later)}>
              {(d) => (
                <tr>
                  <th scope="row">{dayName(d.day)}</th>
                  <td>{money(d.usd)}</td>
                  <td>{count(d.n)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </div>
  );
}
