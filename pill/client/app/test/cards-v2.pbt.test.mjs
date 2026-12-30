// Property tests (`@anomaly/tear/pbt`) of what a card in its second design is read into and measured by
// (`src/cards2/{model,plot}.ts`): whatever an agent sent, nothing throws, no path holds a NaN, and every mark stands in
// its plot. A failure prints a `PBT_REPLAY=…` that reruns it alone. `npm run test:pbt`.

import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { load } from "./ts.mjs";

const M = await load("cards2/model");
const P = await load("cards2/plot");
const C = await load("chat/cards");
const W = await load("cards2/when");

const EDGE = [0, -0, 1, -1, 5e-324, 1e-9, 1e15, -1e15, 1e21, 1e308, -1e308, Number.MAX_VALUE, -Number.MAX_VALUE];
const figure = gen.oneOf(gen.float64({ min: -1000, max: 1000 }), gen.constantFrom(...EDGE));
const figures = gen.array(figure, { minLength: 0, maxLength: 40 });
/** Anything JSON may hold where a block's field is. */
const junk = gen.oneOf(figure, gen.constantFrom(null, true, "", "1D", "12", "\u2212", [], {}, [1, 2], [[1, 2]], [[1]], [null, "x"], { points: [1, 2], prev: "a" }, { a: { points: null } }, [{ label: "a", value: 1 }, {}], [{ value: -3 }, { text: "t", done: true }, { name: "n", values: { a: 1 } }]));
const TYPES = ["trend", "metrics", "facts", "options", "parts", "steps", "items", "route", "choice", "text", "treemap"];
const KEYS = ["value", "currency", "unit", "decimals", "good", "ranges", "points", "prev", "range", "chart", "goal", "note", "items", "options", "steps", "events", "series", "from", "to", "done", "picked", "text", "total", "best", "best_by", "fields", "rows", "verdict", "big"];
const block = gen.tuple(gen.constantFrom(...TYPES), gen.array(gen.tuple(gen.constantFrom(...KEYS), junk), { minLength: 0, maxLength: 8 })).map(([type, fields]) => ({ ...Object.fromEntries(fields), type }));

const finite = (v, at = "") => {
  if (typeof v === "number") assert.ok(Number.isFinite(v), `${at} = ${v}`);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) finite(x, `${at}.${k}`);
};

propTest(
  "whatever a block holds, it is read or left out: no throw, no figure that is no number, no kind unknown",
  property(gen.array(block, { minLength: 0, maxLength: 14 }), (blocks) => {
    const read = M.blocksOf("blocks", { blocks });
    assert.ok(read.every((b) => TYPES.includes(b.type) && b.type !== "treemap"));
    for (const b of read) {
      // The sum of its parts may run over, which the hub refuses; never the parts themselves.
      finite(b.type === "parts" ? b.items.flatMap((p) => (p.parts.length ? p.parts : p)) : b, b.type);
      assert.equal(typeof M.filled(b), "boolean");
      if (b.type === "trend") assert.ok(b.on >= 0 && b.on < b.ranges.length);
    }
    assert.equal(typeof M.hasMore(read), "boolean");
  }),
);

propTest(
  "the six first templates too, whatever they hold",
  property(gen.constantFrom("price", "stat", "compare", "list", "timeline", "breakdown"), block, (template, data) => {
    for (const b of M.blocksOf(template, data)) {
      assert.ok(TYPES.includes(b.type) || b.type === "say");
      if (b.type === "trend") assert.ok(b.ranges[b.on], "a range to stand on");
    }
  }),
);

// ---- what an old card says in today's design it says in the second, to the figure
/** A number as an agent sends one: itself, or as text. */
const amount = (min, max) => gen.tuple(gen.int({ min: min * 100, max: max * 100 }), gen.constantFrom(1, 1, 100), gen.constantFrom(false, false, true)).map(([n, whole, text]) => {
  const v = (n - (whole === 100 ? n % 100 : 0)) / 100;
  return text ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : v;
});
const some = (g) => gen.oneOf(g, gen.constantFrom(undefined));
const extras = gen.tuple(some(gen.constantFrom("USD", "AED")), some(gen.constantFrom(0, 1, 2, "2", 9)), some(gen.constantFrom("up", "down", "none"))).map(([currency, decimals, good]) => ({ currency, decimals, good }));
/** Small ones too, which two decimals do not say. */
const line = gen.array(gen.oneOf(amount(-3000, 3000), gen.int({ min: -9999, max: 9999 }).map((n) => n / 10_000)), { minLength: 0, maxLength: 8 });
const read = (text) => Number(text.replace(/\u2212/g, "-").replace(/[^\d.-]/g, ""));
const places = (text) => /\.(\d+)/.exec(text)?.[1].length ?? 0;
/** Two writings of one number: the second as close to the first as that rounds, however many places it has itself. So
 *  "$150" may stand for "$150.00", but never "$148" for "$148.37". */
function same(today, now, asked, what) {
  const [a, b] = [read(today), read(now)];
  assert.ok(Math.abs(a - b) <= 0.5 * 10 ** -places(today) + 1e-9, `${what}: ${today} today, ${now} now`);
  if (asked === undefined && a !== 0) assert.notEqual(b, 0, `${what}: ${today} today, ${now} now`);
}
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)), `${what}: ${a} and ${b}`);

propTest(
  "a price says the figure, the ranges and the changes it says today",
  property(amount(-3000, 3000), extras, gen.array(gen.tuple(gen.constantFrom("1D", "1W", "1M", "1Y"), line, some(amount(-3000, 3000))), { minLength: 0, maxLength: 4 }), (value, more, series) => {
    const d = { value, ...more, series: Object.fromEntries(series.map(([name, points, prev]) => [name, { points, prev }])) };
    const [m, b] = [C.priceModel(d), M.blocksOf("price", d)[0]];
    same(m.big.text, M.said(b.num), more.decimals, "the figure");
    assert.equal(b.change, null, "worked out, as today's is");
    assert.deepEqual(m.ranges.map((r) => [r.name, r.pts]), m.ranges.length ? b.ranges.map((r) => [r.name, r.pts]) : []);
    for (const [i, r] of m.ranges.entries()) {
      near(b.num.value - b.ranges[i].from, r.change, `${r.name}'s change`);
      for (const [v, text] of [[r.lo, C.money(r.lo, m.currency, m.decimals)], [r.hi, C.money(r.hi, m.currency, m.decimals)]]) same(text, M.said(M.reach(b.num, v, b.asked), v), more.decimals, `${r.name}'s reach`);
    }
    if (m.ranges.length) assert.equal(b.on, m.on);
  }),
);

propTest(
  "a stat says the figure and the change it says today: as given, the same way, or none",
  property(gen.oneOf(amount(-3000, 3000), gen.constantFrom("On track", "42 of 50", "", "12%", "004512", "2026", "1,25", "1.2M", "4111111111111111")), some(gen.oneOf(amount(-300, 300).map(C.num), gen.constantFrom(0, 5, -100, -150, "+3 ms", "steady", "12", ""))), line, extras, some(gen.constantFrom("kg", "%", "days")), (value, change, points, more, unit) => {
    const d = { value, change, points, unit, ...more };
    const [m, [b]] = [C.statModel(d), M.blocksOf("stat", d)];
    // In words or in digits: its line, its currency and its unit are the ones it has today.
    assert.deepEqual([b.type, b.ranges[0].pts, b.num.currency, b.num.unit], ["trend", m.pts, more.currency ?? "", m.big.unit]);
    assert.equal(b.words, typeof value === "string" ? m.big.text || "\u2013" : "", "text as it was written");
    if (!b.words) same(m.big.text, M.said({ ...b.num, unit: "" }), more.decimals, "the figure");
    if (typeof b.change !== "number") return assert.deepEqual([b.change, m.up], [m.change, null]);
    assert.equal(`${C.sign(b.change)}${M.digits(b.change, 1).replace(/,/g, "")}%`, m.change);
    if (b.change) assert.equal(M.toneOf(b.change, "up"), m.up ? "up" : "down");
  }),
);

propTest(
  "a scale in a stat's words is on every point of its line, or on none: only where the words start with the last point",
  property(gen.int({ min: -99_999, max: 99_999 }), gen.int({ min: 0, max: 3 }), gen.constantFrom("M", "k", " bn", "B", "%", " mln", " million", " Mio", "", "4M", " a day", "rd", "x2"), gen.array(gen.int({ min: -9999, max: 9999 }), { minLength: 0, maxLength: 8 }), gen.constantFrom(true, false), gen.constantFrom("USD", "AED", ""), gen.constantFrom(undefined, undefined, 0, 2), (n, places, scale, rest, meets, currency, asked) => {
    const last = n / 10 ** places;
    const words = `${last.toFixed(places)}${scale}`;
    const points = [...rest.map((v) => v / 100), meets ? last : last + 1];
    const b = M.blocksOf("stat", { value: words, points, currency, decimals: asked })[0];
    const carried = meets && ["M", "k", " bn", "B", "%", " mln", " million", " Mio"].includes(scale);
    assert.equal(b.num.scale, carried ? scale : undefined, words);
    if (!carried) return;
    // One number of decimals for the line: never fewer than the words have, nor than the card asks.
    assert.ok(b.num.decimals >= Math.max(places, asked ?? 0), `${b.num.decimals} decimals`);
    const read = (said) => Number(said.replace(/[^\d.\u2212-]/g, "").replace("\u2212", "-"));
    // Each point reads back as it was sent, to the last hundredth: only a card that asks for fewer decimals has it rounded.
    const off = asked === undefined ? 0 : 0.5 / 10 ** b.num.decimals + 1e-9;
    for (const [, v] of b.ranges[0].pts) assert.ok(M.said(b.num, v).endsWith(scale) && Math.abs(read(M.said(b.num, v)) - v) <= off, `${v}: ${M.said(b.num, v)}`);
    assert.equal(read(M.said(b.num, last)), read(M.wordedSaid(b.num, words)), "the last says what the words say");
  }),
);

propTest(
  "whatever follows a scale, it is the scale its words have without that; a word that only starts as one is none",
  property(gen.int({ min: 1, max: 99_999 }), gen.constantFrom("M", "k", "K", "bn", "million", "Million", "Mio.", "crore", "lakh crore", "mil millones", "\u4e07", "\u5104", "\ub9cc", "ล้าน", "%"), gen.constantFrom("", " ", "\u00a0"), gen.constantFrom(" users", " AED", " kr", " \u20ac a year", " dollars a year", "/month so far", "+ people", ", up 5%", " in 2025", " 24h volume", " 2025 sales", "\u2014up 5%", " (est.)", "\n and rising"), gen.constantFrom("", "USD", "SEK"), gen.constantFrom("", "people", "km"), (n, scale, gap, rest, currency, unit) => {
    const last = n / 10;
    const read = (tail) => M.scaleIn(`${last}${tail}`, last, unit, currency)?.scale ?? null;
    assert.equal(read(`${gap}${scale}`), `${gap}${scale}`, "alone");
    assert.equal(read(`${gap}${scale}${rest}`), `${gap}${scale}`, `with "${rest}" after it`);
    assert.equal(M.scaleIn(`${last}${gap}${scale}${rest}`, last + 1, unit, currency), null, "not the last point's number");
    if (/^[a-z]+$/i.test(scale)) for (const more of ["aires here", "-shirts here", "2 of them", "\u00b2 of floor"]) assert.equal(read(`${gap}${scale}${more}`), null, `${scale}${more}`);
  }),
);

propTest(
  "a minus is never after a currency's sign, in words or in digits, and words lose nothing",
  property(gen.int({ min: -9999, max: 9999 }), gen.constantFrom("M", "", " to go"), gen.constantFrom("USD", "EUR", "GBP", "JPY", "INR", "AED", ""), (n, tail, currency) => {
    const words = `${n}${tail}`;
    const said = M.wordedSaid({ value: 0, currency, unit: "", decimals: 0 }, words);
    assert.doesNotMatch(said, /[$€£¥₹][-\u2212]/);
    const { sign } = M.signOf(currency);
    assert.equal(sign ? said.replace(sign, "").replace("\u2212", "-") : said, `${currency && !sign ? `${currency} ` : ""}${words}`);
  }),
);

propTest(
  "the hour is left out exactly where it is the same all along a line of days, or of all but a live last one",
  property(gen.int({ min: 2, max: 8 }), gen.int({ min: 0, max: 1439 }), gen.int({ min: 0, max: 7 }), gen.int({ min: 0, max: 700 }), (n, minute, which, off) => {
    const ats = Array.from({ length: n }, (_, i) => Date.UTC(2026, 11, 1 + i, 0, minute) + (i === which ? off * 60_000 : 0));
    const dated = W.datedBy(ats);
    const live = !minute && off > 0 && which === n - 1;
    assert.equal(dated, live ? "live" : off && which < n ? "" : minute ? "here" : "utc");
    for (const at of ats) assert.equal(/\d\d:\d\d/.test(W.whenAt(at, ats[0], ats.at(-1), false, dated)), !dated || (live && at === ats.at(-1)));
  }),
);

propTest(
  "a line's last point never reads a day before the one ahead of it, on either side of UTC",
  property(gen.constantFrom("Pacific/Pago_Pago", "Pacific/Honolulu", "America/New_York", "America/St_Johns", "Europe/London", "Asia/Dubai", "Asia/Kolkata", "Pacific/Kiritimati"), gen.int({ min: 0, max: 700 }), gen.array(gen.int({ min: 1, max: 60 }), { minLength: 1, maxLength: 12 }), gen.oneOf(gen.int({ min: 0, max: 59 }), gen.int({ min: 0, max: 3 * 1440 }).map((m) => m * 60)), gen.constantFrom(true, false), (zone, from, steps, after, end) => {
    const was = process.env.TZ;
    process.env.TZ = zone;
    try {
      const plain = steps.reduce((all, s) => [...all, all.at(-1) + s * 86_400_000], [Date.UTC(2025, 0, 1 + from)]);
      const ats = [...plain, plain.at(-1) + after * 1000];
      const [ahead, last] = ats.slice(-2).map((at) => {
        const said = W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)).split(",")[0];
        return Date.parse(`${/ \d{4}$/.test(said) ? `1 ${said}` : `${said} 2025`} UTC`);
      });
      // With no year said, January after December is the next one's.
      assert.ok(last >= ahead || ahead - last > 180 * 86_400_000, `${new Date(ats.at(-2)).toISOString()} then ${new Date(ats.at(-1)).toISOString()}`);
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  }),
);

propTest(
  "points all at midnight UTC say their UTC date, whatever zone this runs in, how long their line is and where they stand",
  property(gen.int({ min: 0, max: 20_000 }), gen.array(gen.int({ min: 1, max: 400 }), { minLength: 1, maxLength: 8 }), gen.constantFrom(1, 1000), gen.constantFrom(true, false), (from, steps, unit, end) => {
    const ats = steps.reduce((all, s) => [...all, all.at(-1) + s], [9000 + from]).map((d) => (d * 86_400_000) / unit);
    const long = (ats.at(-1) - ats[0]) * unit > 420 * 86_400_000;
    const words = new Intl.DateTimeFormat("en-GB", { ...(long ? { year: "numeric" } : { day: "numeric" }), month: "short", timeZone: "UTC" });
    for (const at of ats) assert.equal(W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)), words.format(at * unit));
  }),
);

propTest(
  "a breakdown says the total and every part it says today",
  property(some(amount(0, 9000)), gen.array(amount(-20, 3000), { minLength: 1, maxLength: 12 }), gen.constantFrom(true, false), extras, (total, values, sort, more) => {
    const d = { total, sort, ...more, items: values.map((value, i) => ({ label: i === 3 ? "Other" : `P${i}`, value })) };
    const [m, [b]] = [C.breakdownModel(d), M.blocksOf("breakdown", d)];
    same(m.big.text, M.said(b.total), more.decimals, "the total");
    const named = b.items.flatMap((p) => (p.parts.length ? p.parts : p));
    assert.equal(named.length, m.items.length);
    for (const t of m.items) {
      const p = named.find((x) => x.label === t.label);
      assert.equal(p.value, t.value);
      near(p.share, t.share, `${t.label}'s share`);
      same(t.shown, M.said(b.total, p.value), more.decimals, t.label);
    }
    assert.ok(b.items.length <= 7);
    near(b.items.reduce((s, p) => s + p.value, 0), m.items.reduce((s, p) => s + p.value, 0), "all of it");
  }),
);

propTest(
  "every value stands within its plot, a greater never under a lesser, and no path holds a NaN",
  property(figures, figures, (values, also) => {
    const s = P.scaleOf(values, also);
    const at = [...values, ...also].map((v) => [v, s.y(v)]).sort((a, b) => a[0] - b[0]);
    for (const [v, y] of at) assert.ok(y >= -1e-9 && y <= 1 + 1e-9, `${v} stands at ${y}`);
    for (let i = 1; i < at.length; i++) assert.ok(at[i][1] <= at[i - 1][1] + 1e-9, `${at[i][0]} is under ${at[i - 1][0]}`);
    const p = P.paths(values, s, 128);
    assert.doesNotMatch(p.line + p.area, /NaN|Infinity/);
    assert.equal(p.line === "", values.length === 0);
  }),
);

propTest(
  "values that are no numbers never reach a path",
  property(gen.array(gen.oneOf(figure, gen.constantFrom(NaN, Infinity, -Infinity)), { minLength: 1, maxLength: 20 }), (values) => {
    const p = P.paths(values, P.scaleOf(values), 128);
    assert.doesNotMatch(p.line + p.area, /NaN|Infinity/);
  }),
);

propTest(
  "a bar stays in its plot and is as long as its value is far from zero",
  property(gen.array(figure, { minLength: 1, maxLength: 40 }), (values) => {
    const s = P.scaleOf(values, [0], 0.06, 0.06);
    for (const v of values) {
      const b = P.bar(v, s);
      assert.ok(b.height >= 0 && b.top >= -1e-9 && b.top + b.height <= 1 + 1e-9, `${v}: ${JSON.stringify(b)}`);
    }
  }),
);

propTest(
  "a line made of as many points as another keeps its ends and never leaves its own reach",
  property(gen.array(figure, { minLength: 1, maxLength: 60 }), gen.int({ min: 0, max: 90 }), (values, n) => {
    const out = P.resample(values, n);
    assert.equal(out.length, n);
    if (n < 2) return;
    assert.ok(out[0] === values[0] && out[n - 1] === values.at(-1), "the same ends");
    const [lo, hi] = [Math.min(...values), Math.max(...values)];
    // The smallest number there is as well: half of 5e-324 is 0, and a share of 5e-324 is no slack.
    const slack = Math.max(Math.abs(lo), Math.abs(hi)) * 1e-9 + Number.MIN_VALUE;
    for (const v of out) assert.ok(Number.isFinite(v) && v >= lo - slack && v <= hi + slack, `${v} outside ${lo}..${hi}`);
  }),
);

propTest(
  "a ring's slices: one for each part with something in it, whatever the parts are",
  property(gen.array(gen.float64({ min: 0, max: 100 }), { minLength: 0, maxLength: 50 }), (shares) => {
    const d = P.ring(shares, 54, 74);
    assert.deepEqual(d.map((x) => x !== ""), shares.map((x) => x > 0));
    assert.doesNotMatch(d.join(""), /NaN|Infinity/);
  }),
);

propTest(
  "the point under a finger is always one of the line's",
  property(gen.float64({ min: -2, max: 3 }), gen.int({ min: 1, max: 2000 }), (f, n) => {
    const i = P.nearestAt(f, n);
    assert.ok(Number.isInteger(i) && i >= 0 && i < n);
  }),
);
