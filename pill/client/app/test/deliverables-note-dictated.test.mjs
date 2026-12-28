// The Dictated mark on deliverable notes and replies (follow-up to Open point 12): words spoken into a note, a reply or
// a draft's edit go to the hub with `voice` (never a signature in the words, which would leak into the hub's notes
// wake, the canvas's markers and the notes read), and the Notes rail draws the quiet Dictated mark from it. Here pure
// and by source, with no page; in a real Chrome: deliverables-voice-notes-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadMany } from "./ts.mjs";

const src = (f) => readFileSync(resolve(import.meta.dirname, "../src", f), "utf8");
const flat = (f) => src(f).replace(/\s+/g, "");
const has = (f, code, why) => assert.ok(flat(f).includes(code.replace(/\s+/g, "")), `${f}: ${why ?? code}`);

const [notes, q, H] = await loadMany(["deliverables/notes/notesModel", "deliverables/replyQueue", "deliverables/holdCompat"]);
// The real draft store, on a stand-in for the device's draft keeping (`drafts.ts` reads the sync client).
const [D] = await loadMany(["attach/batch"], {
  "../drafts": `
    const __parts = new Map();
    const partOf = (kind, draft) => __parts.get(kind + ":" + draft) ?? [];
    const keepPart = (kind, draft, list) => void __parts.set(kind + ":" + draft, list);
  `,
});
// A thread's draft store pulls in the sync client: stood in for, as deliverables-note-sink-bridge.test.mjs does (the
// ask's store, the one checked below, is the real one).
const [B, A] = await loadMany(["deliverables/noteSinkBridge", "asks/askNotes"], {
  "../asks/pageCache": "const notesOf = () => [];",
  "../asks/pageNotes": "const addPageNote = async () => null, dismissPageNote = async () => null, shownOf = (n) => n;",
  "../attach/batch": `
    const notesFor = () => [];
    const addNote = () => "dn0";
    const changeNote = () => {};
    const dropNote = () => {};
  `,
});

const ME = { kind: "member", member: "mem_1" };
const draft = (over = {}) => ({ id: "dnt_d", deliverable: "del_1", revision: "rev_1", selector: { kind: "whole" }, body: "b", author: ME, batch_state: "draft", status: "open", remap_state: "exact", created_at: 1, updated_at: 1, ...over });

test("planDraftEdit: spoken words go with voice; typed ones leave it out (the hub takes the mark off)", () => {
  const spoken = notes.planDraftEdit(draft({ voice: true }), "Tighten the intro", ME, true);
  assert.deepEqual(spoken.args, { note: "dnt_d", body: "Tighten the intro", voice: true });
  const typed = notes.planDraftEdit(draft({ voice: true }), "Tighten the intro", ME);
  assert.deepEqual(typed.args, { note: "dnt_d", body: "Tighten the intro" }, "no `voice: false` on the wire");
});

test("the reply queue keeps which replies were spoken beside their words, and sends them marked", async () => {
  q.queueReply("del_v", "dnt_1", "Spoken one", true);
  q.queueReply("del_v", "dnt_2", "Typed one");
  assert.deepEqual([...q.spokenReplies("del_v")], ["dnt_1"]);
  assert.equal(q.queuedReplies("del_v").get("dnt_1"), "Spoken one", "the words alone: never signed");
  // Written again by hand: no longer spoken.
  q.queueReply("del_v", "dnt_1", "Spoken one, retyped");
  assert.equal(q.spokenReplies("del_v").has("dnt_1"), false);
  q.queueReply("del_v", "dnt_1", "Spoken again", true);
  const send = q.takeBatchReplies("del_v");
  assert.deepEqual(send.replies, [
    { note: "dnt_1", body: "Spoken again", voice: true },
    { note: "dnt_2", body: "Typed one" },
  ]);
  send.done(true);
  assert.equal(q.queuedReplies("del_v").size, 0);
  assert.equal(q.spokenReplies("del_v").size, 0, "gone with the words");
  // Dropped or cleared: the mark goes with it.
  q.queueReply("del_v", "dnt_3", "x", true);
  q.queueReply("del_v", "dnt_3", null);
  assert.equal(q.spokenReplies("del_v").size, 0);
  q.queueReply("del_v", "dnt_4", "y", true);
  q.clearReplies("del_v");
  assert.equal(q.spokenReplies("del_v").size, 0);
});

test("the same words already on their way are that reply, marked or not: never posted twice (M3)", () => {
  q.queueReply("del_w", "dnt_1", "Same words");
  const one = q.takeBatchReplies("del_w");
  q.queueReply("del_w", "dnt_1", "Same words", true);
  const two = q.takeBatchReplies("del_w");
  one.done(true);
  two.done(true);
  assert.deepEqual([...one.replies, ...two.replies], [{ note: "dnt_1", body: "Same words" }], "one reply on the hub, as the words went");
  assert.equal(q.queuedReplies("del_w").size, 0);
  assert.equal(q.spokenReplies("del_w").size, 0);
});

test("sendVoiceAware: a hub that predates `voice` takes the note without it, once asked; never sent it again on that line", async () => {
  const st = H.voiceState();
  const sent = [];
  const old = async (name, args) => {
    sent.push([name, args]);
    if ("voice" in args) throw new Error("invalid: unknown field `voice`, expected one of `deliverable`, `revision`");
    return { ok: name };
  };
  assert.deepEqual(await H.sendVoiceAware("deliverable.note_add", { deliverable: "del_1", body: "Spoken", voice: true }, old, st), { ok: "deliverable.note_add" });
  assert.equal(st.takes(), false);
  await H.sendVoiceAware("deliverable.note_update", { note: "dnt_1", reply: "Spoken reply", voice: true }, old, st);
  await H.sendVoiceAware("deliverable.note_update", { note: "dnt_2", body: "Spoken edit", voice: true }, old, st);
  assert.deepEqual(sent, [
    ["deliverable.note_add", { deliverable: "del_1", body: "Spoken", voice: true }],
    ["deliverable.note_add", { deliverable: "del_1", body: "Spoken" }],
    ["deliverable.note_update", { note: "dnt_1", reply: "Spoken reply" }],
    ["deliverable.note_update", { note: "dnt_2", body: "Spoken edit" }],
  ], "asked once; the words always went");

  // A hub that takes it: kept, and known.
  const st2 = H.voiceState();
  const now = [];
  await H.sendVoiceAware("deliverable.note_update", { note: "dnt_1", reply: "x", voice: true }, async (n, a) => void now.push(a), st2);
  assert.deepEqual(now, [{ note: "dnt_1", reply: "x", voice: true }]);
  assert.equal(st2.takes(), true);

  // Any other refusal is the caller's, and nothing is sent again; other commands and typed notes go as they are.
  const st3 = H.voiceState();
  let calls = 0;
  const refuses = async () => {
    calls++;
    throw new Error("not allowed: a note's body is its author's to change");
  };
  await assert.rejects(H.sendVoiceAware("deliverable.note_update", { note: "dnt_1", body: "x", voice: true }, refuses, st3), /author's to change/);
  assert.equal(calls, 1);
  assert.equal(st3.takes(), null);
  const as = [];
  await H.sendVoiceAware("deliverable.note_send_batch", { deliverable: "del_1", voice: true }, async (n, a) => void as.push(a), H.voiceState());
  await H.sendVoiceAware("deliverable.note_add", { deliverable: "del_1", body: "Typed" }, async (n, a) => void as.push(a), st);
  assert.deepEqual(as, [{ deliverable: "del_1", voice: true }, { deliverable: "del_1", body: "Typed" }]);
  assert.equal(H.unknownVoiceField("deliverable.note_send_batch", "unknown field `voice`"), false);
  assert.equal(H.unknownVoiceField("deliverable.note_add", "unknown field `voices`"), false);
  assert.equal(H.unknownVoiceField("deliverable.note_add", "unknown field 'voice', expected"), true);
});

test("attach/batch changeNote: a spoken edit sets the mark, a typed one clears it, none given keeps it", () => {
  const id = D.addNote("thr_d", { on: "image", name: "a.png" }, "Said", true);
  assert.equal(D.notesFor("thr_d")[0].voice, true);
  D.changeNote("thr_d", id, "Kept as it was");
  assert.equal(D.notesFor("thr_d")[0].voice, true, "undefined: the mark stays");
  D.changeNote("thr_d", id, "Typed over", false);
  assert.equal("voice" in D.notesFor("thr_d")[0], false, "false: no field at all");
  D.changeNote("thr_d", id, "Said again", true);
  assert.deepEqual(D.notesFor("thr_d")[0], { id, anchor: { on: "image", name: "a.png" }, text: "Said again", voice: true });
  D.changeNote("thr_d", id, "  ", true);
  assert.equal(D.notesFor("thr_d").length, 0, "emptied: taken off");
});

test("a note on a file that is no deliverable keeps its spoken mark where it goes (an ask's answer)", async () => {
  const sink = { kind: "ask", ask: "ask_v", part: "p", subjectName: "q3.pdf", title: "Q3" };
  const send = B.bridgeSendCommand(sink);
  const { note } = await send("deliverable.note_add", { selector: { kind: "whole" }, body: "Spoken here", voice: true });
  assert.equal(A.askNotesFor("ask_v", "p")[0].voice, true, "the ask's note says (said aloud)");
  assert.equal(B.bridgedNotes(sink, { deliverable: "file:x", me: ME })[0].voice, true, "and the rail marks it");
  await send("deliverable.note_update", { note: note.id, body: "Typed over" });
  assert.equal(A.askNotesFor("ask_v", "p")[0].voice, undefined, "rewritten by hand: unmarked");
  assert.equal(B.bridgedNotes(sink, { deliverable: "file:x", me: ME })[0].voice, undefined);
  await send("deliverable.note_update", { note: note.id, body: "Spoken again", voice: true });
  assert.equal(A.askNotesFor("ask_v", "p")[0].voice, true);
  const { note: typed } = await send("deliverable.note_add", { selector: { kind: "whole" }, body: "Typed" });
  assert.equal(A.askNotesFor("ask_v", "p").find((n) => n.id === typed.id).voice, undefined);
});

test("source: Notes marks spoken notes and replies with the asks' mark, never by reading words", () => {
  const f = "deliverables/notes/NotesOverlay.tsx";
  assert.match(src(f), /from\s*["']\.\.\/\.\.\/dictation\/DictatedBadge["']/, "the asks' mark");
  assert.doesNotMatch(src(f), /dictation\/(signature|record|VoiceButton)["']/, "no signature read, no recorder");
  has(f, "<DictatedNote when={!!n.voice} />", "a sent note");
  has(f, "<DictatedNote when={!!r.voice} />", "a sent reply");
  has(f, "<Show when={n.voice}><DictatedMark /></Show>", "a draft waiting");
  has(f, "<Show when={props.spokenReplies?.has(id())}><DictatedMark /></Show>", "a reply waiting");
  // Each field says whether it was spoken into since it was last empty, and hands that on with its words (and what it
  // carries besides them: files and references, deliverables-note-attach.test.mjs; a reply also whether it reopens).
  has(f, "const spoken = addSpoken();");
  has(f, "props.onAdd(said.body, spoken, carried, shownOf(said.held))");
  has(f, "const spoken = editSpoken();");
  has(f, "props.onEdit(n, said.body, spoken, carried, shownOf(said.held))");
  has(f, "props.onReply?.(n, replyBody(), replySpoken(), replyReopens() && n.status === \"resolved\", queued)");
  has(f, "putEdit(n.id, kept ?? { body: n.body, spoken: !!n.voice,", "an edit starts as the draft was");
  const surf = "deliverables/DeliverableSurface.tsx";
  has(surf, "if (voice) args.voice = true;");
  has(surf, "spokenReplies={spoken()}");
  assert.doesNotMatch(src(surf), /signedIf\(|DICTATION_SIGNATURE/, "a note's words are never signed");
});
