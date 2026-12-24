// A built-in role's fallbacks and Dictation's cleanup, picked with their effort: the shared picker says the model,
// then the effort chosen, and each pick asks the hub for what is set alone. A fallback written before fallbacks had an
// effort reads as having none.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const P = await load("settings/effortPick");
const pick = (model, effort = null, harness = null) => ({ model, harness, effort, place: null });

test("a role's fallbacks read with their effort, and one from before efforts reads as having none", () => {
  assert.deepEqual(
    P.fallbacksOf({ fallbacks: [{ model: "haiku", harness: "claude-code", effort: "high" }, { model: "plain" }, { model: "sonnet", harness: "", effort: "  " }, { harness: "nameless" }] }),
    [
      { model: "haiku", harness: "claude-code", effort: "high" },
      { model: "plain", harness: null, effort: null },
      { model: "sonnet", harness: null, effort: null },
    ],
  );
  assert.deepEqual(P.fallbacksOf({}), []);
  assert.deepEqual(P.fallbacksOf(null), []);
  assert.deepEqual(P.fallbacksOf({ fallbacks: "not a list" }), []);
});

test("a fallback picked goes last; its effort, chosen next, changes that one in place", () => {
  const was = P.fallbacksOf({ fallbacks: [{ model: "opus", harness: "claude-code" }] });
  // The model, as the picker says it first (no effort yet): added last.
  const first = P.pickFallback(was, null, pick("haiku", null, "claude-code"));
  assert.deepEqual(first.next, [
    { model: "opus", harness: "claude-code", effort: null },
    { model: "haiku", harness: "claude-code", effort: null },
  ]);
  assert.deepEqual(first.session, { model: "haiku", added: true, mine: ["haiku"], sent: first.next });
  // The effort chosen on the picker's next step: the same fallback, at it.
  const second = P.pickFallback(first.next, first.session, pick("haiku", "high", "claude-code"));
  assert.deepEqual(second.next, [
    { model: "opus", harness: "claude-code", effort: null },
    { model: "haiku", harness: "claude-code", effort: "high" },
  ]);
  assert.deepEqual(second.shown, { model: "haiku", harness: "claude-code", effort: "high" });
  // Should the role's row not have come back yet, the effort's pick still lands as one fallback.
  assert.deepEqual(P.pickFallback(was, first.session, pick("haiku", "high", "claude-code")).next, second.next);
  // Nothing new, or no model: nothing sent.
  assert.equal(P.pickFallback(second.next, second.session, pick("haiku", "high", "claude-code")).next, null);
  assert.equal(P.pickFallback(second.next, null, pick(null, "high")).next, null);
});

test("within one open picker, a later model takes the place of the one it added, never of one the role had", () => {
  const was = P.fallbacksOf({ fallbacks: [{ model: "opus", harness: "claude-code", effort: "xhigh" }] });
  const a = P.pickFallback(was, null, pick("haiku", null, "claude-code"));
  // Then B in the same open picker: A, added by it, goes; B takes its place.
  const b = P.pickFallback(a.next, a.session, pick("sonnet", null, "claude-code"));
  assert.deepEqual(b.next, [
    { model: "opus", harness: "claude-code", effort: "xhigh" },
    { model: "sonnet", harness: "claude-code", effort: null },
  ]);
  // Then the role's own Opus: Sonnet, added here, goes; Opus stays where it was.
  const c = P.pickFallback(b.next, b.session, pick("opus", null, "claude-code"));
  assert.deepEqual(c.next, [{ model: "opus", harness: "claude-code", effort: "xhigh" }]);
  assert.deepEqual([c.session.model, c.session.added, c.session.mine], ["opus", false, ["haiku", "sonnet"]]);
  // Then Haiku again: Opus was the role's, so it stays.
  const d = P.pickFallback(c.next, c.session, pick("haiku", null, "claude-code"));
  assert.deepEqual(d.next, [
    { model: "opus", harness: "claude-code", effort: "xhigh" },
    { model: "haiku", harness: "claude-code", effort: null },
  ]);
  // Closed and opened again (no session): a new pick adds, the one before stays.
  assert.equal(P.pickFallback(d.next, null, pick("sonnet", null, "claude-code")).next.length, 3);
});

// Wave D2 follow-up (#2715 R1): three picks inside one save's round trip. A, then B (A's row back, B's not), then A
// again: A, which B's pick took out, is sent again, and its effort step lands on it whichever row comes back first.
test("a model this picker added and a later pick replaced is added again, though the row still shows it", () => {
  const was = P.fallbacksOf({ fallbacks: [{ model: "opus", harness: "claude-code", effort: "xhigh" }] });
  const opus = { model: "opus", harness: "claude-code", effort: "xhigh" };
  const a = P.pickFallback(was, null, pick("haiku", null, "claude-code"));
  const b = P.pickFallback(a.next, a.session, pick("sonnet", null, "claude-code"));
  assert.deepEqual(b.next, [opus, { model: "sonnet", harness: "claude-code", effort: null }]);
  // The row still says A (B's save is on its way): A picked again is sent all the same.
  const again = P.pickFallback(a.next, b.session, pick("haiku", "low", "claude-code"));
  assert.deepEqual(again.next, [opus, { model: "haiku", harness: "claude-code", effort: "low" }], "sent, not taken for no change");
  assert.deepEqual([again.session.model, again.session.added], ["haiku", true]);
  // Its effort next, with B's row come back late: B stays out, A at its effort.
  const lateB = [opus, { model: "sonnet", harness: "claude-code", effort: null }];
  assert.deepEqual(P.pickFallback(lateB, again.session, pick("haiku", "high", "claude-code")).next, [opus, { model: "haiku", harness: "claude-code", effort: "high" }]);
  // Or with A's row back: the same, in place.
  assert.deepEqual(P.pickFallback(again.next, again.session, pick("haiku", "high", "claude-code")).next, [opus, { model: "haiku", harness: "claude-code", effort: "high" }]);
  // The same pick again, the row lagging: nothing new from what it last sent.
  assert.equal(P.pickFallback(lateB, again.session, pick("haiku", "low", "claude-code")).next, null);
  // The role's own model is never one this picker added: picked between, it stays.
  const own = P.pickFallback(a.next, b.session, pick("opus", null, "claude-code"));
  assert.deepEqual(own.next, [opus]);
  assert.deepEqual(P.pickFallback(lateB, own.session, pick("haiku", null, "claude-code")).next, [opus, { model: "haiku", harness: "claude-code", effort: null }]);
});

// Wave D2 follow-up (#3251 M4): a save the hub refused, or whose answer was lost, never reached the role. Picking the
// same again in the same open picker sends it again, instead of being taken for no change from what it sent.
test("a pick whose save was refused is sent again when picked again, and a newer one is kept", () => {
  const was = P.fallbacksOf({ fallbacks: [{ model: "opus", harness: "claude-code", effort: "xhigh" }] });
  const a = P.pickFallback(was, null, pick("haiku", null, "claude-code"));
  assert.ok(a.next);
  // Without the refusal: the same pick is no change from what it sent.
  assert.equal(P.pickFallback(was, a.session, pick("haiku", null, "claude-code")).next, null);
  // Refused: the row never moved, so the same pick sends it again.
  const back = P.unsent(a.session, a.session.sent);
  assert.equal(back.sent, null);
  assert.deepEqual([back.model, back.added, back.mine], ["haiku", true, ["haiku"]], "the rest of the session stays");
  assert.deepEqual(P.pickFallback(was, back, pick("haiku", null, "claude-code")).next, a.next);
  // A refusal of an earlier save, come back after a later pick sent something newer: the newer is kept.
  const b = P.pickFallback(a.next, a.session, pick("haiku", "high", "claude-code"));
  assert.equal(P.unsent(b.session, a.session.sent), b.session);
  assert.equal(P.unsent(null, a.session.sent), null);
  assert.equal(P.unsent(b.session, null), b.session);
});

test("a fallback picked anew shows and keeps its own effort, until another is picked", () => {
  const was = P.fallbacksOf({ fallbacks: [{ model: "opus", harness: "claude-code", effort: "xhigh" }] });
  // The picker carries the effort it showed before (none): Opus keeps its own, and the picker is to show it.
  const again = P.pickFallback(was, null, pick("opus", null, "claude-code"));
  assert.equal(again.next, null, "nothing changes");
  assert.deepEqual(again.shown, { model: "opus", harness: "claude-code", effort: "xhigh" });
  // Its effort picked next: that one changes.
  assert.deepEqual(P.pickFallback(was, again.session, pick("opus", "low", "claude-code")).next, [{ model: "opus", harness: "claude-code", effort: "low" }]);
});

test("the role's update says each fallback's effort only where one is set, and none empties them", () => {
  const list = [
    { model: "opus", harness: "claude-code", effort: "xhigh" },
    { model: "plain", harness: null, effort: null },
  ];
  assert.deepEqual(P.fallbacksUpdate("rol_1", list), { role: "rol_1", fallbacks: [{ model: "opus", harness: "claude-code", effort: "xhigh" }, { model: "plain" }] });
  assert.deepEqual(P.fallbacksUpdate("rol_1", []), { role: "rol_1", clear: ["fallbacks"] });
});

test("a cleanup pick always says its effort: one dropped or cleared goes back to the model's default", () => {
  assert.deepEqual(P.cleanupPick("claude-code", "haiku", "high"), { harness: "claude-code", model: "haiku", effort: "high" });
  assert.deepEqual(P.cleanupPick("claude-code", "haiku", null), { harness: "claude-code", model: "haiku", effort: "" });
});
