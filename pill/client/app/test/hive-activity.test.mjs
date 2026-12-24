// Hive activity: the hidden workers the hub opens with a project's Hive stay
// out of Discussions, pickers and default search, and are read in their own
// fold, grouped by what each reacted to (a task, an outcome, the project),
// newest first; an outcome's fold holds those for it, its parts and their
// tasks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { listedThread, hubCheckIn, canMessageThread } = await load("thread/messageable");
const { hiveActivitySpec, isHiveWorker, workerScope, scopeLabel, workerStatus, statusLabel, workerAt, newestFirst, workersForOutcome, groupByScope, liveCount, HIVE_ACTIVITY_LIMIT } =
  await load("thread/hive-activity");

const ROLES = { hive: new Set(["rol_hive"]), workspace: new Set() };

const worker = (id, rev, scope, more = {}) => ({
  id,
  project: "prj_a",
  role: "rol_hive",
  state: "warm",
  created_rev: rev,
  origin: scope === undefined ? { kind: "hub", why: "Hive check-in", hidden: true } : { kind: "hub", why: "Hive check-in", hidden: true, scope },
  ...more,
});

const ITEM = (item) => ({ kind: "item", item });
const OUTCOME = (outcome) => ({ kind: "outcome", outcome });
const PROJECT = { kind: "project", project: "prj_a" };

test("a scoped hidden worker is never listed among Discussions, however it is scoped or linked", () => {
  for (const scope of [ITEM("itm_1"), OUTCOME("out_1"), PROJECT, undefined]) {
    const row = worker("thr_w", 1, scope, { outcomes: ["out_1"] });
    const picked = { "origin.kind": "hub", "origin.hidden": true, role: "rol_hive", project: "prj_a", outcomes: row.outcomes };
    assert.equal(listedThread(picked, ROLES), false, JSON.stringify(scope));
    assert.equal(hubCheckIn(row.origin.hidden), true, "kept from pickers and default search");
    assert.equal(isHiveWorker(row), true);
  }
  // A discussion the hub opened is no worker; it is read under Agent discussions until the member pins it or replies.
  const discussion = { id: "thr_d", project: "prj_a", origin: { kind: "hub", why: "A wake" } };
  assert.equal(listedThread({ "origin.kind": "hub", role: "rol_hive", project: "prj_a" }, ROLES), false);
  assert.equal(listedThread({ "origin.kind": "hub", role: "rol_hive", project: "prj_a", pinned: true }, ROLES), true, "pinned");
  assert.equal(listedThread({ "origin.kind": "hub", role: "rol_hive", project: "prj_a", "turn_by.kind": "member" }, ROLES), true, "replied in");
  // A hidden worker stays out whatever the member did with it.
  assert.equal(listedThread({ "origin.kind": "hub", "origin.hidden": true, role: "rol_hive", project: "prj_a", pinned: true, "turn_by.kind": "member" }, ROLES), false);
  assert.equal(isHiveWorker(discussion), false);
  assert.equal(workerScope(discussion), null);
  assert.equal(isHiveWorker({ id: "thr_m", project: "prj_a", origin: { kind: "member" } }), false);
});

test("a hidden worker is read, never talked in, however it is scoped; a discussion the hub opened takes messages", () => {
  const HIVE = { id: "rol_hive", project_role: "hive", name: "hive" };
  for (const scope of [ITEM("itm_1"), OUTCOME("out_1"), PROJECT, undefined]) {
    assert.equal(canMessageThread(worker("thr_w", 1, scope), HIVE), false, JSON.stringify(scope));
  }
  assert.equal(canMessageThread({ id: "thr_d", project: "prj_a", role: "rol_hive", origin: { kind: "hub", why: "A wake" } }, HIVE), true);
});

test("a project's workers are asked for newest first, a bounded window", () => {
  assert.deepEqual(hiveActivitySpec("prj_a"), {
    kind: "thread",
    where: { project: "prj_a", "origin.hidden": true },
    order: [{ field: "created_rev", desc: true }],
    limit: HIVE_ACTIVITY_LIMIT,
  });
});

test("a worker's scope reads from its origin, one from before scopes is the project's", () => {
  assert.deepEqual(workerScope(worker("thr_1", 1, ITEM("itm_1"))), { kind: "item", id: "itm_1" });
  assert.deepEqual(workerScope(worker("thr_2", 2, OUTCOME("out_1"))), { kind: "outcome", id: "out_1" });
  assert.deepEqual(workerScope(worker("thr_3", 3, PROJECT)), { kind: "project", id: "prj_a" });
  assert.deepEqual(workerScope(worker("thr_4", 4, undefined)), { kind: "project", id: "prj_a" }, "legacy");
  assert.deepEqual(workerScope(worker("thr_5", 5, { kind: "item" })), { kind: "project", id: "prj_a" }, "a scope naming nothing");
  assert.deepEqual(["item", "outcome", "project"].map(scopeLabel), ["Task", "Outcome", "Project"]);
});

test("where a worker stands is a word, and when it last moved", () => {
  const states = ["running", "queued", "warm", "asleep", "archived"].map((state) => workerStatus(worker("thr", 1, PROJECT, { state })));
  assert.deepEqual(states, ["running", "queued", "waiting", "waiting", "done"]);
  assert.deepEqual(states.map(statusLabel), ["Running", "Queued", "Idle", "Idle", "Settled"]);
  // Its last turn failed, its message back at the head to try again: failed, and no longer under way.
  const failed = worker("thr_f", 1, PROJECT, { last_turn: { how: "failed", at: 5 }, queued: [{ id: "failed-01", text: "x" }] });
  assert.equal(workerStatus(failed), "failed");
  assert.equal(statusLabel("failed"), "Failed");
  // Told something new since: open again.
  assert.equal(workerStatus({ ...failed, queued: [{ id: "failed-01" }, { id: "told:02" }] }), "waiting");
  // Running or done is as it says, whatever its last turn did.
  assert.equal(workerStatus({ ...failed, state: "running" }), "running");
  assert.equal(workerStatus({ ...failed, state: "archived" }), "done");
  assert.equal(liveCount([failed, worker("thr_o", 2, PROJECT)]), 1);
  assert.equal(workerAt(worker("thr", 1, PROJECT, { last_at: 100, running_since: 300, last_turn: { at: 200 } })), 300);
  assert.equal(workerAt(worker("thr", 1, PROJECT)), null);
  const rows = [worker("thr_a", 1, PROJECT, { state: "archived" }), worker("thr_b", 2, PROJECT, { state: "running" }), worker("thr_c", 3, PROJECT)];
  assert.equal(liveCount(rows), 2);
});

test("workers group by scope, each group newest first", () => {
  const rows = [worker("thr_1", 1, ITEM("itm_1")), worker("thr_2", 5, OUTCOME("out_1")), worker("thr_3", 3, ITEM("itm_2")), worker("thr_4", 2, undefined), worker("thr_5", 4, PROJECT)];
  const groups = groupByScope(rows);
  assert.deepEqual(groups.item.map((r) => r.id), ["thr_3", "thr_1"]);
  assert.deepEqual(groups.outcome.map((r) => r.id), ["thr_2"]);
  assert.deepEqual(groups.project.map((r) => r.id), ["thr_5", "thr_4"]);
  assert.deepEqual(newestFirst(rows).map((r) => r.id), ["thr_2", "thr_5", "thr_3", "thr_4", "thr_1"]);
  // Not a worker: left out.
  assert.equal(groupByScope([{ id: "thr_x", project: "prj_a", origin: { kind: "member" } }]).item.length, 0);
});

test("an outcome's fold holds the workers for it, its parts and their tasks, never the project's or another outcome's", () => {
  const outcomes = new Set(["out_1", "out_1a"]);
  const itemOutcome = (item) => ({ itm_1: "out_1", itm_part: "out_1a", itm_other: "out_2" })[item] ?? null;
  const rows = [
    worker("thr_outcome", 1, OUTCOME("out_1")),
    worker("thr_part", 2, OUTCOME("out_1a")),
    worker("thr_task", 3, ITEM("itm_1")),
    worker("thr_part_task", 4, ITEM("itm_part")),
    // A task not read on this device, linked to the outcome by the hub.
    worker("thr_linked", 5, ITEM("itm_unread"), { outcomes: ["out_1"] }),
    worker("thr_other_task", 6, ITEM("itm_other"), { outcomes: ["out_2"] }),
    worker("thr_other_outcome", 7, OUTCOME("out_2")),
    worker("thr_project", 8, PROJECT),
    worker("thr_legacy", 9, undefined),
  ];
  assert.deepEqual(
    workersForOutcome(rows, outcomes, itemOutcome).map((r) => r.id),
    ["thr_linked", "thr_part_task", "thr_task", "thr_part", "thr_outcome"],
  );
});
