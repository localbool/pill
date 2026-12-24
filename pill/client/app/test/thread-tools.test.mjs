// A turn's work as a thread reads it (thread/blocks.ts): every action stays in its run while the turn is live (the live
// strip takes only the line still being written), keys that hold while an action's piece is replaced as it returns,
// a harness's own subagent on its own line from its start, and what an action did, said plainly: why it failed, what
// it was given, what it returned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, liveEnd, runningAbove, summary, subagentOf, failReason, shownOutput, outputClip, givenOf, taggedModels, OUTPUT_LINES } = await load("thread/blocks", SYNC_FRAMES);

const start = (seq, harness, model) => ({ seq, at: seq, block: 0, turn: { mark: "started", ...(harness ? { harness, model } : {}) } });
const end = (seq) => ({ seq, at: seq, block: 0, turn: { mark: "ended", outcome: "completed" } });
const act = (seq, block, label, state, more = {}) => ({ seq, at: seq, block, ...(state === "running" ? { open: true } : {}), entry: { kind: "action", label, state, ...more } });
const think = (seq, block, text) => ({ seq, at: seq, block, entry: { kind: "thinking", text } });
const words = (seq, block, text) => ({ seq, at: seq, block, entry: { kind: "text", text } });
const msg = (seq, text, mentions = []) => ({ seq, at: seq, block: seq, entry: { kind: "message", text, from: { kind: "member", member: "mem" }, mentions } });
/** The pieces as the client holds them: a piece of an action's block replaces the one before it, in its place. */
const hold = (pieces) => {
  const out = [];
  for (const p of pieces) {
    const at = p.entry?.kind === "action" ? out.findIndex((q) => q.block === p.block && q.entry?.kind === "action") : -1;
    if (at >= 0) out[at] = p;
    else out.push(p);
  }
  return out;
};
const lastTurn = (pieces) => read(hold(pieces)).filter((t) => t.kind === "ag").at(-1);

test("mid-turn, every action stays in its run, in order, and never turns back into thinking alone", () => {
  const live = [start(1), think(2, 2, "**Plan** look first"), act(3, 3, "ls", "running")];
  let t = lastTurn(live);
  assert.equal(t.live, true);
  const run = t.blocks.at(-1);
  assert.equal(run.kind, "work");
  // The running action is the live end: the strip draws it, the run draws the thought before it.
  assert.deepEqual(liveEnd(t), { block: run.key, item: "b3" });

  // It returns, a second runs, and returns too: the run holds both, and its key and theirs never change.
  const more = [...live, act(4, 3, "ls", "done"), act(5, 5, "cargo test", "running"), act(6, 5, "cargo test", "failed"), act(7, 7, "cat log", "done")];
  t = lastTurn(more);
  const after = t.blocks.at(-1);
  assert.equal(after.key, run.key, "the run is keyed by its first block, not by a seq that is replaced");
  assert.deepEqual(after.items.map((i) => [i.key, i.kind, i.text, i.state ?? ""]), [
    ["b2", "thought", "**Plan** look first", ""],
    ["b3", "action", "ls", "done"],
    ["b5", "action", "cargo test", "failed"],
    ["b7", "action", "cat log", "done"],
  ]);
  assert.equal(after.items[1].seq, 4, "an action's detail is read by its newest piece");
  // Nothing is being written: no live end, so the run draws every line and the strip only says it thinks.
  assert.equal(liveEnd(t), null);
  // What it did, by kind, in the order it came (AN-3): never the thought, never a count of actions, never the failure.
  assert.deepEqual(summary(after.items), { line: "Searched, ran tests, read a file", failed: 1 });

  // Text comes and the turn ends: the run is the same run.
  t = lastTurn([...more, words(8, 8, "Done."), end(9)]);
  assert.equal(t.live, false);
  assert.equal(t.blocks[0].key, run.key);
  assert.equal(liveEnd(t), null);
});

test("a harness's own subagent is a line of its own, live from its first piece, and moves on as it works", () => {
  const spawn = (seq, state, run) => act(seq, 3, "Agent: Scan the repo", state, { subagent: run });
  const pieces = [start(1), act(2, 2, "ls", "done"), spawn(3, "running", { task: "Scan the repo", steps: 0, failed: 0 })];
  let t = lastTurn(pieces);
  assert.deepEqual(t.blocks.map((b) => b.kind), ["work", "agent"]);
  const agent = t.blocks[1];
  assert.equal(agent.key, "g3");
  assert.deepEqual(agent.run, { task: "Scan the repo", model: null, steps: 0, failed: 0, last: null });
  assert.equal(agent.item.state, "running");

  t = lastTurn([...pieces, spawn(4, "running", { task: "Scan the repo", steps: 2, failed: 1, last: "Read src/lib.rs" })]);
  assert.equal(t.blocks[1].key, "g3", "the same line, said again");
  assert.deepEqual([t.blocks[1].run.steps, t.blocks[1].run.failed, t.blocks[1].run.last], [2, 1, "Read src/lib.rs"]);

  // A call written before the node said so is known by its name.
  assert.deepEqual(subagentOf({ label: "Agent: Fix the docs" }), { task: "Fix the docs", model: null, steps: 0, failed: 0, last: null });
  assert.equal(subagentOf({ label: "Agent" })?.task, "");
  assert.equal(subagentOf({ label: "Agents of change.md" }), null);
  assert.equal(subagentOf({ label: "ls" }), null);
});

test("why an action failed, in a line: the line that says so, never the raw dump", () => {
  assert.equal(failReason({ output: "running 12 tests\ntest a ... ok\nerror: test failed, to rerun pass `--lib`\n\n" }), "error: test failed, to rerun pass `--lib`");
  assert.equal(failReason({ output: "line one\nline two" }), "line two", "nothing says what: its last line");
  assert.equal(failReason({ output: JSON.stringify({ error: { message: "Permission denied: /etc/shadow" } }) }), '"message": "Permission denied: /etc/shadow"');
  assert.equal(failReason({ closed_by_node: true }), "The turn ended before it returned");
  assert.equal(failReason({ exit_code: 2 }), "Exit code 2");
  assert.equal(failReason({}), "");
  assert.equal(failReason(null), "");
  const long = failReason({ output: `error: ${"x".repeat(400)}` });
  assert.ok(long.length <= 160 && long.endsWith("…"), long);
});

test("what an action returned reads as words: JSON laid out, a string of JSON read once more, long output cut", () => {
  assert.equal(shownOutput('{"ok":true,"n":2}'), '{\n  "ok": true,\n  "n": 2\n}');
  assert.equal(shownOutput(JSON.stringify(JSON.stringify({ a: 1 }))), '{\n  "a": 1\n}');
  assert.equal(shownOutput('"just words"'), "just words");
  assert.equal(shownOutput("{not json"), "{not json");
  assert.equal(shownOutput("plain\n\n"), "plain");
  const many = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n");
  const tail = outputClip(many, true);
  assert.deepEqual([tail.cut, tail.lines, tail.text.split("\n").length, tail.text.split("\n").at(-1)], [true, 60, OUTPUT_LINES, "line 60"]);
  assert.equal(outputClip(many, false).text.split("\n")[0], "line 1");
  assert.equal(outputClip("a\nb", true).cut, false);
});

test("what an action was given: its one target first, the engine's kind of call never a field", () => {
  assert.deepEqual(givenOf({ kind: "exec", command: "cargo test -p hub" }), { lead: "cargo test -p hub", code: true, fields: [] });
  assert.deepEqual(givenOf({ kind: "readFile", path: "src/lib.rs" }), { lead: "src/lib.rs", code: false, fields: [] });
  assert.deepEqual(givenOf({ kind: "search", pattern: "TODO", path: "src" }), { lead: "TODO", code: false, fields: [["path", "src"]] });
  assert.deepEqual(givenOf({ kind: "mcp", server: "pill", tool: "board_post", input: { channel: "waves/active", body: "hi" } }), { lead: "", code: false, fields: [["channel", "waves/active"], ["body", "hi"]] });
  const agent = givenOf({ kind: "unknown", name: "Agent: Scan", input: { description: "Scan", prompt: "Scan the repo for TODOs", subagent_type: "Explore" } }, true);
  assert.deepEqual(agent, { lead: "Scan the repo for TODOs", code: false, fields: [["subagent_type", "Explore"]] });
  assert.deepEqual(givenOf("raw words"), { lead: "", code: false, fields: [["", "raw words"]] });
  assert.deepEqual(givenOf(null), { lead: "", code: false, fields: [] });
});

test("a block held twice (an older copy beside a newer one) is drawn once, as its newest piece says", () => {
  const spawn = (seq, steps) => act(seq, 3, "Agent: Scan", "running", { subagent: { task: "Scan", steps } });
  // Not through `hold`: both copies reach `read`.
  const t = read([start(1), act(2, 2, "ls", "running"), spawn(3, 0), act(4, 2, "ls", "done"), spawn(9, 7)]).at(-1);
  assert.deepEqual(t.blocks.map((b) => b.key), ["w2", "g3"]);
  assert.deepEqual(t.blocks[0].items.map((i) => [i.key, i.state, i.seq]), [["b2", "done", 4]]);
  assert.deepEqual([t.blocks[1].run.steps, t.blocks[1].item.seq], [7, 9]);
});

test("a subagent's opened line never says its title again as a field", () => {
  const given = givenOf({ kind: "unknown", name: "Agent", input: { description: "Scan the repo", prompt: "Find every TODO", subagent_type: "Explore" } }, true, "Scan the repo");
  assert.deepEqual(given, { lead: "Find every TODO", code: false, fields: [["subagent_type", "Explore"]] });
});

// A message that steers a running turn keeps the place it was sent at: what the turn says after it is a new part of
// the turn, drawn after it, never more of the part above it.
const shape = (turns) => turns.map((t) => (t.kind === "me" ? `me:${t.text}` : `ag:${t.key}${t.live ? "*" : ""}`));

test("a steer mid-turn stays where it was sent: the turn goes on in a part after it", () => {
  const before = [start(1, "claude-code", "opus"), msg(2, "go"), think(3, 3, "planning"), act(4, 4, "ls", "running"), words(5, 5, "Looking.")];
  let ts = read(hold([...before, msg(6, "also check X")]));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:also check X"]);
  // Nothing after it yet: the part above draws nothing as live, so no live strip stands under the steer from above.
  assert.equal(ts[1].live, false);
  assert.equal(liveEnd(ts[1]), null);

  const after = [...before, msg(6, "also check X"), think(7, 7, "ok, X too"), act(8, 8, "grep X", "running")];
  ts = read(hold(after));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:also check X", "ag:s6*"]);
  const part = ts[3];
  assert.deepEqual([part.harness, part.model, part.head], ["claude-code", "opus", "t1"], "the part is the same turn, on the same model");
  assert.deepEqual(liveEnd(part), { block: "w7", item: "b8" });
  assert.deepEqual(ts[1].blocks.map((b) => b.kind), ["work", "text"], "what was said before the steer stays above it");

  ts = read(hold([...after, act(9, 8, "grep X", "done"), words(10, 10, "Done, X too."), end(11)]));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:also check X", "ag:s6"]);
  assert.equal(ts[3].key, part.key, "its key holds while it streams and ends");
  assert.deepEqual([ts[3].live, ts[3].how, ts[3].end], [false, "completed", 11]);
  assert.equal(ts[1].end, 5, "the part before the steer keeps its own end");
});

test("steers in one turn: each between the parts around it, back-to-back ones with no empty part between", () => {
  const ts = read([start(1), msg(2, "go"), words(3, 3, "a"), msg(4, "s1"), words(5, 5, "b"), msg(6, "s2"), words(7, 7, "c"), end(8)]);
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:s1", "ag:s4", "me:s2", "ag:s6"]);
  assert.ok(ts.filter((t) => t.kind === "ag").every((t) => t.head === "t1" && !t.live));
  assert.equal(ts[5].how, "completed");

  const back = read([start(1), msg(2, "go"), words(3, 3, "a"), msg(4, "s1"), msg(5, "s2"), think(6, 6, "both")]);
  assert.deepEqual(shape(back), ["me:go", "ag:t1", "me:s1", "me:s2", "ag:s5*"]);
  assert.ok(back.every((t) => t.kind !== "ag" || t.blocks.length > 0), "no part is drawn empty");
});

test("a steer before the turn says anything is drawn with the message it opened with, before its header", () => {
  const ts = read([start(1), msg(2, "go"), msg(3, "and X"), think(4, 4, "on it")]);
  assert.deepEqual(shape(ts), ["me:go", "me:and X", "ag:t1*"]);
  assert.deepEqual(liveEnd(ts[2]), { block: "w4", item: "b4" });
});

test("an action from before the steer that returns after it returns in its place, with no empty part under the steer", () => {
  // Both copies reach `read` (a store that holds the older one too).
  const ts = read([start(1), msg(2, "go"), act(3, 3, "cargo test", "running"), msg(4, "also lint"), act(5, 3, "cargo test", "done")]);
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:also lint"]);
  const work = ts[1].blocks[0];
  assert.deepEqual(work.items.map((i) => [i.key, i.state, i.seq]), [["b3", "done", 5]]);
  assert.deepEqual([work.to, work.open, ts[1].end], [5, false, 5]);

  // A subagent said again after the steer: the same line, in the part before it.
  const spawn = (seq, steps) => act(seq, 3, "Agent: Scan", "running", { subagent: { task: "Scan", steps } });
  const sub = read([start(1), msg(2, "go"), spawn(3, 0), msg(4, "faster"), spawn(5, 4)]);
  assert.deepEqual(shape(sub), ["me:go", "ag:t1", "me:faster"]);
  assert.deepEqual([sub[1].blocks[0].key, sub[1].blocks[0].run.steps, sub[1].end], ["g3", 4, 5]);

  // As the client holds them, the returned piece takes the running one's place, before the steer.
  const held = read(hold([start(1), msg(2, "go"), act(3, 3, "cargo test", "running"), msg(4, "also lint"), act(5, 3, "cargo test", "done"), think(6, 6, "lint too")]));
  assert.deepEqual(shape(held), ["me:go", "ag:t1", "me:also lint", "ag:s4*"]);
  assert.equal(held[1].blocks[0].items[0].state, "done");
});

// The node writes a steer into the transcript the moment it accepts it, even while it holds it for the action in
// progress or the turn's end: the steer is locked where it was sent, and all the turn does next is drawn under it.
test("a steer locked mid-turn: every kind of work after it is drawn under it, and the action above returns in place", () => {
  const helper = (seq, state) => ({ seq, at: seq, block: seq, entry: { kind: "helper", thread: "thr_h", state } });
  const ask = (seq) => ({ seq, at: seq, block: seq, entry: { kind: "ask", ask: "ask_1" } });
  const spawn = (seq, block, steps, state = "running") => act(seq, block, "Agent: Scan", state, { subagent: { task: "Scan", steps } });
  const before = [start(1, "claude-code", "opus"), msg(2, "go"), think(3, 3, "planning"), act(4, 4, "sleep 8", "running"), words(5, 5, "Waiting on it.")];
  const steer = msg(6, "now say this instead");
  const after = [think(7, 7, "switching"), spawn(8, 8, 0), helper(9, "running"), ask(10), words(11, 11, "On it.")];
  // The action from before the steer returns after all of that, and the subagent goes on.
  const late = [act(12, 4, "sleep 8", "done"), spawn(13, 8, 3)];
  const ts = read(hold([...before, steer, ...after, ...late]));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:now say this instead", "ag:s6*"]);
  assert.equal(ts.filter((t) => t.kind === "me" && t.text === "now say this instead").length, 1, "drawn once");
  // Above the steer: the work and words from before it, the action now done in its own place.
  const above = ts[1];
  assert.deepEqual(above.blocks.map((b) => b.kind), ["work", "text"]);
  assert.deepEqual(above.blocks[0].items.map((i) => [i.kind, i.state ?? ""]), [["thought", ""], ["action", "done"]]);
  assert.equal(above.blocks[1].text, "Waiting on it.");
  assert.equal(above.live, false);
  // Under it: everything after, in order, the subagent said again in its own place.
  const under = ts[3];
  assert.deepEqual(under.blocks.map((b) => b.kind), ["work", "agent", "helper", "ask", "text"]);
  assert.equal(under.blocks[1].run.steps, 3);
  assert.equal(under.head, "t1");
});

test("a steer a harness takes only at its turn's end: locked in turn one, the next turn drawn after it, nothing twice", () => {
  const ts = read(hold([start(1, "antigravity", "gemini"), msg(2, "go"), words(3, 3, "a"), msg(4, "and this"), words(5, 5, "b"), end(6), start(7, "antigravity", "gemini"), words(8, 8, "c"), end(9)]));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:and this", "ag:s4", "ag:t7"]);
  assert.deepEqual(ts.filter((t) => t.kind === "ag").map((t) => [t.blocks.map((b) => b.text).join(""), t.live]), [["a", false], ["b", false], ["c", false]]);
  // While the next turn streams, only it is live.
  const live = read(hold([start(1), msg(2, "go"), words(3, 3, "a"), msg(4, "and this"), words(5, 5, "b"), end(6), start(7), words(8, 8, "c")]));
  assert.deepEqual(shape(live), ["me:go", "ag:t1", "me:and this", "ag:s4", "ag:t7*"]);
});

// Step 4 (Review 1, P2-2): while a steer the node holds sits under the running action, nothing of the turn after it
// yet, the live end is still that action (or subagent): never "Thinking" alone, never a thought shown again.
test("a steer held under a running action or subagent: what still runs above it is the live end, until the turn goes on", () => {
  const lastAg = (ts) => ts.filter((t) => t.kind === "ag").at(-1);
  const spawn = (seq, block, state) => act(seq, block, "Agent: Scan", state, { subagent: { task: "Scan", steps: 1 } });
  const action = [start(1), msg(2, "go"), think(3, 3, "planning"), act(4, 4, "sleep 8", "running"), msg(5, "now this")];
  let ts = read(hold(action));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:now this"]);
  let held = runningAbove(lastAg(ts));
  assert.deepEqual([held?.kind, held?.item.text, held?.item.state], ["action", "sleep 8", "running"], "the running action");

  // The action returns: nothing runs above the steer any more, so the live line goes back to Thinking.
  ts = read(hold([...action, act(6, 4, "sleep 8", "done")]));
  assert.equal(runningAbove(lastAg(ts)), null);

  // The turn goes on after the steer: the new part's own live end stands, whatever still runs above.
  ts = read(hold([...action, think(6, 6, "ok")]));
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:now this", "ag:s5*"]);
  assert.equal(runningAbove(lastAg(ts)), null);
  assert.deepEqual(liveEnd(lastAg(ts)), { block: "w6", item: "b6" });

  // A subagent at work above the steer.
  ts = read(hold([start(1), msg(2, "go"), spawn(3, 3, "running"), msg(4, "faster")]));
  held = runningAbove(lastAg(ts));
  assert.deepEqual([held?.kind, held?.item.state], ["agent", "running"]);
  ts = read(hold([start(1), msg(2, "go"), spawn(3, 3, "running"), msg(4, "faster"), spawn(5, 3, "done")]));
  assert.equal(runningAbove(lastAg(ts)), null);

  // Only words or thoughts above the steer: nothing runs, and no thought is shown again.
  assert.equal(runningAbove(lastAg(read(hold([start(1), msg(2, "go"), think(3, 3, "hm"), words(4, 4, "Looking."), msg(5, "now this")])))), null);
  // A turn that ended: nothing.
  assert.equal(runningAbove(lastAg(read(hold([...action, end(6)])))), null);
  // A live part reads its own live end.
  assert.equal(runningAbove(lastAg(read(hold([start(1), msg(2, "go"), act(3, 3, "ls", "running")])))), null);
});

test("a turn that ends right after a steer ends its last part, which keeps its end", () => {
  const ts = read([start(1), msg(2, "go"), words(3, 3, "a"), msg(4, "stop there"), end(9)]);
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:stop there"]);
  assert.deepEqual([ts[1].live, ts[1].how, ts[1].end], [false, "completed", 3]);
});

test("a window that starts mid-turn, with no start in it, splits around a steer too", () => {
  const ts = read([words(10, 10, "earlier"), act(11, 11, "ls", "done"), msg(12, "and X"), words(13, 13, "X it is"), end(14)]);
  assert.deepEqual(shape(ts), ["ag:i10", "me:and X", "ag:s12"]);
  assert.equal(ts[2].head, "i10");
  assert.deepEqual([ts[2].how, ts[0].how], ["completed", null]);
});

test("a guest's turn steered without tagging it again is still the guest's, in every part", () => {
  const gpt = [{ kind: "model", model: "GPT-5" }];
  const ts = read([msg(1, "@gpt look", gpt), start(2, "codex", "gpt-5"), words(3, 3, "a"), msg(4, "also this"), words(5, 5, "b"), end(6)]);
  assert.deepEqual(shape(ts), ["me:@gpt look", "ag:t2", "me:also this", "ag:s4"]);
  assert.deepEqual([...taggedModels(ts, ts[1])], ["gpt-5"]);
  assert.deepEqual([...taggedModels(ts, ts[3])], ["gpt-5"], "the part after the steer reads the message the turn opened with");

  // A steer before it said anything is drawn beside the opener: both count.
  const early = read([msg(1, "@gpt look", gpt), start(2, "codex", "gpt-5"), msg(3, "also this"), words(4, 4, "a")]);
  assert.deepEqual(shape(early), ["me:@gpt look", "me:also this", "ag:t2*"]);
  assert.deepEqual([...taggedModels(early, early[2])], ["gpt-5"]);

  // The thread's own next turn tags no one: the guest's tag stays with the guest's turn.
  const next = read([msg(1, "@gpt look", gpt), start(2, "codex", "gpt-5"), words(3, 3, "a"), end(4), msg(5, "thanks"), start(6), words(7, 7, "ok"), end(8)]);
  assert.deepEqual(shape(next), ["me:@gpt look", "ag:t2", "me:thanks", "ag:t6"]);
  assert.equal(taggedModels(next, next[3]).size, 0);
});

test("two messages back to back before one guest's turn: both count, in every part of it", () => {
  const gpt = [{ kind: "model", model: "GPT-5" }];
  const ts = read([msg(1, "@gpt look", gpt), msg(2, "and this file"), start(3, "codex", "gpt-5"), words(4, 4, "a"), msg(5, "also that"), words(6, 6, "b"), end(7)]);
  assert.deepEqual(shape(ts), ["me:@gpt look", "me:and this file", "ag:t3", "me:also that", "ag:s5"]);
  assert.deepEqual([...taggedModels(ts, ts[2])], ["gpt-5"]);
  assert.deepEqual([...taggedModels(ts, ts[4])], ["gpt-5"], "the part after the steer reads both messages before the turn");

  // The tag on the later of the two counts the same.
  const late = read([msg(1, "look at this"), msg(2, "@gpt what do you think", gpt), start(3, "codex", "gpt-5"), words(4, 4, "a"), end(5)]);
  assert.deepEqual([...taggedModels(late, late[2])], ["gpt-5"]);
});

test("an ask and a compaction after a steer go to the part after it, never the one above", () => {
  const ask = (seq, id) => ({ seq, at: seq, block: 0, ask: { id } });
  const compacted = (seq) => ({ seq, at: seq, block: seq, entry: { kind: "compaction" } });
  const asked = (seq, id) => ({ seq, at: seq, block: seq, entry: { kind: "ask", ask: id } });
  const before = [start(1), msg(2, "go"), words(3, 3, "a"), msg(4, "check with me first")];

  let ts = read([...before, ask(5, "ask_1")]);
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:check with me first", "ag:s4*"]);
  assert.deepEqual(ts[3].blocks.map((b) => [b.kind, b.key]), [["ask", "a5"]]);
  assert.deepEqual(ts[1].blocks.map((b) => b.kind), ["text"], "the part above the steer keeps only what it said before it");

  ts = read([...before, compacted(5), asked(6, "ask_2"), words(7, 7, "b"), end(8)]);
  assert.deepEqual(shape(ts), ["me:go", "ag:t1", "me:check with me first", "ag:s4"]);
  assert.deepEqual(ts[3].blocks.map((b) => [b.kind, b.key]), [["compaction", "b5"], ["ask", "b6"], ["text", "b7"]]);
  assert.deepEqual([ts[3].blocks[0].before, ts[3].blocks[0].after, ts[3].blocks[0].trigger, ts[3].blocks[0].summary], [null, null, null, ""]);
  assert.equal(ts[3].blocks[1].ask, "ask_2");
  assert.deepEqual([ts[3].live, ts[3].how, ts[3].head], [false, "completed", "t1"]);
});

// A compaction (CompactionRow, a divider): its own block, never a note, with its token counts, what set it off and its summary.
const compact = (seq, block, more = {}) => ({ seq, at: seq, block, entry: { kind: "compaction", state: "done", ...more } });

test("a compaction reads its token counts, what set it off and its summary", () => {
  const t = lastTurn([start(1), act(2, 2, "ls", "done"), compact(3, 3, { before: 437_000, after: 23_000, trigger: " Auto ", summary: "  Where the work stands.  " }), words(4, 4, "on"), end(5)]);
  assert.deepEqual(t.blocks.map((b) => b.kind), ["work", "compaction", "text"]);
  const [, c] = t.blocks;
  assert.deepEqual(c, { kind: "compaction", key: "b3", before: 437_000, after: 23_000, trigger: "auto", summary: "Where the work stands.", at: 3, end: 3 });

  // What it never said, or said as nothing, is none: zero, negative, not a number, a blank trigger.
  for (const [said, want] of [
    [{}, [null, null, null, ""]],
    [{ before: 0, after: -5, trigger: "   ", summary: "   " }, [null, null, null, ""]],
    [{ before: "437000", after: Number.NaN, trigger: 7, summary: 3 }, [null, null, null, ""]],
    [{ before: Infinity, after: 23_000, trigger: "MANUAL" }, [null, 23_000, "manual", ""]],
  ]) {
    const [b] = lastTurn([start(1), compact(2, 2, said), end(3)]).blocks;
    assert.deepEqual([b.kind, b.before, b.after, b.trigger, b.summary], ["compaction", ...want], JSON.stringify(said));
  }
});

test("a compaction said again under its block changes in place: its key, its first time, what it says now", () => {
  const first = compact(3, 3, { before: 437_000, state: "running" });
  const later = { ...compact(6, 3, { after: 23_000, trigger: "auto", summary: "Where the work stands." }), at: 6 };
  const t = lastTurn([start(1), first, words(4, 4, "meanwhile"), later, end(7)]);
  const cs = t.blocks.filter((b) => b.kind === "compaction");
  assert.equal(cs.length, 1, "drawn once");
  assert.deepEqual(t.blocks.map((b) => [b.kind, b.key]), [["compaction", "b3"], ["text", "b4"]], "in its first place");
  assert.deepEqual([cs[0].before, cs[0].after, cs[0].trigger, cs[0].summary, cs[0].at, cs[0].end], [437_000, 23_000, "auto", "Where the work stands.", 3, 6]);

  // Said again with less: what it said before stays.
  const t2 = lastTurn([start(1), compact(3, 3, { before: 9_000, after: 900, trigger: "manual", summary: "Kept." }), compact(5, 3, {}), end(6)]);
  const [c2] = t2.blocks;
  assert.deepEqual([c2.before, c2.after, c2.trigger, c2.summary, c2.at, c2.end], [9_000, 900, "manual", "Kept.", 3, 5]);

  // Two compactions of different blocks: two rows.
  const t3 = lastTurn([start(1), compact(2, 2, { before: 1, after: 2 }), compact(3, 3, { before: 3, after: 4 }), end(4)]);
  assert.deepEqual(t3.blocks.map((b) => [b.kind, b.key]), [["compaction", "b2"], ["compaction", "b3"]]);
});

test("a compaction whose after comes with the next turn's first figure is filled in where it was marked", () => {
  // As the turn ended, and between turns: the row stays in the turn before, and the next turn draws none.
  for (const before of [
    [start(1), words(2, 2, "a"), compact(3, 3, { before: 263_000 }), end(4)],
    [start(1), words(2, 2, "a"), end(3), compact(4, 4, { before: 263_000 })],
  ]) {
    const mark = before.find((p) => p.entry?.kind === "compaction");
    const next = [...before, start(5), words(6, 6, "b")];
    const at = (ts) => ts.flatMap((t, i) => (t.blocks ?? []).filter((b) => b.kind === "compaction").map((b) => [i, b.key, b.before, b.after]));
    const was = at(read(next));
    assert.equal(was.length, 1);
    assert.deepEqual(was[0].slice(1), [`b${mark.block}`, 263_000, null]);
    const now = at(read([...next, compact(7, mark.block, { before: 263_000, after: 24_000 }), end(8)]));
    assert.deepEqual(now, [[was[0][0], `b${mark.block}`, 263_000, 24_000]], "in place, once");
  }
});

const { formatCompactionTokens: fmt, compactionDelta, compactionLabel } = await load("thread/CompactionRow", { "../ui": "const fullTime = (at) => `at ${at}`;" });

test("token counts read short: exact under 1k, one decimal to 10k, whole k to 1M, then M, each rounded half up", () => {
  const cases = [
    [0, "0"], [1, "1"], [850, "850"], [999, "999"],
    [1_000, "1k"], [1_049, "1k"], [1_050, "1.1k"], [1_060, "1.1k"], [1_150, "1.2k"], [1_450, "1.5k"], [1_200, "1.2k"], [9_000, "9k"], [9_500, "9.5k"], [9_949, "9.9k"],
    [9_950, "10k"], [10_000, "10k"], [23_000, "23k"], [180_000, "180k"], [437_000, "437k"], [437_499, "437k"], [999_499, "999k"],
    [999_500, "1M"], [1_000_000, "1M"], [1_150_000, "1.2M"], [1_200_000, "1.2M"], [12_345_678, "12.3M"],
  ];
  for (const [n, want] of cases) assert.equal(fmt(n), want, String(n));
});

test("a compaction's delta: both counts, one of them, neither (none); its tooltip and its words for a screen reader", () => {
  assert.deepEqual(compactionDelta({ before: 437_000, after: 23_000 }), { lead: "Compacted:", from: "437k", to: "23k", text: "437k \u2192 23k", title: "437,000 \u2192 23,000 tokens", label: "437k to 23k tokens" });
  assert.deepEqual(compactionDelta({ before: 437_000, after: null }), { lead: "Compacted from", from: "437k", to: null, text: "437k", title: "437,000 tokens before compaction", label: "437k tokens" });
  assert.deepEqual(compactionDelta({ before: null, after: 23_000 }), { lead: "Compacted to", from: null, to: "23k", text: "23k", title: "23,000 tokens after compaction", label: "23k tokens" });
  assert.equal(compactionDelta({ before: null, after: null }), null);
  assert.deepEqual(compactionDelta({ before: 1_200_000, after: 850 }).text, "1.2M \u2192 850");
});

test("the Compacted divider's words: 'Compacted: 437k → 23k', 'from' or 'to' with one count, its tooltip the exact counts then when, 'Compacted' alone with neither", () => {
  const when = (at) => `at ${at}`;
  assert.deepEqual(compactionLabel({ before: 437_200, after: 23_100, at: 5 }, when), { lead: "Compacted: ", text: "Compacted: 437k \u2192 23k", label: "Compacted: 437k to 23k tokens", title: "437,200 \u2192 23,100 tokens \u00b7 at 5" });
  // One count: said in words, never an arrow or a dash with nothing on the other side.
  assert.deepEqual(compactionLabel({ before: 437_000, after: null, at: 5 }, when), { lead: "Compacted from ", text: "Compacted from 437k", label: "Compacted from 437k tokens", title: "437,000 tokens before compaction \u00b7 at 5" });
  assert.deepEqual(compactionLabel({ before: null, after: 23_000, at: 5 }, when), { lead: "Compacted to ", text: "Compacted to 23k", label: "Compacted to 23k tokens", title: "23,000 tokens after compaction \u00b7 at 5" });
  // Neither count: the word alone, no dangling colon or dash.
  assert.deepEqual(compactionLabel({ before: null, after: null, at: 5 }, when), { lead: "Compacted", text: "Compacted", label: "Compacted", title: "Compacted \u00b7 at 5" });
  // No time said: the counts alone.
  assert.equal(compactionLabel({ before: 437_000, after: 23_000, at: 0 }, when).title, "437,000 \u2192 23,000 tokens");
  // The default clock is the app's full time (stubbed here).
  assert.equal(compactionLabel({ before: 437_000, after: 23_000, at: 7 }).title, "437,000 \u2192 23,000 tokens \u00b7 at 7");
});

// When each part of a turn started and last moved: read from the client's `firstAt` (a block's first piece) and `at`
// (its newest), so a call that returned says both, and a run kept from before `firstAt` falls back to `at`.
const when = (p, at, firstAt) => ({ ...p, at, ...(firstAt !== undefined ? { firstAt } : {}) });

test("an action carries its start (firstAt) and its finish (at); its run and turn span both", () => {
  // As the client holds it: the running piece replaced by the done one, which keeps the running one's time.
  const t = read([when(start(1), 1_000), when(act(3, 2, "ls", "done"), 9_000, 2_000)]).at(-1);
  const [w] = t.blocks;
  assert.deepEqual([w.items[0].at, w.items[0].end], [2_000, 9_000]);
  assert.deepEqual([w.from, w.to], [2_000, 9_000]);
  assert.deepEqual([t.at, t.end], [1_000, 9_000]);
});

test("an action held twice keeps its first copy's start and its newest copy's finish", () => {
  const t = read([when(start(1), 100), when(act(2, 2, "ls", "running"), 200), when(act(4, 2, "ls", "done"), 900)]).at(-1);
  const item = t.blocks[0].items[0];
  assert.deepEqual([item.state, item.at, item.end], ["done", 200, 900]);
});

test("a piece with no firstAt (a run kept from before it) starts and ends at its at", () => {
  const t = read([when(start(1), 100), when(act(2, 2, "ls", "failed"), 500)]).at(-1);
  const item = t.blocks[0].items[0];
  assert.deepEqual([item.at, item.end], [500, 500]);
});

test("a thought, a text block and a subagent each carry their start and end", () => {
  const spawn = (seq, steps) => act(seq, 5, "Agent: Scan", "running", { subagent: { task: "Scan", steps } });
  const t = read([
    when(start(1), 100),
    when(think(2, 2, "Looking"), 200),
    when(think(3, 2, " closer"), 300),
    when(words(4, 3, "Found it."), 400),
    when(spawn(5, 0), 1_000),
    when(spawn(8, 4), 2_500),
  ]).at(-1);
  const [w, text, agent] = t.blocks;
  // A thought and words end where the next piece begins: the thought at the words, the words at the subagent.
  assert.deepEqual([w.items[0].kind, w.items[0].at, w.items[0].end, w.from, w.to], ["thought", 200, 400, 200, 400]);
  assert.deepEqual([text.kind, text.at, text.end], ["text", 400, 1_000]);
  // A subagent said again keeps when it started, its line too.
  assert.deepEqual([agent.kind, agent.at, agent.end, agent.item.at, agent.item.end], ["agent", 1_000, 2_500, 1_000, 2_500]);
});

test("words a turn ends on end with the turn", () => {
  const t = read([when(start(1), 1_000), { ...when(words(4, 3, "Hello there"), 3_000), first: 2 }, when(end(5), 7_000)]).at(-1);
  assert.deepEqual([t.at, t.end, t.blocks[0].at, t.blocks[0].end], [1_000, 7_000, 3_000, 7_000]);
});

// The client joins text as the hub does (sync.md: a joined piece's `at` is its first one's), so a thread watched live
// and one opened later, from the hub's joined window, read the same times: P1-1.
const { Threads } = await load("../../sync/src/threads");

test("a thought watched live and the same thought opened from the hub read the same run, times and all", () => {
  const T = "thr_parity";
  const turn = [
    when(start(1), 9_000),
    when(think(2, 2, "**Checking**"), 10_000),
    when(think(3, 2, " the build"), 15_000),
    when(think(4, 2, ", then the log."), 30_000),
    when(act(5, 3, "cargo test", "running"), 31_000),
    when(act(6, 3, "cargo test", "done"), 40_000),
    when(words(7, 4, "All green."), 41_000),
    when(end(8), 42_000),
  ];
  // Live: the client joins the thought's words piece by piece.
  const live = new Threads();
  live.takePieces({ t: "pieces", thread: T, after: 0, pieces: [turn[0]] });
  for (const p of turn.slice(1)) assert.equal(live.takePiece(T, p), "appended");
  // Later: the hub's window, the thought joined there (first's `at`, last's `seq`).
  const hub = new Threads();
  const joined = { ...turn[1], seq: 4, first: 2, entry: { kind: "thinking", text: "**Checking** the build, then the log." } };
  hub.takePieces({ t: "pieces", thread: T, after: 0, pieces: [turn[0], joined, ...turn.slice(4)] });
  const shape = (threads) => {
    const t = read(threads.run(T).pieces).at(-1);
    const [w, text] = t.blocks;
    return { turn: [t.at, t.end], run: [w.from, w.to], items: w.items.map((i) => [i.kind, i.at, i.end]), text: [text.at, text.end] };
  };
  const a = shape(live);
  assert.deepEqual(a, shape(hub));
  // The thought ran until the call began; the call from its start to its return; the words until the turn ended.
  assert.deepEqual(a, { turn: [9_000, 42_000], run: [10_000, 40_000], items: [["thought", 10_000, 31_000], ["action", 31_000, 40_000]], text: [41_000, 42_000] });
});

test("a compaction filled in by the next turn keeps its part's header time, through the client's own store", () => {
  const T = "thr_compaction";
  const fill = when(compact(7, 9, { before: 263_000, after: 24_000 }), 9_000);
  const cases = {
    "between turns": { before: [when(start(1), 100), when(words(2, 2, "a"), 110), when(end(3), 120), when(compact(4, 9, { before: 263_000 }), 140)], end: 140 },
    "as the turn ended": { before: [when(start(1), 100), when(words(2, 2, "a"), 110), when(compact(3, 9, { before: 263_000 }), 115), when(end(4), 120)], end: 120 },
  };
  for (const [name, c] of Object.entries(cases)) {
    const next = [when(start(5), 8_000), when(words(6, 6, "b"), 8_500)];
    const threads = new Threads();
    threads.takePieces({ t: "pieces", thread: T, after: 0, pieces: [...c.before, ...next] });
    const seen = (pieces) => read(pieces).flatMap((t) => (t.blocks ?? []).filter((b) => b.kind === "compaction").map((b) => ({ key: t.key, at: b.at, after: b.after, end: t.end })));
    const [was, ...more] = seen(threads.run(T).pieces);
    assert.equal(more.length, 0, name);
    assert.deepEqual([was.after, was.end], [null, c.end], name);
    assert.equal(threads.takePiece(T, fill), "appended", name);
    const held = threads.run(T).pieces;
    const piece = held.filter((p) => p.entry?.kind === "compaction");
    assert.deepEqual(piece.map((p) => [p.firstAt, p.at]), [[was.at, 9_000]], `${name}: the store holds one piece, with both times`);
    assert.deepEqual(seen(held), [{ ...was, after: 24_000 }], `${name}: filled in place, its header's time kept`);
    // Pieces the store never joined read the same.
    assert.deepEqual(seen([...c.before, ...next, fill]), [{ ...was, after: 24_000 }], `${name}: unjoined`);
  }

  // In a turn still running, nothing moves either; a call that returns still does.
  const live = new Threads();
  live.takePieces({ t: "pieces", thread: T, after: 0, pieces: [when(start(1), 100), when(compact(2, 9, { before: 263_000 }), 140), when(act(3, 3, "ls", "running"), 150)] });
  live.takePiece(T, when(compact(4, 9, { after: 24_000 }), 900));
  assert.equal(read(live.run(T).pieces).at(-1).end, 150);
  live.takePiece(T, when(act(5, 3, "ls", "done"), 1_000));
  assert.equal(read(live.run(T).pieces).at(-1).end, 1_000);
});

test("a helper, an ask, what changed and a note carry their time", () => {
  const t = read([
    when(start(1), 100),
    { seq: 2, at: 200, block: 2, entry: { kind: "helper", thread: "thr_x", state: "running" } },
    { seq: 3, at: 300, block: 3, entry: { kind: "ask", ask: "ask_x" } },
    { seq: 4, at: 400, block: 4, entry: { kind: "changes", summary: "1 file", restore_point: "rp" } },
    { seq: 5, at: 500, block: 5, entry: { kind: "compaction" } },
  ]).at(-1);
  assert.deepEqual(t.blocks.map((b) => [b.kind, b.at, b.end]), [["helper", 200, 200], ["ask", 300, 300], ["changes", 400, 400], ["compaction", 500, 500]]);
});

test("a member's message carries the time it was sent", () => {
  const me = read([when(msg(1, "hi"), 4_200)]).find((t) => t.kind === "me");
  assert.equal(me.at, 4_200);
});
