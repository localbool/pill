// The hub's own messages and other agents' messages in a thread (thread/blocks.ts over thread/systemMessage.ts): a
// system row for the hub's (said by its summary, or by one read from its words), an agent's row for another thread's,
// the member's side for everyone else (a channel's message that names the thread among them), each drawn where it
// came, a steer's place kept.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, messageKind, taggedModels, isLegacyChannelThread } = await load("thread/blocks", SYNC_FRAMES);
const { summarizeSystemMessage, systemSummary, isSystemTemplate, SELF_SENT } = await load("thread/systemMessage");

const J = JSON.stringify;
const ME = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const OTHER = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAW";

const start = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "started" } });
const end = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } });
const words = (seq, block, text) => ({ seq, at: seq, block, entry: { kind: "text", text } });
const act = (seq, block, label) => ({ seq, at: seq, block, entry: { kind: "action", label, state: "done" } });
const msg = (seq, from, text, more = {}) => ({ seq, at: seq, block: seq, entry: { kind: "message", text, from, mentions: [], ...more } });

const SYSTEM = (summary) => ({ kind: "system", ...(summary === undefined ? {} : { summary }) });
const SELF = { kind: "thread", thread: ME };
const PEER = { kind: "thread", thread: OTHER };
const MEMBER = { kind: "member", member: "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
const CUT = "Your last turn was cut short: the harness or the machine it ran on went down. Carry on from where it stopped.";
const PICKUP = "Continue where you left off. If you were editing local files or drafts, check what is already saved before continuing. If you were in the middle of an outside or irreversible action, double-check whether it already completed before repeating it.";

test("the hub's own message is a system row, said by the summary it sent", () => {
  const [t] = read([msg(1, SYSTEM("Ask was answered"), "What happened:\n- The member answered your ask “Ship?”:\n  - Yes")], ME);
  assert.equal(t.kind, "sys");
  assert.equal(t.key, "y1");
  assert.equal(t.summary, "Ask was answered");
  assert.match(t.text, /The member answered/);
  assert.equal(t.at, 1);
});

test("a system message with no summary is said by one read from its words", () => {
  for (const summary of [undefined, "", "   "]) {
    const [t] = read([msg(1, SYSTEM(summary), CUT)], ME);
    assert.equal(t.kind, "sys");
    assert.equal(t.summary, "Thread was resumed after restart");
  }
  // A summary that carries an id is never shown: one read from the words stands in.
  assert.equal(systemSummary(`Woken ${OTHER}`, CUT), "Thread was resumed after restart");
  assert.equal(systemSummary("  Ask   was answered ", CUT), "Ask was answered");
});

test("a hub's generic summary gives way to the specific one its words say; a specific one is kept", () => {
  const wake = "Your wake wak_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: it was set for later.";
  assert.equal(systemSummary("System message", wake), "Scheduled wake fired");
  assert.equal(systemSummary("System update", "What happened:\n- Nudge: you hold `itm_01ARZ3NDEKTSV4RRFFQ69G5FAV` (Ship) and have done nothing on it for 5 hours."), "Claim idle nudge");
  // Nothing more to say: the hub's generic one stands.
  assert.equal(systemSummary("System message", "Something new"), "System message");
  assert.equal(systemSummary("System update", "What happened:\n- Something new"), "System update");
  // A specific one the hub said is never second-guessed.
  assert.equal(systemSummary("Ask was answered", wake), "Ask was answered");
  const [t] = read([msg(1, SYSTEM("System message"), wake)], ME);
  assert.equal(t.summary, "Scheduled wake fired");
});

test("legacy: a message naming this thread itself, from no channel, in a hub template's words, is the hub's", () => {
  const [t] = read([msg(1, SELF, CUT)], ME);
  assert.equal(t.kind, "sys");
  assert.equal(t.key, "y1");
  assert.equal(t.summary, "Thread was resumed after restart");
  assert.equal(read([msg(1, SELF, "What happened:\n- Closed: Ship")], ME)[0].kind, "sys");
});

// Before the hub kept which channel a message came in on (`via`), it wrote a contact's channel message as the
// thread's own: those are a person's words, never the hub's, and stay readable on the member's side.
const LEGACY = { legacyChannel: true };
test("legacy: a person's channel message from before `via` was kept names the thread too, and stays the member's side in a channel's or a contact's thread", () => {
  for (const words of ["Thursday works", "Can you book the 6pm one?", "System message", ""]) {
    const [t] = read([msg(1, SELF, words)], ME, LEGACY);
    assert.equal(t.kind, "me", words);
    assert.equal(t.key, "m1");
  }
  assert.equal(messageKind(SELF, undefined, ME, "Thursday works", true), "me");
  assert.equal(messageKind(SELF, undefined, ME, CUT, true), "sys");
  assert.equal(messageKind(SELF, "", ME, CUT, true), "sys");
  // The hub's template words stay the hub's there too.
  assert.equal(read([msg(1, SELF, CUT)], ME, LEGACY)[0].summary, "Thread was resumed after restart");
  // The hub's own kind says so: whatever its words, whatever the thread.
  assert.equal(messageKind(SYSTEM(), undefined, ME, "Thursday works"), "sys");
  assert.equal(read([msg(1, SYSTEM(), "Thursday works")], ME)[0].kind, "sys");
  assert.equal(read([msg(1, SYSTEM(), "Thursday works")], ME, LEGACY)[0].kind, "sys");
  const [own] = read([msg(1, SYSTEM(SELF_SENT), "Stage batch 2/3: carry on")], ME, LEGACY);
  assert.deepEqual([own.kind, own.summary], ["sys", "Sent by this thread"], "what the hub says the thread sent itself, even in a contact's thread");
  assert.equal(isSystemTemplate("Thursday works"), false);
  assert.equal(isSystemTemplate(CUT), true);
  assert.equal(isSystemTemplate("What happened:\n- Something new"), true);
});

// #38572: what a thread sends itself (`thread_send`, `thread_send_attached`, `thread_steer`, a `continue_with`) is never
// drawn as the member's bubble. The hub says so (`from: system`, "Sent by this thread"); a hub before it did, or a node
// from before `system_message`, names the thread itself, which outside a channel's or a contact's thread is the same.
test("a message a thread sent itself is a system row, \"Sent by this thread\", never the member's bubble", () => {
  assert.equal(SELF_SENT, "Sent by this thread");
  const said = "Stage batch 2/3: carry on with the next twelve files.";
  for (const opts of [undefined, {}, { legacyChannel: false }]) {
    const [t] = read([msg(1, SELF, said)], ME, opts);
    assert.deepEqual([t.kind, t.key, t.summary, t.text], ["sys", "y1", SELF_SENT, said], J(opts));
    assert.equal(messageKind(SELF, undefined, ME, said), "sys");
    assert.equal(messageKind(SELF, "", ME, said, false), "sys");
  }
  // As the hub now tells it.
  const [told] = read([msg(1, SYSTEM(SELF_SENT), said)], ME);
  assert.deepEqual([told.kind, told.summary], ["sys", SELF_SENT]);
  // A hub template it carries still says what it is.
  assert.equal(read([msg(1, SELF, CUT)], ME)[0].summary, "Thread was resumed after restart");
  // Words with an attachment block (`thread_send_attached`): one system row, the block kept for the row to draw.
  const attached = `${said}\n\nAttached:\n- plan.md\n\n\`\`\`pill-attached\n${J({ v: 1, attachments: [{ id: "att_01ARZ3NDEKTSV4RRFFQ69G5FAV", name: "plan.md", mime: "text/markdown" }] })}\n\`\`\``;
  const [a] = read([msg(1, SELF, attached)], ME);
  assert.deepEqual([a.kind, a.summary], ["sys", SELF_SENT]);
  assert.match(a.text, /pill-attached/);
  // A member's message beside it stays the member's; a peer's an agent's; a channel's the member's side.
  const turns = read([msg(1, MEMBER, "Go ahead."), msg(2, SELF, said), msg(3, PEER, "Done."), msg(4, SELF, "Thursday works", { via: "iMessage" })], ME);
  assert.deepEqual(turns.map((t) => t.kind), ["me", "sys", "agent", "me"]);
  // Read with no thread to compare against (a channel's sheet): as before, nobody's own.
  assert.equal(read([msg(1, SELF, said)])[0].kind, "agent");
});

// Step 3 M8: what a system row's words tagged comes with it; none tagged, none kept (the row's shape as before).
test("a system row keeps what its words tagged, and says nothing of tags it has none of", () => {
  const tags = [{ kind: "role", role: "rol_01ARZ3NDEKTSV4RRFFQ69G5FAV" }];
  const [own] = read([msg(1, SELF, "Batch 3/3 with the reviewer.", { mentions: tags })], ME);
  assert.deepEqual([own.kind, own.summary, own.mentions], ["sys", SELF_SENT, tags]);
  assert.deepEqual(read([msg(1, SYSTEM(SELF_SENT), "Batch 3/3", { mentions: tags })], ME)[0].mentions, tags, "as the hub tells it");
  const [bare] = read([msg(1, SELF, "Batch 3/3.")], ME);
  assert.equal("mentions" in bare, false);
  assert.deepEqual(Object.keys(read([msg(1, SYSTEM("Ask was answered"), "What happened:\n- x")], ME)[0]).sort(), ["at", "firstSeq", "from", "key", "kind", "summary", "text"]);
});

// Step 3 M1/M2: which threads keep words from before `via` on the member's side, as the hub's
// `Thread::contact_conversation` says: a channel's, or a contact's who is not the owner. Never the owner's own
// assistant thread, nor a project's or a Home thread.
test("a channel's or a non-owner contact's thread is a legacy channel thread; the owner's assistant thread and any other are not", () => {
  assert.equal(isLegacyChannelThread({ id: ME, origin: { kind: "channel", channel: "iMessage", contact: "ctc_1" } }), true, "a channel's");
  assert.equal(isLegacyChannelThread({ id: ME, origin: { kind: "member" }, assistant: { contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5FAV", contact_tier: "trusted" } }), true, "a trusted contact's");
  assert.equal(isLegacyChannelThread({ id: ME, assistant: { contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5FAV", contact_tier: "public" } }), true, "a public contact's");
  assert.equal(isLegacyChannelThread({ id: ME, assistant: { contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5FAV", contact_tier: "owner" } }), false, "the owner's own assistant thread");
  assert.equal(isLegacyChannelThread({ id: ME, origin: { kind: "member" }, project: "prj_1" }), false, "a project's");
  assert.equal(isLegacyChannelThread({ id: ME, origin: { kind: "member" } }), false, "a Home thread");
  assert.equal(isLegacyChannelThread({ id: ME, assistant: { contact_id: "", contact_tier: "trusted" } }), false, "no contact named");
  for (const none of [null, undefined]) assert.equal(isLegacyChannelThread(none), false);
  // On the owner's assistant thread, what it sent itself is a system row.
  const owner = { id: ME, assistant: { contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5FAV", contact_tier: "owner" } };
  assert.equal(read([msg(1, SELF, "Check the calendar again at five.")], ME, { legacyChannel: isLegacyChannelThread(owner) })[0].kind, "sys");
});

test("a contact's message a channel brought in names the thread too: it stays the member's side, never a system row", () => {
  const [t] = read([msg(1, SELF, "Thursday works", { via: "iMessage" })], ME);
  assert.equal(t.kind, "me");
  assert.equal(t.key, "m1");
  assert.equal(t.via, "iMessage");
  // Another thread named, with a channel: still not an agent's.
  assert.equal(read([msg(1, PEER, "hi", { via: "Telegram" })], ME)[0].kind, "me");
  assert.equal(messageKind(SELF, "iMessage", ME), "me");
  assert.equal(messageKind(PEER, "iMessage", ME), "me");
});

test("a message another thread sent is an agent's row, by the thread it came from", () => {
  const mentions = [{ kind: "role", role: "rol_01ARZ3NDEKTSV4RRFFQ69G5FAV" }];
  const [t] = read([msg(1, PEER, "Review is done: approve.", { mentions })], ME);
  assert.equal(t.kind, "agent");
  assert.equal(t.key, "t1");
  assert.equal(t.senderThread, OTHER);
  assert.equal(t.text, "Review is done: approve.");
  assert.deepEqual(t.mentions, mentions);
  // Read with no thread to compare against (a channel's sheet), another thread's is still an agent's.
  assert.equal(read([msg(1, PEER, "x")])[0].kind, "agent");
  // A thread that names no thread is nobody's: the member's side, as before.
  assert.equal(read([msg(1, { kind: "thread", thread: "" }, "x")], ME)[0].kind, "me");
  assert.equal(read([msg(1, { kind: "thread" }, "x")], ME)[0].kind, "me");
});

test("the member's and a contact's messages stay the member's side", () => {
  assert.equal(read([msg(1, MEMBER, "hello")], ME)[0].kind, "me");
  assert.equal(read([msg(1, { kind: "contact", contact: "con_x" }, "hello")], ME)[0].kind, "me");
  assert.equal(read([msg(1, null, "hello")], ME)[0].kind, "me");
  assert.equal(read([msg(1, MEMBER, "hello", { in_app: true })], ME)[0].in_app, true);
});

test("the files a system or an agent message carried come with it", () => {
  const files = [{ id: "att_01ARZ3NDEKTSV4RRFFQ69G5FAV", name: "log.txt", mime: "text/plain" }];
  assert.deepEqual(read([msg(1, SYSTEM("Task closed"), "x", { files })], ME)[0].files, files);
  assert.deepEqual(read([msg(1, PEER, "x", { files })], ME)[0].files, files);
  assert.equal(read([msg(1, PEER, "x")], ME)[0].files, undefined);
});

for (const [label, from, kind, key] of [
  ["a system message", SYSTEM("Quiet check-in sent"), "sys", "y4"],
  ["an agent's message", PEER, "agent", "t4"],
]) {
  test(`${label} mid-turn splits the turn around it, as a steer does`, () => {
    const ts = read([start(1), act(2, 2, "ls"), words(3, 3, "Looking."), msg(4, from, "words"), words(5, 5, "Going on."), end(6)], ME);
    assert.deepEqual(ts.map((t) => t.kind), ["ag", kind, "ag"]);
    assert.equal(ts[1].key, key);
    assert.equal(ts[0].live, false, "the part above it ends at it");
    assert.deepEqual(ts[0].blocks.map((b) => b.kind), ["work", "text"]);
    assert.equal(ts[2].key, "s4", "the part after it is keyed by it");
    assert.equal(ts[2].head, ts[0].head);
    assert.deepEqual(ts[2].blocks.map((b) => b.text), ["Going on."]);
  });

  test(`${label} that opens a turn, or comes before it says anything, is drawn before its header`, () => {
    const opened = read([msg(1, from, "words"), start(2), words(3, 3, "On it."), end(4)], ME);
    assert.deepEqual(opened.map((t) => t.kind), [kind, "ag"]);
    const early = read([start(1), msg(2, from, "words"), words(3, 3, "On it."), end(4)], ME);
    assert.deepEqual(early.map((t) => t.kind), [kind, "ag"]);
    assert.equal(early[1].live, false);
    assert.deepEqual(early[1].blocks.map((b) => b.kind), ["text"]);
  });
}

test("a turn a system or an agent message brought on is the thread's own, never an earlier guest's", () => {
  const tagged = { ...msg(1, MEMBER, "@Opus look"), entry: { ...msg(1, MEMBER, "@Opus look").entry, mentions: [{ kind: "model", model: "Opus" }] } };
  for (const from of [SYSTEM("Scheduled wake fired"), PEER]) {
    const ts = read([tagged, start(2), words(3, 3, "a"), end(4), msg(5, from, "wake"), start(6), words(7, 7, "b"), end(8)], ME);
    assert.deepEqual(taggedModels(ts, ts.at(-1)), new Set());
    assert.deepEqual(taggedModels(ts, ts[1]), new Set(["opus"]));
  }
});

// Every template below is word for word as the record, the hub or the node writes it (the crate and line in each
// comment), so a template that changes there fails here; each summary is `summary.rs`'s, or #9238's for a template
// `summary.rs` does not know yet.
test("summaries: a turn taken up again, by the clause its template was shipped with", () => {
  const carry = "Carry on from where it stopped. If you were waiting on background work, check how it ended; what you had already done is in your history, so do not do it again.";
  // node config: cut, signin_again, transient_again; summary.rs:33-35.
  assert.equal(summarizeSystemMessage(CUT), "Thread was resumed after restart");
  // hub config.rs RECOVERY_PICKUP_PROMPT (HC-R2): the carry-on of a crash or a restart now; the one before still reads.
  assert.equal(summarizeSystemMessage(PICKUP), "Thread was resumed after restart");
  assert.equal(isSystemTemplate(PICKUP), true);
  assert.equal(summarizeSystemMessage(`Your last turn failed before it finished: its harness was refused a sign-in, and it now runs on a fresh process. ${carry}`), "Thread was resumed after sign-in refresh");
  assert.equal(summarizeSystemMessage(`Your last turn failed before it finished: its model's provider hit a passing error, and it now runs on a fresh process. ${carry}`), "Thread was resumed after provider error");
  // Any other cause is an error, even one whose words name a refresh.
  assert.equal(summarizeSystemMessage("Your last turn failed before it finished: something new went wrong."), "Thread was resumed after error");
  assert.equal(summarizeSystemMessage("Your last turn failed before it finished: the gateway said: token refresh failed upstream"), "Thread was resumed after error");
  assert.equal(summarizeSystemMessage("Your last turn failed before it finished: its sign-in was refreshed, so carry on."), "Thread was resumed after sign-in refresh");
  assert.equal(summarizeSystemMessage("Your last turn stopped at a usage or rate limit before it finished, and capacity is back."), "Thread was resumed after rate limit");
  assert.equal(summarizeSystemMessage("Nothing new has been seen from this turn for a while. Say where things stand, or carry on."), "Quiet check-in sent");
});

test("summaries: wakes, dispatch, board, wiki, and changes that were not made", () => {
  // record/src/reduce/board.rs:2128 (board schedule), summary.rs:43.
  assert.equal(summarizeSystemMessage("Your scheduled wake bsc_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: check CI"), "Scheduled follow-up");
  assert.equal(summarizeSystemMessage("Your scheduled follow-up in #waves/active fired (#769): check the build"), "Scheduled follow-up");
  // record/src/hub.rs (wake.set), #9238.
  assert.equal(summarizeSystemMessage("Your wake wak_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: the event `ci.passed` arrived on `PR 635` (pr_1)."), "Scheduled wake fired");
  // record/src/hub.rs:5567, #9238.
  assert.equal(summarizeSystemMessage("The hub started you as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)."), "Task dispatched");
  // record/src/hub.rs (`started_by`): a worker an `item.batch` dispatch started.
  assert.equal(summarizeSystemMessage("Dispatched by Hive (`thr_01ARZ3NDEKTSV4RRFFQ69G5FAV`) via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)."), "Task dispatched");
  assert.equal(summarizeSystemMessage("Dispatched by the member via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)."), "Task dispatched");
  assert.equal(summarizeSystemMessage("Dispatched via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)."), "Task dispatched");
  assert.equal(summarizeSystemMessage("hive asked for you on the board: #769 in #waves/active. Read it: `pill board read 769`"), "Board wake received");
  assert.equal(summarizeSystemMessage("Your board watch bwt_01ARZ3NDEKTSV4RRFFQ69G5FAV on #ops matched (reply on #ops by hive). Read what matched since: `pill board read`"), "Board watch matched");
  assert.equal(summarizeSystemMessage("Hive Review of the pill wiki. Go through the project's wiki."), "Wiki review started");
  // record/src/reduce/setting.rs:3717-3772.
  assert.equal(summarizeSystemMessage('Your change to the pinned wiki page "Rules" was not made: the page changed after you proposed it.'), "Wiki change was not applied");
  assert.equal(summarizeSystemMessage('Your request about the wiki page "rules" was not carried out: the page you asked about is no longer at that slug (it was moved or replaced after you asked). Find it with `wiki_index`, read it again and ask anew if it still applies.'), "Wiki change was not applied");
  assert.equal(summarizeSystemMessage('Your move of the wiki pages at "ops" to "infra" was not made: the wiki changed after you proposed it (a page moved). Read `wiki_index` again and propose the move anew if it still applies.'), "Wiki move was not applied");
  assert.equal(summarizeSystemMessage('Your change to the role "Review" was not made: the role changed after you proposed it. Read the role again and, if your change still applies, propose it anew with role_update.'), "Role change was not applied");
  assert.equal(summarizeSystemMessage("Your change to a role was not made: the role was removed after you proposed it."), "Role change was not applied");
  assert.equal(summarizeSystemMessage('Your change to the programs of the routine "Nightly" was not made: they changed after you proposed it. Read the routine again and, if your change still applies, propose it anew with routine_update.'), "Routine change was not applied");
  assert.equal(summarizeSystemMessage("Your change to a routine was not made: the routine was removed after you proposed it."), "Routine change was not applied");
  assert.equal(summarizeSystemMessage("Something the hub never said before"), "System message");
  assert.equal(summarizeSystemMessage(""), "System message");
});

test("summaries: what the record told a thread, by its first thing and how many more", () => {
  const told = (line) => summarizeSystemMessage(`What happened:\n- ${line}`);
  // record/src/hub.rs:3163-3185, 3713, 5367; check_in_ops.rs:33.
  assert.equal(told("Check-in: place ready, unclaimed items in roles with free room (`at_once`); look over running work. If nothing needs you, end the turn."), "Hive check-in");
  assert.equal(told("Dispatch: claim or hand the ready, unclaimed items to roles with free room (`at_once`) now; a gated item gets its ask raised. Then end the turn."), "Hive dispatch");
  assert.equal(told("React: re-place, advance or settle the work named here if it needs you (a playbook's next step, a sent-back, stuck or lapsed item, an agent's question); claim or hand ready, unclaimed items to roles with free room (`at_once`). If nothing needs you, end the turn."), "Hive check-in");
  assert.equal(told("Micro check-in: act only on what the digest above names (place, unblock, reclaim, answer or route it) within the rules, in one batch where you can; leave everything else to the periodic check-in. Then end the turn."), "Hive micro check-in");
  assert.equal(told("Micro check-in digest, counted by the hub for one event (decide from it; the periodic check-in covers the rest):"), "Hive micro check-in");
  assert.equal(told("Micro check-in digest weekly failed 3 runs in a row"), "Routine failed repeatedly");
  assert.equal(told("Work came while a check-in ran or just after one"), "Pending check-in work");
  assert.equal(told("The hub could not start Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): no role has room"), "Task could not be dispatched");
  // check_in_ops.rs:762, 836; reduce/item.rs:1474.
  assert.equal(told("Nudge: you hold `itm_01ARZ3NDEKTSV4RRFFQ69G5FAV` (Ship) and have done nothing on it for 5 hours. Carry on and renew the claim (`item_renew`), say why it is stuck (`item_stuck`), or let it go (`item_release`)."), "Claim idle nudge");
  assert.equal(told("A stalled claim was taken back: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): idle past the limit"), "Stalled claim reclaimed");
  assert.equal(told("Handed on, for Hive to place: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): no role fits"), "Task handed to Hive");
  // reduce/ask.rs:575, 627, 2287, 2354, 2692; reduce/assistant.rs:1682.
  assert.equal(told("An ask is waiting, raised by Fix the build: “Ship it?” (ask ask_01ARZ3NDEKTSV4RRFFQ69G5FAV)."), "Ask waiting for review");
  assert.equal(told("A notice was posted by Hive (notice 4): “Deploy at noon”\n  It was not sent to any channel. Share it with the owner yourself with `channel_send` if they should hear of it, or clear it with `notice_dismiss`."), "Notice posted");
  assert.equal(told("Your ask “Ship it?” (ask_01ARZ3NDEKTSV4RRFFQ69G5FAV) was withdrawn: its Hive thread ended, and no Hive thread could take it. Hive had answered part of it, so it could not go to the member as it was: raise what you still need again with `ask_raise`."), "Ask was withdrawn");
  assert.equal(told("The ask “Ship it?” (ask_01ARZ3NDEKTSV4RRFFQ69G5FAV) raised to you is open again: the member took back an answer. Answer it again (`ask_answer`), or pass it on to the member (`ask_escalate`)."), "Ask updated");
  assert.equal(told("Your change (`role.update`) was not made: the member's yes came too late. Do not count on it; ask again once you have fixed what stopped it."), "Approved change failed");
  assert.equal(told("A new sender is waiting, held and not answered: Sam on iMessage."), "New sender waiting");
  // Asks answered, taken back, changed (summary.rs).
  assert.equal(told("The member answered your ask “Ship it?”:\n  - Yes\n  If you still need something from them, raise a new ask."), "Ask was answered");
  assert.equal(told("Hive answered your ask “Ship it?”:\n  - Yes"), "Ask was answered by Hive");
  assert.equal(told("Your ask “Ship it?” is answered by a rule the member added: “Always ship”. Go on as it says; raise a new ask if you still need something."), "Ask was answered by rule");
  assert.equal(told("The member took back an answer to your ask “Ship it?”, which is open again:\n  - Yes\n  Do not act on it; wait for their new answer."), "Ask answer was taken back");
  assert.equal(told("A new answer changed your ask “Ship it?”: these answers no longer hold, so do not act on them:\n  - Yes"), "Ask answer was updated");
  // record/src/hub.rs:1249: an ask closed by a rule is none of the above, whatever its title says.
  assert.equal(told("Your ask “Is CI still waiting?” was closed unanswered by a rule the member added: “Never ask about CI”. It is about CI. Nothing in it was answered: raise a new ask if you still need an answer."), "System update");
  assert.equal(told("Ready, and nobody has it: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)"), "Task ready to claim");
  assert.equal(told("Told to an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV) that stopped before it took it: Closed: Ship"), "Task closed");
  assert.equal(told("Nightly backup failed 3 runs in a row"), "Routine failed repeatedly");
  // Phrases no template writes are nothing in particular.
  assert.equal(told("Dispatched: Ship"), "System update");
  assert.equal(told("Routine Nightly ran"), "System update");
  assert.equal(told("Something new the record says"), "System update");
  assert.equal(summarizeSystemMessage("What happened:\n- Stuck: One\n- Closed: Two\n- Hive answered your ask “x”:\n  - Yes\n  - No\n- Woken: Three"), "Task marked stuck and 3 more");
  assert.equal(summarizeSystemMessage("What happened:\n"), "System update");
});

test("a summary never carries an id", () => {
  for (const text of [
    "What happened:\n- Ready, and nobody has it: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)",
    "Your scheduled wake bsc_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: x",
    "Your wake rtn_01ARZ3NDEKTSV4RRFFQ69G5FAV fired",
    "The hub started you as `x` on this task: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)",
    `What happened:\n- A question from ${OTHER}`,
    `ask_01ARZ3NDEKTSV4RRFFQ69G5FAV bpo_01ARZ3NDEKTSV4RRFFQ69G5FAV`,
  ]) {
    const said = summarizeSystemMessage(text);
    assert.ok(!/_01|[0-9A-HJKMNP-TV-Z]{26}/.test(said), said);
  }
  const [t] = read([msg(1, SYSTEM(), `What happened:\n- Closed: Ship (${OTHER})`)], ME);
  assert.equal(t.summary, "Task closed");
});

// Review 2 (P2-A): where who sent it is not said, only words that read as a template's whole first line are the hub's.
test("legacy: a person's words that only start like a template stay the member's side; the templates themselves are the hub's", () => {
  for (const words of [
    "What happened: the Uber never came",
    "What happened:",
    "Your wake up call is booked for 6am",
    "Your scheduled wake up is at 7",
    "Your board watch is ready for pickup",
    "Your change to a routine check-up is confirmed",
    "Your change to a role in the play was approved",
    "Your change to the role of lead is fine by me",
    "The hub started you as the lead, congrats",
    "Dispatched by courier this morning",
    "Hive Review of my essay please",
  ]) {
    assert.equal(read([msg(1, SELF, words)], ME, LEGACY)[0].kind, "me", words);
    // Anywhere else, words naming the thread itself are what it sent itself, never the member's.
    assert.deepEqual([read([msg(1, SELF, words)], ME)[0].kind, read([msg(1, SELF, words)], ME)[0].summary], ["sys", SELF_SENT], words);
    assert.equal(isSystemTemplate(words), false, words);
  }
  for (const words of [
    CUT,
    "What happened:\n- Closed: Ship",
    "Your wake wak_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: it was set for later.",
    "Your scheduled wake bsc_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: check CI",
    "Your scheduled follow-up in #waves/active fired (#769): check the build",
    "Your board watch bwt_01ARZ3NDEKTSV4RRFFQ69G5FAV on #ops matched (reply on #ops by hive). Read what matched since: `pill board read`",
    "The hub started you as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).",
    "Dispatched by Hive (`thr_01ARZ3NDEKTSV4RRFFQ69G5FAV`) via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).",
    "Dispatched via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).",
    "Targeted wiki refresh of the pill wiki. This is not a full Hive Review.",
    "Hive Review of the pill wiki. Go through the project's wiki.",
    'Your change to the pinned wiki page "Rules" was not made: the page changed after you proposed it.',
    'Your request about the wiki page "rules" was not carried out: the page you asked about is no longer at that slug.',
    'Your move of the wiki pages at "ops" to "infra" was not made: the wiki changed after you proposed it (a page moved).',
    'Your change to the role "Review" was not made: the role changed after you proposed it.',
    "Your change to a role was not made: the role was removed after you proposed it.",
    'Your change to the programs of the routine "Nightly" was not made: they changed after you proposed it.',
    "Your change to a routine was not made: the routine was removed after you proposed it.",
    "Your last turn stopped at a usage or rate limit before it finished, and capacity is back.",
    "hive asked for you on the board: #769 in #waves/active. Read it: `pill board read 769`",
  ]) {
    const [t] = read([msg(1, SELF, words)], ME);
    assert.equal(t.kind, "sys", words);
    assert.equal(t.summary, summarizeSystemMessage(words), words);
  }
  // The summaries stay summary.rs's, read by the start alone.
  assert.equal(summarizeSystemMessage("Your wake up call is booked for 6am"), "Scheduled wake fired");
  assert.equal(summarizeSystemMessage("What happened: the Uber never came"), "System update");
});

// Review 2 (m2): a hub's generic summary of several things gives way to the specific one too.
test("a hub's generic summary of several things gives way to the specific one its words say", () => {
  const two = "What happened:\n- Micro check-in: act only on what the digest above names.\n- Closed: Ship";
  assert.equal(systemSummary("System update and 1 more", two), "Hive micro check-in and 1 more");
  assert.equal(systemSummary("System message and 2 more", two), "Hive micro check-in and 1 more");
  assert.equal(systemSummary("System update and 1 more", "What happened:\n- Something new\n- Another"), "System update and 1 more");
  assert.equal(systemSummary("Task closed and 1 more", two), "Task closed and 1 more");
});

// A new project's setup discussion opens on the hub's own words (`project.create`): one collapsed system row, said as
// "Project setup started", never a person's bubble; a person's words that only start alike stay theirs.
test("a project's setup opening is one system row, Project setup started", () => {
  const opening = "Project setup started for Books. It was made by Home, on the member's behalf.\n\nThis discussion is where the member sets it up with you. Greet them in a line, then find out what you need to set it up.";
  assert.equal(summarizeSystemMessage(opening), "Project setup started");
  const [t] = read([msg(1, SYSTEM("Project setup started"), opening)], ME);
  assert.equal(t.kind, "sys");
  assert.equal(t.summary, "Project setup started");
  // From before the hub said whose it was: read from its words, as the hub's.
  const [old] = read([msg(1, SELF, opening)], ME);
  assert.equal(old.kind, "sys");
  assert.equal(old.summary, "Project setup started");
  assert.equal(isSystemTemplate("Project setup started for the garden, then I stopped"), false, "a person's words that start alike");
});
