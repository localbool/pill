// When a new project's setup discussion is said to wait for a model: only with its opening alone in the queue, no turn
// had, and nothing anywhere to run it on. One that has a model and waits for room is like any other thread.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const W = await load("thread/setupWaits");

const opening = { id: "setup:01ARZ3NDEKTSV4RRFFQ69G5FAV", text: "Project setup started for Harbour." };
const row = (more = {}) => ({ project_setup: true, state: "asleep", queued: [opening], ...more });
const hive = { name: "hive", project_role: "hive" };
const none = { model: null, bare: false };

test("it waits with nothing to run on, and not once anything gives it a model", () => {
  assert.equal(W.setupWaits(row(), hive, none), true);
  assert.equal(W.setupWaits(row(), { ...hive, model: "a" }, none), false, "its Hive has one");
  assert.equal(W.setupWaits(row(), { ...hive, harness: "codex" }, none), false, "or a harness, which runs its own");
  assert.equal(W.setupWaits(row({ model: "a", harness: "codex" }), hive, none), false, "it was handed one");
  assert.equal(W.setupWaits(row(), hive, { model: { model: "a" }, bare: false }), false, "new work starts on one");
  assert.equal(W.setupWaits(row(), hive, { model: null, bare: true }), false, "the hub has a harness of its own");
  assert.equal(W.setupWaits(row(), undefined, none), false, "its Hive is not read yet");
});

test("only a setup discussion at rest on its opening alone", () => {
  assert.equal(W.setupWaits(row({ project_setup: false }), hive, none), false);
  assert.equal(W.setupWaits(undefined, hive, none), false);
  for (const state of ["queued", "running", "archived"]) assert.equal(W.setupWaits(row({ state }), hive, none), false, state);
  assert.equal(W.setupWaits(row({ last_turn: { how: "failed" } }), hive, none), false, "a turn failed: that is said");
  assert.equal(W.setupWaits(row({ queued: [] }), hive, none), false);
  assert.equal(W.setupWaits(row({ queued: [{ id: "m1" }] }), hive, none), false);
  assert.equal(W.setupWaits(row({ queued: [opening, { id: "m1" }] }), hive, none), false, "someone waits for an answer: the hub gives one");
});
