// What an agent's live Pill Pal plays (board/pillPal/state.ts), from its thread row and what the place
// knows: one rule for a thread's header, the board's agent card and the Assistant's welcome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { palClip, calmClip, openedClip, POST_FRESH_MS } = await load("board/pillPal/state");

const NOW = 1_800_000_000_000;
const row = (over = {}) => ({ id: "thr_1", state: "warm", last_seq: 12, last_turn: { turn: "trn_1", how: "completed", at: NOW - 10 * 60_000 }, ...over });

test("pal clip: nothing known is idle; a thread that has not run yet spawns", () => {
  assert.equal(palClip(null), "idle");
  assert.equal(palClip(undefined), "idle");
  assert.equal(palClip(row({ last_turn: undefined, last_seq: 0 }), { now: NOW }), "spawn");
  assert.equal(palClip(row(), { now: NOW }), "idle");
});

test("pal clip: a running turn thinks, a tool call in it is tool, a stuck one is error", () => {
  assert.equal(palClip(row({ state: "running", turn: "trn_2" }), { now: NOW }), "thinking");
  assert.equal(palClip(row({ state: "queued", turn: "trn_2" }), { now: NOW }), "idle", "a turn waiting for a slot is not thinking yet");
  assert.equal(palClip(row({ state: "queued", turn: "trn_2" }), { now: NOW, needs: true }), "approval");
  assert.equal(palClip(row({ state: "running", turn: "trn_2" }), { now: NOW, acting: true }), "tool");
  assert.equal(palClip(row({ state: "running", turn: "trn_2", quiet: { turn: "trn_2", nudged_at: NOW - 1, stuck_at: NOW } }), { now: NOW, acting: true }), "error");
  assert.equal(palClip(row({ state: "running", turn: "trn_2", quiet: { turn: "trn_2", nudged_at: NOW - 1 } }), { now: NOW }), "thinking", "nudged is not stuck");
});

test("pal clip: waiting on the owner is approval, over everything else", () => {
  assert.equal(palClip(row({ state: "running", turn: "trn_2" }), { now: NOW, needs: true, acting: true }), "approval");
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "failed", at: NOW } }), { now: NOW, needs: true }), "approval");
});

test("pal clip: a failed last turn is error; an interrupted one is not", () => {
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "failed", at: NOW } }), { now: NOW }), "error");
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "failed", at: NOW } }), { now: NOW, done: true }), "error");
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "interrupted", at: NOW - 1000 } }), { now: NOW }), "idle");
});

test("pal clip: done work is merged; settling alone is not", () => {
  assert.equal(palClip(row(), { now: NOW, done: true }), "merged");
  assert.equal(palClip(row({ state: "archived" }), { now: NOW }), "merged", "settled after a turn that completed");
  assert.equal(palClip(row({ state: "archived", last_turn: { turn: "trn_1", how: "interrupted", at: NOW } }), { now: NOW }), "idle");
  assert.equal(palClip(row({ state: "archived", last_turn: undefined, last_seq: 0 }), { now: NOW }), "spawn");
});

test("pal clip: just after a post or a finished reply it posts; later it is idle", () => {
  assert.equal(palClip(row(), { now: NOW, postedAt: NOW - 5_000 }), "post");
  assert.equal(palClip(row(), { now: NOW, postedAt: NOW - POST_FRESH_MS - 1 }), "idle");
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "completed", at: NOW - 3_000 } }), { now: NOW }), "post");
  assert.equal(palClip(row({ last_turn: { turn: "trn_1", how: "completed", at: NOW - POST_FRESH_MS - 1 } }), { now: NOW }), "idle");
  assert.equal(palClip(row({ state: "running", turn: "trn_2" }), { now: NOW, postedAt: NOW }), "thinking", "a running turn first");
});

test("calm clip (a thread's header): it enters first, whatever the thread is doing", () => {
  for (const s of ["idle", "thinking", "tool", "approval", "merged", "post", "error", "spawn"]) assert.equal(calmClip(s, s, false), "spawn", s);
});

test("calm clip: work, waiting and a tool call play while they last", () => {
  assert.equal(calmClip("thinking", "idle", true), "thinking");
  assert.equal(calmClip("tool", "thinking", true), "tool");
  assert.equal(calmClip("approval", "approval", true), "approval", "waiting on the member, opened or not");
  assert.equal(calmClip("thinking", "thinking", true), "thinking");
});

test("calm clip: a moment true when the page opened is history and rests; one that happens while open plays", () => {
  assert.equal(calmClip("merged", "merged", true), "idle", "done before it opened: no celebration on every visit");
  assert.equal(calmClip("post", "post", true), "idle");
  assert.equal(calmClip("error", "error", true), "idle");
  assert.equal(calmClip("merged", "thinking", true), "merged", "finished while watched: the celebration");
  assert.equal(calmClip("post", "thinking", true), "post");
  assert.equal(calmClip("error", "thinking", true), "error");
  assert.equal(calmClip("spawn", "spawn", true), "idle", "not run yet: entered, then rests");
  assert.equal(calmClip("idle", null, true), "idle");
});

test("opened clip: taken only once the thread and its outcome are known, so done work is not celebrated on opening", () => {
  // The outcome not on the device yet: the thread reads idle for a moment, and that is not taken as how it opened.
  assert.equal(openedClip(undefined, "idle", false), undefined);
  // Then it is: already done when the page opened, so it rests.
  const opened = openedClip(undefined, "merged", true);
  assert.equal(opened, "merged");
  assert.equal(calmClip("merged", opened, true), "idle");
  assert.equal(openedClip(opened, "merged", true), "merged", "kept while the thread stays so");
});

test("opened clip: once the thread moves on, a later return to a moment plays", () => {
  let opened = openedClip(undefined, "post", true);
  assert.equal(calmClip("post", opened, true), "idle", "a reply already there rests");
  opened = openedClip(opened, "thinking", true);
  assert.equal(opened, null, "moved on: released");
  assert.equal(calmClip("thinking", opened, true), "thinking");
  opened = openedClip(opened, "post", true);
  assert.equal(opened, null, "stays released");
  assert.equal(calmClip("post", opened, true), "post", "a new reply plays");
  // Done work too: it went idle, then was merged while watched.
  let done = openedClip(undefined, "merged", true);
  done = openedClip(done, "idle", true);
  assert.equal(calmClip("merged", openedClip(done, "merged", true), true), "merged");
});
