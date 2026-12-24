// When Dictation's Cleanup card takes the hub's choice (harness, model, effort) and when it keeps its own pick
// (settings/cleanupFollow.ts). With Cleanup off a pick is the card's alone until the switch sends it. The hub answers a
// save before the row it wrote comes, and the row comes again for changes that are not its choice's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { choiceKey, cleanupFollow } = await load("settings/cleanupFollow");
const at = (effort) => choiceKey("claude-code", "haiku", effort);
// The card's saves: a pick, turning it on (which says the choice too) and turning it off (which says none).
const pick = (effort) => ({ choice: at(effort) });
const on = (effort) => ({ choice: at(effort), enabled: true });
const off = { choice: null, enabled: false };

test("a choice's key tells apart its harness, model and effort", () => {
  assert.equal(choiceKey("a", "b", "c"), choiceKey("a", "b", "c"));
  for (const other of [["x", "b", "c"], ["a", "x", "c"], ["a", "b", ""], ["a", "bc", ""], ["ab", "", "c"]]) assert.notEqual(choiceKey("a", "b", "c"), choiceKey(...other));
});

test("the row's first read, and each change elsewhere, is taken; the same choice again is not", () => {
  const f = cleanupFollow();
  assert.equal(f.row(at("low"), 10), true, "first read");
  assert.equal(f.row(at("low"), 10), false, "the effect run again");
  assert.equal(f.row(at("low"), 11), false, "the row's prompt or a term changed");
  assert.equal(f.row(at("high"), 12), true, "changed elsewhere");
  assert.equal(f.row(at("low"), 13), true, "and back");
});

test("turned off, then a pick: the late echo of turning it off leaves the pick", () => {
  const f = cleanupFollow();
  f.row(at("high"), 831);
  f.sending(off);
  assert.equal(f.row(at("high"), 831), false, "drawn ahead");
  assert.equal(f.answered(off, 832, at("high"), 831), false);
  // The pick is made here; then the hub's row.
  assert.equal(f.row(at("high"), 832), false);
});

test("a save's own echo is not taken, though it changes the row: a pick made since stands", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(on("high"));
  assert.equal(f.answered(on("high"), 12, at("low"), 10), false);
  assert.equal(f.row(at("high"), 12), false);
  assert.equal(f.row(at("medium"), 13), true, "a change elsewhere after it is");
});

test("a pick right after turning it on is sent though the row still reads off", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  assert.equal(f.on(false, 10), false);
  f.sending(on("low"));
  assert.equal(f.on(false, 10), true, "on its way");
  f.answered(on("low"), 12, at("low"), 10);
  assert.equal(f.on(false, 10), true, "answered, its row not come");
  assert.equal(f.on(true, 12), true);
  assert.equal(f.on(false, 13), false, "turned off elsewhere since");
});

test("refused: the card goes back to the row, and the switch reads the row's", () => {
  const f = cleanupFollow();
  f.row(at("high"), 10);
  f.sending(on("medium"));
  assert.equal(f.answered(on("medium"), null, at("high"), 10), true);
  assert.equal(f.on(false, 10), false);
  assert.equal(f.row(at("high"), 10), false);
  assert.equal(f.row(at("low"), 11), true, "changes elsewhere are followed still");
});

test("refused while the row is behind an earlier save that held: that save's echo is taken when it comes", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  f.answered(pick("high"), 12, at("low"), 10);
  f.sending(pick("medium"));
  assert.equal(f.answered(pick("medium"), null, at("low"), 10), true);
  assert.equal(f.row(at("high"), 12), true);
});

test("two saves out: neither's echo is taken, and one refused before the last leaves the last to say", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("medium"));
  f.sending(pick("high"));
  assert.equal(f.answered(pick("medium"), null, at("low"), 10), false);
  assert.equal(f.row(at("medium"), 11), false);
  assert.equal(f.answered(pick("high"), 12, at("medium"), 11), false);
  assert.equal(f.row(at("high"), 12), false);
});

test("two quick picks, then turned off: the last pick refused, the card goes back to the one that held", () => {
  // The held pick's row may come after the last answer (alone, or as one with the switch's), or before it.
  for (const rows of ["after", "as one", "before"]) {
    const f = cleanupFollow();
    f.row(at("low"), 10);
    f.sending(pick("medium"));
    f.sending(pick("high"));
    assert.equal(f.answered(pick("medium"), 12, at("low"), 10), false);
    f.sending(off);
    assert.equal(f.answered(pick("high"), null, at("low"), 10), false, "turning it off is out");
    if (rows === "before") {
      assert.equal(f.row(at("medium"), 12), false, "turning it off is out");
      assert.equal(f.answered(off, 13, at("medium"), 12), true, rows);
    } else {
      assert.equal(f.answered(off, 13, at("low"), 10), true, rows);
      if (rows === "after") assert.equal(f.row(at("medium"), 12), true, "the pick that held");
    }
    assert.equal(f.on(true, 12), false, "off, its row not come");
    assert.equal(f.row(at("medium"), 13), rows === "as one", rows);
    assert.equal(f.on(false, 13), false);
  }
});

test("a pick made with Cleanup off while a refused save is unanswered gives way to the hub's choice", () => {
  // The card as Dictation.tsx keeps it: `shown` is its choice, a pick goes out only while Cleanup is on, and the card
  // goes back to the row whenever `answered` says so.
  const card = () => {
    const f = cleanupFollow();
    f.row(at("high"), 10);
    const c = {
      shown: "high",
      pick(effort) {
        c.shown = effort;
        if (!f.on(true, 10)) return false;
        f.sending(pick(effort));
        return true;
      },
      off: () => f.sending(off),
      answered(save, rev) {
        if (f.answered(save, rev, at("high"), 10)) c.shown = "high";
        return c.shown;
      },
      on: () => f.on(true, 10),
    };
    return c;
  };

  // The switching off itself refused.
  let c = card();
  c.off();
  assert.equal(c.pick("low"), false, "off: the card's alone");
  assert.equal(c.answered(off, null), "high", "the refusal takes the unsent pick back");
  assert.equal(c.on(), true, "and Cleanup is on still");

  // An earlier pick refused (another choice, or the hub's own picked again), the switching off held: whichever is
  // answered last settles it, and none before.
  for (const [order, sent] of [["pick first", "medium"], ["pick first", "high"], ["off first", "medium"], ["off first", "high"]]) {
    c = card();
    assert.equal(c.pick(sent), true);
    c.off();
    assert.equal(c.pick("low"), false, "off: the card's alone");
    const answers = [() => c.answered(pick(sent), null), () => c.answered(off, 12)];
    if (order === "off first") answers.reverse();
    assert.equal(answers[0](), "low", `${order}, ${sent}: one is out still`);
    assert.equal(answers[1](), "high", `${order}, ${sent}: settled, the hub's choice is shown`);
    assert.equal(c.on(), false, order);
  }

  // Nothing refused: the unsent pick stands.
  c = card();
  c.off();
  c.pick("low");
  assert.equal(c.answered(off, 12), "low");
});

test("a pick refused, the card back on the row, then turned off: that refusal is over, and a pick made since stands", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  assert.equal(f.answered(pick("high"), null, at("low"), 10), true);
  f.sending(off);
  // A pick is made here meanwhile, the card's alone.
  assert.equal(f.answered(off, 12, at("low"), 10), false);
  assert.equal(f.row(at("low"), 12), false);
});

test("a pick refused, the next one held, then turned off: the one that held stands", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("medium"));
  f.sending(pick("high"));
  f.answered(pick("medium"), null, at("low"), 10);
  f.sending(off);
  f.answered(pick("high"), 12, at("low"), 10);
  assert.equal(f.answered(off, 13, at("low"), 10), false);
  assert.equal(f.row(at("high"), 12), false);
  assert.equal(f.row(at("high"), 13), false);
});

test("changed elsewhere after a save the hub applied, before its answer came: taken with the answer", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  assert.equal(f.row(at("medium"), 14), false, "one of its own is out");
  assert.equal(f.answered(pick("high"), 12, at("medium"), 14), true);
});

test("a row whose revision went back (another hub, or one restored) is followed again", () => {
  const f = cleanupFollow();
  f.row(at("low"), 900);
  f.sending(on("low"));
  f.answered(on("low"), 905, at("low"), 900);
  assert.equal(f.row(at("high"), 7), true);
  assert.equal(f.on(false, 7), false);
});

test("switching off refused, then two quick picks: both are sent, for the row still reads on", () => {
  const f = cleanupFollow();
  f.row(at("medium"), 10);
  f.sending(off);
  assert.equal(f.answered(off, null, at("medium"), 10), true);
  assert.equal(f.on(true, 10), true);
  f.sending(pick(""));
  assert.equal(f.on(true, 10), true, "the first pick is out");
  f.answered(pick(""), 12, at("medium"), 10);
  assert.equal(f.on(true, 10), true, "answered, its row not come");
});

test("switched off here and on again elsewhere, then two quick picks: both are sent", () => {
  // The switch's row may come after its answer, or before it.
  for (const rowFirst of [false, true]) {
    const f = cleanupFollow();
    f.row(at("medium"), 10);
    f.sending(off);
    if (rowFirst) f.row(at("medium"), 11);
    f.answered(off, 11, at("medium"), rowFirst ? 11 : 10);
    if (!rowFirst) f.row(at("medium"), 11);
    assert.equal(f.on(false, 11), false);
    f.row(at("medium"), 12);
    assert.equal(f.on(true, 12), true, "on again elsewhere");
    f.sending(pick("low"));
    assert.equal(f.on(true, 12), true, "the first pick is out");
    f.answered(pick("low"), 14, at("medium"), 12);
    assert.equal(f.on(true, 12), true, "answered, its row not come");
  }
});

test("a pick refused while another is out: turning on still counts until its row comes", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(on("low"));
  f.sending(pick("medium"));
  f.sending(pick("high"));
  f.answered(on("low"), 12, at("low"), 10);
  f.answered(pick("medium"), null, at("low"), 10);
  assert.equal(f.on(false, 10), true);
});

test("changed back elsewhere before a save's echo came: the row's last word is taken", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  f.answered(pick("high"), 12, at("low"), 10);
  // The save's own row (12) and the change back (13) come as one.
  assert.equal(f.row(at("low"), 13), true);
});

test("an older row come late, then the save's row and a change back as one: the change back is taken", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  f.answered(pick("high"), 14, at("low"), 10);
  assert.equal(f.row(at("low"), 12), false, "a term added before the save");
  assert.equal(f.row(at("low"), 16), true, "the hub's choice is low again");
});

test("turned on, a pick refused before the switch's row came: the next pick is sent", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(on("low"));
  f.answered(on("low"), 12, at("low"), 10);
  f.sending(pick("medium"));
  assert.equal(f.answered(pick("medium"), null, at("low"), 10), true, "back on the row");
  assert.equal(f.on(false, 10), true, "still on: only the pick was refused");
  f.sending(pick("high"));
  f.answered(pick("high"), 14, at("low"), 10);
  assert.equal(f.row(at("low"), 12), false, "the switch's row leaves the pick");
  assert.equal(f.row(at("high"), 14), false);
  assert.equal(f.on(false, 15), false, "turned off elsewhere since");
});

test("turning it on refused while a pick made after it is out: the row's off stands", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(on("low"));
  f.sending(pick("high"));
  f.answered(on("low"), null, at("low"), 10);
  assert.equal(f.on(false, 10), false);
});

test("turning it off refused before an earlier pick's row came: it is on still, so the next pick is sent", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  f.answered(pick("high"), 12, at("low"), 10);
  f.sending(off);
  assert.equal(f.answered(off, null, at("low"), 10), true);
  assert.equal(f.on(true, 10), true);
  assert.equal(f.row(at("high"), 12), true, "the earlier pick's row, the card being back on the older one");
});

test("turned off as another device changed the choice: off said none, so its row's is taken", () => {
  // The hub's row may come after the answer, or before it.
  for (const rowFirst of [false, true]) {
    const f = cleanupFollow();
    f.row(at("low"), 10);
    f.sending(off);
    // Changed elsewhere at 11, turned off at 12: one row.
    if (rowFirst) assert.equal(f.row(at("high"), 12), false, "one of its own is out");
    assert.equal(f.answered(off, 12, at(rowFirst ? "high" : "low"), rowFirst ? 12 : 10), rowFirst);
    assert.equal(f.row(at("high"), 12), !rowFirst);
  }
});

test("a pick, then turned off before the pick's row came: the one row of both is the card's own", () => {
  const f = cleanupFollow();
  f.row(at("low"), 10);
  f.sending(pick("high"));
  f.answered(pick("high"), 11, at("low"), 10);
  f.sending(off);
  assert.equal(f.answered(off, 12, at("low"), 10), false);
  assert.equal(f.on(true, 10), false, "off, its row not come");
  // A pick is made here, the card's alone.
  assert.equal(f.row(at("high"), 12), false);
});
