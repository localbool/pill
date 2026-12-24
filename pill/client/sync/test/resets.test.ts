// Saved resets read on the device as the record keeps them: what each may
// do now, the order they are listed in, and the one-line verdict, for the one
// sign-in a harness has.

import { test } from "node:test";
import assert from "node:assert/strict";

import { EXPIRING_SOON_MS, bankedTotal, queueOf, resetOf, resetsOf, scopeWords, stateOf, verdictOf } from "../src/resets.js";
import type { Row } from "../src/frames.js";

const NOW = 1_800_000_000_000;
const H = 3_600_000;

const reset = (over: Row): Row => ({ id: "r", label: "Reset", clears: "seven_day", scope: "all", left: 1, usable: true, expires_at: NOW + 200 * H, ...over });
const account = (name: string, resets: Row[]): Row => ({ name, saved_resets: resets });

test("a row's saved resets are read with every field, old rows included", () => {
  const old = resetOf({ clears: "week", left: 2, usable: true });
  assert.equal(old.id, "");
  assert.deepEqual(old.clears_windows, []);
  assert.equal(old.ineligible_reason, null);
  assert.equal(old.advice, null);
  // What an older hub also sent (asked to unlock first, held as covered) is not read.
  const full = resetOf(reset({ ineligible_reason: "usage_below_threshold", usable: false, min_usage_to_claim: 0.2, prioritize_unlock: true, advice: { kind: "unlock", prioritized: true } }));
  assert.equal(full.min_usage_to_claim, 0.2);
  assert.deepEqual(full.advice, { kind: "unlock" });
  assert.ok(!("prioritize_unlock" in full));
  assert.deepEqual(resetOf(reset({ advice: { kind: "hold", covered: true } })).advice, { kind: "hold" });
  assert.deepEqual(resetOf(reset({ advice: { kind: "spend", at: NOW, restores: 0.5, hours: 4, restarts_week: true } })).advice, { kind: "spend", at: NOW, restores: 0.5, hours: 4, restarts_week: true });
  assert.equal(resetOf(reset({ advice: "soon" })).advice, null);
  // Spent and lapsed ones are left out, and counted out.
  const a = account("a", [reset({ id: "x", left: 0 }), reset({ id: "y", expires_at: NOW - 1 }), reset({ id: "z", left: 2 })]);
  assert.deepEqual(resetsOf(a, NOW).map((r) => r.id), ["z"]);
  assert.equal(bankedTotal([a, account("b", [])], NOW), 2);
});

test("each reset says what may be done with it", () => {
  assert.deepEqual(stateOf(resetOf(reset({})), NOW), { kind: "ready" });
  const below = resetOf(reset({ usable: false, ineligible_reason: "usage_below_threshold" }));
  assert.deepEqual(stateOf(below, NOW), { kind: "below_threshold" });
  assert.deepEqual(stateOf(resetOf(reset({ usable: false, ineligible_reason: "requires_limit" })), NOW), { kind: "below_threshold" });
  assert.deepEqual(stateOf(resetOf(reset({ usable: false, ineligible_reason: "cooldown", cooldown_until: NOW + 2 * H })), NOW), { kind: "cooldown", until: NOW + 2 * H });
  // A cooldown still running holds even one the provider calls usable.
  assert.equal(stateOf(resetOf(reset({ cooldown_until: NOW + H })), NOW).kind, "cooldown");
  assert.equal(stateOf(resetOf(reset({ usable: false, ineligible_reason: "paused" })), NOW).kind, "paused");
  assert.deepEqual(stateOf(resetOf(reset({ usable: false, ineligible_reason: { other: "not usable now" } })), NOW), { kind: "unavailable", why: "not usable now" });
  assert.equal(EXPIRING_SOON_MS, 72 * H);
});

test("scopes are named as the member knows them", () => {
  assert.equal(scopeWords("all"), "All models");
  assert.equal(scopeWords("gemini"), "Gemini");
  assert.equal(scopeWords("unknown"), "Some models");
  assert.equal(scopeWords("3p"), "Claude & GPT");
  assert.equal(scopeWords("fable"), "Fable only");
  assert.equal(scopeWords("gemini-argon"), "Gemini Argon");
});

test("the queue lists the one to spend now first, then those lapsing below their threshold, then the rest by expiry", () => {
  const accounts = [
    account("Work", [reset({ id: "late", expires_at: NOW + 400 * H, advice: { kind: "hold" } })]),
    account("Home", [reset({ id: "lapsing", usable: false, ineligible_reason: "usage_below_threshold", expires_at: NOW + 16 * H, advice: { kind: "unlock" } })]),
    account("Personal", [reset({ id: "now", scope: "gemini", advice: { kind: "spend", at: NOW, restores: 0.78, hours: 12, restarts_week: false } })]),
    account("Spare", [reset({ id: "soon-spend", advice: { kind: "spend", at: NOW + 30 * H, restores: 0.5, hours: 6 } })]),
  ];
  assert.deepEqual(queueOf(accounts, NOW).map((q) => q.reset.id), ["now", "lapsing", "soon-spend", "late"]);
  assert.deepEqual(verdictOf(accounts, NOW), { kind: "spend", account: "Personal", scope: "gemini", restores: 0.78, hours: 12 });
});

test("the verdict says spend, unlock, later or hold, and claims nothing before the hub has planned", () => {
  assert.deepEqual(verdictOf([account("a", [])], NOW), { kind: "none" });
  const lapsing = account("Work", [reset({ id: "u", scope: "gemini", usable: false, ineligible_reason: "usage_below_threshold", expires_at: NOW + 16 * H, advice: { kind: "unlock" } })]);
  assert.deepEqual(verdictOf([lapsing], NOW), { kind: "unlock", account: "Work", scope: "gemini", expiresIn: 16 * H });
  const later = account("Home", [reset({ advice: { kind: "spend", at: NOW + 40 * H, restores: 0.4, hours: 5 } })]);
  assert.deepEqual(verdictOf([later], NOW), { kind: "later", account: "Home", scope: "all", at: NOW + 40 * H });
  // An older hub's `covered` changes nothing: held is held.
  const held = [account("a", [reset({ advice: { kind: "hold", covered: true } }), reset({ id: "b", left: 3, advice: { kind: "hold" } })])];
  assert.deepEqual(verdictOf(held, NOW), { kind: "hold", count: 4 });
  assert.deepEqual(verdictOf([account("a", [reset({})])], NOW), { kind: "banked", count: 1 });
});
