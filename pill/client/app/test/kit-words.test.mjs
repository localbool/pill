// The unified kit's words (UNIFIED_SPEC 5.1 and 5.2; Wave 0, Base 2): sizes, times and counts (K9, K10; rulings 27
// and 40), the folded list (K13; ruling 15), the code block's cut (ruling 16) and the sentences of rulings 30 and 31.
// The permission row's words are in permission-words.test.mjs, the model picker's logic in model-pick.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const times = await load("times");
const say = await load("kit/say");

test("K9: a measured time is said as dur() says it, and under a second as \"under 1 s\"", () => {
  assert.equal(times.took(0), "under 1 s");
  assert.equal(times.took(400), "under 1 s");
  assert.equal(times.took(999), "under 1 s");
  assert.equal(times.took(1000), "1 s");
  assert.equal(times.took(40_000), "40 s");
  assert.equal(times.took(130_000), "2 min");
  assert.equal(times.took(3_600_000), "1 h");
  for (const v of [-1, Number.NaN, null, undefined, Infinity]) assert.equal(times.took(v), "");
  // dur() itself is unchanged: nothing under a second.
  assert.equal(times.dur(400), "");
  assert.equal(say.took(400), "under 1 s", "the kit says it as times.ts does");
  assert.equal(say.UNDER_A_SECOND, "under 1 s");
});

test("K10: a time of day keeps two-digit hours on the 24-hour clock", () => {
  assert.equal(times.hm(new Date(2026, 11, 9, 9, 12, 40).getTime()), "09:12");
  assert.equal(times.hm(new Date(2026, 11, 9, 0, 5).getTime()), "00:05");
  assert.equal(times.hm(new Date(2026, 11, 9, 22, 0).getTime()), "22:00");
  assert.equal(times.hm(0), "");
  assert.equal(times.hm(null), "");
  assert.equal(times.hmOf(9), "09:00");
  assert.equal(times.hmOf(9, 5), "09:05");
  assert.equal(times.hmOf("9:00"), "09:00");
  assert.equal(times.hmOf("7"), "07:00");
  assert.equal(times.hmOf("24:00"), "24:00");
  for (const bad of ["25:00", "9:60", "nine", "24:01"]) assert.equal(times.hmOf(bad), "", bad);
  assert.equal(times.hmOf(-1), "");
  assert.equal(times.hmSpan("22:00", "7:00"), "22:00 to 07:00");
  assert.equal(times.hmSpan(22 * 60, 7 * 60), "22:00 to 07:00");
  assert.equal(times.hmSpan("22:00", "later"), "");
});

test("sizes, ages and counts each have one way of being said", () => {
  assert.equal(say.size(0), "0 B");
  assert.equal(say.size(999), "999 B");
  assert.equal(say.size(1000), "1 KB");
  assert.equal(say.size(1500), "1.5 KB");
  assert.equal(say.size(12_400_000), "12.4 MB");
  assert.equal(say.size(120_000_000_000), "120 GB");
  assert.equal(say.size(999_960), "1 MB", "a size that rounds to 1000 KB is said as 1 MB");
  // M1: never "1000" of a unit, whatever rounds up to it.
  for (const n of [999.5, 999_500, 999_949, 999_500_000, 999_949_000_000]) assert.doesNotMatch(say.size(n), /^1000 /, `${n}: ${say.size(n)}`);
  assert.equal(say.size(999_500), "1 MB");
  assert.equal(say.size(999.5), "1 KB");
  assert.equal(say.size(999_499), "999 KB");
  assert.equal(say.size(2_000_000_000_000), "2 TB");
  for (const v of [null, undefined, -1, Number.NaN]) assert.equal(say.size(v), "");

  const now = new Date(2026, 11, 13, 12, 0, 0).getTime();
  assert.equal(say.ago(now - 10_000, now), "Just now");
  // The whole first minute, as the short clock's "now" (shell/threadOrder.ts): never "1 min ago" at 45 seconds.
  assert.equal(say.ago(now - 59_999, now), "Just now");
  assert.equal(say.ago(now - 60_000, now), "1 min ago");
  assert.equal(say.ago(now - 3_599_999, now), "59 min ago");
  assert.equal(say.ago(now - 12 * 60_000, now), "12 min ago");
  assert.equal(say.ago(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(say.ago(now - 2 * 86_400_000, now), "2 d ago");
  assert.equal(say.ago(new Date(2026, 11, 1, 9).getTime(), now), "1 Dec");
  assert.equal(say.ago(new Date(2025, 6, 7, 9).getTime(), now), "7 Jul 2025");
  assert.equal(say.ago(0, now), "");

  assert.equal(say.count(1, "machine"), "1 machine");
  assert.equal(say.count(3, "machine"), "3 machines");
  assert.equal(say.count(1204, "file"), "1,204 files");
  assert.equal(say.count(2, "entry", "entries"), "2 entries");
});

test("K13: a folded list shows five, then \"Show N more\"; the Inbox never hides a single row", () => {
  assert.deepEqual(say.folded(3, false), { shown: 3, hidden: 0 });
  assert.deepEqual(say.folded(5, false), { shown: 5, hidden: 0 });
  assert.deepEqual(say.folded(6, false), { shown: 5, hidden: 1 });
  assert.deepEqual(say.folded(9, false), { shown: 5, hidden: 4 });
  assert.deepEqual(say.folded(9, true), { shown: 9, hidden: 0 });
  // The Inbox: a group of six shows whole.
  assert.deepEqual(say.folded(6, false, 5, 2), { shown: 6, hidden: 0 });
  assert.deepEqual(say.folded(7, false, 5, 2), { shown: 5, hidden: 2 });
  // The lineage's own measure.
  assert.deepEqual(say.folded(20, false, 8), { shown: 8, hidden: 12 });
  assert.equal(say.showMore(4), "Show 4 more");
  assert.equal(say.showMore(1204), "Show 1,204 more");
});

test("ruling 16: one output block, cut at 24 lines (8 in the compact size past 12); a live job shows its last lines", () => {
  assert.deepEqual(say.cutLines(10, false), { from: 0, to: 10, cut: false });
  assert.deepEqual(say.cutLines(24, false), { from: 0, to: 24, cut: false });
  assert.deepEqual(say.cutLines(30, false), { from: 0, to: 24, cut: true });
  assert.deepEqual(say.cutLines(30, true), { from: 0, to: 30, cut: false });
  assert.deepEqual(say.cutLines(30, false, { live: true }), { from: 6, to: 30, cut: true });
  assert.deepEqual(say.cutLines(12, false, { compact: true }), { from: 0, to: 12, cut: false });
  assert.deepEqual(say.cutLines(13, false, { compact: true }), { from: 0, to: 8, cut: true });
  assert.equal(say.showAllLines(30), "Show all 30 lines");
});

test("rulings 30 and 31: a failed load and Copy say one sentence each", () => {
  assert.equal(say.didNotLoad("Routines"), "Routines did not load. Check the connection and try again.");
  assert.equal(say.copiedWord(), "Copied");
  assert.equal(say.copyFailedWord(), "Copying did not work. Select it and copy by hand.");
  assert.equal(say.AFTER_MS, 2000);
  assert.equal(say.WAIT_MS, 15_000);
  assert.equal(say.TOAST_MS, 1800);
  assert.equal(say.TOAST_ACTION_MS, 7000);
});
