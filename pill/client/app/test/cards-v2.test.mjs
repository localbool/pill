// Cards in their second design, as the app reads and measures them (`src/cards2/{model,plot,when}.ts`), and how they are
// wired: only where the hub says `cards_ux_v2`, nothing in one that looks saved and is not, no Share of one that stays in
// Pill. The cases the hub and the app share are cards-v2-parity.test.mjs; what holds of any input, cards-v2.pbt.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { asEnglish } from "./i18n-english.mjs";
import { load, loadMany } from "./ts.mjs";

const raw = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const source = (p) => asEnglish(raw(p));
const M = await load("cards2/model");
const P = await load("cards2/plot");
const W = await load("cards2/when");
const one = (block) => M.blocksOf("blocks", { blocks: [block] })[0];

test("a trend's ranges stand shortest first, whatever order the hub kept them in, and the one asked for is on", () => {
  const ranges = { "1D": [1, 2], "1M": [3, 4], "1W": [5, 6], "1Y": [7, 8], Trip: [9, 10] };
  const b = one({ type: "trend", value: 6, ranges, range: "1W" });
  assert.deepEqual(b.ranges.map((r) => r.name), ["1D", "1W", "1M", "1Y", "Trip"]);
  assert.equal(b.ranges[b.on].name, "1W");
  assert.deepEqual(b.ranges[b.on].pts, [[0, 5], [1, 6]], "each with its own points");
  assert.equal(one({ type: "trend", value: 6, ranges }).on, 0);
});

test("what a change is measured from: the close before, else the first point, else the figure itself", () => {
  const from = (b) => one({ type: "trend", value: 10, ...b }).ranges[0].from;
  assert.equal(from({ points: [4, 10], prev: 5 }), 5);
  assert.equal(from({ points: [4, 10] }), 4);
  assert.equal(from({}), 10);
  assert.equal(from({ points: [0, 10], prev: 0 }), 0, "a close of nothing is one");
});

test("a change is good or bad only where the card says which way is", () => {
  assert.deepEqual([M.toneOf(1, "up"), M.toneOf(-1, "up"), M.toneOf(1, "down"), M.toneOf(-1, "down"), M.toneOf(5, "none"), M.toneOf(0, "up")], ["up", "down", "down", "up", "", ""]);
  assert.equal(one({ type: "trend", value: 1 }).good, "none");
});

test("a template's figure sent as text is that figure, as the hub reads it", () => {
  const price = M.blocksOf("price", { value: "22.85", currency: "AED", series: { "1M": { points: ["20.00", 21, "22.85"] } } })[0];
  assert.deepEqual([price.num.value, M.said(price.num), price.ranges[0].from], [22.85, "AED 22.85", 20]);
  assert.equal(M.blocksOf("price", { value: "1,250.5" })[0].num.value, 1250.5);
  const split = M.blocksOf("breakdown", { total: "100", items: [{ label: "a", value: "60" }, { label: "b", value: 30 }] })[0];
  assert.deepEqual([split.total.value, split.items.map((i) => i.value)], [100, [60, 30]]);
  assert.deepEqual(M.blocksOf("price", { value: 5 })[0].ranges, [{ name: "", pts: [], from: 5 }], "a price with no line is still drawn");
});

test("a stat's figure sent as text is the agent's words: as written, with its line, its currency and its unit", () => {
  // Whatever it looks like: a number is never read into it.
  for (const value of ["004512", "2026", "1,25", "4111111111111111", "1,250.5", "On track", "42 of 50", "+5", "1e3", "12%"]) {
    const b = M.blocksOf("stat", { value })[0];
    assert.deepEqual([b.type, b.words, M.wordedSaid(b.num, b.words)], ["trend", value, value]);
  }
  const m = M.blocksOf("stat", { value: "1.2M", currency: "AED", points: [1_000_000, 1_100_000, 1_200_000], change: 5 })[0];
  assert.deepEqual([m.words, M.wordedSaid(m.num, m.words), m.ranges[0].pts.length, m.change], ["1.2M", "AED 1.2M", 3, 5]);
  assert.equal(M.said(m.num, 1_100_000), "AED 1,100,000", "a hand on its line reads that point's number");
  assert.equal(m.ranges[0].from, 1_000_000, "measured from the line's own first point: its words are no number to work back from");
  const days = M.blocksOf("stat", { value: "12-14", unit: "days" })[0];
  assert.equal(M.wordedSaid(days.num, days.words), "12-14 days");
  const kg = M.blocksOf("stat", { value: "1,250.5", unit: "kg", goal: "1,300", points: ["1,200", 1250.5] })[0];
  assert.deepEqual([M.wordedSaid(kg.num, kg.words), M.said(kg.num, 1200), kg.goal.value], ["1,250.5 kg", "1,200.0 kg", 1300], "its points with the decimals it was written with");
  const more = M.blocksOf("stat", { value: "On track", change: "steady", change_note: "since May", stats: [{ label: "Low", value: "1" }] });
  assert.deepEqual([more[0].change, more[0].note, more[1].items[0].value], ["steady", "since May", "1"]);
  const said = (words, currency) => M.wordedSaid({ value: 0, currency, unit: "", decimals: 0 }, words);
  assert.deepEqual([said("1.2M", "USD"), said("$1.2M", "USD"), said("On track", "USD"), said("AED 1.2M", "AED")], ["$1.2M", "$1.2M", "On track", "AED 1.2M"], "its currency once");
  assert.deepEqual(["Twelve words", "Thirteen here"].map(M.isShort), [true, false]);
  assert.equal(M.blocksOf("stat", { value: 42 })[0].words, "");
});

test("a minus stands before the currency's sign in words too; with no sign the words are as written", () => {
  const said = (words, currency) => M.wordedSaid({ value: 0, currency, unit: "", decimals: 0 }, words);
  for (const [words, currency, is] of [
    ["-4.2M", "USD", "\u2212$4.2M"],
    ["\u22124.2M", "USD", "\u2212$4.2M"],
    ["-4,200", "EUR", "\u2212€4,200"],
    ["4.2M", "GBP", "£4.2M"],
    ["-$4.2M", "USD", "-$4.2M"],
    ["-4.2M", "", "-4.2M"],
    ["-4.2M", "AED", "AED -4.2M"],
    ["- 4.2M", "USD", "- 4.2M"],
    ["-", "USD", "-"],
    ["-ish", "USD", "-ish"],
    ["4-5", "USD", "$4-5"],
  ]) assert.equal(said(words, currency), is, `${words} in ${currency || "nothing"}`);
  assert.equal(said("-4,200", "USD"), M.said({ value: -4200, currency: "USD", unit: "", decimals: 0 }), "as a number is");
});

test("a unit the words end with is said once, after a scale or a leading sign too; a part of a word is no unit", () => {
  const said = (words, unit, currency = "") => M.wordedSaid({ value: 0, currency, unit, decimals: 0 }, words);
  for (const [words, unit, is, currency] of [
    ["1.2M people", "people", "1.2M people"],
    ["$42/h", "/h", "$42/h", "USD"],
    ["42/h", "/h", "$42/h", "USD"],
    ["-$42/h", "/h", "-$42/h", "USD"],
    ["$42/h", "h", "$42/h"],
    ["AED 1.2M / month", "/ month", "AED 1.2M / month", "AED"],
    ["12-14 days", "days", "12-14 days"],
    ["42kg", "kg", "42kg"],
    ["98.6 °F", "°F", "98.6 °F"],
    ["about 12%", "%", "about 12%"],
    // No spaces in Chinese or Japanese, nor before a Korean counter.
    ["120\u4e07\u4eba", "\u4eba", "120\u4e07\u4eba"],
    ["120\u4e07\u30c9\u30eb", "\u30c9\u30eb", "120\u4e07\u30c9\u30eb"],
    ["120\u4e07\u3064", "\u3064", "120\u4e07\u3064"],
    ["120\ub9cc\uba85", "\uba85", "120\ub9cc\uba85"],
    ["120\u4e07", "\u30c9\u30eb", "120\u4e07 \u30c9\u30eb"],
    // Nor between such a scale and a unit in Latin letters.
    ["1.2\u4e07km", "km", "1.2\u4e07km"],
    ["1.2\ub9cckg", "kg", "1.2\ub9cckg"],
    ["1.2\u30ad\u30edm", "m", "1.2\u30ad\u30edm"],
    ["1.2\u4e07km", "m", "1.2\u4e07km m"],
    // Nor in Thai.
    ["1.2ล้านคน", "คน", "1.2ล้านคน"],
    ["1.2ล้านkm", "km", "1.2ล้านkm"],
    ["1.2ล้าน", "คน", "1.2ล้าน คน"],
    // Not that unit, or only the end of another word or number.
    ["1.2M", "people", "1.2M people"],
    ["5 km", "m", "5 km m"],
    ["3 teams", "ms", "3 teams ms"],
    ["1,250", "50 g", "1,250 50 g"],
    ["250", "50", "250 50"],
    ["1.2M people a day", "people", "1.2M people a day people"],
    ["1.2M", "", "1.2M"],
  ]) assert.equal(said(words, unit, currency), is, `${words} in ${unit || "nothing"}`);
  const b = M.blocksOf("stat", { value: "1.2M people", unit: "people" })[0];
  assert.deepEqual(M.worded(b.num, b.words), { code: "", text: "1.2M people", unit: "" }, "nor is it drawn");
});

test("a scale in a figure's words is each of its points' too, where they are written in it", () => {
  const under = (value, points, more = {}) => {
    const b = M.blocksOf("stat", { value, points, ...more })[0];
    return b.ranges[0].pts.map(([, v]) => M.said(b.num, v));
  };
  assert.deepEqual(under("1.2M", [0.8, 0.9, 1.2], { currency: "AED" }), ["AED 0.8M", "AED 0.9M", "AED 1.2M"]);
  assert.deepEqual(under("-4.2M", [-3.1, 0.5, -4.2], { currency: "USD" }), ["\u2212$3.1M", "$0.5M", "\u2212$4.2M"]);
  assert.deepEqual(under("1.20M", [0.8, 1.2]), ["0.80M", "1.20M"], "the decimals the words have");
  assert.deepEqual(under("1,250k", [900, 1250]), ["900k", "1,250k"]);
  // As many decimals as the points need: no two that differ are said as one, and none as nothing.
  assert.deepEqual(under("3 bn", [2.5, 3]), ["2.5 bn", "3.0 bn"], "three characters, the space one of them");
  assert.deepEqual(under("3M", [2.1, 2.4, 2.7, 3], { currency: "AED" }), ["AED 2.1M", "AED 2.4M", "AED 2.7M", "AED 3.0M"]);
  assert.deepEqual(under("3M", [2.1, 3], { decimals: 2 }), ["2.10M", "3.00M"], "more where the card asks");
  assert.deepEqual(under("1.2M", [0.8, 1.2], { decimals: 0 }), ["0.8M", "1.2M"], "never fewer than the words have");
  assert.deepEqual(under("1M", [0.8, 0.9, 1], { currency: "AED" }), ["AED 0.8M", "AED 0.9M", "AED 1.0M"]);
  assert.deepEqual(under("1M", [0.04, 0.4, 1]), ["0.04M", "0.40M", "1.00M"]);
  assert.deepEqual(under("99%", [98.7, 99]), ["98.7%", "99.0%"]);
  assert.deepEqual(under("1M", [0.8, 1], { decimals: 0 }), ["1M", "1M"], "but where its card asks for none");
  // Its currency may lead the words, said as well or not.
  for (const more of [{ currency: "USD" }, {}]) assert.deepEqual(under("$1.2M", [0.8, 1.2], more), ["$0.8M", "$1.2M"]);
  assert.deepEqual(under("-$4.2M", [-3.1, -4.2], { currency: "USD" }), ["\u2212$3.1M", "\u2212$4.2M"]);
  assert.deepEqual(under("AED 1.2M", [0.8, 1.2], { currency: "AED" }), ["AED 0.8M", "AED 1.2M"]);
  assert.deepEqual(under("1.2M", [0.8, 1.2], { unit: "people" }), ["0.8M people", "1.2M people"]);
  // Its unit may end the words: the scale is what is before it, and the unit is said once.
  for (const [words, unit, is, currency] of [
    ["1.2M people", "people", ["0.8M people", "1.2M people"]],
    ["1.2M+ people", "people", ["0.8M people", "1.2M people"]],
    ["1.2k/s", "/s", ["0.8k /s", "1.2k /s"]],
    ["$1.2M/h", "/h", ["$0.8M /h", "$1.2M /h"]],
    ["$1.2M/h", "/h", ["$0.8M /h", "$1.2M /h"], "USD"],
    ["1.2\u4e07\u4eba", "\u4eba", ["0.8\u4e07 \u4eba", "1.2\u4e07 \u4eba"]],
    ["1.2\u4e07\u30c9\u30eb", "\u30c9\u30eb", ["0.8\u4e07 \u30c9\u30eb", "1.2\u4e07 \u30c9\u30eb"]],
    ["1.2\ub9cc\uba85", "\uba85", ["0.8\ub9cc \uba85", "1.2\ub9cc \uba85"]],
    ["1.2\u4e07km", "km", ["0.8\u4e07 km", "1.2\u4e07 km"]],
    ["1.2\ub9cckg", "kg", ["0.8\ub9cc kg", "1.2\ub9cc kg"]],
    ["1.2M people+", "people", ["0.8M people", "1.2M people"]],
    ["1.2ล้านคน", "คน", ["0.8ล้าน คน", "1.2ล้าน คน"]],
    ["1.2 ล้านคน", "คน", ["0.8 ล้าน คน", "1.2 ล้าน คน"]],
    ["$1.2/h", "/h", ["$0.80 /h", "$1.20 /h"], "USD"],
  ]) assert.deepEqual(under(words, [0.8, 1.2], { unit, currency }), is, `${words} in ${unit}`);
  assert.deepEqual(under("1.2M people", [800_000, 1_200_000], { unit: "people" }), ["800,000 people", "1,200,000 people"], "points in full");
  assert.deepEqual(under("3rd place", [5, 3], { unit: "place" }), ["5 place", "3 place"], "a place is no scale");
  // Else as sent.
  assert.deepEqual(under("1.2M", [800_000, 1_200_000], { currency: "AED" }), ["AED 800,000", "AED 1,200,000"], "points in full");
  assert.deepEqual(under("1.2M", [0.8, 0.9], { currency: "AED" }), ["AED 0.80", "AED 0.90"], "not its last point");
  assert.deepEqual([under("100+", [80, 100]), under("5.", [3, 5]), under("1.2M+", [0.8, 1.2])], [["80", "100"], ["3", "5"], ["0.8M", "1.2M"]], "a mark is no scale");
  for (const [words, last] of [["12-14", 12], ["42 of 50", 42], ["$1.2M", 1.2], ["about 3", 3], ["3rd", 3], ["1,2M", 1]]) assert.equal(M.scaleIn(words, last), null, words);
  assert.equal(M.scaleIn("1.2M", undefined), null, "no line");
  // What is said beside the figure already is never said twice.
  assert.deepEqual(under("42 kg", [40, 42], { unit: "kg" }), ["40 kg", "42 kg"]);
  assert.deepEqual(under("12%", [10, 12], { unit: "%" }), ["10%", "12%"]);
  assert.deepEqual(under("5€", [4, 5], { currency: "EUR" }), ["€4", "€5"]);
  const rest = (value, more) => ((b) => M.wordedSaid(b.num, b.words))(M.blocksOf("stat", { value, ...more })[0]);
  assert.deepEqual([rest("42 kg", { unit: "kg" }), rest("12%", { unit: "%" }), rest("5€", { currency: "EUR" }), rest("1.2M", { unit: "people" })], ["42 kg", "12%", "5€", "1.2M people"]);
  assert.equal("scale" in M.blocksOf("stat", { value: 1.2, points: [0.8, 1.2] })[0].num, false, "a number has none");
});

test("a scale written as a word is each point's too; other words are not one", () => {
  const under = (value, more = {}) => {
    const b = M.blocksOf("stat", { value, points: [0.8, 1.2], ...more })[0];
    return b.ranges[0].pts.map(([, v]) => M.said(b.num, v));
  };
  for (const scale of ["thousand", "million", "Million", "billion", "trillion", "mln", "Mio", "Mio.", "Mrd", "Mrd.", "Tsd.", "Millionen", "crore", "lakh", "millones", "mil millones", "milh\u00f5es", "\u043c\u043b\u043d", "\u043c\u043b\u0440\u0434."])
    for (const gap of [" ", "\u00a0", ""]) assert.deepEqual(under(`1.2${gap}${scale}`), [`0.8${gap}${scale}`, `1.2${gap}${scale}`], "its space and its letters as written");
  // Beside its unit, whether the words end with it or not, and its currency.
  for (const words of ["1.2 million people", "1.2 million+ people", "1.2 million"]) assert.deepEqual(under(words, { unit: "people" }), ["0.8 million people", "1.2 million people"], words);
  assert.deepEqual(under("$1.2 million", { currency: "USD" }), ["$0.8 million", "$1.2 million"]);
  assert.deepEqual(under("1.2 Mio. \u20ac", { currency: "EUR" }), ["\u20ac0.8 Mio.", "\u20ac1.2 Mio."]);
  assert.deepEqual(under("AED 1.2 million / month", { currency: "AED", unit: "/ month" }), ["AED 0.8 million / month", "AED 1.2 million / month"]);
  // The unit itself is no scale, and is said once.
  assert.deepEqual(under("1.2 million", { unit: "million" }), ["0.8 million", "1.2 million"]);
  assert.equal(M.scaleIn("1.2 million", 1.2, "million"), null);
  for (const words of ["1.2 people", "1.2 millionaires", "1.2 and rising", "1.2 of a million"]) assert.equal(M.scaleIn(words, 1.2), null, words);
  for (const words of ["1st", "2nd", "3rd", "4th"]) assert.equal(M.scaleIn(words, parseInt(words, 10)), null, words);
});

test("a scale is read from the start of what follows the number, whatever comes after it", () => {
  const scale = (words, unit, currency) => M.scaleIn(words, parseFloat(words), unit, currency)?.scale ?? null;
  for (const [words, is, unit] of [
    ["1.2 million users", " million"],
    ["1.2M users", "M"],
    ["1.2M+ users", "M"],
    ["1.2k requests in 24h", "k"],
    ["1.2M AED", "M"],
    ["1.2 million dollars", " million"],
    ["1.2 million a day", " million"],
    ["1.2M/day on average", "M"],
    ["1.2M active users", "M", "users"],
    ["12% of users", "%"],
    ["1.2  million   users", " million"],
    ["1.2\u00a0million users", "\u00a0million"],
    // A "." is an abbreviation's own, or ends a sentence.
    ["1.2 Mio. Euro", " Mio."],
    ["1.2 \u043c\u043b\u0440\u0434. \u0440\u0443\u0431\u043b\u0435\u0439", " \u043c\u043b\u0440\u0434."],
    ["1.2 million. Up again", " million"],
    // All of a scale in more than one word, never its first alone.
    ["1.2 lakh crore rupees", " lakh crore"],
    ["1.2L Cr this year", "L Cr"],
    ["1.2 mil millones de euros", " mil millones"],
    // With no space after it, in the scripts that put none.
    ["1.2\u4e07\u4eba\u304c\u53c2\u52a0", "\u4e07"],
    ["5\u5343\u4eba\u4ee5\u4e0a", "\u5343"],
    ["1.2\ub9cc \uba85 \uc774\uc0c1", "\ub9cc"],
    ["1.2\uc5b5\uc6d0 \ub9e4\ucd9c", "\uc5b5"],
    ["1.2ล้านคน", "ล้าน"],
    ["1.2พันล้านบาท", "พันล้าน"],
    ["3 แสนคน", " แสน"],
    // Not the unit, which is said beside it.
    ["1.2 million t of CO2", " million", "t"],
    ["1.2 million a day", null, "million"],
    ["1.2 million active users", null, "million users"],
    ["12% of users", null, "%"],
    // A place, or a word that only starts as one does.
    ["3rd place overall", null],
    ["21st in the list", null],
    ["1.2 millionaires in town", null],
    ["200ms at most", null],
    ["5 km away", null, "m"],
    ["5 months left", null],
    ["12 a day", null],
    ["5\u5343\u514b\u5927\u7c73", null],
    ["3 \u767e\u5206\u70b9\u4e0a\u5347", null],
    ["5 \uc870\uac01 \ub0a8\uc74c", null],
    ["5 พันธุ์ไทย", null],
    // A number after a space is another figure's; one that touches the scale is not.
    ["1.2 million 5", " million"],
    ["1.2B 24h volume", "B"],
    ["1.2M 30-day active users", "M"],
    ["1.2M 2025 sales", "M"],
    ["1.2\u4e07 2025\u5e74", "\u4e07"],
    ["1\u4e072\u5343\u4eba", null],
    // Any counter may follow \ub9cc or \uc5b5, but for the few that make another word of it.
    ["1.2\ub9cc\uac00\uad6c \uacf5\uae09", "\ub9cc"],
    ["1.2\ub9cc\uc7a5 \ud310\ub9e4", "\ub9cc"],
    ["1.2\ub9cc\uc2dc\uac04 \uc774\uc0c1", "\ub9cc"],
    ["1.2\uc2ed\ub9cc\uac00\uad6c", "\uc2ed\ub9cc"],
    ["1.2\ub9cc\uc870\uc6d0 \uaddc\ubaa8", "\ub9cc\uc870"],
    ["1.2\uc870\uc6d0 \ub9e4\ucd9c", "\uc870"],
    ["5 \ub9cc\ud654 \ucd94\ucc9c", null],
    ["5 \ub9cc\ub450 \uc138\ud2b8", null],
    ["3 \ub9cc\ub0a8 \uc774\ud6c4", null],
    // A thousand characters, not a kilobyte.
    ["1.2\u5343\u5b57\u7684\u6587\u7ae0", "\u5343"],
    ["5\u5343\u5b57\u8282\u5927\u5c0f", null],
    ["5\u5343\u5b57\u7bc0\u5927\u5c0f", null],
    ["5\u5146\u5b57\u8282\u5927\u5c0f", null],
    // A long dash starts other words; a short one joins.
    ["1.2M\u2014up 5%", "M"],
    ["1.2M\u20131.5M", null],
    ["1.2M\u20101.5M", null],
    ["1.2M.Up again", null],
    ["5 m'a dit", null],
    ["5 m\u2019a dit", null],
    ["5 \u0e25\u0e49\u0e32\u0e19\u0e35\u0e49\u0e04\u0e19", null],
    // Letters that are part of something else.
    ["5 T-shirts sold", null],
    ["3 K-12 schools", null],
    ["2 M&Ms left", null],
    ["3 B2B deals", null],
    ["5 m\u00b2 of floor", null],
    ["5 m/s of wind", null],
    ["3 m 20 s", null],
    ["3 m20 long", null],
  ]) assert.equal(scale(words, unit), is, `${words} in ${unit ?? "nothing"}`);
  const b = M.blocksOf("stat", { value: "1.2 million users", points: [0.8, 1.2] })[0];
  assert.deepEqual(b.ranges[0].pts.map(([, v]) => M.said(b.num, v)), ["0.8 million", "1.2 million"]);
  assert.equal(M.wordedSaid(b.num, b.words), "1.2 million users", "at rest, as written");
  assert.equal(M.scaleIn("1.2 million users", 1_200_000), null, "points in full");
});

test("a currency after the scale is said once, before it, and the scale is kept", () => {
  const under = (value, currency, more = {}) => {
    const b = M.blocksOf("stat", { value, currency, points: [0.8, 1.2], ...more })[0];
    return b.ranges[0].pts.map(([, v]) => M.said(b.num, v));
  };
  for (const [words, currency, is] of [
    ["1.2M AED", "AED", ["AED 0.8M", "AED 1.2M"]],
    ["1.2M+ AED", "AED", ["AED 0.8M", "AED 1.2M"]],
    ["1.2M USD", "USD", ["$0.8M", "$1.2M"]],
    ["$1.2M USD", "USD", ["$0.8M", "$1.2M"]],
    ["1.2M US$", "USD", ["$0.8M", "$1.2M"]],
    ["US$1.2M", "USD", ["$0.8M", "$1.2M"]],
    ["1.2MUSD", "USD", ["$0.8M", "$1.2M"]],
    ["1.2M\u20ac", "EUR", ["\u20ac0.8M", "\u20ac1.2M"]],
    ["1.2M \u20ac", "EUR", ["\u20ac0.8M", "\u20ac1.2M"]],
    ["1.2M EUR", "EUR", ["\u20ac0.8M", "\u20ac1.2M"]],
    ["1.2 million AED", "AED", ["AED 0.8 million", "AED 1.2 million"]],
    // With no scale there is none, and no sign twice.
    ["1.2 US$", "USD", ["$0.80", "$1.20"]],
    ["1.2 AED", "AED", ["AED 0.80", "AED 1.20"]],
    // Another currency than the card's, or another name for it, is no part of the scale.
    ["1.2M EUR", "USD", ["$0.8M", "$1.2M"]],
    ["1.2M USD", "AED", ["AED 0.8M", "AED 1.2M"]],
    ["1.2M\u20ac", "USD", ["$0.8M", "$1.2M"]],
    ["1.2M A$", "USD", ["$0.8M", "$1.2M"]],
    ["1.2M kr", "SEK", ["SEK 0.8M", "SEK 1.2M"]],
    ["1.2\u4e07\u5186", "JPY", ["\u00a50.8\u4e07", "\u00a51.2\u4e07"]],
    ["1.2 ล้านบาท", "THB", ["THB 0.8 ล้าน", "THB 1.2 ล้าน"]],
    ["1.2M/h", "USD", ["$0.8M/h", "$1.2M/h"]],
    ["$1.2B 24h volume", "USD", ["$0.8B", "$1.2B"]],
  ]) assert.deepEqual(under(words, currency), is, `${words} in ${currency}`);
  assert.deepEqual(under("1.2M\u20ac", undefined), ["0.8M\u20ac", "1.2M\u20ac"], "the words alone say it");
  assert.deepEqual(under("1.2M AED/mo", "AED", { unit: "/mo" }), ["AED 0.8M /mo", "AED 1.2M /mo"], "its unit after it");
  assert.deepEqual(under("-1.2M AED", "AED", { points: [-0.8, -1.2] }), ["AED \u22120.8M", "AED \u22121.2M"]);
});

test("a stat's change is said as given: never turned round, worked out again or lost", () => {
  const change = (d) => M.blocksOf("stat", d)[0].change;
  assert.equal(change({ value: -4200, currency: "USD", change: 12, good: "up" }), 12);
  assert.equal(change({ value: 50, change: -150 }), -150);
  assert.equal(change({ value: 42, change: "+3 ms", points: [30, 39, 42] }), "+3 ms");
  assert.equal(change({ value: 42, change: "+3 ms" }), "+3 ms");
  assert.equal(change({ value: 0, change: 5 }), 5);
  assert.equal(change({ value: 5, change: 0 }), 0);
  assert.equal(change({ value: 5, points: [1, 5] }), "", "none given is none said");
  assert.equal(M.blocksOf("price", { value: 5, series: { "1D": [4, 5] } })[0].change, null, "a price's is worked out from its range");
  assert.equal(one({ type: "trend", value: 5, points: [4, 5] }).change, null);
  // What a hand on the line measures from: never a fall where the card says a rise.
  const from = (d) => M.blocksOf("stat", { points: [10, 20], ...d })[0].ranges[0].from;
  assert.deepEqual([from({ value: 110, change: 10 }), from({ value: -4200, change: 12 }), from({ value: 50, change: -150 }), from({ value: 42, change: "+3 ms" })].map((v) => Math.round(v)), [100, 10, 10, 10]);
});

test("one number of decimals for a block, from every value it shows, never its lead figure alone", () => {
  const price = (value, points, more = {}) => {
    const b = M.blocksOf("price", { value, currency: "USD", series: { "1M": points }, ...more })[0];
    return [value, Math.min(...points)].map((v) => M.said(b.num, v));
  };
  assert.deepEqual(price(150, [148.37, 151.62]), ["$150.00", "$148.37"]);
  assert.deepEqual(price(1, [0.98, 1.02]), ["$1.00", "$0.98"]);
  assert.deepEqual(price(150, [148, 151]), ["$150", "$148"]);
  assert.deepEqual(price(150, [148.37, 151.62], { decimals: 0 }), ["$150", "$148"], "as asked, where it asks");
  assert.deepEqual(price(0.0123, [0.0119, 0.02]), ["$0.0123", "$0.0119"]);
  assert.deepEqual(price(67_000.5, [65_000.25, 70_000]), ["$67,001", "$65,000"], "nor pence on thousands");
  // A low or a high under 1 has its own, and only it.
  const coin = M.blocksOf("price", { value: 2.1, currency: "USD", series: { "1Y": [0.0061, 0.5, 2.1] } })[0];
  assert.deepEqual([0.0061, 0.5, 2.1].map((v) => M.said(M.reach(coin.num, v, coin.asked), v)), ["$0.0061", "$0.50", "$2.10"]);
  assert.equal(M.said(coin.num, 0.0061), "$0.01", "under a hand the figure keeps its card's");
  const asked = M.blocksOf("price", { value: 2.1, currency: "USD", decimals: 2, series: { "1Y": [0.0061, 2.1] } })[0];
  assert.equal(M.said(M.reach(asked.num, 0.0061, asked.asked), 0.0061), "$0.01", "as asked, where it asks");
  const kg = one({ type: "trend", value: 80, unit: "kg", points: [81.4, 80.6, 80] });
  assert.deepEqual([81.4, 80.6, 80].map((v) => M.said(kg.num, v)), ["81.4 kg", "80.6 kg", "80.0 kg"]);
  const split = one({ type: "parts", currency: "AED", items: [{ label: "a", value: 60.5 }, { label: "b", value: 29.5 }] });
  assert.deepEqual([M.said(split.total), M.said(split.total, 60.5)], ["AED 90.00", "AED 60.50"]);
  assert.equal(M.said(one({ type: "parts", items: [{ label: "a", value: 5 }, { label: "b", value: 0.0005 }] }).total, 0.0005), "0.0005", "something is never written as nothing");
});

test("parts: a colour by place, the largest first; past six one quiet Other, last, that still names its own", () => {
  const parts = (n, more = []) => M.blocksOf("breakdown", { items: [...Array.from({ length: n }, (_, i) => ({ label: `P${i + 1}`, value: 100 - i })), ...more] })[0].items;
  assert.deepEqual(parts(3).map((p) => p.hue), ["blue", "lime", "pink"], "three, the last beside the first");
  assert.deepEqual(parts(2, [{ label: "Others", value: 5 }]).map((p) => p.hue), ["blue", "teal", "quiet"]);
  assert.deepEqual(parts(6).map((p) => p.hue), M.HUES);
  assert.deepEqual(parts(7).slice(-1).map((p) => [p.label, p.hue, p.parts]), [["P7", "quiet", []]], "one alone keeps its name");
  const eight = parts(8);
  assert.deepEqual([eight.length, eight[6].label, eight[6].value, eight[6].hue, eight[6].parts.map((p) => p.label)], [7, "Other", 94 + 93, "quiet", ["P7", "P8"]]);
  assert.deepEqual(parts(7, [{ label: "other", value: 500 }]).slice(-1)[0].parts.map((p) => p.label), ["P7", "other"]);
  assert.deepEqual(parts(1, [{ label: "Other people's money", value: 200 }]).map((p) => p.hue), ["blue", "teal"], "only a part that is just that is Other");
  assert.deepEqual([0, 0.2, 1, 49.6, 99, 99.7, 100].map(M.shareWords), ["0%", "<1%", "1%", "50%", "99%", ">99%", "100%"]);
});

test("the agent's own words are on the card: a verdict, a headline, a summary said nowhere else", () => {
  const compare = M.blocksOf("compare", { verdict: " Silverene B, by a mile ", options: [{ name: "A", values: { x: 1 } }], note: "n" });
  assert.deepEqual(compare.map((b) => b.type), ["say", "options", "text"]);
  assert.deepEqual(compare[0], { type: "say", text: "Silverene B, by a mile", big: false });
  assert.equal(M.blocksOf("compare", { verdict: "B", options: [] })[0].big, false, "a verdict is read as words, however short");
  assert.deepEqual(M.blocksOf("compare", { best: 0, options: [{ name: "A", values: {} }, { name: "B", values: {} }] }).map((b) => b.type), ["options"], "none is counted for it");
  assert.deepEqual(M.blocksOf("timeline", { big: "12 days left", events: ["a"] })[0], { type: "say", text: "12 days left", big: true });
  assert.equal(M.blocksOf("timeline", { big: "Twelve days left", events: [] })[0].big, false);
  assert.equal(M.blocksOf("timeline", { big: 12, events: [] })[0].text, "12");
  // Drawn from a first template only: a block neither is one nor brings one.
  assert.deepEqual(M.blocksOf("blocks", { blocks: [{ type: "say", text: "x" }] }), []);
  assert.deepEqual(M.blocksOf("blocks", { blocks: [{ type: "options", verdict: "x", options: [] }, { type: "steps", big: "x", steps: [] }] }).map((b) => b.type), ["options", "steps"]);

  const c = { title: "Flats", subtitle: "Marina", summary: "Silverene B wins on rent" };
  assert.deepEqual(M.withSummary(compare, c).slice(-1), [{ type: "text", text: "Silverene B wins on rent" }]);
  for (const summary of ["", "  ", "flats", "Marina.", "SILVERENE B, BY A MILE.", "N"]) assert.equal(M.withSummary(compare, { ...c, summary }).length, compare.length, `said already: ${summary}`);
});

test("more to give where any range has a line, not the first alone", () => {
  assert.equal(M.hasMore([one({ type: "trend", value: 2, ranges: { "1D": [1], "1Y": [1, 2] } })]), true);
  assert.equal(M.hasMore([one({ type: "trend", value: 2, ranges: { "1D": [1], "1Y": [2] } })]), false);
});

test("each of the six first templates is blocks, from the data it already has", () => {
  const price = M.blocksOf("price", { value: 110, currency: "USD", range: "1D", series: { "1Y": { points: [50, 100] }, "1D": { points: [100, 105], prev: 100 } }, rows: [{ label: "P/E", value: "6.8", tone: "up" }], note: "Delayed" });
  assert.deepEqual(price.map((b) => b.type), ["trend", "facts", "text"]);
  assert.deepEqual([price[0].good, price[0].span, price[0].ranges.map((r) => [r.name, r.from]), price[0].on], ["up", true, [["1D", 100], ["1Y", 50]], 0]);
  assert.deepEqual(price[1].items, [{ label: "P/E", value: "6.8", note: "", tone: "up" }]);

  const stat = M.blocksOf("stat", { value: 81.4, unit: "kg", change: -2, change_note: "past month", good: "down", goal: 78, chart: "bars", points: [83, 82, 81.4], stats: [{ label: "Low", value: "81.2" }] });
  assert.deepEqual(stat.map((b) => b.type), ["trend", "facts"]);
  assert.deepEqual([stat[0].good, stat[0].kind, stat[0].goal, stat[0].note], ["down", "bars", { value: 78, label: "Goal" }, "past month"]);
  assert.ok(Math.abs(stat[0].ranges[0].from - 81.4 / 0.98) < 1e-9, "what it was, from its change");
  assert.equal(M.blocksOf("stat", { value: 5 })[0].good, "none", "a stat sent before `good` is told in ink");
  const told = M.blocksOf("stat", { value: "On track", change: "steady" });
  assert.deepEqual([told.map((b) => b.type), told[0].words, told[0].change], [["trend"], "On track", "steady"], "a stat in words is its figure, as a number is, with its change beside it");

  const compare = M.blocksOf("compare", { best_by: "Rent", options: [{ name: "A", values: { Rent: "AED 9,500" } }, { name: "B", values: { Rent: "AED 8,200" } }], note: "n" });
  assert.deepEqual([compare.map((b) => b.type), compare[0].best, compare[0].by], [["options", "text"], 1, "Rent"]);

  const split = M.blocksOf("breakdown", { kind: "donut", currency: "AED", items: [{ label: "Rent", value: 75 }, { label: "Other", value: 20 }, { label: "Fun", value: 5 }] })[0];
  assert.deepEqual([split.kind, split.total.value, split.items.map((i) => [i.label, Math.round(i.share), i.hue])], ["ring", 100, [["Rent", 75, "blue"], ["Fun", 5, "teal"], ["Other", 20, "quiet"]]], "Other is last, whatever its size");

  const steps = M.blocksOf("timeline", { events: [{ when: "2 Dec", text: "a", state: "done" }, { text: "b", state: "now" }, { text: "c" }] })[0];
  assert.deepEqual([steps.type, steps.now, steps.steps.map((s) => s.state)], ["steps", 1, ["done", "now", ""]]);

  const list = M.blocksOf("list", { items: ["x", { text: "y", done: true, value: "9" }] })[0];
  assert.deepEqual([list.type, list.check, list.items.map((i) => [i.text, i.done, i.value])], ["items", true, [["x", false, ""], ["y", true, "9"]]]);
});

test("a kind not known is left out, and what is beside it is drawn; a template not known has no blocks", () => {
  const read = M.blocksOf("blocks", { blocks: [{ type: "treemap", items: [] }, { type: "text", text: "Here" }, null, 7, "x", { type: "trend" }, { type: "trend", value: "12" }] });
  assert.deepEqual(read, [{ type: "text", text: "Here" }]);
  assert.deepEqual(M.blocksOf("hologram", { a: 1 }), []);
  for (const d of [{}, { blocks: null }, { blocks: {} }]) assert.deepEqual(M.blocksOf("blocks", d), []);
  assert.equal(M.blocksOf("blocks", { blocks: Array(40).fill({ type: "text", text: "a" }) }).length, 12, "no more than the hub takes");
});

test("a block with nothing in it is known for one", () => {
  for (const [t, d] of [["list", {}], ["timeline", { events: [] }], ["breakdown", {}], ["compare", {}]]) assert.equal(M.blocksOf(t, d).some(M.filled), false, t);
  assert.equal(M.filled(one({ type: "metrics", items: [{ label: "a", value: "no figure" }] })), false);
  assert.equal(M.filled(one({ type: "trend", value: 0 })), true, "nothing is a figure too");
});

test("figures too large for their digits are powers of ten; a split of them still adds up", () => {
  assert.equal(M.said({ value: 1.5e18, currency: "USD", unit: "", decimals: 0 }), "$1.5E18");
  assert.equal(M.said({ value: -2_400.5, currency: "AED", unit: "", decimals: 1 }), "AED \u22122,400.5");
  assert.equal(M.said({ value: 12, currency: "", unit: "%", decimals: 0 }), "12%");
  const huge = one({ type: "parts", items: [{ label: "a", value: 1e308 }, { label: "b", value: 5e307 }] });
  assert.deepEqual(huge.items.map((i) => Math.round(i.share)), [67, 33]);
  const over = one({ type: "parts", items: [{ label: "a", value: 1e308 }, { label: "b", value: 1e308 }] });
  assert.deepEqual([over.items.map((i) => i.share), M.said(over.total)], [[50, 50], "\u221e"], "past the largest number, which the hub refuses");
  assert.deepEqual(one({ type: "parts", items: [{ label: "a", value: 0 }] }).items.map((i) => i.share), [0]);
});

test("a line of nothing, of one point, of one level, and under zero", () => {
  const s = P.scaleOf([]);
  assert.deepEqual([P.paths([], s, 100), Number.isFinite(s.y(0))], [{ line: "", area: "" }, true]);
  const flat = P.scaleOf([5, 5, 5]);
  assert.equal(flat.y(5), 0.5, "one level runs through the middle");
  const point = P.paths([5], P.scaleOf([5]), 100);
  assert.match(point.line, /^M0,50/, "one point is a level line, edge to edge");
  assert.match(point.line, /1000,50$/);
  const under = P.scaleOf([-10, -5]);
  assert.ok(under.y(-5) < under.y(-10), "less is lower, under zero too");
});

test("a bar runs from zero to its value, down as well as up", () => {
  const s = P.scaleOf([10, -5], [0], 0, 0);
  const [up, down] = [P.bar(10, s), P.bar(-5, s)];
  assert.ok(Math.abs(up.top) < 1e-9 && Math.abs(up.height - 2 / 3) < 1e-9);
  assert.ok(Math.abs(down.top - 2 / 3) < 1e-9 && Math.abs(down.height - 1 / 3) < 1e-9);
  assert.equal(P.bar(0, s).height, 0);
});

test("a ring's slices: one a whole ring, a sliver still seen, nothing for nothing", () => {
  assert.deepEqual(P.ring([], 54, 74), []);
  assert.deepEqual(P.ring([0, 0], 54, 74), ["", ""]);
  const [whole] = P.ring([100], 54, 74);
  assert.ok(whole.length > 0 && !/NaN/.test(whole));
  const [, sliver] = P.ring([99.999, 0.001], 54, 74);
  assert.ok(sliver.length > 0);
});

test("when a point was: an hour in a day, a day in a year, else a month; nothing for a bare index or no date", () => {
  const D = 86_400_000;
  const t = Date.UTC(2026, 11, 20, 12);
  assert.match(W.whenAt(t, t - D, t), /^\d\d:\d\d$/);
  assert.match(W.whenAt(t, t - 30 * D, t), /^\d+ Dec$/);
  assert.match(W.whenAt(t, t - 900 * D, t), /^Dec 2026$/);
  assert.equal(W.whenAt(t / 1000, t / 1000 - 30 * 86_400, t / 1000), W.whenAt(t, t - 30 * D, t), "seconds as milliseconds");
  for (const at of [0, 5, 1e17, NaN, Infinity]) assert.equal(W.whenAt(at, 0, at), "", String(at));
});

test("points a day apart at one time of day are their dates alone; any other time is still said", () => {
  const D = 86_400_000;
  const say = (ats, end = false) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)));
  const days = (n, h = 0, m = 0) => Array.from({ length: n }, (_, i) => new Date(2026, 11, 24 + i, h, m).getTime());
  assert.deepEqual(say(days(3)), ["24 Dec", "25 Dec", "26 Dec"]);
  assert.deepEqual(say(days(3, 14, 20)), ["24 Dec", "25 Dec", "26 Dec"], "whatever time that is");
  assert.deepEqual(say(days(3).map((x) => x / 1000)), ["24 Dec", "25 Dec", "26 Dec"], "seconds too");
  assert.deepEqual([say(days(2)), say(days(2), true)], [["24 Dec", "25 Dec"], ["24 Dec", "25 Dec"]], "two of them, under the line as well");
  const odd = days(3);
  odd[1] += 5 * 60_000;
  assert.deepEqual(say(odd), ["24 Dec, 00:00", "25 Dec, 00:05", "26 Dec, 00:00"], "one apart, and each says its own");
  assert.deepEqual(say([0, 1, 2, 3, 4].map((i) => odd[0] + (i * D) / 2)), ["24 Dec, 00:00", "24 Dec, 12:00", "25 Dec, 00:00", "25 Dec, 12:00", "26 Dec, 00:00"], "twice a day");
  const noon = Date.UTC(2026, 11, 24, 12);
  assert.deepEqual([[], [noon], [noon, noon], [noon, noon + 20_000], [1, 2, 3]].map(W.datedBy), ["", "", "", "", ""], "one moment, or no time at all");
  assert.deepEqual(say([odd[0], odd[0] + 20_000]), ["00:00", "00:00"]);
});

test("plain dates that end on a live point are those dates still; the live one alone is by this device's clock", () => {
  const was = process.env.TZ;
  const say = (ats, end = false) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)));
  const dec = (d, h = 0, m = 0) => Date.UTC(2026, 11, d, h, m);
  try {
    for (const [zone, hour, late] of [["America/New_York", "10:20", ["23 Dec, 21:00", "23 Dec"]], ["Asia/Dubai", "19:20", ["24 Dec, 06:00", "24 Dec"]]]) {
      process.env.TZ = zone;
      const month = [dec(1), dec(10), dec(20), dec(24, 15, 20)];
      assert.equal(W.datedBy(month), "live");
      for (const end of [false, true]) assert.deepEqual(say(month, end), ["1 Dec", "10 Dec", "20 Dec", "24 Dec"], zone);
      assert.deepEqual(say(month.map((x) => x / 1000)), ["1 Dec", "10 Dec", "20 Dec", "24 Dec"], `${zone}, in seconds`);
      // A short line: the live one's hour is its own, and is said under a hand.
      const week = [dec(22), dec(23), dec(24, 15, 20)];
      assert.deepEqual([say(week), say(week, true)], [["22 Dec", "23 Dec", `24 Dec, ${hour}`], ["22 Dec", "23 Dec", "24 Dec"]], zone);
      assert.deepEqual(say([dec(23), dec(24, 2)]), ["23 Dec", late[0]], `${zone}, two of them, never an hour alone beside a date`);
      assert.deepEqual(say([dec(22), dec(24, 2)], true), ["22 Dec", late[1]], `${zone}, the live one's own date here`);
      // Some seconds past midnight is live too, not one time of day.
      assert.equal(W.datedBy([dec(22), dec(23), dec(24) + 20_000]), "live");
      // Within a day of the first there are no days to tell: hours, as before.
      assert.equal(W.datedBy([dec(24), dec(24, 15)]), "");
      assert.match(say([dec(24), dec(24, 15)])[0], /^\d\d:00$/);
    }
    // The device's own midnights, the last after its clocks change, are no live line.
    process.env.TZ = "Europe/London";
    const march = [27, 28, 29].map((d) => new Date(2027, 2, d).getTime());
    assert.deepEqual(say(march), ["27 Mar", "28 Mar", "29 Mar"]);
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("a live last point never reads a day before the one ahead of it: then it has that one's date, and no hour", () => {
  const was = process.env.TZ;
  const say = (ats, end = false) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)));
  const dec = (d, h = 0) => Date.UTC(2026, 11, d, h);
  const days = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => dec(from + i));
  try {
    // 21:00 on 23 Dec in New York, where today's point in UTC is there already.
    process.env.TZ = "America/New_York";
    const short = [...days(22, 24), dec(24, 2)];
    for (const end of [false, true]) assert.deepEqual(say(short, end), ["22 Dec", "23 Dec", "24 Dec", "24 Dec"]);
    assert.deepEqual(say(short.map((x) => x / 1000)), ["22 Dec", "23 Dec", "24 Dec", "24 Dec"], "in seconds");
    const long = [...days(11, 24), dec(24, 2)];
    assert.deepEqual(say(long).slice(-3), ["23 Dec", "24 Dec", "24 Dec"]);
    assert.deepEqual([say(long, true)[0], say(long, true).at(-1)], ["11 Dec", "24 Dec"], "and under the plot");
    // 21:00 on 31 Dec, on a line of months.
    const months = [...Array.from({ length: 25 }, (_, i) => Date.UTC(2025, i, 1)), Date.UTC(2027, 0, 1, 2)];
    assert.deepEqual(say(months).slice(-3), ["Dec 2026", "Jan 2027", "Jan 2027"]);
    // No point for today yet: the live one is on the day ahead of it, and says its hour.
    assert.deepEqual(say([...days(21, 23), dec(24, 2)]), ["21 Dec", "22 Dec", "23 Dec", "23 Dec, 21:00"]);
    // East of UTC its day here is never the earlier.
    process.env.TZ = "Asia/Dubai";
    assert.deepEqual(say(short), ["22 Dec", "23 Dec", "24 Dec", "24 Dec, 06:00"]);
    assert.deepEqual(say(long).slice(-2), ["24 Dec", "24 Dec"]);
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("points at one time of day here are its own dates over a change of the clocks, though all but the last are midnight UTC", () => {
  const was = process.env.TZ;
  const say = (ats, end = false) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)));
  const both = (ats) => [say(ats), say(ats, true)];
  try {
    process.env.TZ = "America/New_York";
    // 20:00 in summer time is midnight UTC, and 19:00 in winter time.
    const autumn = [29, 30, 31, 32].map((d) => new Date(2026, 9, d, 20).getTime());
    assert.deepEqual(autumn.map((x) => new Date(x).getUTCHours()), [0, 0, 0, 1], "the clocks change before the last");
    const spring = [11, 12, 13, 14].map((d) => new Date(2027, 2, d, 19).getTime());
    assert.deepEqual(spring.map((x) => new Date(x).getUTCHours()), [0, 0, 0, 23], "and in spring");
    for (const [ats, is] of [[autumn, ["29 Oct", "30 Oct", "31 Oct", "1 Nov"]], [spring, ["11 Mar", "12 Mar", "13 Mar", "14 Mar"]]]) assert.deepEqual(both(ats), [is, is]);
    // At any other minute the last is live, and the rest are plain dates.
    const live = [...autumn.slice(0, -1), autumn.at(-1) + 20 * 60_000];
    assert.deepEqual(say(live), ["30 Oct", "31 Oct", "1 Nov", "1 Nov, 20:20"]);
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("a stat's words with a long run of spaces in them are read in one pass", () => {
  // The hub keeps 2,000 characters of a stat's words, and trims only their ends.
  const started = performance.now();
  for (const gap of [" ", "\n", "\u00a0", "\t "]) for (const [lead, end] of [["1.2", "x"], ["On", "track"], ["1.2M", "+ people"], ["1.2M", "AED"], ["1.2 +", "+ x"]]) {
    const value = lead + gap.repeat(1990 / gap.length) + end;
    for (const more of [{}, { unit: "people" }, { currency: "AED" }]) assert.equal(M.blocksOf("stat", { value, points: [0.8, 1.2], ...more })[0].ranges[0].pts.length, 2);
    assert.ok(performance.now() - started < 2000, "never cubic");
  }
  // Nor by a long run of what a scale is made of, whether it ends as one or not.
  for (const run of ["mil ", "M", "\u5341", "\u5343", "\u4e07", "\uc870", "\uc2ed\ub9cc", "\ub9cc", "แสน", "ล้าน", "\u0301"]) for (const end of ["", "x", " 5", "\uac01"]) {
    const value = `1.2${run.repeat(1990 / run.length)}${end}`;
    for (const more of [{}, { unit: value.slice(3) }, { currency: "AED" }]) assert.equal(M.blocksOf("stat", { value, points: [0.8, 1.2], ...more })[0].ranges[0].pts.length, 2);
    assert.ok(performance.now() - started < 2000, "in one pass");
  }
});

test("now, in the first minute of a day that starts here as it does in UTC, is that day's date alone", () => {
  const was = process.env.TZ;
  const say = (ats, end = false) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)));
  const line = (month, late) => [22, 23, 24].map((d, i) => Date.UTC(2026, month, d) + (i === 2 ? late : 0));
  try {
    for (const zone of ["UTC", "Europe/London", "Africa/Accra"]) {
      process.env.TZ = zone;
      for (const late of [1000, 5000, 59_000]) for (const end of [false, true]) for (const unit of [1, 1000]) assert.deepEqual(say(line(11, late).map((x) => x / unit), end), ["22 Dec", "23 Dec", "24 Dec"], `${zone}, ${late} ms past`);
      assert.deepEqual(say(line(11, 60_000)), ["22 Dec", "23 Dec", "24 Dec, 00:01"], `${zone}, a minute past`);
    }
    // Where the day starts at another hour than in UTC, that hour is said: it is none of the others'.
    process.env.TZ = "Europe/London";
    assert.deepEqual(say(line(5, 5000)), ["22 Jun", "23 Jun", "24 Jun, 01:00"]);
    process.env.TZ = "Asia/Dubai";
    assert.deepEqual(say(line(11, 5000)), ["22 Dec", "23 Dec", "24 Dec, 04:00"]);
    process.env.TZ = "America/New_York";
    assert.deepEqual(say(line(11, 5000)), ["22 Dec", "23 Dec", "23 Dec, 19:00"]);
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("a line of plain dates up to the last date there can be is still written", () => {
  const was = process.env.TZ;
  const D = 86_400_000;
  const most = 8.64e15;
  try {
    for (const zone of ["America/New_York", "UTC", "Asia/Dubai", "Pacific/Kiritimati", "Etc/GMT+12"]) {
      process.env.TZ = zone;
      for (const ats of [[most - 2 * D, most - D, most], [most - 900 * D, most], [most - 2 * D, most - D], [most, most], [most]])
        for (const end of [false, true]) for (const at of ats) assert.match(W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats)), /\d/, `${zone}, ${(most - at) / D} days before it`);
      assert.equal(W.whenAt(most - D, most - 2 * D, most, false, W.datedBy([most - 2 * D, most - D, most])), new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(most - D), zone);
    }
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("points all at midnight UTC are those dates in every zone, on a line of any length and at both its ends", () => {
  const was = process.env.TZ;
  const all = (ats) => [false, true].map((end) => ats.map((at) => W.whenAt(at, ats[0], ats.at(-1), end, W.datedBy(ats))));
  const both = (words) => [words, words];
  try {
    for (const zone of ["America/New_York", "Pacific/Honolulu", "UTC", "Asia/Dubai", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      if (zone === "America/New_York") assert.equal(new Date(Date.UTC(2026, 11, 21)).getDate(), 20, "the zone is this test's own");
      const short = [21, 22, 24].map((d) => Date.UTC(2026, 11, d));
      assert.deepEqual(all(short), both(["21 Dec", "22 Dec", "24 Dec"]), zone);
      assert.deepEqual(all(short.map((x) => x / 1000)), both(["21 Dec", "22 Dec", "24 Dec"]), `${zone}, in seconds`);
      assert.deepEqual(all(short.slice(0, 2)), both(["21 Dec", "22 Dec"]), `${zone}, two of them`);
      // The first of each month for two years, over the changes of the clocks, ending in Dec 2026.
      const months = Array.from({ length: 25 }, (_, i) => Date.UTC(2024, 11 + i, 1));
      const names = months.map((x) => new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(x));
      assert.deepEqual([names[0], names.at(-1)], ["Dec 2024", "Dec 2026"]);
      assert.deepEqual(all(months), both(names), zone);
      assert.deepEqual(all(months.slice(-6)).map((w) => w.at(-1)), ["1 Dec", "1 Dec"], `${zone}, half a year`);
    }
    // One before the last at another time, and they are moments, by this device's clock.
    process.env.TZ = "America/New_York";
    const moments = [Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 22, 15), Date.UTC(2026, 11, 24)];
    assert.deepEqual(all(moments)[0], ["20 Dec, 19:00", "22 Dec, 10:00", "23 Dec, 19:00"]);
    // The device's own midnights are its own dates still.
    assert.deepEqual(all([21, 22, 24].map((d) => new Date(2026, 11, d).getTime())), both(["21 Dec", "22 Dec", "24 Dec"]));
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});

test("drawn only where the hub says cards_ux_v2; the picture tests' stand-in says it as a hub does", async () => {
  const line = (globalThis.__cards2Line = { status: null });
  const D = await load("chat/cardsData", {
    "../sync": "const read = async () => ({}); const lineDown = () => false; const status = () => globalThis.__cards2Line.status;",
    "../features": "const hasFeatureIn = (s, id) => s?.features?.includes('feat:' + id) === true;",
  });
  assert.equal(D.cards2(), false, "before any welcome");
  line.status = { features: ["feat:pill_link_cards"] };
  assert.equal(D.cards2(), false, "a hub that has cards alone");
  line.status = { features: ["feat:pill_link_cards", "feat:cards_ux_v2"] };
  assert.equal(D.cards2(), true);
  D.standInCards({ cards: [] });
  assert.equal(D.cards2(), false, "a stand-in hub that does not say it");
  D.standInCards({ cards: [], features: ["cards_ux_v2"] });
  assert.equal(D.cards2(), true);
  D.standInCards(null);
  line.status = { features: [] };
  assert.equal(D.cards2(), false);
});

test("wired: one look, no switch of its own, no press, no Share of a card that stays in Pill, its words said once", () => {
  assert.equal(existsSync(new URL("../src/cards2/stage.ts", import.meta.url)), false);
  const card = source("chat/InAppCard.tsx");
  const all = [card, source("main.tsx"), source("cards2/model.ts"), source("cards2/Blocks.tsx"), source("design/cards2.css")].join("\n");
  assert.doesNotMatch(all, /data-look|hueOf|--c2-own|stageCards2|"tint"/, "Ink alone");
  assert.doesNotMatch(source("cards2/Blocks.tsx"), /cardAction|\bact\b|role="checkbox"|on\.act/, "polls and checklists are read until a press is kept");
  assert.match(card, /const shares = \(\) => on\(\) && !isPublic\(\) && !stays\(props\.view, props\.content\);/);
  assert.equal((card.match(/shares\(\)/g) ?? []).length, 2, "both strips ask it");
  assert.equal((card.match(/setSharing\(true\)/g) ?? []).length, 2, "and nothing else opens the share sheet");
  assert.match(card, /<Show when=\{props\.c\.summary && TEMPLATES\.includes\(props\.c\.template\)\}>/, "a template not known says its summary once");
  assert.match(card, /props\.c\.template !== "blocks" && props\.c\.summary/, "a card of blocks never draws its summary");
  assert.match(source("design/late.ts"), /import "\.\/cards\.css";[\s\S]*import "\.\/cards2\.css";/);
  const css = source("design/cards2.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /:dir\(/, "by the attribute (css-dir-lowering.test.mjs)");
  assert.match(card, /TEMPLATES\.includes\(props\.c\.template\) \? withSummary\(/, "the first templates' summary is drawn, and no other's");
  assert.match(card, /above\(\)\.length \? \(\["-"\] as const\) : \[\]/, "no divider over Revoke alone");
  assert.match(css, /\.c2-plot-b:focus-visible \.c2-hair/, "the keyboard's place on a plot is seen before it moves");
  const counts = raw("cards2/Blocks.tsx").match(/<bdi>\{t\("(?:chat\.doneOf|assistant\.card\.(?:nMore|nParts))"/g) ?? [];
  assert.equal(counts.length, 4, "a count keeps its order on a page that reads the other way");
  assert.match(css, /touch-action: pan-y;/, "a finger that goes up or down on a plot scrolls the chat");
});

test("no bare class: the boards' own (`ring`, `bar`, `on`, `done`) would reach a card drawn in a thread", () => {
  const drawn = ["Blocks", "Plot", "Figure"].map((f) => source(`cards2/${f}.tsx`)).join("\n");
  // `ic s`: the app's own mark (`<Ic>`), at the size its words take.
  const own = /^(?:c2-[\w-]+|is-[\w-]*|num|u-sr|ic|s)$/;
  const plain = [...drawn.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/));
  const keyed = [...drawn.matchAll(/class=\{\{([^}]*(?:\$\{[^}]*\}[^}]*)*)\}\}/g)].flatMap((m) => [...m[1].matchAll(/(?:^|[{,]\s*)"?([\w-]+)"?\s*:/g)].map((k) => k[1]));
  assert.ok(plain.length > 30 && keyed.length > 10);
  assert.deepEqual([...plain, ...keyed].filter((c) => !own.test(c)), []);
  const css = source("design/cards2.css").replace(/\/\*[\s\S]*?\*\//g, "");
  // `r`: a table's cell of figures, cards.css's own.
  const shared = /^(?:iac-|c2-|is-|tcard$|u-|num$|v2$|fresh$|full$|off$|ic$|r$)/;
  assert.deepEqual([...new Set([...css.matchAll(/\.([a-z][\w-]*)(?=[^{};]*\{)/g)].map((m) => m[1]))].filter((c) => !shared.test(c)), []);
});

test("a card's own words are said in the app's language, its dates too, and what an agent wrote never is", async () => {
  const [Current, Cards, When, Simplified, Traditional] = await loadMany(["i18n/current", "cards2/model", "cards2/when", "i18n/catalogs/zh-CN/index", "i18n/catalogs/zh-TW/index"], { "./catalogs": "const wordsOf = (locale, namespace) => globalThis.__cardWords[locale]?.[namespace];", "./store": "const activeLocale = () => globalThis.__cardLocale;" });
  globalThis.__cardWords = { "zh-CN": Simplified.words, "zh-TW": Traditional.words };
  Current.localeReadBy(() => globalThis.__cardLocale);
  const each = (say) => ["en", "zh-CN", "zh-TW"].map((l) => ((globalThis.__cardLocale = l), say()));
  const at = new Date(2026, 11, 7, 14, 20).getTime();
  const D = 86_400_000;
  assert.deepEqual(each(() => When.whenAt(at, at - D, at)), ["14:20", "14:20", "14:20"]);
  assert.deepEqual(each(() => When.whenAt(at, at - 7 * D, at)), ["7 Dec, 14:20", "12月7日 14:20", "12月7日 14:20"]);
  assert.deepEqual(each(() => When.whenAt(at, at - 30 * D, at)), ["7 Dec", "12月7日", "12月7日"]);
  assert.deepEqual(each(() => When.whenAt(at, at - 900 * D, at)), ["Dec 2026", "2026年12月", "2026年12月"]);
  const dates = [Date.UTC(2026, 11, 7), Date.UTC(2026, 11, 8)];
  assert.deepEqual(each(() => When.whenAt(dates[0], ...dates, false, When.datedBy(dates))), ["7 Dec", "12月7日", "12月7日"], "a plain date");
  assert.deepEqual(each(() => When.rangeWords("3m")), ["past 3 months", "过去 3 个月", "過去 3 個月"]);
  assert.equal(When.rangeWords("Q3"), "Q3", "a name of the agent's own is kept");
  assert.deepEqual(each(() => Cards.blocksOf("stat", { value: 81, goal: 78 })[0].goal.label), ["Goal", "目标值", "目標值"]);
  assert.equal(each(() => Cards.blocksOf("blocks", { blocks: [{ type: "trend", value: 1, goal: 2, goal_label: "Daily goal" }] })[0].goal.label)[1], "Daily goal");
  const parts = (label) => Cards.blocksOf("breakdown", { items: [...Array.from({ length: 8 }, (_, i) => ({ label: `P${i}`, value: 90 - i })), { label, value: 99 }] })[0].items;
  assert.deepEqual(each(() => parts("Other").at(-1).label), ["Other", "其他", "其他"]);
  assert.equal(each(() => parts("其他").filter((p) => p.label === "其他").length)[1], 1, "never two of them");
  globalThis.__cardLocale = "en";
});

test("no words of a card's own are written past the catalogs", () => {
  const files = [...["Blocks", "Plot", "Figure"].map((f) => [f, raw(`cards2/${f}.tsx`)]), ["when", raw("cards2/when.ts")], ["model", raw("cards2/model.ts")], ["InAppCard", raw("chat/InAppCard.tsx")]];
  const found = [];
  for (const [f, text] of files) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // Between tags; in what is read out or shown on hover; and beside a menu's line or a block's label.
    for (const m of code.matchAll(/<\/?[\w.]+(?:\s[^<>]*)?>\s*([A-Za-z][A-Za-z ,.']{2,}?)\s*(?=<|\{)/g)) found.push(`${f}: ${m[1]}`);
    for (const m of code.matchAll(/(?:aria-label|data-tip|title|label)=(?:"([^"]*[A-Za-z][^"]*)"|\{`([^`]*)`\})/g)) if (/[A-Za-z]{2,}/.test((m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, ""))) found.push(`${f}: ${m[1] ?? m[2]}`);
    for (const m of code.matchAll(/\blabel: "([^"]+)"|(?:\?|:|\|\|) "([A-Z][a-z]+(?: [^"]*)?)"/g)) found.push(`${f}: ${m[1] ?? m[2]}`);
  }
  assert.deepEqual(found, []);
});

test("a mini-app's card kit is built from plain figures and lines: none of the app's words, store or page comes with it", () => {
  const from = (p) => [...raw(p).matchAll(/^import (?!type)[^;]*?"([^"]+)";|^export \* from "([^"]+)";/gm)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(from("cards2/kit/kit.ts"), ["number-flow", "../num", "../plot"]);
  assert.deepEqual(from("cards2/num.ts"), []);
  assert.deepEqual(from("cards2/plot.ts"), ["d3-shape"]);
});
