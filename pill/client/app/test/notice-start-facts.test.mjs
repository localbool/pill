// Notice Focus's Start pressed before the file's view told what it holds (`itm_01MA5Y69P3ECQ5G36ZP61WA1YW`): what
// waits on the file is worked out from the hub's reads alone (`deliverables/startFacts`), as `DeliverableView` tells it
// on load, so the new thread's brief never drops the member's drafts, edits or the revision's number.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const facts = await load("deliverables/startFacts");
const { deliverableBrief } = await load("deliverables/threadBrief", {
  "../drafts": 'const draftOf = () => ""; const keepDraft = () => {}; const newDraftKey = (p) => `new:${p ?? "home"}`;',
});

const ME = { kind: "member", member: "mem_me" };
const rev = (id, seq) => ({ id, seq, deliverable: "del_1", state: "committed" });
const note = (id, batch_state, member) => ({ id, batch_state, author: member ? { kind: "member", member } : { kind: "agent", thread: "thr_1" } });
const detail = (over = {}) => ({ deliverable: { id: "del_1", name: "Report.md", project: "prj_1", archived: false, source: { kind: "hub" } }, head: rev("rev_3", 3), proposed: [], proposed_count: 0, notes: { open: 0, resolved: 0, drafts: 0 }, ...over });

test("the member's own drafts only, as DeliverableView counts them; with no member known, every draft", () => {
  const notes = [note("n1", "draft", "mem_me"), note("n2", "draft", "mem_other"), note("n3", "sent", "mem_me"), note("n4", "draft", null)];
  assert.deepEqual(facts.ownDrafts(notes, ME).map((n) => n.id), ["n1"]);
  assert.deepEqual(facts.ownDrafts(notes, null).map((n) => n.id), ["n1", "n2", "n4"]);
});

test("revisions newest first with the head and proposals among them; drafts carried; no held edits, none", () => {
  const f = facts.startFactsOf({ detail: detail({ proposed: [rev("rev_4", 4)] }), revisions: [rev("rev_1", 1), rev("rev_2", 2)], notes: [note("n1", "draft", "mem_me")], me: ME, holdsEdits: true, returned: null });
  assert.deepEqual(f.revisions.map((r) => r.seq), [4, 3, 2, 1]);
  assert.deepEqual(f.draftIds, ["n1"]);
  assert.equal(f.edits, null);
  assert.equal(f.deliverable.id, "del_1");
});

test("held edits as the tray says them; none from a hub that holds none, an archived file, or ones returned since", () => {
  const held = { from: "rev_2", from_seq: 2, to: "rev_3", to_seq: 3, revisions: ["rev_3"] };
  const base = { revisions: [rev("rev_2", 2)], notes: [], me: ME, holdsEdits: true, returned: null };
  assert.equal(facts.startFactsOf({ ...base, detail: detail({ held_edits: held }) }).edits?.fromRevision, "rev_2");
  assert.equal(facts.startFactsOf({ ...base, holdsEdits: false, detail: detail({ held_edits: held }) }).edits, null);
  assert.equal(facts.startFactsOf({ ...base, detail: detail({ held_edits: held, deliverable: { ...detail().deliverable, archived: true } }) }).edits, null);
  assert.equal(facts.startFactsOf({ ...base, returned: { revision: "rev_3", seq: 3 }, detail: detail({ held_edits: held }) }).edits, null);
});

test("the brief made from them carries the drafts and numbers the pinned revision", () => {
  const f = facts.startFactsOf({ detail: detail(), revisions: [rev("rev_2", 2)], notes: [note("n1", "draft", "mem_me")], me: ME, holdsEdits: true, returned: null });
  const b = deliverableBrief({ project: "prj_1", deliverable: "del_1", name: f.deliverable.name, revision: { id: "rev_2", seq: f.revisions.find((r) => r.id === "rev_2")?.seq ?? null }, edits: f.edits, draftIds: f.draftIds, queuedReplies: 0 });
  assert.deepEqual(b.deliverableCarry, { deliverable: "del_1", draftIds: ["n1"] });
  assert.ok(b.facts.some(([k, v]) => k === "Revision" && v === "Rev 2"), JSON.stringify(b.facts));
});
