// Live usage ticks applied on the client: the hub writes a view, the tick
// that followed it and the fresh read after it (`usage-ticks.json`, from
// `crates/hub/src/usage/tests.rs`); the tick applied to the view must come
// to the fresh read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { UsageFilter, UsageTickFrame } from "../src/frames.js";
import { applyTick, cloneView, dimName, GROUPS, rateFor, readFromEvents, UsageFollower, type PriceRow, type UsageView } from "../src/usage.js";
import { PILL } from "./hub.js";

interface Case {
  name: string;
  filter: UsageFilter;
  before: UsageView;
  tick: Omit<UsageTickFrame, "t">;
  after: UsageView;
}

const CASES: Case[] = JSON.parse(readFileSync(resolve(PILL, "client/sync/test/usage-ticks.json"), "utf8"));
/** A cent for each value rounded on the way. */
const CENTS = 0.011 * 8;

function near(actual: number, expected: number, what: string) {
  assert.ok(Math.abs(actual - expected) <= CENTS, `${what}: ${actual}, the hub read ${expected}`);
}

test("the fixture holds every case", () => {
  assert.equal(CASES.length, 3);
  for (const c of CASES) assert.ok(c.tick.deltas.length > 0, c.name);
});

for (const c of CASES) {
  test(`a tick brings the view to the fresh read: ${c.name}`, () => {
    const view = cloneView(c.before);
    assert.equal(applyTick(view, c.tick, c.filter), "applied");
    const { after } = c;
    assert.equal(view.watermark, after.watermark);
    for (const key of ["events", "input", "output", "reasoning", "cacheRead", "cacheWriteShort", "cacheWriteLong", "genMs", "unpricedTokens"] as const)
      assert.equal(view.totals[key], after.totals[key], `totals.${key}`);
    near(view.totals.usd, after.totals.usd, "totals.usd");
    near(view.totals.usdSaved, after.totals.usdSaved, "totals.usdSaved");
    for (const group of GROUPS) {
      const mine = new Map(view.breakdown[group].map((r) => [r[0], r]));
      assert.equal(mine.size, after.breakdown[group].length, `${group} rows`);
      for (const row of after.breakdown[group]) {
        const held = mine.get(row[0]);
        assert.ok(held, `${group} ${row[0]}`);
        assert.deepEqual(held.slice(1, 6), row.slice(1, 6), `${group} ${row[0]} counts`);
        near(held[6], row[6], `${group} ${row[0]} usd`);
        assert.equal(held[7], row[7], `${group} ${row[0]} unpriced`);
      }
      // Highest value first, as the hub ranks them.
      assert.deepEqual(view.breakdown[group].map((r) => r[0]), after.breakdown[group].map((r) => r[0]), `${group} order`);
    }
    assert.deepEqual(Object.keys(view.series.tokens).sort(), Object.keys(after.series.tokens).sort());
    assert.deepEqual(Object.keys(view.series.usd).sort(), Object.keys(after.series.usd).sort());
    for (const key of Object.keys(after.series.tokens)) assert.deepEqual(view.series.tokens[key], after.series.tokens[key], `series ${key} tokens`);
    for (const key of Object.keys(after.series.usd)) after.series.usd[key]!.forEach((usd, i) => near(view.series.usd[key]![i]!, usd, `series ${key}[${i}]`));
    assert.deepEqual(view.rhythm.days, after.rhythm.days);
    after.rhythm.usd.forEach((usd, i) => near(view.rhythm.usd[i]!, usd, `rhythm[${i}]`));
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) near(view.categoryUsd[key], after.categoryUsd[key], `categoryUsd.${key}`);
    assert.deepEqual(view.unpriced.map((u) => [u.model, u.tokens]).sort(), after.unpriced.map((u) => [u.model, u.tokens]).sort());
  });
}

test("a tick lands in each measure's own series when the two rank their groups apart", () => {
  const c = CASES[0]!;
  const delta = c.tick.deltas.find((d) => rateFor(c.before, d.model, d.tier, d.day) !== undefined)!;
  const key = String(delta.model);
  const zeros = () => new Array<number>(c.before.range.buckets).fill(0);
  const sum = (series: Record<string, number[]>, at: string) => (series[at] ?? []).reduce((a, b) => a + b, 0);
  const tokens = delta.input + delta.output + delta.cache_read + delta.cache_write_short + delta.cache_write_long;
  // Its value drawn on its own, its tokens folded into "other" (a pricey model outside the token top six).
  const priced = cloneView(c.before);
  priced.series = { usd: { [key]: zeros(), other: zeros() }, tokens: { "9001": zeros(), other: zeros() } };
  assert.equal(applyTick(priced, { ...c.tick, deltas: [delta] }, c.filter), "applied");
  assert.ok(sum(priced.series.usd, key) > 0, "its value in its own series");
  assert.equal(sum(priced.series.usd, "other"), 0);
  assert.equal(sum(priced.series.tokens, "other"), tokens, "its tokens in other");
  assert.ok(!(key in priced.series.tokens), "no tokens series made for it");
  // The other way: drawn by its tokens, its value in "other" (an unpriced model's place).
  const cheap = cloneView(c.before);
  cheap.series = { usd: { "9001": zeros(), other: zeros() }, tokens: { [key]: zeros(), other: zeros() } };
  assert.equal(applyTick(cheap, { ...c.tick, deltas: [delta] }, c.filter), "applied");
  assert.equal(sum(cheap.series.tokens, key), tokens);
  assert.ok(sum(cheap.series.usd, "other") > 0, "its value in other");
  assert.ok(!(key in cheap.series.usd));
  // Room in one measure alone: a series of its own there, "other" in the one that is full.
  const room = cloneView(c.before);
  const six = Object.fromEntries(["9001", "9002", "9003", "9004", "9005", "9006"].map((k) => [k, zeros()]));
  room.series = { usd: { ...six, other: zeros() }, tokens: { "9001": zeros() } };
  assert.equal(applyTick(room, { ...c.tick, deltas: [delta] }, c.filter), "applied");
  assert.equal(sum(room.series.tokens, key), tokens);
  assert.ok(sum(room.series.usd, "other") > 0 && !(key in room.series.usd));
});

test("a tick that does not follow the view asks for a fresh read, and an old one does nothing", () => {
  const c = CASES[0]!;
  const view = cloneView(c.before);
  assert.equal(applyTick(view, { ...c.tick, from: c.tick.from + 1 }, c.filter), "reread");
  assert.equal(view.totals.events, c.before.totals.events, "nothing applied over a gap");
  assert.equal(applyTick(view, c.tick, c.filter), "applied");
  assert.equal(applyTick(view, c.tick, c.filter), "behind");
  assert.equal(view.totals.events, c.after.totals.events, "applied once");
});

test("a tick naming a model the view has no rate for asks for a fresh read", () => {
  const c = CASES[0]!;
  const view = cloneView(c.before);
  const delta = { ...c.tick.deltas[0]!, model: 9_999 };
  const got = applyTick(view, { ...c.tick, deltas: [delta], dims: [{ id: 9_999, kind: 2, name: "brand-new-model" }] }, c.filter);
  assert.equal(got, "reread");
  assert.ok(view.dims.models.some((m) => m[0] === 9_999 && m[1] === "brand-new-model"));
});

test("a rate is read for the delta's own day", () => {
  const view = cloneView(CASES[0]!.before);
  const old: PriceRow = [2, 0, 1, 2, 0.1, 1.25, 2, null];
  const later: PriceRow = [2, 0, 4, 20, 0.2, 5, 8, 20_770];
  view.prices = [old, later];
  assert.equal(rateFor(view, 2, 0, 20_769), old);
  assert.equal(rateFor(view, 2, 0, 20_770), later);
  assert.equal(rateFor(view, 2, 0, 20_800), later);
  assert.equal(rateFor(view, 2, 1, 20_800), undefined);
  // Only from a day: before it there is no rate, and the view is read again.
  view.prices = [later];
  assert.equal(rateFor(view, 2, 0, 20_769), undefined);
  // The older shape, seven columns: always in force.
  view.prices = [[2, 0, 4, 20, 0.2, 5, 8]];
  assert.ok(rateFor(view, 2, 0, 1));
});

test("the rhythm takes a delta in its weeks even outside the chart's window", () => {
  const c = CASES[0]!;
  const view = cloneView(c.before);
  const day = view.rhythm.fromDay;
  assert.ok(view.range.grain === "day" && day < view.range.first, "the rhythm starts before the window");
  const delta = { ...c.tick.deltas[0]!, day, bucket_hour: day * 24 + 10 };
  const was = { days: view.rhythm.days[0]!, events: view.totals.events };
  assert.equal(applyTick(view, { ...c.tick, deltas: [delta] }, c.filter), "applied");
  assert.equal(view.rhythm.days[0], was.days + delta.events, "the rhythm's first day");
  assert.equal(view.totals.events, was.events, "the window's totals are not the rhythm's");
});

test("old history outside the rhythm and the window changes nothing, priced or not, but widens all of it", () => {
  const c = CASES[0]!;
  const view = cloneView(c.before);
  const day = view.rhythm.fromDay - 400;
  const old = { ...c.tick.deltas[0]!, model: 9_999, day, bucket_hour: day * 24 + 10 };
  assert.equal(rateFor(view, 9_999, old.tier, day), undefined, "no rate for it");
  const shown = (v: UsageView) =>
    JSON.stringify({ totals: v.totals, rhythm: v.rhythm, series: v.series, unpriced: v.unpriced, categoryUsd: v.categoryUsd, breakdown: GROUPS.map((g) => [...v.breakdown[g]].sort((x, y) => x[0] - y[0])) });
  const was = shown(view);
  const tick = { ...c.tick, importing: undefined, changed: false };
  assert.equal(applyTick(view, { ...tick, deltas: [old], dims: [{ id: 9_999, kind: 2, name: "an-old-model" }] }, c.filter), "applied");
  assert.equal(shown(view), was, "nothing the view shows moved");
  assert.equal(view.watermark, c.tick.watermark);
  // In the rhythm, an unpriced delta still reads again.
  const inRhythm = cloneView(c.before);
  const first = { ...old, day: view.rhythm.fromDay, bucket_hour: view.rhythm.fromDay * 24 + 10 };
  assert.equal(applyTick(inRhythm, { ...tick, deltas: [first] }, c.filter), "reread");
  // All of it, from a first week after the delta's: read again, to widen.
  const all = cloneView(c.before);
  all.range = { ...all.range, name: "all", grain: "week", first: Math.floor((view.rhythm.fromDay + 3) / 7), buckets: 20 };
  assert.equal(applyTick(all, { ...tick, deltas: [{ ...c.tick.deltas[0]!, day, bucket_hour: day * 24 + 10 }] }, c.filter), "reread");
});

test("a tick's import progress is taken whatever its numbers, and settings that changed read again", () => {
  const view = cloneView(CASES[0]!.before);
  const w = view.watermark;
  const progress = (done: number) => ({ from: w, watermark: w, deltas: [], importing: [{ harness: "codex", done, total: 10 }] });
  assert.equal(applyTick(view, progress(4)), "progress");
  assert.deepEqual(view.importing, [{ harness: "codex", done: 4, total: 10 }]);
  assert.equal(applyTick(view, progress(4)), "behind", "the same again moves nothing");
  assert.equal(applyTick(view, progress(10)), "progress");
  assert.deepEqual(view.importing, [], "a finished import is not shown");
  assert.equal(applyTick(view, { from: w, watermark: w, deltas: [], changed: true }), "reread");
});

/** Timers the test moves by hand. */
function clock() {
  let now = 0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  return {
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimeout: (t: unknown) => {
      const i = timers.indexOf(t as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
        await new Promise((r) => setImmediate(r));
      }
      now = end;
      await new Promise((r) => setImmediate(r));
    },
    pending: () => timers.length,
  };
}

test("steady ticks over a gap still read again once, within the throttle, and the view follows after", async () => {
  const c = CASES[0]!;
  const t = clock();
  let answer!: (view: UsageView) => void;
  const shown: Array<[number, string]> = [];
  const f = new UsageFollower({
    ask: () => new Promise<UsageView>((ok) => (answer = ok)),
    show: (v, why) => shown.push([v.watermark, why]),
    filter: c.filter,
    throttle: 400,
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
  });
  f.hold(c.before);
  const w = c.before.watermark;
  // The view missed a tick: every tick from here has a gap, one each 250 ms.
  let mark = w + 10;
  const next = () => {
    const tick = { ...c.tick, from: mark, watermark: mark + 1 };
    mark += 1;
    return tick;
  };
  f.tick(next());
  assert.equal(t.pending(), 1, "a read is due");
  await t.advance(250);
  f.tick(next());
  assert.equal(t.pending(), 1, "a tick never puts the read off");
  await t.advance(150);
  assert.equal(f.asks, 1, "read once within 400 ms");
  // While the read is on its way, two more ticks come; the hub read up to the first.
  const during = [next(), next()];
  for (const tick of during) f.tick(tick);
  await t.advance(250);
  const fresh = cloneView(c.before);
  fresh.watermark = during[0]!.watermark;
  answer(fresh);
  await t.advance(0);
  assert.equal(f.asks, 1, "no second read: the kept tick follows the reply");
  assert.equal(f.view!.watermark, during[1]!.watermark, "the tick after the reply is applied to it");
  assert.equal(f.view!.totals.events, c.before.totals.events + c.tick.deltas.reduce((n, d) => n + d.events, 0));
  // From here every tick follows.
  for (let i = 0; i < 8; i++) {
    f.tick(next());
    await t.advance(250);
  }
  assert.equal(f.asks, 1, "following ticks never ask again");
  assert.equal(f.view!.watermark, mark);
  assert.equal(shown[shown.length - 1]![1], "tick");
  f.stop();
});

// A view split or filtered by thread or outcome is read from the hub's
// events: a tick's deltas carry no thread, so any new usage reads it again,
// and a tick that is not newer changes nothing.
test("a view by thread or outcome is read again on any new usage", () => {
  const base = CASES[0]!;
  const ahead = { ...base.tick, from: base.before.watermark, watermark: base.before.watermark + 1 };
  const behind = { ...base.tick, from: base.before.watermark, watermark: base.before.watermark };
  for (const groupBy of ["thread", "outcome"] as const) {
    const view = cloneView(base.before);
    view.groupBy = groupBy;
    assert.equal(readFromEvents(view), true);
    assert.equal(applyTick(view, ahead), "reread", groupBy);
    assert.equal(view.totals.events, base.before.totals.events, `${groupBy}: nothing applied`);
    assert.equal(applyTick(cloneView(view), behind), "behind", groupBy);
  }
  const filters: UsageFilter[] = [{ include: { threads: ["thr_a"] } }, { include: { outcomes: ["out_a"] } }, { exclude: { threads: ["thr_a"] } }, { exclude: { outcomes: ["out_a"] } }];
  for (const filter of filters) {
    const view = cloneView(base.before);
    assert.equal(readFromEvents(view, filter), true, JSON.stringify(filter));
    assert.equal(applyTick(view, ahead, filter), "reread", JSON.stringify(filter));
  }
  // Empty lists, or the rollups' own dims, are followed as before.
  assert.equal(readFromEvents(base.before, { include: { threads: [], outcomes: [] }, exclude: { models: ["m"] } }), false);
  // The reply says it was read from the events though no filter is passed:
  // its thread or outcome names, or its `events` alignment.
  const named = cloneView(base.before);
  named.dims.threads = [[1, "thr_01JD0000000000000000000001"]];
  assert.equal(readFromEvents(named), true, "thread names");
  assert.equal(applyTick(named, ahead), "reread", "thread names");
  const outcomes = cloneView(base.before);
  outcomes.dims.outcomes = [];
  assert.equal(readFromEvents(outcomes), true, "outcome names, even none");
  const aligned = cloneView(base.before);
  aligned.range.alignment = "events";
  assert.equal(readFromEvents(aligned), true, "events alignment");
  assert.equal(applyTick(aligned, ahead), "reread", "events alignment");
  // An exact custom window from the rollups' events alone is followed.
  const exact = cloneView(base.before);
  exact.range.alignment = "exact_events";
  assert.equal(readFromEvents(exact), false, "exact_events alone");
});

test("a thread or outcome is named by the reply's own numbers", () => {
  const view = cloneView(CASES[0]!.before);
  view.groupBy = "thread";
  view.dims.threads = [
    [1, ""],
    [2, "thr_01JD0000000000000000000001"],
  ];
  view.dims.outcomes = [[1, "out_01JD0000000000000000000001"]];
  assert.equal(dimName(view, "thread", 2), "thr_01JD0000000000000000000001");
  assert.equal(dimName(view, "thread", "1"), "No thread");
  assert.equal(dimName(view, "outcome", 1), "out_01JD0000000000000000000001");
  assert.equal(dimName(view, "outcome", 7), "7");
  assert.equal(dimName(view, "thread", "other"), "Other");
  // A view from the rollups names neither.
  assert.equal(dimName(CASES[0]!.before, "outcome", 1), "1");
});
