// The times a thread draws (src/times.ts): the short local clock, the full date and time on hover, and a run's
// start, finish and duration. Local dates are built with the local constructor, so the zone the test runs in is moot.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { clock, dayClock, fullTime, isoTime, isoDuration, spanTitle, dur } = await load("times");

const NOW = new Date(2026, 11, 9, 18, 0, 0).getTime();
const today = (h, m, s) => new Date(2026, 11, 9, h, m, s).getTime();

test("today's time is HH:MM:SS, two digits each, 24-hour", () => {
  assert.equal(clock(today(14, 3, 22), NOW), "14:03:22");
  assert.equal(clock(today(9, 5, 7), NOW), "09:05:07");
  assert.equal(clock(today(0, 0, 0), NOW), "00:00:00");
});

test("an earlier day says its date; another year says its year too", () => {
  assert.equal(clock(new Date(2026, 11, 7, 14, 3, 22).getTime(), NOW), "7 Dec, 14:03:22");
  assert.equal(clock(new Date(2025, 0, 31, 23, 59, 59).getTime(), NOW), "31 Jan 2025, 23:59:59");
});

test("a thing opened to be read says the same moment to the minute", () => {
  assert.equal(dayClock(today(9, 5, 7), NOW), "09:05");
  assert.equal(dayClock(new Date(2026, 11, 7, 14, 3, 59).getTime(), NOW), "7 Dec, 14:03");
  assert.equal(dayClock(new Date(2025, 0, 31, 23, 59, 59).getTime(), NOW), "31 Jan 2025, 23:59");
});

test("an unknown time says nothing", () => {
  for (const v of [0, null, undefined, Number.NaN]) {
    assert.equal(dayClock(v, NOW), "");
    assert.equal(clock(v, NOW), "");
    assert.equal(fullTime(v), "");
    assert.equal(isoTime(v), undefined);
    assert.equal(spanTitle(v, v, false, NOW), "");
  }
});

test("the full time names the day, the date and the second, as the spec writes it", () => {
  assert.equal(fullTime(today(14, 3, 22)), "Wed, 9 Dec 2026, 14:03:22");
  assert.equal(fullTime(new Date(2026, 11, 7, 12, 48, 5).getTime()), "Mon, 7 Dec 2026, 12:48:05");
});

test("a <time>'s ISO moment is the instant itself, in UTC", () => {
  const iso = isoTime(today(14, 3, 22));
  assert.match(iso, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
  assert.equal(Date.parse(iso), today(14, 3, 22));
  assert.equal(isoTime(Date.UTC(2026, 11, 9, 10, 3, 22)), "2026-12-09T10:03:22.000Z");
});

test("a length of time as ISO 8601", () => {
  assert.equal(isoDuration(0), "PT0S");
  assert.equal(isoDuration(400), "PT0S");
  assert.equal(isoDuration(12_000), "PT12S");
  assert.equal(isoDuration(125_000), "PT2M5S");
  assert.equal(isoDuration(3_780_000), "PT1H3M");
  assert.equal(isoDuration(-1), undefined);
  assert.equal(isoDuration(Number.NaN), undefined);
});

test("a run with pauses between its parts says how long it worked, not the time between", () => {
  assert.equal(spanTitle(today(14, 0, 0), today(14, 1, 10), false, NOW, 20_000), "Started 14:00:00, finished 14:01:10 (20 s)");
});

test("a run's tooltip says its start, finish and duration, with no dots between", () => {
  const t = spanTitle(today(14, 3, 22), today(14, 3, 24), false, NOW);
  assert.equal(t, "Started 14:03:22, finished 14:03:24 (2 s)");
  assert.doesNotMatch(t, /·|•/);
  assert.equal(spanTitle(today(14, 0, 0), today(14, 2, 0), false, NOW), "Started 14:00:00, finished 14:02:00 (2 min)");
});

test("a run under a second has no duration; one still running says only when it started; one second says At", () => {
  assert.equal(spanTitle(today(14, 3, 22), today(14, 3, 22) + 400, false, NOW), "At 14:03:22");
  assert.equal(spanTitle(today(14, 3, 22) + 800, today(14, 3, 23) + 100, false, NOW), "Started 14:03:22, finished 14:03:23");
  assert.equal(spanTitle(today(14, 3, 22), today(14, 5, 0), true, NOW), "Started 14:03:22");
  assert.equal(spanTitle(today(14, 3, 22), today(14, 3, 22), false, NOW), "At 14:03:22");
  assert.equal(spanTitle(today(14, 3, 22), null, false, NOW), "At 14:03:22");
  assert.equal(spanTitle(null, today(14, 3, 22), false, NOW), "At 14:03:22");
});

test("a run that crossed midnight says the earlier day's date", () => {
  const t = spanTitle(new Date(2026, 11, 8, 23, 59, 50).getTime(), today(0, 0, 10), false, NOW);
  assert.equal(t, "Started 8 Dec, 23:59:50, finished 00:00:10 (20 s)");
});

test("dur keeps its boards' words", () => {
  assert.equal(dur(400), "");
  assert.equal(dur(2_000), "2 s");
  assert.equal(dur(120_000), "2 min");
});
