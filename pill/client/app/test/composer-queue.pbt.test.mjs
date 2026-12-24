// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of the composer's queue and history, the real
// modules through the app's own TypeScript (`ts.mjs`): moving a queued message in the strip (`thread/queuedOrder.ts`),
// what Up brings back (`thread/composerHistory.ts`) and how a queued message goes into the running turn
// (`thread/queuedSteer.ts`). Each rule holds for every input drawn; a failure shrinks to a minimal one and prints a
// `PBT_REPLAY=tpbt2_…` command that reruns it alone. `npm run test:pbt`.

import assert from "node:assert/strict";

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";

import { load } from "./ts.mjs";

const Q = await load("thread/queuedOrder");
const H = await load("thread/composerHistory");
const S = await load("thread/queuedSteer");

const IDS = ["q0", "q1", "q2", "q3", "q4", "q5"];

/** A whole queue (2 to 6 ids, in some order) and the rows the strip draws of it (those not drawn as sent). */
const queue = gen
  .tuple(gen.int({ min: 1, max: 6 }), gen.array(gen.int({ min: 0, max: 100 }), { minLength: 6, maxLength: 6 }), gen.array(gen.bool(), { minLength: 6, maxLength: 6 }))
  .map(([n, keys, mask]) => {
    const all = IDS.slice(0, n)
      .map((id, i) => [keys[i], id])
      .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1))
      .map(([, id]) => id);
    return { all, shown: all.filter((_, i) => mask[i]) };
  });

/** The hub's `thread.queued_move`: the message taken out of the whole queue and put back at `to`. */
const hubMove = (all, id, to) => {
  const rest = all.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
  return rest;
};

// ─────────────────────────────────────────────────────────────────────────────────────────── queuedOrder

propTest(
  "slotAt/clampTop: a slot within the list, a top within its rows, and a lower top never a later slot",
  property(gen.float64({ min: -500, max: 500 }), gen.float64({ min: -500, max: 500 }), gen.int({ min: 0, max: 8 }), gen.constantFrom(0, -3, 1, 28, 40), (a, b, count, height) => {
    for (const top of [a, b, NaN, Infinity]) {
      const slot = Q.slotAt(top, height, count);
      assert.ok(Number.isInteger(slot) && slot >= 0 && slot <= Math.max(0, count - 1), `slotAt(${top}, ${height}, ${count}) = ${slot}`);
      const t = Q.clampTop(top, height, count);
      assert.ok(t >= Math.min(0, (count - 1) * height) && t <= Math.max(0, (count - 1) * height), `clampTop(${top}) = ${t}`);
    }
    if (height > 0 && a <= b) assert.ok(Q.slotAt(a, height, count) <= Q.slotAt(b, height, count), `slotAt is monotone (${a} <= ${b})`);
    if (count <= 1 || !(height > 0)) assert.equal(Q.slotAt(a, height, count), 0, "one row (or no height): the only slot");
  }),
);

propTest(
  "reorder: the same rows in a new order, the row where it was put, and putting it there again changes nothing",
  property(queue, gen.int({ min: 0, max: 5 }), gen.int({ min: -2, max: 8 }), ({ shown }, pick, to) => {
    const id = shown[pick % Math.max(1, shown.length)] ?? "absent";
    const next = Q.reorder(shown, id, to);
    assert.deepEqual([...next].sort(), [...shown].sort(), "a permutation");
    if (!shown.includes(id)) return assert.deepEqual(next, shown, "a row not shown moves nothing");
    assert.equal(next.indexOf(id), Math.max(0, Math.min(to, shown.length - 1)), "lands at its place, held to the list");
    assert.deepEqual(Q.reorder(next, id, to), next, "idempotent");
    assert.deepEqual(
      next.filter((x) => x !== id),
      shown.filter((x) => x !== id),
      "the others keep their order",
    );
  }),
);

propTest(
  "hubPlace: the hub's move, applied to the whole queue, draws the strip's order; hidden rows keep theirs; null moves nothing",
  property(queue, gen.int({ min: 0, max: 5 }), gen.int({ min: -1, max: 7 }), ({ all, shown }, pick, to, cx) => {
    const id = shown[pick % Math.max(1, shown.length)] ?? "absent";
    const place = Q.hubPlace(all, shown, id, to);
    const expected = Q.reorder(shown, id, to);
    cx.collect(all.length > shown.length ? "rows hidden" : "all shown");
    if (place === null) {
      assert.deepEqual(expected, shown, "null only when the strip's order would not change");
      return;
    }
    cx.collect("moved");
    assert.ok(Number.isInteger(place) && place >= 0 && place <= all.length - 1, `place ${place} within the queue less the row`);
    const after = hubMove(all, id, place);
    assert.deepEqual(after.filter((x) => shown.includes(x)), expected, "the strip draws what it showed");
    assert.deepEqual(
      after.filter((x) => !shown.includes(x)),
      all.filter((x) => !shown.includes(x)),
      "the hidden rows keep their order",
    );
    assert.deepEqual([...after].sort(), [...all].sort(), "no row lost or doubled");
  }),
);

propTest(
  "stepTo: a step within the list, null at either end and for a row not in it",
  property(gen.int({ min: -2, max: 8 }), gen.constantFrom(-1, 1), gen.int({ min: 0, max: 6 }), (from, step, count) => {
    const to = Q.stepTo(from, step, count);
    if (from < 0 || from + step < 0 || from + step >= count) assert.equal(to, null);
    else assert.equal(to, from + step);
  }),
);

propTest(
  "movable: only a row the hub holds (a string id, not local) and not the one being edited",
  property(gen.oneOf(gen.constantFrom("q1", "", undefined, 7, null)), gen.oneOf(gen.constantFrom(true, false, undefined, "yes")), gen.option(gen.constantFrom("q1", "q2")), (id, local, editing) => {
    const ok = Q.movable({ id, local }, editing ?? null);
    if (local === true || typeof id !== "string" || id === "" || id === editing) assert.equal(ok, false);
    else assert.equal(ok, true);
  }),
);

// ─────────────────────────────────────────────────────────────────────────────────────────── composerHistory

const ME = "mem_me";
const THREAD = "thr_1";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const THR = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
/** Words a member writes: plain, blank, a hub link, one quoted in code, repeated ones. */
const WORDS = ["hi", "ship it", "  ", "", "hi", `see [Plan](pill-ref://thread/${THR})`, "`[x](pill-att://" + ATT + ")`", `![shot](pill-att://${ATT})`, "two\nlines"];
const word = gen.constantFrom(...WORDS);

/** A transcript: turns by the member, by another member and by an agent, numbered as pieces. */
const transcript = gen.array(gen.tuple(gen.constantFrom("me", "them", "agent"), word, gen.int({ min: 1, max: 40 })), { maxLength: 10 }).map((rows) =>
  rows.map(([who, text, seq], i) => ({
    kind: who === "agent" ? "agent" : "me",
    key: i % 4 === 3 ? `local-${i}` : `m${seq}`,
    text: who === "me" ? text : `${who}: ${text}`,
    from: who === "me" ? { kind: "member", member: ME } : who === "them" ? { kind: "member", member: "mem_them" } : { kind: "agent" },
  })),
);

propTest(
  "linksAsTokens: a hub link outside code becomes a token once and for all; text with no hub link is left as it is",
  property(gen.array(word, { maxLength: 4 }), (words) => {
    const text = words.join(" ");
    const once = H.linksAsTokens(text);
    assert.equal(H.linksAsTokens(once), once, "idempotent");
    if (!text.includes("](pill-")) assert.equal(once, text, "nothing to make a token of");
    for (const span of text.match(/`[^`]*`/g) ?? []) assert.ok(once.includes(span), `a link quoted in code stays as written: ${span}`);
  }),
);

propTest(
  "recallable: words come back trimmed, with no hub link left outside code",
  property(gen.array(word, { maxLength: 4 }), (words) => {
    const out = H.recallable(words.join("\n"));
    assert.equal(out, out.trim(), "trimmed");
    const outside = out.replace(/`[^`]*`/g, "");
    assert.ok(!/\]\(pill-(ref|att):\/\//.test(outside), `no hub link outside code: ${JSON.stringify(out)}`);
  }),
);

propTest(
  "collectThreadHistory: only the member's own messages, oldest first by piece, never blank, never the same twice in a row",
  property(transcript, (turns, cx) => {
    const items = H.collectThreadHistory({ thread: THREAD, member: ME, turns });
    cx.collect(items.length ? "some history" : "none");
    assert.ok(
      items.every((m) => m.trim() !== ""),
      "never blank",
    );
    assert.ok(
      items.every((m, i) => i === 0 || items[i - 1] !== m),
      `no message twice in a row: ${JSON.stringify(items)}`,
    );
    const own = new Set(turns.filter((t) => t.from.member === ME).map((t) => H.recallable(t.text)));
    for (const m of items) assert.ok(own.has(m), `${JSON.stringify(m)} is the member's own`);
    assert.ok(!items.some((m) => m.startsWith("them:") || m.startsWith("agent:")), "never another's");
    // A second page (before the oldest piece it holds) holds only messages numbered below it.
    const page = H.collectThreadHistoryPage({ thread: THREAD, member: ME, turns });
    if (page.oldestSeq !== null) {
      const older = H.collectThreadHistoryPage({ thread: THREAD, member: ME, turns, before: page.oldestSeq });
      assert.ok(older.oldestSeq === null || older.oldestSeq < page.oldestSeq, "an older page is older");
    }
  }),
);

const KEYS = ["ArrowUp", "ArrowDown", "Escape", "ArrowLeft", "Home", "Enter", "a", "PageUp"];

propTest(
  "historyBlocked/mayEnter/movesCaret: the history takes only a plain Up, Down or Escape, in its own field, and Up enters only from the start",
  property(
    gen.record({ key: gen.constantFrom(...KEYS), shiftKey: gen.bool(), ctrlKey: gen.bool(), metaKey: gen.bool(), altKey: gen.bool(), isComposing: gen.bool(), defaultPrevented: gen.bool() }),
    gen.record({ listing: gen.bool(), editing: gen.bool(), thread: gen.bool() }),
    gen.record({ collapsed: gen.bool(), empty: gen.bool(), atStart: gen.bool(), atFirstLine: gen.bool(), atLastLine: gen.bool(), atEnd: gen.bool() }),
    (e, ctx, caret) => {
      const blocked = H.historyBlocked(e, ctx);
      const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && !e.defaultPrevented;
      const mine = ["ArrowUp", "ArrowDown", "Escape"].includes(e.key) && !ctx.listing && !ctx.editing && ctx.thread;
      assert.equal(blocked, !(plain && mine), "taken exactly when plain, the history's key, and its own field");
      assert.equal(H.movesCaret(e.key), ["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(e.key));
      assert.ok(!H.movesCaret("ArrowUp") && !H.movesCaret("ArrowDown") && !H.movesCaret("Escape"), "the history's own keys never move the caret only");
      if (H.mayEnter(caret)) assert.ok(caret.collapsed && (caret.empty || caret.atStart), "Up enters only from a caret at the start");
      // From the draft, Escape is never the history's; Up is, only when it may enter and there is something to bring back.
      const idle = H.historyKey(H.IDLE, "Escape", caret, { history: ["x"], draft: "d", tagPicks: [] });
      assert.equal(idle.handled, false);
      const up = H.historyKey(H.IDLE, "ArrowUp", caret, { history: ["x"], draft: "d", tagPicks: [] });
      assert.equal(up.handled, H.mayEnter(caret));
      assert.equal(H.historyKey(H.IDLE, "ArrowUp", caret, { history: [], draft: "d", tagPicks: [] }).handled, false);
    },
  ),
);

propTest(
  "caretAt: an empty field is at both ends; a caret after a line break is not on the first line, one before it not on the last",
  property(gen.array(gen.constantFrom("a", "b", "\n"), { maxLength: 6 }), gen.int({ min: 0, max: 7 }), gen.int({ min: 0, max: 7 }), (chars, a, b) => {
    const words = chars.join("");
    const none = { caret: () => null, bounds: () => null };
    const c = H.caretAt(words, { start: Math.min(a, b), end: Math.max(a, b) }, none);
    const at = Math.min(Math.max(a, b), words.length);
    if (!words.length) assert.ok(c.empty && c.atFirstLine && c.atLastLine);
    if (words.slice(0, at).includes("\n")) assert.equal(c.atFirstLine, false);
    if (words.slice(at).includes("\n")) assert.equal(c.atLastLine, false);
    if (c.atStart || c.atEnd) assert.ok(c.collapsed, "a caret at an end is a caret, no selection");
  }),
);

// ─────────────────────────────────────────────────────────────────────────────────────────── queuedSteer

const file = gen.oneOf(gen.constantFrom({ id: "att_1" }, { id: "att_2" }, { id: "" }, { name: "no id" }));

propTest(
  "steerOf: the member's own words go as a steer (with their files, by id, in order); a channel's, another's, or one that would lose a file, never",
  property(
    gen.record({
      text: gen.constantFrom("hi", "  ", "", "look\n\nComments:\n- a"),
      via: gen.option(gen.constantFrom("telegram", "")),
      by: gen.option(gen.constantFrom({ kind: "member", member: ME }, { kind: "agent" }, { kind: "routine" })),
      mentions: gen.array(gen.constantFrom({ kind: "role", role: "r1" }), { maxLength: 2 }),
      attachments: gen.array(file, { maxLength: 3 }),
    }),
    (m) => {
      const row = { ...m, via: m.via ?? undefined, by: m.by ?? undefined };
      const out = S.steerOf(THREAD, row);
      if ((typeof row.via === "string" && row.via) || (row.by && row.by.kind !== "member")) return assert.equal(out, null, "not the member's own");
      if (!out) {
        const files = row.attachments;
        assert.ok(files.length ? files.some((f) => !f.id) || /\n\n/.test(row.text) : !row.text.trim(), `refused only when it would lose something: ${JSON.stringify(row)}`);
        return;
      }
      assert.equal(out.args.thread, THREAD);
      assert.equal(out.args.text, row.text, "the words as they are");
      if (row.mentions.length) assert.deepEqual(out.args.mentions, row.mentions, "its tags");
      else assert.ok(!("mentions" in out.args));
      if (row.attachments.length) {
        assert.equal(out.name, "thread.send_attached");
        assert.equal(out.args.steer, true);
        assert.deepEqual(out.args.attachments, row.attachments.map((f) => f.id), "every file, by id, in order");
      } else assert.equal(out.name, "thread.steer");
    },
  ),
);
