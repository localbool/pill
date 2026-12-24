// Questions between sessions and second opinions, wired into a thread (Slice 5). First the read (`thread/blocks`
// `read`): a `peer_ask`, `peer_answer` or `consult` entry is a block of its turn; said again under its block (or, with
// none, as the same question or consult) it is updated in its place, in the part it was first drawn in, even after its
// turn ended, never drawn twice and never a turn of its own; one that comes while nothing runs is drawn in a turn that
// is not live; and a thread's live end, the action still running above a steer, and what Play reads pass them by.
// Then, in a real headless Chrome against a real hub, at 1440, 834 (a mouse, then a finger) and 390, in Ink and Paper:
// the cards in a Home thread and a project's Discussion, a question and a consult answered after their turn ended
// changing in place, the consult's answer drawn as the turn's own words are (markdown, clamped, Show full answer and
// Show less), each on the thread's one card shell (`MindCard`), the other session named by its live title and opened
// by a tap, and one asked while the thread rested. No console errors, no ids on screen, nothing wider than the screen, 44px targets for a finger or on a phone, no mid-dots, no
// orange, and every card on its turn's start edge.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { read, liveEnd, runningAbove } = await load("thread/blocks", SYNC_FRAMES);

const J = JSON.stringify;
const T0 = Date.UTC(2026, 11, 9, 10, 47, 0);
const PEER = "thr_01M9DF68C0KN5V8R26FZKNZVJ9";

const started = (seq, at = T0 + seq) => ({ seq, at, block: seq, turn: { mark: "started", harness: "claude-code", model: "claude-opus-5-5" } });
const ended = (seq, at = T0 + seq) => ({ seq, at, block: seq, turn: { mark: "ended", outcome: "done" } });
const words = (seq, text, at = T0 + seq) => ({ seq, at, block: seq, entry: { kind: "text", text } });
const ask = (seq, block, more = {}, at = T0 + seq) => ({
  seq,
  at,
  block,
  open: more.state === undefined || more.state === "waiting",
  entry: { kind: "peer_ask", ask_id: "pask_1", direction: "outgoing", peer_thread: PEER, peer_label: "Gateway work", question: "Does the gateway send network_tag now?", blocking: true, wait_ms: 300_000, state: "waiting", ...more },
});
const consult = (seq, block, more = {}, at = T0 + seq) => ({
  seq,
  at,
  block,
  open: (more.state ?? "running") === "running",
  entry: { kind: "consult", consult_id: "cst_0123456789abcdef", model: "gpt-6.1-sol", harness: "codex", question: "Is retrying the settle step safe?", state: "running", ...more },
});
const answer = (seq, block, more = {}, at = T0 + seq) => ({ seq, at, block, entry: { kind: "peer_answer", ask_id: "pask_1", peer_thread: PEER, peer_label: "Gateway work", arrival: "late", answer: "Yes, since yesterday.", ...more } });

const ags = (turns) => turns.filter((t) => t.kind === "ag");
// Each card with the key of the turn it stands in (`turn`); a consult's own turn number (Phase 3b) as `consultTurn`.
const cardsOf = (turns) => ags(turns).flatMap((t) => t.blocks.filter((b) => ["peer_ask", "peer_answer", "consult"].includes(b.kind)).map((b) => ({ ...b, consultTurn: b.turn, turn: t.key })));

test("a question and a consult are blocks of their turn, in their place among its words", () => {
  const turns = read([started(1), words(2, "Asking the gateway thread."), ask(3, 3, { asked_at: T0 }), consult(4, 4, { started_at: T0 + 1 }), words(5, "Going on."), ended(6)]);
  assert.equal(ags(turns).length, 1);
  const [t] = ags(turns);
  assert.deepEqual(t.blocks.map((b) => [b.kind, b.key]), [["text", "b2"], ["peer_ask", "b3"], ["consult", "b4"], ["text", "b5"]]);
  assert.equal(t.blocks[1].state, "waiting");
  assert.equal(t.blocks[1].at, T0, "asked when the record says");
  assert.equal(t.blocks[2].state, "running");
  // A malformed entry is no block at all, never a broken card.
  const bad = read([started(1), { seq: 2, at: T0, block: 2, entry: { kind: "consult", consult_id: "" } }, { seq: 3, at: T0, block: 3, entry: { kind: "peer_ask", ask_id: "x" } }, ended(4)]);
  assert.deepEqual(ags(bad)[0].blocks, []);
});

test("said again in the same turn, a card changes in place: one block, its key and its start kept", () => {
  const turns = read([started(1), consult(2, 2), words(3, "Waiting on it."), consult(4, 2, { state: "done", answer: "Yes: the write is idempotent.", duration_ms: 2400 }, T0 + 30_000), ended(5)]);
  const cards = cardsOf(turns);
  assert.equal(cards.length, 1, J(cards));
  assert.deepEqual([cards[0].key, cards[0].state, cards[0].answer, cards[0].durationMs], ["b2", "done", "Yes: the write is idempotent.", 2400]);
  assert.equal(cards[0].at, T0 + 2, "no stamp in the entry: when it was first said, never when it was said again");
  assert.deepEqual(ags(turns)[0].blocks.map((b) => b.kind), ["consult", "text"], "still where it was first drawn");
});

test("said again after its turn ended, a card changes in its own turn: no duplicate, no new turn, the later turn untouched", () => {
  const pieces = [
    started(1),
    ask(2, 2, { asked_at: T0 }),
    consult(3, 3),
    ended(4),
    started(10),
    words(11, "Something else."),
    ended(12),
    // The hub says both again once they settle, long after their turn: the same blocks, newer pieces.
    ask(20, 2, { asked_at: T0, state: "answered", answer: "Yes, since yesterday.", answered_at: T0 + 72_000 }, T0 + 72_000),
    consult(21, 3, { state: "failed", error: "Overloaded" }, T0 + 90_000),
  ];
  const turns = read(pieces);
  assert.equal(ags(turns).length, 2, J(ags(turns).map((t) => t.key)));
  const [first, second] = ags(turns);
  assert.deepEqual(first.blocks.map((b) => [b.kind, b.key, b.state]), [["peer_ask", "b2", "answered"], ["consult", "b3", "failed"]]);
  assert.equal(first.blocks[0].answer, "Yes, since yesterday.");
  assert.equal(first.blocks[0].at, T0, "the record's own stamp");
  assert.equal(first.blocks[0].answeredAt, T0 + 72_000);
  assert.equal(first.blocks[1].at, T0 + 3, "unstamped: the start it was first drawn with");
  assert.deepEqual(second.blocks.map((b) => b.kind), ["text"], "the later turn has no card of its own");
  assert.equal(first.end, T0 + 4, "an ended turn keeps the end it had");
  assert.equal(first.live || second.live, false);
  // Without a turn's start or end between them: the same holds.
  const plain = read([started(1), ask(2, 2), ended(3), ask(4, 2, { state: "timed_out", answered_at: T0 + 300_000 })]);
  assert.deepEqual(cardsOf(plain).map((c) => [c.turn, c.state]), [["t1", "timed_out"]]);
  assert.equal(ags(plain).length, 1);
});

test("a card said again under another block is still the same question or consult", () => {
  const turns = read([started(1), ask(2, 2), consult(3, 3), ended(4), ask(5, 0, { state: "answered", answer: "Yes." }), consult(6, 0, { state: "done", answer: "Fine." })]);
  const cards = cardsOf(turns);
  assert.deepEqual(cards.map((c) => [c.turn, c.kind, c.key, c.state]), [["t1", "peer_ask", "b2", "answered"], ["t1", "consult", "b3", "done"]]);
  // Each end of a question is its own card: an incoming one with the same id is not the outgoing one.
  const both = read([started(1), ask(2, 2), ask(3, 3, { direction: "incoming", peer_thread: PEER }), ended(4)]);
  assert.equal(cardsOf(both).length, 2);
});

test("a question, a late answer or a card said again while nothing runs is drawn in a turn that is not live, and opens no stuck turn", () => {
  // Asked by another session while this one rests: its card stands in a turn of its own, not live.
  const idle = read([started(1), words(2, "Done."), ended(3), ask(4, 4, { direction: "incoming", blocking: false, state: "waiting" })]);
  const turns = ags(idle);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].live, false, "nothing runs: never a live turn");
  assert.equal(turns[1].how, null);
  assert.deepEqual(turns[1].blocks.map((b) => [b.kind, b.direction]), [["peer_ask", "incoming"]]);
  assert.equal(liveEnd(turns[1]), null);
  // It woke the thread: the turn it woke starts after it; then its card is answered in place after that turn ended.
  const woke = read([
    ask(1, 1, { direction: "incoming", blocking: true, state: "waiting", woke: true }),
    started(2),
    words(3, "Answering."),
    ended(4),
    ask(5, 1, { direction: "incoming", blocking: true, state: "answered", answer: "Yes.", answered_at: T0 + 5 }),
  ]);
  assert.deepEqual(ags(woke).map((t) => [t.key, t.live, t.blocks.map((b) => b.kind).join()]), [["i1", false, "peer_ask"], ["t2", false, "text"]]);
  assert.equal(cardsOf(woke)[0].state, "answered");
  // A late answer, and the same answer said again, while nothing runs: one card, in one idle turn.
  const late = read([started(1), ask(2, 2), ended(3), answer(4, 4, { arrival: "woke" }), answer(5, 4, { arrival: "woke" })]);
  assert.deepEqual(ags(late).map((t) => [t.live, t.blocks.map((b) => b.kind).join()]), [[false, "peer_ask"], [false, "peer_answer"]]);
  // Into a turn that runs: a block of it.
  const live = read([started(1), words(2, "Asking."), answer(3, 3, { arrival: "async" })]);
  assert.equal(ags(live).length, 1);
  assert.equal(ags(live)[0].live, true);
  assert.deepEqual(ags(live)[0].blocks.map((b) => b.kind), ["text", "peer_answer"]);
});

test("the live end, what still runs above a steer, and what Play reads pass the cards by", () => {
  // A running turn whose newest block is a card: no line of work is still being written.
  const turns = read([started(1), { seq: 2, at: T0, block: 2, open: true, entry: { kind: "thinking", text: "Hmm" } }, consult(3, 3)]);
  const t = ags(turns)[0];
  assert.equal(t.live, true);
  assert.equal(liveEnd(t), null, "a consult is never taken for an open thought or a running action");
  // Under the card, a thought still streams: that is the live end.
  const after = read([started(1), consult(2, 2), { seq: 3, at: T0, block: 3, open: true, entry: { kind: "thinking", text: "Hmm" } }]);
  assert.deepEqual(liveEnd(ags(after)[0]), { block: "w3", item: "b3" });
  // A steer ends the part: a waiting question or a running consult above it is no running action.
  const steered = read([started(1), ask(2, 2), consult(3, 3), { seq: 4, at: T0, block: 4, entry: { kind: "message", text: "Also check X", from: { kind: "member", member: "m" } } }]);
  assert.equal(runningAbove(ags(steered)[0]), null);
  // What Play reads is the turn's words alone (Thread.tsx `spoken` keeps `text` blocks only).
  const spoken = (turn) => turn.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n\n");
  assert.equal(spoken(ags(read([started(1), words(2, "One."), ask(3, 3), consult(4, 4, { state: "done", answer: "Not this." }), words(5, "Two."), ended(6)]))[0]), "One.\n\nTwo.");
});

test("a card said again in place keeps its idle turn's key: the same article, never drawn anew", () => {
  // Live, the window puts a card said again in its old piece's place, with the newer seq (sync's Threads.push).
  const first = read([started(1), words(2, "Done."), ended(3), ask(4, 4, { direction: "incoming", blocking: false })]);
  const again = read([started(1), words(2, "Done."), ended(3), ask(9, 4, { direction: "incoming", blocking: false, state: "answered", answer: "8443", answered_at: T0 + 9 })]);
  assert.deepEqual(ags(first).map((t) => t.key), ["t1", "i4"]);
  assert.deepEqual(ags(again).map((t) => t.key), ["t1", "i4"], "keyed by the card's block, not its newest seq");
  assert.equal(ags(again)[1].head, "i4");
  assert.equal(cardsOf(again)[0].state, "answered");
  // A late answer opening an idle part, said again, the same.
  const late = (seq) => read([started(1), ask(2, 2), ended(3), answer(seq, 5, { arrival: "woke" })]);
  assert.equal(ags(late(5))[1].key, ags(late(12))[1].key);
});

test("an idle part's key never meets a started turn's, though a node counts seqs and blocks apart", () => {
  // As a node numbers them: seq counts every piece, block counts blocks, so block 6 and the start at seq 6 meet.
  const msg = (seq, block, text) => ({ seq, at: T0 + seq, block, entry: { kind: "message", text, from: { kind: "member", member: "m" }, mentions: [] } });
  const said = (seq, block, text) => ({ seq, at: T0 + seq, block, entry: { kind: "text", text } });
  const act = (seq, block) => ({ seq, at: T0 + seq, block, entry: { kind: "action", label: "ls", state: "done" } });
  const asked = (seq) => ({ ...ask(seq, 6, { direction: "incoming", blocking: false }), seq });
  const pieces = [msg(1, 1, "go"), started(2), said(3, 2, "On it."), ended(4), msg(5, 3, "and this"), started(6), act(7, 4), said(8, 5, "Done."), ended(9)];
  const keys = (turns) => turns.map((t) => t.key);
  const turns = read([...pieces, asked(10)]);
  assert.deepEqual(keys(turns), ["m1", "t2", "m5", "t6", "i6"]);
  assert.equal(new Set(keys(turns)).size, turns.length, "every key once");
  // Said again in its place, with a newer seq: the same key.
  const again = read([...pieces, { ...ask(11, 6, { direction: "incoming", blocking: false, state: "answered", answer: "Yes.", answered_at: T0 + 11 }) }]);
  assert.deepEqual(keys(again), ["m1", "t2", "m5", "t6", "i6"]);
});

test("block keys stay unique in a turn, so the thread's keyed list draws each card once", () => {
  const turns = read([started(1), ask(2, 2), consult(3, 3), answer(4, 4), ask(5, 2, { state: "timed_out" }), consult(6, 3, { state: "done", answer: "A" }), answer(7, 4), ended(8)]);
  for (const t of ags(turns)) assert.equal(new Set(t.blocks.map((b) => b.key)).size, t.blocks.length, J(t.blocks.map((b) => b.key)));
  assert.equal(cardsOf(turns).length, 3);
});

// ------------------------------------------------------------------ the page

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const stepLog = (what) => console.log(`step: ${what}`);
const shoot = async (app, name) => process.env.PILL_SHOTS && (await app.shot(`${process.env.PILL_SHOTS}/wireup-${name}.png`));

/**
 * Stand-ins in the page: pieces a stand-in node does not write (`__inject`, by thread), the details the hub keeps
 * beside an action (`__detail`, by piece), and `__poke(thread)`, which hands a thread's watchers its window again with
 * what was injected since. Injected pieces reach the read as a hub's page of them does: each on its own, so a card
 * said again after its turn comes after that turn's end.
 */
const STAND_INS = `(() => {
  const p = __pill.the();
  const inject = (window.__inject = {}), details = (window.__detail = {}), watchers = (window.__watchers = {});
  const add = (w) => (w && inject[w.thread] ? { ...w, pieces: [...w.pieces, ...inject[w.thread]] } : w);
  const thread = p.thread.bind(p); p.thread = (t) => add(thread(t));
  const watchThread = p.watchThread.bind(p);
  p.watchThread = (t, fn, l) => {
    const again = () => { const w = thread(t); if (w) fn(add(w)); };
    (watchers[t] ??= new Set()).add(again);
    const stop = watchThread(t, (w) => fn(add(w)), l);
    return typeof stop === 'function' ? () => { watchers[t]?.delete(again); stop(); } : stop;
  };
  window.__poke = (t) => { for (const f of watchers[t] ?? []) f(); return true; };
  const detail = p.detail.bind(p);
  p.detail = (t, seq) => (seq in details ? Promise.resolve(structuredClone(details[seq])) : detail(t, seq));
  return true;
})()`;

/** Every check the owner's rules hold the cards to, in the page. */
const FLOORS = `(() => {
  const out = { overflow: [], small: [], dots: [], mid: [], orange: [], edge: [], ids: [] };
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) out.overflow.push('document ' + document.documentElement.scrollWidth + '>' + vw);
  const phone = !!document.querySelector('.phn') || matchMedia('(pointer: coarse)').matches;
  const rgb = (c) => (c.match(/rgba?\\(([^)]+)\\)/)?.[1] ?? '').split(',').map((x) => parseFloat(x));
  const orange = (c) => {
    const [r, g, b, a = 1] = rgb(c);
    if (r === undefined || isNaN(r) || a < 0.2) return false;
    const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, l = (mx + mn) / 2, d = mx - mn;
    if (d < 0.15) return false;
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = mx === r / 255 ? ((g - b) / 255 / d) % 6 : mx === g / 255 ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
    h = (h * 60 + 360) % 360;
    return h >= 18 && h <= 45 && s > 0.45 && l > 0.25 && l < 0.85;
  };
  for (const card of document.querySelectorAll('.ag .peer, .ag .cns')) {
    const cr = card.getBoundingClientRect();
    if (card.scrollWidth > card.clientWidth + 1) out.overflow.push(card.className + ' scrolls ' + card.scrollWidth + '>' + card.clientWidth);
    if (/[\\u00b7\\u2022]/.test(card.textContent)) out.mid.push(card.textContent.slice(0, 80));
    if (/\\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,32}\\b/i.test(card.textContent)) out.ids.push(card.textContent.slice(0, 120));
    // Control start edge: the card stands on its turn's start edge, as the turn's words do.
    const words = card.closest('.ag')?.querySelector('.txb');
    if (words && Math.abs(words.getBoundingClientRect().left - cr.left) > 1) out.edge.push(card.className + ' at ' + Math.round(cr.left) + ', words at ' + Math.round(words.getBoundingClientRect().left));
    for (const el of [card, ...card.querySelectorAll('*')]) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      // Only a code block of rendered words scrolls sideways inside a card.
      if (!el.parentElement?.closest('.pz-w pre') && (r.right > cr.right + 1 || r.right > vw + 1)) out.overflow.push((el.className?.baseVal ?? el.className) + ' ' + Math.round(r.right) + '>' + Math.round(Math.min(cr.right, vw)));
      const s = getComputedStyle(el);
      for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill === 'none' ? '' : s.fill, s.stroke]) if (c && orange(c)) out.orange.push(el.tagName + '.' + (el.className?.baseVal ?? el.className) + ' ' + c);
      if (r.width <= 12 && r.height <= 12 && parseFloat(s.borderTopLeftRadius) >= r.width / 2 - 0.5 && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && !el.closest('.run')) out.dots.push(el.tagName + '.' + el.className);
    }
    if (phone) for (const b of card.querySelectorAll('button')) {
      const r = b.getBoundingClientRect();
      // The other session's link keeps its 44px by reaching past its row (::before): measured there.
      const before = getComputedStyle(b, '::before');
      const reach = before.content !== 'none' && before.position === 'absolute' ? Math.max(r.height, 44) : r.height;
      if (r.height && reach < 43.5) out.small.push((b.className || b.tagName) + ' ' + b.textContent.trim().slice(0, 30) + ' ' + r.height);
    }
  }
  return out;
})()`;
const CLEAN = { overflow: [], small: [], dots: [], mid: [], orange: [], edge: [], ids: [] };

const LONG_ANSWER = [
  "Yes, retrying the settle step is safe once the ledger write landed:",
  "",
  "- the write is keyed by `settle_id`, so a second one is a no-op;",
  "- the outbox row is only marked sent after the ledger commits;",
  "- a retry reads the ledger first and returns the row it finds.",
  "",
  "```rust",
  "if ledger.has(settle_id)? { return Ok(found); }",
  "```",
  "",
  "The one case to watch is a partial batch: split it per row before retrying, or the batch id collides with the first attempt.",
  "",
  "Everything else in the step is read-only.",
].join("\n");

const piece = (seq, at, block, entry, open = false) => ({ seq, at, block, ...(open ? { open } : {}), entry });

for (const [width, height] of [[1440, 900], [834, 1194], [390, 844]]) {
  test(`questions and consults wired into a thread at ${width}: in place across turns, live titles, Reply answers, the card shell, Ink and Paper`, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await app.listen();
      await app.run(STAND_INS);

      stepLog("the other session, and the thread that asks it");
      const make = async (args) => {
        const out = await app.run(`__pill.the().send("thread.create", ${J(args)}).answer`);
        assert.equal(out.ok, true, J(out));
        return out.output.row.id;
      };
      const G = await make({ project: null, title: "Gateway work", harness: "claude-code" });
      const D = await make({ project: null, title: "Peer and consult wire-up", harness: "claude-code" });
      await app.until(`!!__pill.the().row('thread', ${J(G)}) && !!__pill.the().row('thread', ${J(D)})`, 15_000);
      const at = Date.now() - 10 * 60_000;
      const ASK = { kind: "peer_ask", ask_id: "pask_wire", direction: "outgoing", peer_thread: G, peer_label: "Gateway (named when asked)", question: "Does the gateway send network_tag on every withdrawal now, and since when?", blocking: true, wait_ms: 300_000, asked_at: at + 2000, state: "waiting" };
      const CONSULT = { kind: "consult", consult_id: "cst_00aa11bb22cc33dd", model: "gpt-6.1-sol", harness: "codex", effort: "high", question: "Is retrying the settle step safe when the ledger write already landed?", blocking: true, started_at: at + 3000, state: "running" };
      const pieces = [
        { seq: 900001, at, block: 900001, turn: { mark: "started", harness: "claude-code", model: "claude-opus-5-5" } },
        piece(900002, at + 1000, 900002, { kind: "text", text: "Asking the gateway thread, and a second opinion on the retry." }),
        piece(900003, at + 2000, 900003, ASK, true),
        piece(900004, at + 3000, 900004, CONSULT, true),
        piece(900005, at + 4000, 900005, { kind: "text", text: "Going on while they answer." }),
        { seq: 900006, at: at + 5000, block: 900006, turn: { mark: "ended", outcome: "done" } },
        { seq: 900007, at: at + 60_000, block: 900007, turn: { mark: "started", harness: "claude-code", model: "claude-opus-5-5" } },
        piece(900008, at + 61_000, 900008, { kind: "text", text: "Something else entirely." }),
        { seq: 900009, at: at + 62_000, block: 900009, turn: { mark: "ended", outcome: "done" } },
      ];
      await app.run(`(window.__inject[${J(D)}] = ${J(pieces)}, true)`);
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(D)} } })`);
      await app.until(`!!document.querySelector('#th-title') && !!document.querySelector('.ag .peer') && !!document.querySelector('.ag .cns')`, 20_000);

      const turnOf = (sel) => `document.querySelector(${J(sel)})?.closest('.ag')?.dataset.k`;
      const turnsDrawn = `document.querySelectorAll('article.ag').length`;
      const turnsBefore = await app.run(turnsDrawn);
      assert.equal(await app.run(turnOf(".ag .peer")), "t900001");
      assert.equal(await app.run(turnOf(".ag .cns")), "t900001");
      // Each card on the thread's one card shell (`.mc`, its body `.mc-b`), in its place among the turn's words.
      const inTurn = `[...document.querySelector('article.ag[data-k="t900001"]').children].map((c) => c.classList.contains('mc') ? 'mc>' + (c.querySelector(':scope > .mc-b > *')?.className.split(' ')[0] ?? '') : c.className.split(' ')[0])`;
      assert.deepEqual(await app.run(inTurn), ["hd", "txb", "mc>peer", "mc>cns", "txb", "ag-tl"], "in its place among the turn's words, the reply's actions (MessageActions) last");
      assert.deepEqual(await app.run(`[...document.querySelectorAll('article.ag[data-k="t900001"] > .mc')].map((c) => c.dataset.kind)`), ["peer", "consult"]);

      stepLog("waiting and running: the other session by its live title, never the name it was asked with, nor an id");
      const peer = await app.run(`(() => { const c = document.querySelector('.ag .peer'); return { state: c.dataset.state, link: c.querySelector('.xh .ln')?.textContent, waiting: c.querySelector('.xw span:not(.run):not(.xn)')?.textContent, timer: !!c.querySelector('.xw [role=timer]') }; })()`);
      assert.deepEqual(peer, { state: "waiting", link: "Gateway work", waiting: "Waiting for Gateway work", timer: true });
      const running = await app.run(`(() => { const c = document.querySelector('.ag .cns'); return { state: c.dataset.state, head: c.querySelector('.cns-w')?.textContent, timer: !!c.querySelector('.cns-t [role=timer]') }; })()`);
      assert.deepEqual(running, { state: "running", head: "Consulting GPT-6.1 Sol, high effort", timer: true });

      stepLog("renamed: the card says the new title at once");
      await app.run(`__pill.the().send("thread.rename", { thread: ${J(G)}, title: "Gateway and ledger" }).answer`);
      await app.until(`document.querySelector('.ag .peer .xh .ln')?.textContent === 'Gateway and ledger'`, 10_000);

      stepLog("both settle after their turn ended: changed in place, no new card, no new turn");
      const settled = [
        piece(900020, at + 72_000 + 2000, 900003, { ...ASK, state: "answered", answer: "Yes, on every withdrawal since yesterday 14:02.", answered_at: at + 74_000 }),
        piece(900021, at + 90_000, 900004, { ...CONSULT, state: "done", answer: LONG_ANSWER, duration_ms: 42_000 }),
      ];
      await app.run(`(window.__inject[${J(D)}].push(...${J(settled)}), window.__poke(${J(D)}))`);
      await app.until(`document.querySelector('.ag .peer')?.dataset.state === 'answered' && document.querySelector('.ag .cns')?.dataset.state === 'done'`, 10_000);
      assert.equal(await app.run(turnsDrawn), turnsBefore, "no turn opened for them");
      assert.equal(await app.run(`document.querySelectorAll('.ag .peer').length + ':' + document.querySelectorAll('.ag .cns').length`), "1:1", "never drawn twice");
      assert.equal(await app.run(turnOf(".ag .peer")), "t900001", "still in the turn that asked");
      assert.equal(await app.run(turnOf(".ag .cns")), "t900001");
      const answered = await app.run(`(() => { const c = document.querySelector('.ag .peer'); return { answer: c.querySelector('.xa:not(.q) > .xa-b')?.textContent.trim(), after: c.querySelector('.xa .xn')?.textContent, clock: c.querySelector('.xh > .q')?.textContent }; })()`);
      assert.equal(answered.answer, "Yes, on every withdrawal since yesterday 14:02.");
      assert.equal(answered.after, "after 1 min 12 s", "waited from when it was asked, never from when it was said again");

      stepLog("the consult's answer: the turn's own words (markdown), clamped, Show full answer and Show less");
      const cns = `document.querySelector('.ag .cns')`;
      const drawn = await app.run(`(() => { const c = ${cns}; const a = c.querySelector('.cns-a'); const w = a?.querySelector(':scope > .pz-w'); const first = w?.firstElementChild; return {
        took: c.querySelector('.cns-t')?.textContent, head: c.querySelector('.cns-w')?.textContent, words: !!w, list: !!w?.querySelector('li'), code: !!w?.querySelector('pre, [data-markdown="code-block"]'),
        clamped: a.hasAttribute('data-clamp'), long: a.hasAttribute('data-long'), more: c.querySelector('.cns-more')?.textContent,
        gapTop: first ? Math.round(first.getBoundingClientRect().top - a.getBoundingClientRect().top) : -1,
        cut: a.scrollHeight > a.clientHeight + 1 }; })()`);
      assert.deepEqual(drawn, { took: "Took 42 s", head: "Consulted GPT-6.1 Sol, high effort", words: true, list: true, code: true, clamped: true, long: true, more: "Show full answer", gapTop: 0, cut: true });
      await app.run(`${cns}.querySelector('.cns-more').click()`);
      await app.until(`${cns}.querySelector('.cns-more')?.getAttribute('aria-expanded') === 'true'`);
      const opened = await app.run(`(() => { const c = ${cns}; const a = c.querySelector('.cns-a'); const w = a.querySelector(':scope > .pz-w'); const last = w.lastElementChild; return {
        clamped: a.hasAttribute('data-clamp'), more: c.querySelector('.cns-more').textContent, whole: a.scrollHeight <= a.clientHeight + 1,
        gapBottom: Math.round(a.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom), controls: c.querySelector('.cns-more').getAttribute('aria-controls') === a.id }; })()`);
      assert.deepEqual(opened, { clamped: false, more: "Show less", whole: true, gapBottom: 0, controls: true });
      await app.run(`${cns}.querySelector('.cns-more').click()`);
      await app.until(`${cns}.querySelector('.cns-more')?.textContent === 'Show full answer' && ${cns}.querySelector('.cns-a').hasAttribute('data-clamp')`);

      stepLog("the answer stays drawn, and what was selected in it, as the thread streams");
      // Mark the answer's words and select some of them, as a reader does to copy them.
      await app.run(`(() => { const w = document.querySelector('.ag .cns .cns-a > .pz-w'); w.__kept = 1; const p = w.querySelector('p'); const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); window.__picked = s.toString(); return window.__picked.length > 0; })()`);
      // Fifteen pieces stream into the thread, each a new read of it.
      await app.run(`(() => { let n = 0, s = 900500; window.__flow = setInterval(() => { window.__inject[${J(D)}].push({ seq: s, at: Date.now(), block: s, entry: { kind: "action", label: "ls", state: "done" } }); s++; window.__poke(${J(D)}); if (++n >= 15) { clearInterval(window.__flow); window.__flowed = true; } }, 50); return true; })()`);
      await app.until(`window.__flowed === true`, 10_000);
      await new Promise((r) => setTimeout(r, 300));
      const answerKept = await app.run(`(() => { const w = document.querySelector('.ag .cns .cns-a > .pz-w'); const s = getSelection(); return { kept: w?.__kept ?? null, selected: s.toString() === window.__picked, inside: s.rangeCount > 0 && !!w?.contains(s.getRangeAt(0).commonAncestorContainer) }; })()`);
      assert.deepEqual(answerKept, { kept: 1, selected: true, inside: true }, "the same answer, never drawn anew, and the selection still in it");
      await app.run(`(getSelection().removeAllRanges(), true)`);

      stepLog("asked while the thread rested: a card in a turn that is not live, then a late answer");
      const idle = [
        piece(900030, Date.now() - 30_000, 900030, { kind: "peer_ask", ask_id: "pask_in", direction: "incoming", peer_thread: G, peer_label: "Gateway", peer_role: "workhorse", question: "Which port does the ledger listen on?", blocking: false, asked_at: Date.now() - 30_000, state: "waiting" }, true),
        piece(900031, Date.now() - 20_000, 900031, { kind: "peer_answer", ask_id: "pask_wire", peer_thread: G, peer_label: "Gateway", arrival: "woke", answer: "Also: the tag is lowercase." }),
      ];
      await app.run(`(window.__inject[${J(D)}].push(...${J(idle)}), window.__poke(${J(D)}))`);
      await app.until(`document.querySelectorAll('.ag .peer').length === 3`, 10_000);
      const quiet = await app.run(`(() => { const inc = document.querySelector('.ag .peer.in'); const late = document.querySelector('.ag .peer.lt'); return {
        incoming: inc?.querySelector('.xh .pw')?.textContent, waits: inc?.querySelector('.xw span:not(.run)')?.textContent, late: late?.querySelector('.xt')?.textContent,
        sameTurn: inc?.closest('.ag') === late?.closest('.ag'), live: !!document.querySelector('.live.in'), turns: document.querySelectorAll('article.ag').length }; })()`);
      assert.deepEqual(quiet, { incoming: "Workhorse, Gateway and ledger asked", waits: "Answers after the step it is on", late: "Arrived later, woke this session", sameTurn: true, live: false, turns: turnsBefore + 1 });

      for (const mode of ["ink", "paper"]) {
        stepLog(`${mode}: the floors`);
        await app.run(`(() => { document.documentElement.dataset.mode = ${J(mode)}; document.querySelector('.pd')?.setAttribute('data-mode', ${J(mode)}); return true; })()`);
        await new Promise((r) => setTimeout(r, 150));
        const floors = await app.run(FLOORS);
        assert.deepEqual(floors, CLEAN, `${width} ${mode}: ${J(floors)}`);
        await app.run(`document.querySelector('.ag .peer').scrollIntoView({ block: 'start' })`);
        await shoot(app, `${width}-${mode}-home`);
      }
      if (width === 834) {
        stepLog("834 with a finger (an iPad): every target in the cards is 44px");
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
        await app.until(`matchMedia('(pointer: coarse)').matches`);
        await new Promise((r) => setTimeout(r, 150));
        assert.deepEqual(await app.run(FLOORS), CLEAN, "834 coarse");
        await shoot(app, "834-coarse-home");
        await app.send("Emulation.setEmulatedMedia", { features: [] });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      }

      stepLog("a tap on the other session opens its thread");
      const asked = `document.querySelector('.ag .peer:not(.in):not(.lt) .xh .ln')`;
      await app.until(`(() => { const l = ${asked}; if (l) return l.scrollIntoView({ block: 'center' }), true; const m = document.querySelector('.th .msgs'); if (m) m.scrollTop = 0; return false; })()`, 15_000);
      await app.run(`${asked}.click()`);
      await app.until(`document.querySelector('#th-title')?.textContent?.includes('Gateway and ledger')`, 15_000);

      stepLog("a project's Discussion draws them the same way");
      const proj = rows(app.hub, "project").find((p) => p.id && !p.archived)?.id;
      assert.ok(proj, "a seeded project");
      const DD = await make({ project: proj, title: "Wire-up discussion" });
      const discPieces = [
        { seq: 900301, at, block: 900301, turn: { mark: "started", harness: "codex", model: "gpt-6-sol" } },
        piece(900302, at + 1000, 900302, { kind: "text", text: "A second opinion first." }),
        piece(900303, at + 2000, 900303, { ...CONSULT, consult_id: "cst_99aa11bb22cc33dd", state: "failed", error: "model overloaded, try again soon.", duration_ms: 3000 }),
        piece(900304, at + 3000, 900304, { ...ASK, ask_id: "pask_disc", state: "timed_out", answered_at: at + 302_000 }, true),
        { seq: 900305, at: at + 4000, block: 900305, turn: { mark: "ended", outcome: "done" } },
      ];
      await app.run(`(window.__inject[${J(DD)}] = ${J(discPieces)}, true)`);
      await app.run(`__pill.go({ project: ${J(proj)}, screen: { kind: "thread", id: ${J(DD)} } })`);
      await app.until(`!!document.querySelector('.ag .cns[data-state="failed"]') && !!document.querySelector('.ag .peer[data-state="timed_out"]')`, 20_000);
      assert.deepEqual(await app.run(`(() => ({ why: document.querySelector('.ag .cns .cns-e')?.textContent, gave: document.querySelector('.ag .peer .xa.q span')?.textContent }))()`), {
        why: "GPT-6.1 Sol could not answer. The model is busy right now",
        gave: "No answer in 5 min. Went on without it",
      });
      for (const mode of ["ink", "paper"]) {
        await app.run(`(() => { document.documentElement.dataset.mode = ${J(mode)}; document.querySelector('.pd')?.setAttribute('data-mode', ${J(mode)}); return true; })()`);
        await new Promise((r) => setTimeout(r, 150));
        const floors = await app.run(FLOORS);
        assert.deepEqual(floors, CLEAN, `discussion ${width} ${mode}: ${J(floors)}`);
        await shoot(app, `${width}-${mode}-discussion`);
      }

      const errors = app.said.filter((s) => s.level === "error");
      assert.deepEqual(errors, [], `no console errors: ${J(errors)}`);
    } finally {
      await app.close();
    }
  });
}
