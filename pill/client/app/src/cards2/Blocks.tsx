// A card's blocks, drawn (`architecture/pill-link-cards/design-v2` §2). One reading leads; what explains it follows, told
// apart by space and by one tone step, never by a line or a box. Colour is the data's alone: a rise, a fall, a part.
// Every value a hand can find is also written, or read out, without one.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { looseNumber } from "../chat/cards";
import { labelled } from "../i18n/join";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";
import "../i18n/catalogs/en/chat";
import { Figure } from "./Figure";
import { Ic } from "../ui";
import { INLINE, bareOf, decimalsFor, digits, isShort, reach, said, shareWords, signOf, toneOf, worded } from "./model";
import type { Block, Good, Num, Tone } from "./model";
import { Plot } from "./Plot";
import { bar, resample, ring, scaleOf } from "./plot";
import { isTime, rangeWords, sameTimeOfDay, whenAt } from "./when";

type Of<T extends Block["type"]> = Extract<Block, { type: T }>;
export interface Ground {
  inline: boolean;
  title: string;
}

export function Blocks(props: { blocks: readonly Block[]; on: Ground }): JSX.Element {
  return (
    <div class={{ "c2-bs": true, "is-full": !props.on.inline }}>
      <For each={props.blocks}>{(b) => draw(b, props.on)}</For>
    </div>
  );
}

function draw(b: Block, on: Ground): JSX.Element {
  switch (b.type) {
    case "trend":
      return <Trend b={b} on={on} />;
    case "metrics":
      return <Metrics b={b} />;
    case "facts":
      return <Facts b={b} />;
    case "options":
      return <Options b={b} on={on} />;
    case "parts":
      return <Parts b={b} on={on} />;
    case "steps":
      return <Steps b={b} on={on} />;
    case "items":
      return <Items b={b} on={on} />;
    case "route":
      return <Route b={b} />;
    case "choice":
      return <Choice b={b} on={on} />;
    case "say":
      return <p class={{ "c2-say": true, "is-big": b.big }}><Own t={b.text} /></p>;
    case "text":
      return <p class="c2-text"><Own t={b.text} /></p>;
  }
}

/** An agent's words: in their own reading order, wherever they stand on a page that reads the other way. */
const Own = (props: { t: string }): JSX.Element => <bdi>{props.t}</bdi>;

/** A change, in a capsule of its own tone: an arrow and a figure, so it is never told by colour alone. */
function Delta(props: { v: number; tone: Tone; words: string }): JSX.Element {
  return (
    <span class="c2-delta" data-tone={props.tone || "flat"}>
      <Show when={props.v !== 0}>
        <Ic i="i-arrow" class={`ic s c2-arrow${props.v < 0 ? " is-fall" : ""}`} />
      </Show>
      <span class="u-sr">{props.v === 0 ? "" : `${t(props.v < 0 ? "assistant.card.down" : "assistant.card.up")} `}</span>
      {props.words}
    </span>
  );
}
/** A change its card says in words ("+3 ms"): as written, with no arrow and no tone, as neither is known. */
const Told = (props: { t: string }): JSX.Element => <span class="c2-delta is-told" data-tone="flat"><Own t={props.t} /></span>;
/** A change in words: two decimals where it is worked out from a price's own points, else as few as it needs. */
const pctWords = (p: number, fine = false) => `${digits(p, Math.abs(p) >= 100 ? 0 : fine && Math.abs(p) < 10 ? 2 : 1)}%`;
/** A change as its card gives it: a percentage to one decimal, or words. */
function Declared(props: { c: number | string | null; good: Good }): JSX.Element {
  return (
    <Show when={typeof props.c === "number"} fallback={<Show when={props.c}>{(c) => <Told t={String(c())} />}</Show>}>
      <Delta v={props.c as number} tone={toneOf(props.c as number, props.good)} words={`${digits(props.c as number, 1)}%`} />
    </Show>
  );
}
/** The most bars a plot is told in; more of them are thinner than the space between, and are a line. */
const BARS_MOST = 90;
/** The most bars under one of several figures. */
const MINI_MOST = 24;

function Trend(props: { b: Of<"trend">; on: Ground }): JSX.Element {
  const b = () => props.b;
  const [pick, setPick] = createSignal<number | null>(null);
  const [at, setAt] = createSignal<number | null>(null);
  const i = () => pick() ?? b().on;
  const r = () => b().ranges[i()] ?? b().ranges[0]!;
  const v = () => (at() === null ? b().num.value : (r().pts[at()!]?.[1] ?? b().num.value));
  const diff = () => v() - r().from;
  const pct = () => (r().from !== 0 ? (diff() / Math.abs(r().from)) * 100 : 0);
  /** A change from nothing has no percentage, nor has one too large to be a number. */
  const told = () => Number.isFinite(pct()) && (r().from !== 0 || diff() === 0);
  const kind = () => (b().kind === "bars" && r().pts.length <= BARS_MOST ? "bars" : "line");
  /** Whether the change shown is worked out: always under a hand, else where the card says none of its own. */
  const worked = () => at() !== null || b().change === null;
  /** The tone the card rests at: its change's, as that is said beside the figure. */
  const rest = (): Tone => {
    const c = b().change;
    return typeof c === "string" ? "" : toneOf(c ?? b().num.value - r().from, b().good);
  };
  const tone = () => (kind() === "bars" && at() !== null ? toneOf(diff(), b().good) : rest());
  /** A goal's own figure: a whole one as it was set, whatever decimals the reading beside it has; one on a line written
   *  in a scale ("1.2M") in it too, and never rounded to the few decimals those words have. */
  const goal = () => {
    const g = b().goal;
    const n = b().num;
    const decimals = !g || Number.isInteger(g.value) ? 0 : n.scale ? Math.max(n.decimals, decimalsFor(g.value, [], null)) : n.decimals;
    return g && { ...g, words: said({ ...bareOf(n), unit: n.unit === "%" ? "%" : "", decimals }, g.value) };
  };
  const first = () => r().pts[0]?.[0] ?? 0;
  const last = () => r().pts.at(-1)?.[0] ?? 0;
  const daily = createMemo(() => sameTimeOfDay(r().pts.map((p) => p[0])));
  const when = (k: number) => whenAt(r().pts[k]?.[0] ?? 0, first(), last(), false, daily());
  const beside = () => (at() !== null ? when(at()!) : b().note || rangeWords(r().name));
  const ends = (): readonly [string, string] | null => (r().pts.length > 1 && isTime(first()) ? [whenAt(first(), first(), last(), true, daily()), whenAt(last(), first(), last(), true, daily())] : null);
  const lowHigh = createMemo(() => {
    const vs = [...r().pts.map((p) => p[1]), b().num.value];
    return { low: Math.min(...vs), high: Math.max(...vs) };
  });
  return (
    <section class="c2-trend">
      <div class="c2-lead">
        <Show when={b().words} fallback={<Figure num={b().num} value={v()} live={at() !== null} class="is-hero" />}>
          {/* As its card wrote it. A hand on the line has that point's number in the same place, which is kept for both, so
              the line never moves from under the hand. */}
          <div class={{ "c2-own": true, "is-read": at() !== null }}>
            <Show when={isShort(b().words)} fallback={<Worded num={b().num} words={b().words} />}>
              <Figure num={b().num} words={b().words} class="is-hero" />
            </Show>
            <Show when={r().pts.length > 1}>
              <Figure num={b().num} value={v()} live={at() !== null} class={`c2-at ${isShort(b().words) ? "is-hero" : "is-mid"}`} />
            </Show>
          </div>
        </Show>
        <div class="c2-under">
          <Show when={worked()} fallback={<Declared c={b().change} good={b().good} />}>
            <Show when={told() && (r().pts.length > 1 || diff() !== 0)}>
              <Delta v={diff()} tone={toneOf(diff(), b().good)} words={pctWords(pct(), b().ranges.length > 1)} />
            </Show>
          </Show>
          <span class="c2-beside num"><Own t={beside()} /></span>
        </div>
      </div>
      <Show when={r().pts.length > 1}>
        <Plot
          pts={r().pts}
          kind={kind()}
          tone={tone()}
          h={props.on.inline ? 128 : 224}
          from={kind() === "line" && b().ranges.length > 1 ? r().from : null}
          goal={goal()}
          at={at()}
          onAt={setAt}
          label={props.on.title}
          say={(k) => [said(b().num, r().pts[k]?.[1] ?? 0), when(k)].filter(Boolean).join(", ")}
          ends={ends()}
        />
      </Show>
      <Show when={b().ranges.length > 1}>
        <Tabs label={t("assistant.card.range")} names={b().ranges.map((x) => x.name)} at={i()} onAt={(k) => (setAt(null), setPick(k))} />
      </Show>
      <Show when={b().span}>
        <Span num={b().num} asked={b().asked} low={lowHigh().low} high={lowHigh().high} value={v()} />
      </Show>
    </section>
  );
}

/** A stat's own words, too many to be set as a figure: read as the card's line, their currency and unit small beside them. */
function Worded(props: { num: Num; words: string }): JSX.Element {
  const w = () => worded(props.num, props.words);
  return (
    <p class="c2-say">
      <Show when={w().code}>{(c) => <><small>{c()}</small> </>}</Show>
      <Own t={w().text} />
      <Show when={w().unit}>{(u) => <>{u() === "%" ? "" : " "}<small><Own t={u()} /></small></>}</Show>
    </p>
  );
}

/** One of a few, its capsule sliding to the one chosen. */
export function Tabs(props: { label: string; names: readonly string[]; at: number; onAt: (i: number) => void }): JSX.Element {
  let box: HTMLDivElement | undefined;
  const key = (e: KeyboardEvent) => {
    const go = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!go) return;
    e.preventDefault();
    const to = (props.at + go + props.names.length) % props.names.length;
    props.onAt(to);
    (box?.querySelectorAll("button")[to] as HTMLElement | undefined)?.focus();
  };
  return (
    <div
      class="c2-tabs"
      role="radiogroup"
      aria-label={props.label}
      style={{ "--n": String(props.names.length), "--i": String(props.at) }}
      onKeyDown={key}
      ref={(e) => {
        box = e;
      }}
    >
      <i class="c2-thumb" aria-hidden="true" />
      <For each={props.names}>
        {(name, i) => (
          <button type="button" role="radio" aria-checked={props.at === i() ? "true" : "false"} tabindex={props.at === i() ? 0 : -1} onClick={() => props.onAt(i())}>
            {name}
          </button>
        )}
      </For>
    </div>
  );
}

/** Where a value stands between its range's lowest and highest. */
function Span(props: { num: Num; asked: boolean; low: number; high: number; value: number }): JSX.Element {
  const f = () => (props.high > props.low ? Math.max(0, Math.min(1, (props.value - props.low) / (props.high - props.low))) : 0.5);
  const at = (v: number) => reach(props.num, v, props.asked);
  const plain = (v: number) => said(bareOf(at(v)), v);
  return (
    <div class="c2-span" role="img" aria-label={t("assistant.card.lowHigh", { low: said(at(props.low), props.low), high: said(at(props.high), props.high) })} style={{ "--f": f().toFixed(4) }}>
      <span>
        <em>{t("assistant.card.low")}</em><b class="num">{plain(props.low)}</b>
      </span>
      <i />
      <span>
        <b class="num">{plain(props.high)}</b><em>{t("assistant.card.high")}</em>
      </span>
    </div>
  );
}

function Facts(props: { b: Of<"facts"> }): JSX.Element {
  return (
    <dl class="c2-facts" data-n={String(props.b.items.length)}>
      <For each={props.b.items}>
        {(f) => (
          <div>
            <dt><Own t={f.label} /></dt>
            <dd class="num" data-tone={f.tone || undefined}>
              <Own t={f.value} />
              <Show when={f.note}>
                <small><Own t={f.note} /></small>
              </Show>
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}

function Metrics(props: { b: Of<"metrics"> }): JSX.Element {
  return (
    <ul class="c2-metrics">
      <For each={props.b.items}>
        {(m) => {
          const pts = m.pts.length > MINI_MOST ? resample(m.pts, MINI_MOST) : m.pts;
          const s = scaleOf(pts, [0], 0, 0);
          return (
            <li class="c2-m">
              <span class="c2-ml"><Own t={m.label} /></span>
              <div class="c2-mv">
                <Figure num={m.num} class="is-mid" />
                <Show when={m.delta !== null}>
                  <Delta v={m.delta!} tone={toneOf(m.delta!, m.good)} words={m.num.unit === "%" ? t("assistant.card.points", { n: digits(m.delta!, Number.isInteger(m.delta!) ? 0 : 1) }) : pctWords(m.delta!)} />
                </Show>
              </div>
              <Show when={pts.length > 1}>
                <span class="c2-mini" aria-hidden="true">
                  <For each={pts}>
                    {(p, i) => (
                      <i class={{ "is-lit": i() === pts.length - 1 }}>
                        <b style={{ top: `${(100 * bar(p, s).top).toFixed(2)}%`, height: `${(100 * bar(p, s).height).toFixed(2)}%` }} />
                      </i>
                    )}
                  </For>
                </span>
              </Show>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

/** Options side by side, the pick on a raised column the whole way down. A figure it was picked by has its length under it. */
function Options(props: { b: Of<"options">; on: Ground }): JSX.Element {
  const b = () => props.b;
  const shown = createMemo(() => {
    const all = b().options.map((o, i) => ({ o, i }));
    if (!props.on.inline || all.length <= 3) return all;
    return [...all.filter((x) => x.i === b().best), ...all.filter((x) => x.i !== b().best)].slice(0, 3);
  });
  const lead = () => shown().findIndex((x) => x.i === b().best);
  /** What is said of the options shown, the pick's first. */
  const notes = createMemo(() => [...shown().filter((x) => x.i === b().best), ...shown().filter((x) => x.i !== b().best)].filter((x) => x.o.note.trim()));
  const lengths = createMemo(() => {
    if (!b().by) return null;
    const v = b().options.map((o) => looseNumber(o.values[b().by] ?? ""));
    const most = Math.max(...v.map((x) => x ?? 0));
    return v.every((x) => x !== null && x >= 0) && most > 0 ? v.map((x) => x! / most) : null;
  });
  // A currency every value of a row leads with is said once, by the row's name: the figures then stand alone.
  const code = (f: string): string => {
    const seen = new Set(shown().map((x) => /^([A-Z]{3})\s+(?=[\d-])/.exec(x.o.values[f] ?? "")?.[1] ?? ""));
    return seen.size === 1 ? [...seen][0]! : "";
  };
  return (
    <>
      <div class={{ "c2-opts": true, "is-many": shown().length > 3, "is-tagged": lead() >= 0 }} role="table" aria-label={props.on.title} style={{ "--n": String(shown().length), "--rows": String(b().fields.length) }}>
        <Show when={lead() >= 0}>
          <i class="c2-pick" aria-hidden="true" style={{ "--c": String(lead()) }} />
          <span class="c2-tag" aria-hidden="true" style={{ "--c": String(lead()) }}>
            <b><Own t={b().bestLabel} /></b>
          </span>
        </Show>
        <div role="row" class="c2-row is-head">
          <span role="columnheader" class="u-sr">
            {t("assistant.card.option")}
          </span>
          <For each={shown()}>
            {(x, k) => (
              <span role="columnheader" class={{ "is-best": x.i === b().best }} style={{ "--c": String(k()) }}>
                <Show when={x.i === b().best}>
                  <span class="u-sr">{labelled(b().bestLabel, "")}</span>
                </Show>
                <Own t={x.o.name} />
              </span>
            )}
          </For>
        </div>
        <For each={b().fields}>
          {(f, r) => (
            <div role="row" class="c2-row" style={{ "--r": String(r()) }}>
              <span role="rowheader">
                <bdi>
                  {f}
                  <Show when={code(f)}>{(c) => <small>{c()}</small>}</Show>
                </bdi>
              </span>
              <For each={shown()}>
                {(x, k) => (
                  <span role="cell" class={{ num: true, "is-best": x.i === b().best }} style={{ "--c": String(k()) }}>
                    <Own t={(code(f) ? x.o.values[f]!.slice(code(f).length).trim() : x.o.values[f]) || "\u2013"} />
                    <Show when={f === b().by && lengths()}>
                      <i class="c2-len" aria-hidden="true">
                        <b style={{ width: `${(100 * lengths()![x.i]!).toFixed(1)}%` }} />
                      </i>
                    </Show>
                  </span>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
      <Show when={notes().length}>
        <ul class="c2-notes">
          <For each={notes()}>
            {(x) => (
              <li>
                <b><Own t={x.o.name} /></b> <Own t={x.o.note} />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <More n={b().options.length - shown().length} />
    </>
  );
}

function More(props: { n: number }): JSX.Element {
  return (
    <Show when={props.n > 0}>
      <p class="c2-more num"><bdi>{t("assistant.card.nMore", { n: props.n })}</bdi></p>
    </Show>
  );
}

/** A whole and what it is made of. Pointing at a part, on the ring, the bar or its row, puts its own figure in the lead. */
function Parts(props: { b: Of<"parts">; on: Ground }): JSX.Element {
  const b = () => props.b;
  const [at, setAt] = createSignal<number | null>(null);
  /** Expanded, the list names every part of "Other"; the ring keeps it one, and each of its rows lights it. */
  const rows = createMemo(() => b().items.flatMap((p, i) => (!props.on.inline && p.parts.length ? p.parts.map((q) => ({ ...q, hue: p.hue, i, n: 0 })) : [{ label: p.label, value: p.value, share: p.share, hue: p.hue, i, n: p.parts.length }])));
  const slices = createMemo(() => ring(b().items.map((i) => i.share), 54, 74));
  const now = () => (at() === null ? null : (b().items[at()!] ?? null));
  const value = () => now()?.value ?? b().total.value;
  const bare = () => bareOf(b().total);
  const lead = () => (
    <div class="c2-lead">
      <span class="c2-beside"><Own t={now()?.label ?? b().label} /></span>
      <Figure num={b().total} value={value()} class="is-hero" />
    </div>
  );
  return (
    <section class={{ "c2-parts": true, [`is-${b().kind}`]: true, "is-on": at() !== null }} onPointerLeave={() => setAt(null)}>
      <Show
        when={b().kind === "ring"}
        fallback={
          <>
            {lead()}
            <div class="c2-stack" aria-hidden="true">
              <For each={b().items}>{(p, i) => <Show when={p.share > 0}><i class={{ "is-lit": at() === i() }} data-hue={p.hue} style={{ "flex-grow": p.share.toFixed(3) }} onPointerEnter={() => setAt(i())} /></Show>}</For>
            </div>
          </>
        }
      >
        <div class="c2-ring">
          <svg viewBox="-75 -75 150 150" aria-hidden="true">
            <Show when={!b().items.some((i) => i.share > 0)}>
              <circle class="c2-track" r="64" />
            </Show>
            <For each={slices()}>{(d, i) => <path d={d} class={{ "is-lit": at() === i() }} data-hue={b().items[i()]!.hue} onPointerEnter={() => setAt(i())} />}</For>
          </svg>
          <div class="c2-hub">
            <span class="c2-beside"><Own t={now()?.label ?? b().label} /></span>
            <Figure num={bare()} value={value()} class="is-mid" />
            <span class="c2-hub-u">{now() ? shareWords(now()!.share) : signOf(b().total.currency).code || b().total.unit}</span>
          </div>
        </div>
      </Show>
      <ul class="c2-key">
        <For each={rows()}>
          {(p) => (
            <li class={{ "is-lit": at() === p.i }} data-hue={p.hue} tabindex="0" onPointerEnter={() => setAt(p.i)} onFocus={() => setAt(p.i)} onBlur={() => setAt(null)}>
              <i aria-hidden="true" />
              <span>
                <Own t={p.label} />
                <Show when={p.n}>
                  <small><bdi>{t("assistant.card.nParts", { n: p.n })}</bdi></small>
                </Show>
              </span>
              <b class="num">{said(bare(), p.value)}</b>
              <em class="num">{shareWords(p.share)}</em>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}

function Tick(props: { done: boolean }): JSX.Element {
  return (
    <span class={{ "c2-tick": true, "is-done": props.done }} aria-hidden="true">
      <Show when={props.done}>
        <Ic i="i-check" class="ic s" />
      </Show>
    </span>
  );
}

/** The most steps marked one by one; a longer way is one bar. */
const MARKS_MOST = 16;

/** How many are done, as one bar. */
function Whole(props: { done: number; n: number }): JSX.Element {
  return (
    <div class="c2-prog is-whole" role="progressbar" aria-valuemin={0} aria-valuemax={props.n} aria-valuenow={props.done} aria-label={t("assistant.card.doneOf", { done: props.done, n: props.n })} style={{ "--f": (props.done / Math.max(1, props.n)).toFixed(4) }}>
      <i />
      <span class="num" aria-hidden="true"><bdi>{t("chat.doneOf", { done: props.done, n: props.n })}</bdi></span>
    </div>
  );
}

function Steps(props: { b: Of<"steps">; on: Ground }): JSX.Element {
  const b = () => props.b;
  const n = () => b().steps.length;
  const done = () => b().steps.filter((s) => s.state === "done").length;
  const shown = () => {
    const all = b().steps.map((s, i) => ({ s, i }));
    if (!props.on.inline || n() <= INLINE) return all;
    const start = Math.max(0, Math.min(b().now - 2, n() - INLINE));
    return all.slice(start, start + INLINE);
  };
  return (
    <section class="c2-steps">
      <Show when={n() <= MARKS_MOST} fallback={<Whole done={done()} n={n()} />}>
        <div class="c2-prog" role="progressbar" aria-valuemin={0} aria-valuemax={n()} aria-valuenow={done()} aria-label={t("assistant.card.doneOf", { done: done(), n: n() })}>
          <For each={b().steps}>{(s) => <i class={s.state && `is-${s.state}`} />}</For>
          <span class="num" aria-hidden="true"><bdi>{t("chat.doneOf", { done: done(), n: n() })}</bdi></span>
        </div>
      </Show>
      <ol>
        <For each={shown()}>
          {(x) => (
            <li class={x.s.state && `is-${x.s.state}`} aria-current={x.s.state === "now" ? "step" : undefined}>
              <Tick done={x.s.state === "done"} />
              <span class="c2-t">
                <Show when={x.s.state === "done"}>
                  <span class="u-sr">{labelled(t("assistant.card.done"), "")}</span>
                </Show>
                <Own t={x.s.text} />
                <Show when={x.s.note}>
                  <small><Own t={x.s.note} /></small>
                </Show>
              </span>
              <span class="c2-v num"><Own t={x.s.when} /></span>
            </li>
          )}
        </For>
      </ol>
      <More n={n() - shown().length} />
    </section>
  );
}

/** A list, or a checklist as it stands: read, never pressed, until a press on it is kept (`cards.action`). */
function Items(props: { b: Of<"items">; on: Ground }): JSX.Element {
  const n = () => props.b.items.length;
  const done = () => props.b.items.filter((x) => x.done).length;
  const shown = () => (props.on.inline && n() > INLINE + 1 ? props.b.items.slice(0, INLINE) : props.b.items);
  return (
    <section class={{ "c2-items": true, "is-check": props.b.check }}>
      <Show when={props.b.check && n() > 0}>
        <Whole done={done()} n={n()} />
      </Show>
      <ul>
        <For each={shown()}>
          {(it) => (
            <li class={{ "c2-it": true, "is-done": props.b.check && it.done }}>
              <Show when={props.b.check}>
                <Tick done={it.done} />
              </Show>
              <span class="c2-t">
                <Show when={props.b.check && it.done}>
                  <span class="u-sr">{labelled(t("assistant.card.done"), "")}</span>
                </Show>
                <span class="c2-w"><Own t={it.text} /></span>
                <Show when={it.note}>
                  <small><Own t={it.note} /></small>
                </Show>
              </span>
              <Show when={it.value}>
                <span class="c2-v num"><Own t={it.value} /></span>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <More n={n() - shown().length} />
    </section>
  );
}

/** From one place to another, and how far along. */
function Route(props: { b: Of<"route"> }): JSX.Element {
  const end = (s: Of<"route">["from"], last: boolean) => (
    <div class={{ "c2-stop": true, "is-last": last }}>
      <b class={{ "is-long": (s.code || s.name).length > 4 }}><Own t={s.code || s.name} /></b>
      <Show when={s.code && s.name}>
        <span><Own t={s.name} /></span>
      </Show>
      <Show when={s.time}>
        <time class="num"><Own t={s.time} /></time>
      </Show>
      <Show when={s.note}>
        <small><Own t={s.note} /></small>
      </Show>
    </div>
  );
  return (
    <div class="c2-route" style={{ "--f": props.b.done.toFixed(4) }}>
      {end(props.b.from, false)}
      <div class="c2-way" role="img" aria-label={t("assistant.card.way", { n: Math.round(props.b.done * 100) })}>
        <i />
        <span class="num"><Own t={props.b.via} /></span>
      </div>
      {end(props.b.to, true)}
    </div>
  );
}

/** A question and how it stands: each answer's share fills its own row, the one picked marked. Read, never pressed, until
 *  a press on it is kept (`cards.action`). */
function Choice(props: { b: Of<"choice">; on: Ground }): JSX.Element {
  const all = () => props.b.options.reduce((s, o) => s + o.votes, 0) || 1;
  return (
    <ul class="c2-choice">
      <For each={props.b.options}>
        {(o) => (
          <li class={{ "is-picked": props.b.picked === o.id }} style={{ "--f": (o.votes / all()).toFixed(4) }}>
            <i aria-hidden="true" />
            <span class="c2-t">
              <Own t={o.label} />
              <Show when={o.note}>
                <small><Own t={o.note} /></small>
              </Show>
            </span>
            <Show when={props.b.picked === o.id}>
              <span class="u-sr">{t("assistant.card.picked")}</span>
              <Tick done />
            </Show>
            <span class="c2-v num">{digits(o.votes, 0)}</span>
          </li>
        )}
      </For>
    </ul>
  );
}
