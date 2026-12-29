// A session begun again in place (thread/blocks.ts `read`): its context cleared by its agent or routine, or its
// session rotated with a brief. The node's note (`EntryBody::Note` with `divider`, or the words a node before that
// wrote) is lifted out of the turn into a divider of its own, drawn between turns: after the reply before it, before
// the message that brought the new session on. Said twice, it is drawn once. Any other note stays in its turn.
// A channel's sheet (chat/parts.ts) never says one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, dividerOf, taggedModels } = await load("thread/blocks", SYNC_FRAMES);
const { partsOf, writing } = await load("chat/parts", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });

const ROTATED = "New session: this thread's agent continues on a fresh harness session, given a short brief of what came before. Everything earlier stays in this thread and in Memory.";
const CLEARED = "Context cleared: this thread's agent continues on a fresh harness session, with no earlier message replayed. Everything earlier stays in this thread and in Memory.";
const member = { kind: "member", member: "mem_x" };
const routine = { kind: "system", summary: "Routine ran" };
const start = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "started", harness: "claude-code", model: "opus" } });
const end = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } });
const words = (seq, text) => ({ seq, at: seq, block: seq, entry: { kind: "text", text } });
const msg = (seq, text, from = member) => ({ seq, at: seq, block: seq, entry: { kind: "message", text, from, mentions: [] } });
const note = (seq, text, divider, block = seq) => ({ seq, at: seq, block, entry: { kind: "note", text, ...(divider ? { divider } : {}) } });
const shape = (turns) => turns.map((t) => (t.kind === "divider" ? `|${t.label}|` : t.kind === "ag" ? `ag:${t.blocks.map((b) => b.kind).join("+")}` : `${t.kind}:${t.text}`));

test("dividers: the node's word says which; a note from before it said so is known by its words; any other is none", () => {
  assert.equal(dividerOf({ kind: "note", text: CLEARED, divider: "cleared" }), "Context cleared");
  assert.equal(dividerOf({ kind: "note", text: ROTATED, divider: "rotated" }), "Session rotated");
  assert.equal(dividerOf({ kind: "note", text: ROTATED }), "Session rotated");
  assert.equal(dividerOf({ kind: "note", text: CLEARED }), "Context cleared");
  assert.equal(dividerOf({ kind: "note", text: "The earlier session kept stalling, so this reply starts a new one" }), null);
  assert.equal(dividerOf({ kind: "note", text: "Installed codex in this sandbox." }), null);
});

test("dividers: a cleared context stands between the reply before and the message that brought the new session on", () => {
  // The note written once the turn started, after the routine's message it took.
  const turns = read([msg(1, "Look for new mail."), start(2), words(3, "Nothing new."), end(4), msg(5, "Look for new mail.", routine), start(6), note(7, CLEARED, "cleared"), words(8, "Two new."), end(9)], "thr_1");
  assert.deepEqual(shape(turns), ["me:Look for new mail.", "ag:text", "|Context cleared|", "sys:Look for new mail.", "ag:text"]);
  const divider = turns[2];
  assert.equal(divider.key, "d7");
  assert.equal(divider.at, 7);
  assert.equal(divider.detail, CLEARED);
  // The turn it began is whole and its own: nothing of the note is left in it.
  assert.ok(!turns[4].blocks.some((b) => b.kind === "note"));
});

test("dividers: a rotation said before the turn started, or before its message came, takes the same place", () => {
  const before = read([msg(1, "hi"), start(2), words(3, "Hello."), end(4), msg(5, "and now?"), note(6, ROTATED, "rotated"), start(7), words(8, "Fresh."), end(9)]);
  assert.deepEqual(shape(before), ["me:hi", "ag:text", "|Session rotated|", "me:and now?", "ag:text"]);
  const first = read([msg(1, "hi"), start(2), words(3, "Hello."), end(4), note(5, ROTATED, "rotated"), msg(6, "and now?"), start(7), words(8, "Fresh."), end(9)]);
  assert.deepEqual(shape(first), ["me:hi", "ag:text", "|Session rotated|", "me:and now?", "ag:text"]);
  // A message the turn opened with, drawn before its header, still comes after the divider.
  const opened = read([msg(1, "hi"), start(2), words(3, "Hello."), end(4), start(5), msg(6, "and now?"), note(7, ROTATED, "rotated"), words(8, "Fresh."), end(9)]);
  assert.deepEqual(shape(opened), ["me:hi", "ag:text", "|Session rotated|", "me:and now?", "ag:text"]);
});

test("dividers: a note from a node before `divider` is lifted all the same, both of them in one thread", () => {
  const turns = read([msg(1, "a"), start(2), words(3, "A."), end(4), msg(5, "b"), start(6), note(7, ROTATED), words(8, "B."), end(9), msg(10, "c"), start(11), note(12, CLEARED, "cleared"), words(13, "C."), end(14)]);
  assert.deepEqual(shape(turns), ["me:a", "ag:text", "|Session rotated|", "me:b", "ag:text", "|Context cleared|", "me:c", "ag:text"]);
});

test("dividers: said again, a divider is drawn once, in its first place", () => {
  const turns = read([msg(1, "a"), start(2), words(3, "A."), end(4), msg(5, "b"), start(6), note(7, ROTATED, "rotated", 70), note(8, ROTATED, "rotated", 70), words(9, "B."), end(10)]);
  assert.deepEqual(shape(turns), ["me:a", "ag:text", "|Session rotated|", "me:b", "ag:text"]);
  assert.equal(new Set(turns.map((t) => t.key)).size, turns.length, "no key is drawn twice");
});

test("dividers: one said after its turn drew something ends the part there; what follows is drawn after it", () => {
  const turns = read([msg(1, "a"), start(2), words(3, "A."), note(4, CLEARED, "cleared"), words(5, "B."), end(6)]);
  assert.deepEqual(shape(turns), ["me:a", "ag:text", "|Context cleared|", "ag:text"]);
  assert.equal(turns[3].head, turns[1].head, "the part after it is the same turn's");
  assert.equal(turns[1].live, false);
});

test("dividers: any other note stays in its turn, as a note", () => {
  const turns = read([msg(1, "a"), start(2), note(3, "The earlier session kept stalling, so this reply starts a new one"), words(4, "A."), end(5)]);
  assert.deepEqual(shape(turns), ["me:a", "ag:note+text"]);
});

test("dividers: a divider tags no model and brings no turn on", () => {
  const tagging = { kind: "message", text: "@haiku look", from: member, mentions: [{ kind: "model", model: "Haiku" }] };
  const turns = read([msg(1, "a"), start(2), words(3, "A."), end(4), { seq: 5, at: 5, block: 5, entry: tagging }, start(6), note(7, CLEARED, "cleared"), words(8, "B."), end(9)]);
  const last = turns[turns.length - 1];
  assert.deepEqual([...taggedModels(turns, last)], ["haiku"]);
});

test("dividers: a channel's sheet never says one, nor reads it as the last word", () => {
  const chat = { channel: "iMessage", contact: "ctc_owner", owner: true };
  const via = (seq, text) => ({ seq, at: seq, block: seq, entry: { kind: "message", text, from: member, mentions: [], via: "iMessage" } });
  const turns = read([via(1, "hi"), start(2), words(3, "Hello."), end(4), note(5, CLEARED, "cleared")]);
  assert.equal(turns[turns.length - 1].kind, "divider");
  const parts = partsOf(turns, chat, [], true);
  assert.deepEqual(parts.map((p) => p.kind), ["msg", "wk"], "the completed turn has no reply yet: still writing, as without the divider");
  assert.ok(!parts.some((p) => p.key?.startsWith("d")));
  const without = partsOf(turns.filter((t) => t.kind !== "divider"), chat, [], true);
  assert.deepEqual(parts, without);
  assert.equal(writing(turns.filter((t) => t.kind !== "divider"), true), true);
});

test("the divider's separator is its rule alone, holding nothing focusable; the time beside it says the label and full time", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/thread/Thread.tsx", import.meta.url), "utf8");
  const at = src.indexOf("function SessionDivider");
  assert.ok(at > 0, "SessionDivider is drawn");
  const body = src.slice(at, src.indexOf("\n}\n", at));
  // One separator, on a self-closed rule: it can hold no child, so none focusable.
  const seps = body.match(/<[a-z]+[^>]*role="separator"[^>]*>/g) ?? [];
  assert.equal(seps.length, 1, body);
  assert.match(seps[0], /^<span class="tdiv-r" role="separator" aria-label=\{label\(\)\} \/>$/);
  assert.match(body, /const label = \(\) => dividerSaid\(props\.turn\.label\);/);
  assert.doesNotMatch(seps[0], /tabindex/);
  // The time is the tab stop, outside the separator, its spoken label the label and the full time; its drawn words hidden.
  assert.match(body, /<time\s+class="tdiv-l num"\s+tabindex="0"/);
  assert.match(body, /aria-label=\{at\(\) > 0 \? pair\(label\(\), fullTime\(at\(\)\)\) : label\(\)\}/);
  assert.match(body, /<span class="tdiv-a" aria-hidden="true">/);
  assert.match(body, /<span class="tdiv-c" aria-hidden="true">/);
  assert.doesNotMatch(body, /<div class="tdiv"[^>]*role=/, "the wrapper has no role of its own");
  // No button anywhere in it: the divider is never a way to clear context.
  assert.doesNotMatch(body, /<button|onClick/);
});
