// Which threads take messages and which a list of threads shows, with no
// page: a routine's run, a helper and a project's task thread are read, not
// messaged, and never listed among Discussions; a routine's run and a helper
// never among Home's Threads either. Home threads, Hive's discussions and a
// member's own thread moved into a project are both.

import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { canMessageThread, listedThread, assistantsThread, hubCheckIn, needsPinOnReply, LISTED_BY } = await load("thread/messageable");
const { groupThreads } = await load("shell/grouping");

const HIVE = { id: "rol_hive", project_role: "hive", name: "hive" };
const REVIEW = { id: "rol_review", name: "Review" };
const WORKSPACE = { id: "rol_ws", name: "Writer", scope: { kind: "workspace" } };
const PROJECT_ROLE = { id: "rol_pr", name: "Builder", scope: { kind: "project", project: "prj_a" } };

test("a Home thread and a Hive discussion take messages", () => {
  assert.equal(canMessageThread({ id: "thr_home", project: null }, undefined), true, "a Home thread");
  assert.equal(canMessageThread({ id: "thr_home", project: null, role: "rol_ws" }, WORKSPACE), true, "a Home thread in a workspace role");
  assert.equal(canMessageThread({ id: "thr_d", project: "prj_a", role: "rol_hive" }, HIVE), true, "a project's discussion with Hive");
  assert.equal(canMessageThread({ id: "thr_d", project: "prj_a", origin: { kind: "member" }, role: "rol_hive" }, HIVE), true);
  assert.equal(canMessageThread({ id: "thr_d", project: "prj_a", origin: { kind: "hub", why: "Stuck" }, role: "rol_hive" }, HIVE), true, "a discussion the hub opened");
  assert.equal(canMessageThread({ id: "thr_d", project: "prj_a" }, undefined), true, "a project thread with no role yet is a discussion");
  assert.equal(canMessageThread({ id: "thr_h", parent: { thread: "thr_x", as: "handoff" } }, undefined), true, "a handoff carries on its parent's conversation");
});

test("a member's Home thread moved into a project keeps talking in its workspace role", () => {
  // `thread.move` keeps a workspace role and drops the thread's outcomes: it is the member's discussion still.
  const moved = { id: "thr_m", project: "prj_a", role: "rol_ws", origin: { kind: "member", member: "mem_1" }, outcomes: [] };
  assert.equal(canMessageThread(moved, WORKSPACE), true);
  assert.equal(canMessageThread({ ...moved, outcomes: undefined }, WORKSPACE), true, "no outcomes at all");
  assert.equal(canMessageThread(moved, undefined), false, "not before its role is read");
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
  assert.equal(listedThread({ "origin.kind": "member", project: "prj_a", role: "rol_ws", outcomes: [] }, roles), true, "listed among Discussions");
  assert.equal(listedThread({ "origin.kind": "thread", project: "prj_a", role: "rol_ws" }, roles), false, "a task in the same role is not");
  assert.equal(listedThread({ "origin.kind": "member", project: "prj_a", role: "rol_ws", outcomes: ["out_1"] }, roles), false, "nor one for an outcome");
});

test("a routine's run, a helper and a project's task thread take none", () => {
  assert.equal(canMessageThread(undefined, undefined), false, "no row");
  assert.equal(canMessageThread(null, HIVE), false, "no row");
  assert.equal(canMessageThread({ id: "thr_r", project: null, origin: { kind: "routine", routine: "rtn_1" } }, undefined), false, "a routine's run at Home");
  assert.equal(canMessageThread({ id: "thr_r", project: "prj_a", role: "rol_hive", origin: { kind: "routine", routine: "rtn_1" } }, HIVE), false, "a routine's run in a project, even in Hive's role");
  assert.equal(canMessageThread({ id: "thr_p", project: null, parent: { thread: "thr_x", as: "helper" } }, undefined), false, "a helper at Home");
  assert.equal(canMessageThread({ id: "thr_p", project: "prj_a", role: "rol_hive", parent: { thread: "thr_x", as: "helper" } }, HIVE), false, "a helper in a project");
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_review" }, REVIEW), false, "a task thread in a project role");
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_ws", origin: { kind: "thread", thread: "thr_d" } }, WORKSPACE), false, "a task thread in a workspace role");
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_ws", origin: { kind: "hub", why: "Stuck" } }, WORKSPACE), false, "the hub's thread in a workspace role");
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_ws", origin: { kind: "member" }, outcomes: ["out_1"] }, WORKSPACE), false, "a member's task for an outcome");
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_pr", origin: { kind: "member" } }, PROJECT_ROLE), false, "a member's thread in a project's own role");
  // While its role is read, nothing: no composer that flashes in and goes.
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_review" }, undefined), false, "role not read yet");
  // A role row left from the thread before (the row of another id) is not this thread's.
  assert.equal(canMessageThread({ id: "thr_t", project: "prj_a", role: "rol_review" }, HIVE), false, "another thread's role");
});

test("Discussions list Hive's threads only; Threads leave out a routine's run and a helper", () => {
  const hive = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
  const p = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const listed = (row) => listedThread(p(row), hive);
  assert.equal(listed({ project: null, origin: { kind: "member" } }), true, "a Home thread");
  assert.equal(listed({ project: null, origin: { kind: "channel" } }), false, "a contact's conversation: the Assistant's");
  assert.equal(listed({ project: null, origin: { kind: "routine", routine: "rtn_1" } }), false, "a routine's run at Home");
  assert.equal(listed({ project: "prj_a", role: "rol_hive", origin: { kind: "member" } }), true, "a discussion");
  assert.equal(listed({ project: "prj_a", role: "rol_hive", origin: { kind: "routine", routine: "rtn_1" } }), false, "a routine's run in a project");
  // An older record's routine thread marked listed stays out too: Routines show it.
  assert.equal(listed({ project: null, origin: { kind: "routine", routine: "rtn_1", listed: true } }), false, "an older listed routine thread at Home");
  assert.equal(listed({ project: "prj_a", role: "rol_hive", origin: { kind: "routine", routine: "rtn_1", listed: true } }), false, "an older listed routine discussion");
  assert.equal(listed({ project: "prj_a", role: "rol_hive", parent: { thread: "thr_d", as: "helper" } }), false, "a helper");
  assert.equal(listed({ project: "prj_a", role: "rol_review", origin: { kind: "thread", thread: "thr_d" } }), false, "a task thread");
  assert.equal(listed({ project: "prj_a" }), true, "a project thread with no role");
  // A Home helper has no composer either: it is opened from its parent's Helper block, never from Threads.
  assert.equal(listed({ project: null, parent: { thread: "thr_x", as: "helper" } }), false, "a helper at Home");
  // Before the roles are read, only the member's own project threads: a task never flashes in under Discussions.
  assert.equal(listedThread(p({ project: "prj_a", role: "rol_hive", origin: { kind: "member" } }), undefined), true);
  assert.equal(listedThread(p({ project: "prj_a", role: "rol_review", origin: { kind: "thread", thread: "thr_d" } }), undefined), false, "a task waits for its role");
  assert.equal(listedThread(p({ project: "prj_a", role: "rol_hive", origin: { kind: "routine", routine: "rtn_1" } }), undefined), false, "a routine's run all the same");
});

test("Discussions keep the member's own Hive threads; one an agent or the hub opened is listed once pinned or replied in", () => {
  const hive = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
  const p = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const listed = (row) => listedThread(p(row), hive);
  assert.ok(LISTED_BY.includes("pinned") && LISTED_BY.includes("turn_by.kind") && LISTED_BY.includes("parent.as"), "the fields a list picks to tell");
  const d = (more) => ({ project: "prj_a", role: "rol_hive", ...more });
  assert.equal(listed(d({ origin: { kind: "member", member: "mem_1" } })), true, "a member's discussion");
  assert.equal(listed(d({})), true, "a legacy discussion with no origin");
  assert.equal(listed(d({ origin: { kind: "channel", channel: "iMessage" } })), true, "a channel's conversation routed into the project");
  assert.equal(listed({ project: "prj_a", origin: { kind: "member" } }), true, "a member's with no role yet");
  // A member's handoff: the hub keeps the member's origin on it.
  assert.equal(listed(d({ origin: { kind: "member", member: "mem_1" }, parent: { thread: "thr_d", as: "handoff" } })), true, "a member's handoff");
  // Opened by an agent (a discussion it started, a thread it spawned, a handoff of its own) or by the hub: not listed.
  assert.equal(listed(d({ origin: { kind: "thread", thread: "thr_d" } })), false, "an agent's discussion");
  assert.equal(listed(d({ origin: { kind: "thread", thread: "thr_d" }, parent: { thread: "thr_d", as: "handoff" } })), false, "an agent's handoff");
  assert.equal(listed(d({ origin: { kind: "hub", why: "A wake" } })), false, "the hub's discussion");
  assert.equal(listed({ project: "prj_a", origin: { kind: "thread", thread: "thr_d" } }), false, "an agent's with no role yet");
  // Taken as the member's: pinned, or the turn it took last was the member's.
  for (const origin of [{ kind: "thread", thread: "thr_d" }, { kind: "hub", why: "A wake" }]) {
    assert.equal(listed(d({ origin, pinned: true })), true, `pinned: ${origin.kind}`);
    assert.equal(listed(d({ origin, turn_by: { kind: "member", member: "mem_1" } })), true, `replied in: ${origin.kind}`);
    assert.equal(listed(d({ origin, pinned: false, turn_by: { kind: "thread", thread: "thr_d" } })), false, `an agent's turn: ${origin.kind}`);
  }
  // Never: a routine's run, a hidden check-in, a helper, however pinned or replied in.
  const member = { pinned: true, turn_by: { kind: "member" } };
  assert.equal(listed(d({ origin: { kind: "routine", routine: "rtn_1" }, ...member })), false);
  assert.equal(listed(d({ origin: { kind: "hub", why: "Hive check-in", hidden: true }, ...member })), false);
  assert.equal(listed(d({ origin: { kind: "member" }, parent: { thread: "thr_d", as: "helper" }, ...member })), false);
  // Home is as it was: a thread an agent started outside any project is listed among Threads.
  assert.equal(listed({ project: null, origin: { kind: "thread", thread: "thr_d" } }), true, "a Home thread an agent started");
});

test("an agent's or the hub's Hive discussion keeps its composer, so a reply takes it into Discussions; a hidden worker none", () => {
  const thread = (origin) => ({ id: "thr_a", project: "prj_a", role: "rol_hive", origin });
  assert.equal(canMessageThread(thread({ kind: "thread", thread: "thr_d" }), HIVE), true);
  assert.equal(canMessageThread(thread({ kind: "hub", why: "A wake" }), HIVE), true);
  assert.equal(canMessageThread(thread({ kind: "hub", why: "Hive check-in", hidden: true }), HIVE), false);
});

test("the sidebar's groups leave out what the list refuses, settled and snoozed alike", () => {
  const at = 1_000_000;
  const picked = {
    d1: { state: "idle", project: "prj_a", role: "rol_hive" },
    t1: { state: "running", project: "prj_a", role: "rol_review" },
    r1: { state: "idle", project: "prj_a", role: "rol_hive", "origin.kind": "routine" },
    h1: { state: "idle", project: "prj_a", role: "rol_hive", "parent.as": "helper" },
    d2: { state: "archived", project: "prj_a", role: "rol_hive" },
    r2: { state: "archived", project: "prj_a", role: "rol_hive", "origin.kind": "routine" },
    d3: { state: "idle", project: "prj_a", role: "rol_hive", snoozed_until: at + 60_000 },
    t3: { state: "idle", project: "prj_a", role: "rol_review", snoozed_until: at + 60_000 },
  };
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set() };
  const g = groupThreads(Object.keys(picked), picked, at, undefined, (t) => listedThread(t, roles));
  assert.deepEqual(g, { active: ["d1"], snoozed: [{ key: "d3", until: at + 60_000 }], settled: ["d2"] });
  // With nothing to refuse, every thread is grouped as before.
  assert.equal(groupThreads(Object.keys(picked), picked, at).active.length, 4);
});

test("the Assistant's threads take messages but are never listed among Threads: it shows them per contact", () => {
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
  const p = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const tag = (contact, tier) => ({ session_context: "message_assistant", contact_id: contact, contact_name: "Someone", contact_tier: tier, line: "iMessage", agent: false });
  const conversation = { id: "thr_c", project: null, origin: { kind: "channel", channel: "iMessage", contact: "ctc_noor" } };
  const tagged = { ...conversation, assistant: tag("ctc_noor", "trusted") };
  const owners = { id: "thr_o", project: null, origin: { kind: "member", member: "mem_1" }, assistant: tag("ctc_you", "owner") };
  const agents = { ...conversation, assistant: { ...tag("ctc_noor", "trusted"), agent: true } };
  for (const [what, row] of [["a contact's conversation", conversation], ["one tagged for them", tagged], ["the owner's, tagged by its first message", owners], ["with their agent", agents]]) {
    assert.equal(listedThread(p(row), roles), false, what);
    assert.equal(listedThread(p(row), undefined), false, `${what}, before the roles are read`);
    assert.equal(assistantsThread(p(row)), true, what);
    assert.equal(canMessageThread(row, undefined), true, `${what}: its composer works where the Assistant opens it`);
    assert.equal(canMessageThread({ ...row, state: "archived" }, undefined), true, `${what}, settled`);
  }
  // A Home thread of the member's is listed; so is a conversation a channel's rule routed into a project: that is the project's work.
  assert.equal(listedThread(p({ project: null, origin: { kind: "member", member: "mem_1" } }), roles), true);
  assert.equal(listedThread(p({ project: "prj_a", origin: { kind: "channel", channel: "iMessage", contact: "ctc_noor" } }), roles), true, "routed into a project, no role yet");
  assert.equal(listedThread(p({ ...tagged, project: "prj_a", role: "rol_hive" }), roles), true, "routed into a project, Hive's");

  // The sidebar's groups leave every one of them out, settled and snoozed alike.
  const at = 1_000_000;
  const keys = ["thr_m", "thr_c", "thr_t", "thr_s", "thr_z"];
  const picked = {
    thr_m: { state: "asleep", "origin.kind": "member" },
    thr_c: { state: "asleep", "origin.kind": "channel" },
    thr_t: { state: "asleep", "origin.kind": "member", "assistant.contact_id": "ctc_you" },
    thr_s: { state: "archived", "origin.kind": "channel" },
    thr_z: { state: "asleep", "origin.kind": "member", "assistant.contact_id": "ctc_noor", snoozed_until: at + 60_000 },
  };
  const g = groupThreads(keys, picked, at, new Set(), (t) => listedThread(t, roles));
  assert.deepEqual(g, { active: ["thr_m"], snoozed: [], settled: [] });
});

test("a hidden check-in the hub opens with Hive is never listed, settled or not; a coordinator of the same name from before is once the member pinned it or replied in it", () => {
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set(["rol_ws"]) };
  const p = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  const hidden = { project: "prj_a", role: "rol_hive", origin: { kind: "hub", why: "Hive check-in", hidden: true } };
  // Live projects keep long-lived coordinators that began as the old, visible check-in.
  const coordinator = { project: "prj_a", role: "rol_hive", origin: { kind: "hub", why: "Hive check-in" } };
  const stuck = { project: "prj_a", role: "rol_hive", origin: { kind: "hub", why: "Stuck: Draft the notes" } };
  assert.ok(LISTED_BY.includes("origin.hidden"));
  assert.equal(listedThread(p(hidden), roles), false, "a hidden check-in");
  assert.equal(listedThread(p({ ...hidden, origin: { kind: "hub", why: "Anything", hidden: true } }), roles), false, "hidden, whatever it is named");
  assert.equal(listedThread(p(hidden), undefined), false, "before the roles are read");
  // Opened by the hub, not hidden: read under Agent discussions until the member pins it or replies in it.
  assert.equal(listedThread(p(coordinator), roles), false, "a coordinator that began as the old check-in, untouched");
  assert.equal(listedThread(p({ ...coordinator, pinned: true }), roles), true, "a pinned coordinator stays listed");
  assert.equal(listedThread(p({ ...coordinator, turn_by: { kind: "member", member: "mem_1" } }), roles), true, "one the member replied in");
  assert.equal(listedThread(p({ ...coordinator, origin: { ...coordinator.origin, hidden: false }, pinned: true }), roles), true, "hidden: false is listed once pinned");
  assert.equal(listedThread(p(stuck), roles), false, "a discussion the hub opened for something that happened, untouched");
  assert.equal(listedThread(p({ ...stuck, turn_by: { kind: "member" } }), roles), true, "and once the member replied in it");
  assert.equal(hubCheckIn(true), true);
  assert.equal(hubCheckIn(false), false);
  assert.equal(hubCheckIn(undefined), false, "a name alone hides nothing");

  // The sidebar's groups leave hidden ones out, settled and snoozed alike.
  const at = 1_000_000;
  const picked = {
    d1: { state: "idle", ...p({ ...stuck, turn_by: { kind: "member" } }) },
    d2: { state: "idle", ...p({ ...coordinator, pinned: true }) },
    d3: { state: "idle", ...p(coordinator) },
    c1: { state: "running", ...p(hidden) },
    c2: { state: "archived", ...p(hidden) },
  };
  const g = groupThreads(Object.keys(picked), picked, at, undefined, (t) => listedThread(t, roles));
  assert.deepEqual([...g.active].sort(), ["d1", "d2"]);
  assert.deepEqual([g.snoozed, g.settled], [[], []]);
});

test("a member's reply pins an agent's or the hub's discussion, so it moves into Discussions and stays", () => {
  const d = (origin, more = {}) => ({ id: "thr_a", project: "prj_a", role: "rol_hive", origin, ...more });
  assert.equal(needsPinOnReply(d({ kind: "thread", thread: "thr_d" })), true, "an agent's discussion");
  assert.equal(needsPinOnReply(d({ kind: "hub", why: "A wake" })), true, "the hub's discussion");
  assert.equal(needsPinOnReply(d({ kind: "thread", thread: "thr_d" }, { parent: { thread: "thr_d", as: "handoff" } })), true, "an agent's handoff");
  assert.equal(needsPinOnReply(d({ kind: "thread", thread: "thr_d" }, { pinned: true })), false, "pinned already");
  assert.equal(needsPinOnReply(d({ kind: "hub", why: "Hive check-in", hidden: true })), false, "a hidden worker takes no messages");
  assert.equal(needsPinOnReply(d({ kind: "thread", thread: "thr_d" }, { parent: { thread: "thr_d", as: "helper" } })), false, "a helper");
  assert.equal(needsPinOnReply(d({ kind: "member", member: "mem_1" })), false, "the member's own: listed already");
  // A project's Project setup discussion is the member's from the start, whoever opened it: listed already, never pinned.
  assert.equal(needsPinOnReply(d({ kind: "thread", thread: "thr_d" }, { project_setup: true })), false, "an agent's project's setup discussion");
  assert.equal(needsPinOnReply(d({ kind: "hub", why: "Project setup" }, { project_setup: true })), false, "the hub's project's setup discussion");
  const roles = { hive: new Set(["rol_hive"]), workspace: new Set() };
  const picked = (row) => Object.fromEntries(LISTED_BY.map((f) => [f, f.split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), row)]).filter(([, v]) => v !== undefined));
  assert.equal(listedThread(picked(d({ kind: "thread", thread: "thr_d" }, { project_setup: true })), roles), true, "listed under Discussions from the start");
  assert.equal(listedThread(picked(d({ kind: "thread", thread: "thr_d" }, { project_setup: true })), undefined), true, "while the roles are still read too");
  assert.equal(listedThread(picked(d({ kind: "thread", thread: "thr_d" })), roles), false, "an agent's other discussion is not, until kept");
  assert.equal(needsPinOnReply(d(undefined)), false, "a legacy discussion: listed already");
  assert.equal(needsPinOnReply(d({ kind: "channel", channel: "iMessage" })), false);
  assert.equal(needsPinOnReply(d({ kind: "routine", routine: "rtn_1" })), false);
  assert.equal(needsPinOnReply({ id: "thr_h", project: null, origin: { kind: "thread", thread: "thr_d" } }), false, "a Home thread: nothing to move");
  assert.equal(needsPinOnReply(null), false);
  assert.equal(needsPinOnReply(undefined), false);
  // Every way the composer gives words to an existing thread pins it once taken, never on a refusal.
  const composer = readFileSync(new URL("../src/thread/Composer.tsx", import.meta.url), "utf8");
  assert.match(composer, /let pin = needsPinOnReply\(row\);[\s\S]{0,120}if \(a\.ok && pin\) \{\s*pin = false;\s*send(?:Said)?\("thread\.pin", \{ thread, on: true \}(?:, t\("[^"]*"\))?\);/);
  assert.equal((composer.match(/const pinOnOk = pinOnReply\(thread, props\.row\);/g) ?? []).length, 3, "the uploading, attached and plain paths");
  assert.match(composer, /\(attached\(steer\)\.answer as unknown as Promise<SteerAnswer>\)\.then\(pinOnOk\)/, "a steer with attachments, and its fallback");
  assert.match(composer, /\(a\) => done\(pinOnOk\(a\)\.ok \? null : reason\(a\)\)/, "an uploading message with attachments");
  assert.match(composer, /const sent = attached\(false\);[\s\S]{0,400}\(a\) => \{\s*if \(!pinOnOk\(a\)\.ok\) drop\(\);/, "a message with attachments");
  assert.match(composer, /sent\.answer\.then\(\(a\) => \(pinOnOk\(a\)\.ok \? undefined : refused\(/, "a message");
  assert.match(composer, /if \(pinOnOk\(a\)\.ok\) return;/, "a steer");
});
