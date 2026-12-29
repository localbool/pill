// Usage (`#/usage`, `#/usage/<range>`; UNIFIED_SPEC 7.13, slice S11): what the swarm's turns would cost at API list
// prices, over a range. One wide page on the one geometry: a column of at most 1200px, every head, row of controls and
// first cell on its start edge, and the bar's "Share", the chart's key and every table's last column on its end edge.
// Top to bottom: the range; the figure, what it counts and its state word, and the five stats; a note while a model
// has no price; "Over time" with "Group by", "Measure" and the table; the breakdown "Group by" names, one at a time;
// "Rhythm"; and "Settings", the two settings that shape these figures with a way to each. The address names the range
// and a change of range replaces it, so Back never walks through ranges; the grouping, the measure and the table are
// the screen's own, kept while the member stays and on a step back. On the phone Usage is a root under the dock's
// "More": no Back, its name on the page's edge, and "Share card" at the bar's end. Drawn from the hub's one reply
// (`usageStore.ts`) and followed live.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { BreakdownRow, UsageGroup, UsageRangeName, UsageView } from "@pill/sync";
import { dimName } from "@pill/sync";
import { Btn, Empty, Facts, Fail, IconBtn, List, Menu, Note, Page, Row, Sec, Seg, Skeleton, Toggle } from "../kit";
import { useModel } from "../model";
import { USAGE_RANGES, go, lastTraversalAt, phone } from "../route";
import { ScreenTrail } from "../shell/ScreenTrail";
import { shownScreen } from "../shell/shownPlace";
import { status, useRows } from "../sync";
import { mode } from "../theme";
import { iso, str } from "../ui";
import { UsageChart } from "./UsageChart";
import type { Bucket, NamedLane } from "./UsageChart";
import { UsageLedger } from "./UsageLedger";
import type { BreakdownPart } from "./UsageLedger";
import { UsageRhythm, rhythmFacts } from "./UsageRhythm";
import { UsageShares } from "./UsageShares";
import { ShareCard } from "./ShareCard";
import type { ShareData } from "./ShareCard";
import { GROUP_BY, MANY, RANGE_LABEL, RANGE_WORDS, REST, cap, harnessName, lanesOf, money, neverUsed, openingMetric, pct, pricesAddress, providerName, splitMoney, statsOf, tok, rankTones, breakdownRows, openingChoices, zoneWords, dateLocale } from "./price";
import type { Choices, UsageBy } from "./price";
import { useUsage } from "./usageStore";
import { centLanes, reconcileRows, toCents } from "./cents";
import { projectWords } from "./projects";
import "../design/usage2.css";
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";
import { Within, asPart } from "../settings/Within";
import { factComma, semicolon } from "../settings/commas";
import { noteAfter } from "../i18n/join";

const PRICES = "#/settings/models/prices";
const GENERAL = "#/settings/general";
const RANGES = () => USAGE_RANGES.map((r) => ({ value: r, name: RANGE_LABEL[r] ?? r }));
const MEASURES = (): ReadonlyArray<{ value: "usd" | "tokens"; name: string }> => [
  { value: "usd", name: t("usage.usage.apiValue") },
  { value: "tokens", name: t("usage.usage.tokens") },
];

/** The screen's own choices (the address names the range alone): kept while the member stays and on a step back. */
/** What the last visit left with, for a step back to it; any other way in starts afresh. */
let leftWith: Choices | null = null;

/** A bucket's names, in the view's zone: under its bar, and in the key and the table. */
function bucketOf(view: UsageView, i: number): Bucket {
  const tz = view.tz || "UTC";
  const at = view.range.starts[i] ?? view.range.from;
  const f = (at: number, o: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString(dateLocale(), { ...o, timeZone: tz }).replace("Sept", "Sep");
  const part = view.range.partialLast && i === view.range.buckets - 1;
  const day = (at: number) => f(at, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  const date = (at: number) => f(at, { day: "numeric", month: "short" });
  if (view.range.grain === "hour") {
    const clock = f(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return { tick: clock, long: t("usage.usage.dayAt", { day: day(at), clock }), part };
  }
  if (view.range.grain === "day") return { tick: date(at), long: day(at), part };
  const next = view.range.starts[i + 1];
  const end = Math.min(next !== undefined ? next - 1 : view.range.to - 1, view.asOf);
  return { tick: date(at), long: date(end) === date(at) ? day(at) : t("usage.usage.dateToDate", { from: date(at), to: date(end) }), part };
}

export function Usage(): JSX.Element {
  const m = useModel();
  const roles = useRows("role", () => ({ kind: "role" }));
  const members = useRows("member", () => ({ kind: "member" }));
  const compartments = useRows("compartment", () => ({ kind: "compartment" }));
  const range = () => {
    const s = shownScreen();
    const r = s.kind === "usage" ? s.range : undefined;
    return (r && USAGE_RANGES.includes(r) ? r : "30d") as UsageRangeName;
  };
  // The router stamps a step through the history before it puts the screen up (`lastTraversalAt`): a listener of this
  // screen's own would hear the popstate only after the screen it lands on was drawn, and read the step as no step.
  const opening = openingChoices(leftWith, lastTraversalAt(), Date.now());
  leftWith = null;
  const [by, setBy] = createSignal<UsageBy>(opening.by);
  const [picked, setPicked] = createSignal<"usd" | "tokens" | null>(opening.picked);
  const [asTable, setAsTable] = createSignal(opening.table);
  onCleanup(() => (leftWith = { by: by(), picked: picked(), table: asTable() }));
  const u = useUsage(range, () => by() as UsageGroup);
  const measure = () => picked() ?? openingMetric(u.view());
  // What the view on show is of: its own range and grouping, which are the ones asked for once its reply has come.
  // While a new one is read the last view stays on show, named as what it is (P1-1).
  const shownRange = () => u.view()?.range.name ?? range();
  const shownBy = (): UsageBy => {
    const g = u.view()?.groupBy;
    return g && isByGroup(g) ? g : by();
  };
  const words = () => RANGE_WORDS[shownRange()] ?? "";
  const [sharing, setSharing] = createSignal(false);

  const name = (group: UsageGroup, id: number | string): string => {
    const v = u.view();
    if (!v) return "";
    if (id === "other") return isByGroup(group) ? REST[group] : t("usage.usage.other");
    const raw = dimName(v, group, id);
    if (group === "harness") return harnessName(raw === String(id) ? "" : raw);
    if (group === "provider") return providerName(raw);
    // Work outside projects under a compartment's project is kept as the compartment's.
    if (group === "project")
      return projectWords(
        raw,
        m.projects().map((p) => ({ id: str(p.id), name: str(p.name) })),
        compartments().map((r) => ({ id: str(r.id), name: str(r.name) })),
      );
    if (group === "role") return str(roles().find((r) => r.id === raw)?.name) || raw || t("usage.usage.noRole");
    // Work of no thread, or of none towards an outcome: `dimName` says so in English.
    if (group === "thread" && raw === "No thread") return t("usage.usage.noThread");
    if (group === "outcome" && raw === "No outcome") return t("usage.usage.noOutcome");
    return raw;
  };

  /** The figure's cents: the hub's own total, rounded once, whatever the grouping on show (UX-13), so changing Group by
   * never moves the figure or says it again. */
  const totalCents = createMemo(() => (u.view() ? toCents(u.view()!.totals.usd) : 0));
  /** The breakdown on show, its values shared out of those cents: the one total the figure, the stats, Share, the
   * chart's key and the breakdown's foot all say. */
  const cent = createMemo(() => {
    const v = u.view();
    if (!v) return { rows: [] as BreakdownRow[], total: 0 };
    return reconcileRows(v.breakdown[shownBy()] ?? [], totalCents());
  });
  /** The view with its total in those cents, for the stats beside the figure. */
  const centView = (v: UsageView): UsageView => ({ ...v, totals: { ...v.totals, usd: cent().total } });
  const lanes = createMemo((): NamedLane[] => {
    const v = u.view();
    if (!v) return [];
    const g = shownBy();
    const drawn = lanesOf(v.series[measure()], v.range.buckets).map((l) => ({
      ...l,
      name: l.key !== "other" ? name(g, l.key) : l.keys.length === 1 && l.keys[0] !== "other" ? name(g, l.keys[0]!) : REST[g],
    }));
    // In value, each lane's total is the breakdown's own cents, so the key adds up to the figure at the top.
    return measure() === "usd" ? centLanes(drawn, cent().rows, cent().total) : drawn;
  });
  const buckets = createMemo(() => {
    const v = u.view();
    return v ? Array.from({ length: v.range.buckets }, (_, i) => bucketOf(v, i)) : [];
  });
  /** Every group's series summed: each bucket's value and tokens. */
  const across = createMemo(() => {
    const v = u.view();
    if (!v) return { usd: [] as number[], tokens: [] as number[] };
    const sum = (of: Record<string, number[]>) => Array.from({ length: v.range.buckets }, (_, i) => Object.values(of).reduce((t, s) => t + (s[i] ?? 0), 0));
    return { usd: sum(v.series.usd), tokens: sum(v.series.tokens) };
  });
  /** For all time: the day usage began, and the weeks since. */
  const since = () => {
    const v = u.view();
    if (!v || shownRange() !== "all") return undefined;
    const i = across().tokens.findIndex((t) => t > 0);
    const at = v.range.starts[Math.max(0, i)] ?? v.range.from;
    return { day: new Date(at).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: v.tz || "UTC" }), weeks: (v.asOf - at) / (7 * 86_400_000) };
  };
  const stats = createMemo(() => (u.view() ? statsOf(centView(u.view()!), shownRange(), since()) : []));
  const facts = createMemo(() =>
    u.view()
      ? rhythmFacts(
          u.view()!,
          { ...across(), long: buckets().map((b) => b.long) },
          words(),
        )
      : [],
  );
  // The breakdown's swatches follow its own order (value, then tokens), never the measure the chart is in.
  const partTones = createMemo(() => {
    const v = u.view();
    return v ? rankTones(breakdownRows(v.breakdown[shownBy()]).map((r) => r[0])) : new Map<number, number>();
  });
  const part = (id: number): BreakdownPart => {
    const v = u.view()!;
    const g = shownBy();
    const est = g === "model" ? v.estimated.find((e) => e.model === id) : undefined;
    return { id, name: name(g, id), tone: partTones().get(id) ?? 4, estimatedAs: est ? est.asName || est.as : null };
  };

  // The state word: the line down, a history still coming in, or the hub answering and the view following it.
  const offline = () => status()?.line !== "open";
  const updated = () => new Date(u.updated()).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" });
  const state = () => {
    const v = u.view();
    if (!v) return "";
    if (offline()) return t("usage.usage.offlineUpdated", { updated: updated() });
    if (v.importing.length) return t("usage.usage.importingHistory", { importing: v.importing.map((p) => `${harnessName(p.harness)}${factComma()}${pct(p.total > 0 ? p.done / p.total : 0)}`).join(semicolon()) });
    return u.live() ? t("usage.usage.live") : "";
  };

  // Said to a screen reader: a change of range once, with its words; a tick at most once in ten seconds.
  const [said, setSaid] = createSignal("");
  let saidValue = "";
  let saidAt = 0;
  let toldRange = range();
  createEffect(
    () => [range(), u.view()] as const,
    ([r, v]) => {
      if (!v || v.range.name !== r || r === toldRange) return;
      toldRange = r;
      saidValue = money(cent().total);
      saidAt = Date.now();
      setSaid(t("usage.usage.apiListValue", { saidValue, words: RANGE_WORDS[r] ?? "" }));
    },
  );
  const say = setInterval(() => {
    const v = u.view();
    if (!v || Date.now() - saidAt < 10_000) return;
    const now = money(cent().total);
    if (now === saidValue) return;
    saidValue = now;
    saidAt = Date.now();
    setSaid(t("usage.usage.apiListValue2", { now }));
  }, 2_000);
  onCleanup(() => clearInterval(say));

  // A tick flashes the figure once; reduced motion keeps it still (usage2.css).
  let fig: HTMLElement | undefined;
  createEffect(u.ticked, (at) => {
    if (!at || !fig) return;
    fig.classList.remove("tick");
    void fig.offsetWidth;
    fig.classList.add("tick");
  });

  /** The share card's handle: this device's member, else the owner, else the first. */
  const handle = () => {
    const all = members();
    const me = status()?.member;
    const row = (me ? all.find((x) => x.id === me) : undefined) ?? all.find((x) => x.role === "owner") ?? all[0];
    return str(row?.name);
  };
  const share = (): ShareData => {
    const v = u.view()!;
    const b = buckets();
    const total = cent().total;
    const fed = v.totals.input + v.totals.cacheRead + v.totals.cacheWriteShort + v.totals.cacheWriteLong;
    return {
      usd: total,
      range: cap(words()),
      handle: handle(),
      top: reconcileRows(v.breakdown.model, totalCents()).rows
        .filter((r) => r[6] > 0)
        .sort((a, c) => c[6] - a[6])
        .slice(0, 3)
        .map((r) => ({ name: name("model", r[0]), share: total > 0 ? r[6] / total : 0, tone: 1 })),
      series: [{ tone: 1, values: across().usd }],
      first: b[0]?.tick ?? "",
      last: b[b.length - 1]?.tick ?? "",
      tokens: v.totals.input + v.totals.output + v.totals.cacheRead + v.totals.cacheWriteShort + v.totals.cacheWriteLong,
      cacheShare: fed > 0 ? v.totals.cacheRead / fed : 0,
      perDay: total / Math.max(1, shownRange() === "24h" ? 24 : Math.ceil((Math.min(v.asOf, v.range.to) - v.range.from) / 86_400_000)),
      per: shownRange() === "24h" ? t("usage.usage.hour") : t("usage.usage.day"),
      streak: v.rhythm.streak,
    };
  };
  const canShare = () => !!u.view() && !neverUsed(u.view()!);

  const goRange = (r: string) => go({ project: null, screen: { kind: "usage", range: r } }, { replace: true });

  /** The view on show, inside the parts drawn only once there is one. */
  const V = (): UsageView => u.view()!;

  const settings = () => {
    const prices = () => t("usage.usage.listPrices", { date: new Date(`${V().pricesAsOf}T00:00:00Z`).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) });
    const zone = () => zoneWords(V().tz);
    const note = () => (V().tzApprox ? t("usage.usage.readHoursNearestHour") : "");
    return (
      <Show
        when={phone()}
        fallback={
          <Sec title={t("usage.usage.settings")} id="uu-set" class="uu-set">
            <Facts
              facts={[
                {
                  k: t("usage.usage.modelPrices"),
                  v: (
                    <>
                      {noteAfter(prices(), "")}
                      <a class="uu-link" href={PRICES}>
                        {t("usage.usage.setPrices")}
                      </a>
                    </>
                  ),
                },
                {
                  k: t("usage.usage.daysBegin"),
                  v: (
                    <>
                      {noteAfter(zone(), "")}
                      <a class="uu-link" href={GENERAL}>
                        {t("usage.usage.change")}
                      </a>
                    </>
                  ),
                  ...(note() ? { help: note() } : {}),
                },
              ]}
            />
          </Sec>
        }
      >
        <Sec title={t("usage.usage.settings")} id="uu-set">
          <List label={t("usage.usage.settings")}>
            <li>
              <Row name={t("usage.usage.modelPrices")} second={prices()} href={PRICES} chevron />
            </li>
            <li>
              {/* A row's second line is one line: where the note takes it, the zone goes up beside the name. */}
              <Row name={note() ? t("usage.usage.daysBegin2", { zone: zone() }) : t("usage.usage.daysBegin")} second={note() || zone()} href={GENERAL} chevron />
            </li>
          </List>
        </Sec>
      </Show>
    );
  };

  /** What is left out of the figure, or priced as another model for now, and the one way to mend it. */
  const bare = () => V().unpriced.filter((x) => x.tokens > 0);
  const near = () => V().estimated.filter((e) => (V().breakdown.model.find((r) => r[0] === e.model)?.[6] ?? 0) > 0);
  const priceNote = () => {
    const whole = (s: string) => <span class="uu-nb">{s}</span>;
    const list = (names: string[]) => names.flatMap((n, i) => (i ? [t("usage.usage.listComma"), whole(n)] : [whole(n)]));
    return (
      <Show when={bare().length || near().length}>
      <div class="uu-notes">
        <Note>
          <bdi>
            <Show when={bare().length}>
              {list(bare().map((x) => name("model", x.model)))}
              {" "}
              {t(bare().length > 1 ? "usage.usage.noPriceYet.many" : "usage.usage.noPriceYet.one", { tok: tok(bare().reduce((sum, x) => sum + x.tokens, 0)) })}{" "}
            </Show>
            <For each={near()}>
              {(e) => (
                <>
                  <Within words={t("usage.usage.pricedAsForNow", { name: asPart(name("model", e.model)), as: asPart(e.asName || e.as) })} draw={whole} />{" "}
                </>
              )}
            </For>
            <a class="uu-link" href={pricesAddress(bare())}>
              {t("usage.usage.setPricesSettings")}
            </a>
          </bdi>
        </Note>
      </div>
      </Show>
    );
  };

  // The phone's two rows under the plot: "Measure", which opens a menu of the two, and "Show as a table". As a table
  // the two rows stand over it, so the switch stays under the thumb while the chart gives way (the order is the
  // stylesheet's: the rows never move, the chart does).
  const phoneView = () => (
    <List class="uu-view" label={t("usage.usage.view")}>
      <li>
        <Menu
          label={t("usage.usage.measure")}
          triggerClass="u-row uu-measure"
          trigger={
            <>
              <span class="u-row-t">
                <span class="u-row-n">{t("usage.usage.measure")}</span>
              </span>
              <span class="u-row-e">{MEASURES().find((x) => x.value === measure())?.name}</span>
            </>
          }
          items={MEASURES().map((x) => ({ value: x.value, label: x.name, checked: x.value === measure() }))}
          onSelect={(x) => setPicked(x === "tokens" ? "tokens" : "usd")}
        />
      </li>
      <li>
        <Toggle label={t("usage.usage.showTable")} checked={asTable()} onChange={(on) => setAsTable(on)} />
      </li>
    </List>
  );

  // While a new range or grouping is read, what depends on it stays, quieter, and says it waits.
  const waits = () => (u.pending() ? { "aria-busy": "true" as const, "data-pending": "" } : {});

  const body = () => (
    <>
      <div class="uu-range">
        <Seg label={t("usage.usage.range")} value={range() as string} options={RANGES()} onChange={goRange} />
      </div>
      {/* A range or grouping that did not load: said here, under the controls that can switch back (P1-1). */}
      <Show when={u.failed()}>
        <div class="uu-notes">
          <Fail text={t("usage.usage.usageDidNotLoadCheck")} onRetry={() => u.retry()} />
        </div>
      </Show>
      <div class="uu-lead" {...waits()}>
        <div class="uu-fig">
          <p class="uu-num" ref={(el) => (fig = el)}>
            <Show when={V().totals.estimatedUsd > 0}>
              <span class="u-sr">{t("usage.usage.about")}{" "}</span>
              <span aria-hidden="true">≈ </span>
            </Show>
            {splitMoney(cent().total)[0]}
            <span class="uu-cents">{splitMoney(cent().total)[1]}</span>
          </p>
          <p class="uu-what">{t("usage.usage.apiListValue3", { words: words() })}</p>
          <Show when={state()}>
            <p class="uu-state">{state()}</p>
          </Show>
        </div>
        <Show when={!phone()}>
          <dl class="uu-stats">
            <For each={stats()}>
              {(s) => (
                <div>
                  <dt>{s.name}</dt>
                  <dd class="uu-v">{iso(s.value)}</dd>
                  <dd class="uu-s">{iso(s.second)}</dd>
                </div>
              )}
            </For>
          </dl>
        </Show>
      </div>
      {priceNote()}
      <section class="u-sec uu-time" aria-labelledby="uu-ot" data-table={asTable() ? "" : undefined}>
        <h2 id="uu-ot">{t("usage.usage.overTime")}</h2>
        <div class="uu-by">
          <Seg label={t("usage.usage.group")} value={by()} options={GROUP_BY} onChange={(g) => setBy(g)} />
          <Show when={!phone()}>
            <Seg label={t("usage.usage.measure")} value={measure()} options={MEASURES()} onChange={(x) => setPicked(x)} />
            <Btn aria-controls="uu-over" onClick={() => setAsTable(!asTable())}>
              {asTable() ? t("usage.usage.viewChart") : t("usage.usage.viewTable")}
            </Btn>
          </Show>
        </div>
        <div class="uu-overw" id="uu-over" {...waits()}>
          <UsageChart
            lanes={lanes()}
            buckets={buckets()}
            measure={measure()}
            label={t(measure() === "tokens" ? "usage.usage.tokensBy" : "usage.usage.valueBy", { group: GROUP_BY.find((g) => g.value === shownBy())!.name.toLowerCase(), words: words() })}
            step={V().range.grain}
            head={cap(words())}
            table={asTable()}
            phone={phone()}
          />
        </div>
        <Show when={phone()}>{phoneView()}</Show>
      </section>
      <Show when={phone()}>
        <Sec title={t("usage.usage.totals")} id="uu-tot">
          <div class="uu-totals">
            <List label={t("usage.usage.totals")}>
              <For each={stats()}>
                {(s) => (
                  <li>
                    <Row name={s.name} second={s.second} trail={s.value} />
                  </li>
                )}
              </For>
            </List>
          </div>
        </Sec>
      </Show>
      <section class="u-sec uu-parts" aria-labelledby="uu-bd" {...waits()}>
        <h2 id="uu-bd">{MANY[shownBy()]}</h2>
        <Show
          when={phone()}
          fallback={<UsageLedger rows={cent().rows} head={GROUP_BY.find((g) => g.value === shownBy())!.name} label={`${MANY[shownBy()]}${factComma()}${words()}`} total={cent().total} part={part} />}
        >
          <UsageShares rows={cent().rows} label={`${MANY[shownBy()]}${factComma()}${words()}`} total={cent().total} part={part} />
        </Show>
      </section>
      <Sec title={t("usage.usage.rhythm")} id="uu-rh">
        <UsageRhythm view={V()} facts={facts()} phone={phone()} />
      </Sec>
      {settings()}
      <ShareCard open={sharing()} onClose={() => setSharing(false)} data={share()} mode={mode() === "paper" ? "paper" : "ink"} file={`pill-usage-${shownRange()}`} range={words()} />
    </>
  );

  return (
    <div class="main uu-host">
      <Page
        title={t("usage.usage.usage")}
        layout="wide"
        class="uu"
        trail={<ScreenTrail />}
        tools={
          <Show when={canShare()}>
            <Show when={phone()} fallback={<Btn icon="i-upl" aria-haspopup="dialog" onClick={() => setSharing(true)}>{t("usage.usage.share")}</Btn>}>
              <IconBtn icon="i-upl" label={t("usage.usage.shareCard")} aria-haspopup="dialog" onClick={() => setSharing(true)} />
            </Show>
          </Show>
        }
      >
        <Show
          when={u.view()}
          fallback={
            <Show when={u.failed()} fallback={<Skeleton lines={6} />}>
              <Fail text={t("usage.usage.usageDidNotLoadCheck")} onRetry={() => u.retry()} />
            </Show>
          }
        >
          <Show
            when={!neverUsed(V())}
            fallback={
              <>
                <Empty icon="i-chart" title={t("usage.usage.noUsageYet")} text={t("usage.usage.whatAgentsUseShowsHere")} />
                {settings()}
              </>
            }
          >
            {body()}
          </Show>
        </Show>
        <p class="u-sr" role="status" aria-live="polite">
          {said()}
        </p>
      </Page>
    </div>
  );
}

const isByGroup = (g: UsageGroup): g is UsageBy => g === "model" || g === "project" || g === "role" || g === "harness";
