// What a project's overview and Home's say (`glance/model.ts`), worked out of rows the device holds. Pure: no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const g = await load("glance/model");

test("an outcome's row: how much of its open work is active, and the one thing worth a look", () => {
  const t = g.tally([{ s: "moving" }, { s: "moving" }, { s: "you" }, { s: "waiting" }, { s: "next" }], (i) => i.s);
  assert.deepEqual(t, { open: 5, active: 2, you: 1, stuck: 0 });
  assert.equal(g.fill(t), 40);
  assert.equal(g.flag(t), "1 on you");
  assert.equal(g.flag({ ...t, stuck: 3 }), "3 stuck", "stuck before what is on the member");
  assert.equal(g.flag({ open: 4, active: 4, you: 0, stuck: 0 }), "", "work that moves flags nothing");
  assert.equal(g.fill({ open: 90, active: 1, you: 0, stuck: 0 }), 8, "one active task still shows");
  assert.equal(g.fill({ open: 3, active: 0, you: 0, stuck: 0 }), 0);
  assert.equal(g.fill(g.tally([], () => "next")), 0, "nothing open");
});

test("working now: running threads, the longest running first, never a contact's conversation nor a check-in of the hub's own", () => {
  const rows = [
    { id: "a", state: "running", running_since: 10 },
    { id: "b", state: "idle", running_since: 90 },
    { id: "c", state: "running", running_since: 30 },
    { id: "d", state: "running", running_since: 40, origin: { kind: "channel" } },
    { id: "e", state: "running", running_since: 50, origin: { kind: "hub", hidden: true } },
  ];
  assert.deepEqual(g.atWork(rows).map((t) => t.id), ["a", "c"]);
});

test("a thread's line shows only when it reads as words", () => {
  const says = (last_line, title = "Port the screen") => g.doing({ title, last_line });
  assert.equal(says("Read `payouts/retry.go`"), "Read payouts/retry.go");
  assert.equal(says("Checking threads"), "Checking threads");
  assert.equal(says("port the screen"), "", "its own title again");
  assert.equal(says("The gateway trusts it now. Next is the"), "The gateway trusts it now.", "a sentence still being written is left out");
  assert.equal(says("Done. The gateway now trusts the address the"), "", "nor what one word before it said");
  for (const code of ["trusted_proxies: [10.20", "log:", ".frame(width: g.size", "Done", "const x = 1;"]) assert.equal(says(code), "", code);
});

test("the day, in the reader's own language", () => {
  const at = new Date(2026, 11, 22, 9).getTime();
  assert.equal(g.today(at, "en-GB"), "Tuesday 22 December");
  assert.equal(g.today(at, "en-US"), "Tuesday December 22");
});
