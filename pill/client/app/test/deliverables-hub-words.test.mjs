// A deliverable command's refusal as a person reads it (Deliverables P0 residuals, Minor 1): a note on a file whose first
// version the hub is still reading says so plainly, never the record's words for agents; anything else is kept.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const [W] = await loadMany(["deliverables/hubWords"]);

test("a note on a file with no first version yet is said plainly; other refusals are kept", () => {
  const record = "invalid: the deliverable has no revision yet: commit one first, or name `revision`";
  assert.equal(W.deliverableRefusalWords(record), W.NOT_READY_FOR_NOTES);
  assert.equal(W.NOT_READY_FOR_NOTES, "This file can't take notes until it has a first version.", "no promise of a wait it may not keep");
  assert.ok(!/revision|commit|`/.test(W.NOT_READY_FOR_NOTES), "no agent words");
  assert.equal(W.deliverableRefusalWords("a deliverable keeps at most 500 notes"), "a deliverable keeps at most 500 notes");
  assert.equal(W.deliverableRefusalWords(""), "");
});

const NOTE = "dnt_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const DEL = "del_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const REV = "rev_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAV";

test("Wave E2: a note, a file or a version that is gone is said so, never by the record's table and id", () => {
  const cases = [
    [`deliverable_note ${NOTE} does not exist`, "That note is no longer there."],
    ["deliverable_note dnt_00000000000000000000000000 does not exist", "That note is no longer there."],
    [`deliverable ${DEL} does not exist`, "This file is no longer there."],
    [`deliverable_revision ${REV} does not exist`, "That version is no longer there."],
    [`revision ${REV} is not one of ${DEL}'s`, "That version is no longer there."],
    ["thread thr_01ARZ3NDEKTSV4RRFFQ69G5FAV does not exist", "That thread is no longer there."],
    ["item itm_01ARZ3NDEKTSV4RRFFQ69G5FAV does not exist", "That task is no longer there."],
    ["wiki_page wk_01ARZ3NDEKTSV4RRFFQ69G5FAV does not exist", "That is no longer there."],
    [`no file \`${ATT}\` is kept on the hub: upload it with \`attachment.upload\` and name the id it gives`, "An attached file is no longer kept. Attach it again."],
    ["only your own drafts are discarded: a sent note is resolved instead", "Already sent. Resolve it instead."],
    ["the deliverable is archived: bring it back first (`deliverable.archive` with `archived: false`)", "This file is archived. Restore it first."],
    ["at most 50 drafts of yours wait on one deliverable: send or discard some (`deliverable.note_send_batch`, `deliverable.note_discard`)", "You have 50 drafts on this file. Send or discard some first."],
  ];
  for (const [raw, want] of cases) assert.equal(W.deliverableRefusalWords(raw), want, raw);
});

test("Wave E2: an id or a command left in any other refusal is taken out; what a compat fallback reads is kept", () => {
  assert.equal(W.deliverableRefusalWords(`${NOTE} is a draft: a draft is sent before it is replied to`), "That note is a draft: a draft is sent before it is replied to");
  assert.equal(W.deliverableRefusalWords(`the file \`${ATT}\` is attached to the note twice`), "That file is attached to the note twice");
  assert.equal(W.deliverableRefusalWords(`a note keeps at most 200 replies (${NOTE} has them)`), "A note keeps at most 200 replies");
  assert.equal(W.deliverableRefusalWords("a note keeps its words, a file or a reference: discard it instead (`deliverable.note_discard`)"), "A note keeps its words, a file or a reference: discard it instead");
  const raw = [`deliverable_note ${NOTE} does not exist`, `${NOTE} is a draft`, `revision ${REV}'s inline patch no longer applies: x`, `the head is ${REV}, not one of \`parents\``, `conflict on ${DEL}`];
  for (const r of raw) assert.doesNotMatch(W.deliverableRefusalWords(r), /[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}|deliverable_/, r);
  // `holdCompat.ts` tells an older hub by these words.
  for (const r of ["invalid: unknown field `voice`, expected one of `note`, `body`", "unknown field `replies`", "invalid: unknown field `files`, expected one of `note`, `body` (at `deliverable.note_send_batch`)"]) assert.equal(W.deliverableRefusalWords(r), r);
});

test("Wave E2 Step 4 (P2-1): a negation before an id is kept; never turned into its opposite", () => {
  const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const cases = [
    [`there is no thread ${THR}`, "There is no such thread"],
    [`${DEL} has no revision ${REV}`, "This file has no such version"],
    [`there is no note \`${NOTE}\` on this file`, "There is no such note on this file"],
    [`no ${NOTE} here`, "No such note here"],
    [`the thread ${THR} is closed`, "That thread is closed"],
  ];
  for (const [raw, want] of cases) assert.equal(W.deliverableRefusalWords(raw), want, raw);
  for (const raw of [`there is no thread ${THR}`, `${DEL} has no revision ${REV}`, `no note ${NOTE}`]) {
    const said = W.deliverableRefusalWords(raw);
    assert.match(said, /\bno such\b/i, `the negation kept: ${said}`);
    assert.doesNotMatch(said, /\b(?:is|has) (?:that|this) /, `never its opposite: ${said}`);
    assert.doesNotMatch(said, /[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}/, said);
  }
  // What a compat fallback reads is still kept whole.
  assert.equal(W.deliverableRefusalWords("invalid: unknown field `voice`, expected one of `note`, `body`"), "invalid: unknown field `voice`, expected one of `note`, `body`");
});

test("Wave E2 Step 4 (M7): the hub's conflict refusals, in plain words, are still told as a conflict", async () => {
  // As deliverables-dl2c-followup.test.mjs loads it: stand-ins for what needs a page or a line.
  const [B] = await loadMany(["deliverables/hubBridge"], {
    "../sync": "const read = () => Promise.reject(new Error('no line')); const send = () => ({ answer: Promise.reject(new Error('no line')) }); const status = () => ({ activeRouteKind: 'relay', activeRouteId: 'r', routes: [] }); const link = () => 1; const lineTakesBytes = () => false; const mayCrossRelay = () => true; const isSlowRelay = () => false;",
    "../attach/transfer": "const uploadFile = () => Promise.reject(new Error('no upload'));",
    "../md/imageRef": "const SVG_MOST = 4 << 20;",
    "../files/threadFile": "const readKept = async () => { throw new Error('no file'); }; const readWholeBlob = async () => { throw new Error('no file'); };",
  });
  const REV2 = "rev_01ARZ3NDEKTSV4RRFFQ69G5FAW";
  // `record/src/reduce/deliverable.rs` commit_revision's own words.
  const raws = [
    `the head is ${REV}, not ${REV2}: read it again and name the head you build on`,
    `the head is ${REV}: read it and name the head you built on in \`expect_head\` (or \`parents\`), or propose this revision`,
  ];
  for (const raw of raws) {
    const said = W.deliverableRefusalWords(raw);
    assert.doesNotMatch(said, /[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}/, said);
    assert.equal(B.isConflictRefusal(said), true, `still a conflict: ${said}`);
    assert.equal(B.isConflictRefusal(raw), true, raw);
  }
  assert.equal(B.isConflictRefusal(W.deliverableRefusalWords(`deliverable_note ${NOTE} does not exist`)), false, "a gone note is no conflict");
});
