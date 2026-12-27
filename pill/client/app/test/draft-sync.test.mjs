// Unsent drafts carried between the member's devices (`draftSync.ts`, C13), over the real drafts and the real wiring
// (`composerSync.ts`), against a hub that keeps them by the record's rules (`composer-sync-world.mjs`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { project, thread, world } from "./composer-sync-world.mjs";

const A = thread(1);
const B = thread(2);
const HOME = "new:home";
const PRJ = `new:${project(1)}`;
const drafting = (w) => w.hub.log.filter((c) => c.name.startsWith("composer_draft."));
const syncNames = (b) => [...b.local.kept.keys()].filter((k) => k.startsWith("pill:draftsync"));

test("not offered: nothing is sent, kept beside the drafts, or said with a message", async () => {
  const w = world();
  const b = w.browser();
  // Snippets offered and drafts not: the two are apart.
  const p = await w.open(b, { features: ["synced_snippets", "composer_superpowers"] });
  p.type(A, "hello");
  await w.pass(5_000);
  assert.deepEqual(p.Y.sentDraft(A), {});
  p.D.transferDraft(HOME, PRJ);
  p.D.clearDraft(A);
  p.type(HOME, "x");
  p.D.transferDraft(HOME, PRJ);
  p.window.dispatchEvent(new Event("blur"));
  p.window.dispatchEvent(new Event("pagehide"));
  await w.pass(5_000);
  assert.deepEqual(w.hub.log, []);
  assert.deepEqual(syncNames(b), []);
  // Nor before the hub has said what it offers.
  const early = await w.open(w.browser(), { online: false });
  early.type(A, "hello");
  assert.deepEqual(early.Y.sentDraft(A), {});
  await w.pass(5_000);
  assert.deepEqual(w.hub.log, []);
});

test("typed words go once, half a second after the last key, whole, and only for the draft that changed", async () => {
  const w = world();
  const b = w.browser();
  const p = await w.open(b);
  for (const words of ["h", "he", "hel", "hello"]) {
    p.type(A, words);
    assert.equal(b.local.getItem(`pill:draft:${A}`), words, "on the device at once");
    await w.pass(300);
  }
  assert.equal(w.hub.log.length, 0);
  await w.pass(250);
  assert.equal(drafting(w).length, 1);
  const { target, words, client_updated_at, origin_device, ...rest } = w.hub.log[0].args;
  assert.deepEqual({ target, words, rest }, { target: A, words: "hello", rest: {} });
  assert.ok(client_updated_at > 0 && origin_device.length <= 64);
  // Nothing said of drafts never written: emptied, thrown away, looked at, moved, or as the page is put away.
  p.type(B, "");
  p.D.clearDraft(B);
  p.D.clearDraft(HOME);
  p.D.keepPart("notes", B, []);
  p.D.transferDraft(HOME, PRJ);
  p.window.dispatchEvent(new Event("blur"));
  p.window.dispatchEvent(new Event("pagehide"));
  await w.pass(5_000);
  // Nor one of a composer the hub knows none of, nor a paste no chip names.
  p.type("ask:ask_01JD0000000000000000000011:p1", "an answer");
  p.type("thr_1", "no id of the hub's");
  p.D.keepPart("pastes", B, [{ id: "sp_1", text: "log", at: 1 }]);
  await w.pass(5_000);
  assert.equal(w.hub.log.length, 1);
  assert.equal(w.hub.draft(A).words, "hello");
  assert.equal(w.hub.draft(B), null);
});

test("told at once: thrown away, the window left, the page hidden or closed, another thread opened", async () => {
  const w = world();
  const p = await w.open(w.browser());
  const soon = async (words, leave) => {
    p.type(A, words);
    leave();
    await w.pass(15);
    assert.equal(w.hub.draft(A)?.words ?? "", words);
    await w.pass(1_000);
  };
  await soon("one", () => p.window.dispatchEvent(new Event("blur")));
  await soon("two", () => p.window.dispatchEvent(new Event("pagehide")));
  await soon("three", () => {
    p.document.visibilityState = "hidden";
    p.document.dispatchEvent(new Event("visibilitychange"));
    p.document.visibilityState = "visible";
  });
  await soon("four", () => p.Y.flushDraftSync(A));
  // Hidden while the last is not answered: what was typed since does not wait for it.
  p.type(A, "five");
  p.Y.flushDraftSync(A);
  p.type(A, "five and six");
  p.window.dispatchEvent(new Event("pagehide"));
  await w.pass(15);
  assert.equal(w.hub.draft(A).words, "five and six");
  await w.pass(1_000);
  const puts = w.hub.named("composer_draft.put").length;
  p.D.clearDraft(A);
  await w.pass(15);
  assert.equal(w.hub.draft(A), null);
  await w.pass(5_000);
  assert.equal(w.hub.named("composer_draft.clear").length, 1);
  assert.equal(w.hub.named("composer_draft.put").length, puts, "never an empty put");
});

test("a draft goes whole to another device, lights its mark there, and back", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  const cites = [{ id: "c1", excerpt: "quoted", comment: "why" }];
  const notes = [{ id: "n1", anchor: { on: "diff", path: "a.rs", line: 3, side: "old" }, text: "this", voice: true, title: "A picture" }];
  const refs = [{ kind: "thread", id: B, title: "Other" }];
  const pastes = [{ id: "sp_a", text: "a\nlong\nlog", at: 5 }];
  one.D.keepPart("pastes", A, [...pastes, { id: "sp_gone", text: "its chip was taken out", at: 6 }]);
  one.type(A, "see [[pill:paste:sp_a]]");
  one.D.keepDictated(A, true);
  one.D.keepPart("cites", A, cites);
  one.D.keepPart("notes", A, notes);
  one.D.keepPart("refs", A, refs);
  one.type(HOME, "a new one");
  one.type(PRJ, "for the project");
  assert.deepEqual(two.D.draftedThreads(), []);
  await w.pass(1_000);
  assert.deepEqual(w.hub.draft(A).notes, [{ id: "n1", note: { anchor: notes[0].anchor, text: "this", voice: true }, title: "A picture" }], "as the hub keeps a note");
  assert.deepEqual(two.D.keptDraft(A), { words: "see [[pill:paste:sp_a]]", dictated: true, cites, notes: [{ id: "n1", anchor: notes[0].anchor, text: "this", voice: true, title: "A picture" }], refs, pastes });
  assert.deepEqual(two.D.draftedThreads(), [A]);
  assert.ok(two.D.hasDraft(HOME) && two.D.hasDraft(PRJ));
  assert.ok(![...two.b.local.kept.keys()].some((k) => k.includes("mem_") && k.startsWith("pill:draft:")), "never under the member's key");
  await w.pass(10_000);
  assert.equal(w.hub.named("composer_draft.put").length, 3, "taken in, never said again");
  two.type(A, "changed there");
  await w.pass(3_000);
  assert.equal(one.words(A), "changed there");
  two.D.clearDraft(A);
  await w.pass(3_000);
  assert.equal(one.D.hasDraft(A), false);
  assert.deepEqual(one.D.draftedThreads(), []);
});

test("sent: the draft is said with the message and goes everywhere, with no clear of its own; one begun since stays", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const twoB = w.browser();
  let two = await w.open(twoB);
  one.type(A, "hello");
  await w.pass(3_000);
  assert.equal(two.words(A), "hello");
  const before = one.b.local.getItem(`pill:draftsync:${A}`);
  two.sends(A);
  const { draft } = (await w.pass(15), w.hub.named("thread.send")[0].args);
  assert.equal(draft.target, A);
  assert.ok(draft.client_updated_at > JSON.parse(before).at);
  two.type(A, "and then");
  await w.pass(3_000);
  assert.equal(w.hub.draft(A).words, "and then");
  assert.equal(one.words(A), "and then");
  two.sends(A);
  await w.pass(10_000);
  assert.equal(one.words(A), "");
  assert.equal(w.hub.draft(A), null);
  assert.equal(w.hub.named("composer_draft.clear").length, 0);
  // Nor is it back after a reload of either.
  await two.close();
  two = await w.open(twoB);
  await w.pass(5_000);
  assert.equal(two.words(A) + one.words(A), "");
  // A new thread's first message lets go of the place it was typed in.
  one.type(HOME, "start this");
  await w.pass(1_000);
  one.sends(HOME, thread(9));
  await w.pass(1_000);
  assert.deepEqual([w.hub.draft(HOME), two.words(HOME), w.hub.named("thread.send").at(-1).args.draft.target], [null, "", HOME]);
});

test("a message refused after its draft went: the words come back, here and there", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  one.type(A, "hello");
  await w.pass(3_000);
  w.hub.refuse = (name) => (name === "thread.send" ? { ok: false, reason: "no" } : null);
  const a = one.sends(A);
  await w.pass(30);
  assert.equal((await a).ok, false);
  one.type(A, "hello");
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(A).words, two.words(A)], ["hello", "hello"]);
  // Refused with nothing put back: the hub is told it went, a moment later.
  one.sends(A);
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(A), two.words(A)], [null, ""]);
});

test("a message that waits on its files: the draft it left goes by itself, at once", async () => {
  const w = world();
  const one = await w.open(w.browser());
  one.type(A, "with a file");
  await w.pass(1_000);
  const { draft } = one.Y.sentDraft(A, { waits: true });
  one.D.keepDraft(A, "");
  await w.pass(30);
  assert.equal(w.hub.draft(A), null);
  one.type(A, "the next one");
  await w.pass(1_000);
  one.send("thread.send", { thread: A, text: "with a file", draft });
  await w.pass(1_000);
  assert.equal(w.hub.draft(A).words, "the next one", "what was typed since stays");
});

test("a clock ahead: the hub's own time for a draft is taken, so another device's later words stand", async () => {
  const w = world();
  const fast = await w.open(w.browser({ skew: 3_600_000 }));
  const two = await w.open(w.browser());
  fast.type(A, "from the fast one");
  await w.pass(3_000);
  const row = w.hub.draft(A);
  assert.equal(JSON.parse(fast.b.local.getItem(`pill:draftsync:${A}`)).at, row.client_updated_at, "clamped by the hub, and taken so");
  assert.ok(row.client_updated_at < w.now() + 300_001);
  two.type(A, "later, from the other");
  await w.pass(3_000);
  assert.equal(fast.words(A), "later, from the other");
  fast.type(A, "and back");
  await w.pass(3_000);
  assert.equal(two.words(A), "and back");
});

test("its own word come back never touches what was typed since", async () => {
  const w = world();
  const p = await w.open(w.browser());
  let written = 0;
  const put = p.b.local.setItem.bind(p.b.local);
  p.b.local.setItem = (k, v) => (k === `pill:draft:${A}` && written++, put(k, v));
  p.type(A, "one");
  await w.pass(505);
  p.type(A, "one two");
  await w.pass(10_000);
  assert.equal(p.words(A), "one two");
  assert.equal(written, 2, "only as it was typed");
  assert.deepEqual(w.hub.named("composer_draft.put").map((c) => c.args.words), ["one", "one two"]);
});

test("one burst typed after a clock ahead let the last draft go: said once more, at once, dated past it", async () => {
  const w = world();
  const phone = await w.open(w.browser({ skew: 20_000 }));
  const laptop = await w.open(w.browser());
  phone.type(A, "hi");
  await w.pass(1_000);
  phone.sends(A);
  await w.pass(5_000);
  laptop.type(A, "a paragraph, and nothing after it");
  await w.pass(600);
  assert.deepEqual(w.hub.named("composer_draft.put").filter((c) => c.from === laptop.name).map((c) => c.why), ["cleared", ""]);
  await w.pass(3_000);
  assert.deepEqual([w.hub.draft(A).words, phone.words(A)], ["a paragraph, and nothing after it", "a paragraph, and nothing after it"]);
  // Once more, and no more than that.
  w.hub.refuse = (name) => (name === "composer_draft.put" ? { ok: true, rev: w.hub.rev, output: { kind: "skipped", reason: "cleared" } } : null);
  laptop.type(B, "another");
  await w.pass(60_000);
  assert.equal(w.hub.named("composer_draft.put").filter((c) => c.args.target === B).length, 2);
});

test("cleared, and what is here was not begun after: with no line, over a draft still shown, or before a reload, it is never said over that", async () => {
  const w = world();
  const phone = await w.open(w.browser({ skew: 20_000 }));
  const b = w.browser();
  let laptop = await w.open(b);
  const C = thread(3);
  const puts = (key) => w.hub.named("composer_draft.put").filter((c) => c.from === laptop.name && c.args.target === key).map((c) => c.why);
  for (const key of [A, B, C]) phone.type(key, "hi");
  await w.pass(3_000);
  // Typed on over the draft, sent from the phone at that moment.
  phone.sends(A);
  laptop.type(A, "hi there");
  laptop.Y.flushDraftSync(A);
  await w.pass(20_000);
  assert.deepEqual([puts(A), laptop.words(A), w.hub.draft(A)], [["cleared"], "hi there", null]);
  // Typed with no line, and only online again after.
  phone.sends(B);
  await w.pass(3_000);
  laptop.offline();
  laptop.type(B, "typed offline");
  await w.pass(1_000);
  await laptop.online();
  await w.pass(20_000);
  assert.deepEqual([puts(B), laptop.words(B), w.hub.draft(B)], [["cleared"], "typed offline", null]);
  // Left by the page before.
  phone.sends(C);
  await w.pass(3_000);
  laptop.type(C, "typed, then closed");
  await laptop.close({ kill: true });
  laptop = await w.open(b);
  await w.pass(20_000);
  assert.deepEqual([puts(C), laptop.words(C), w.hub.draft(C)], [["cleared"], "typed, then closed", null]);
  // What is typed next in any of them goes.
  laptop.type(C, "typed, then closed, then more");
  await w.pass(1_000);
  assert.equal(w.hub.draft(C).words, "typed, then closed, then more");
});

test("cleared, then the line lost and back: what is typed next goes at once, and nothing from before then is said over it", async () => {
  const w = world();
  const phone = await w.open(w.browser({ skew: 20_000 }));
  const laptop = await w.open(w.browser());
  const puts = () => w.hub.named("composer_draft.put").filter((c) => c.from === laptop.name && c.args.target === A).map((c) => c.why);
  phone.type(A, "hi");
  await w.pass(3_000);
  // Typed on over the draft, sent from the phone at that moment: refused.
  phone.sends(A);
  laptop.type(A, "hi there");
  laptop.Y.flushDraftSync(A);
  await w.pass(1_000);
  assert.deepEqual(puts(), ["cleared"]);
  laptop.offline();
  await laptop.online();
  await laptop.behind();
  await w.pass(1_000);
  assert.deepEqual([puts(), w.hub.draft(A)], [["cleared"], null], "not said again for having caught up");
  laptop.type(A, "hi there, once more");
  await w.pass(1_000);
  assert.deepEqual([puts(), w.hub.draft(A)?.words], [["cleared", ""], "hi there, once more"], "taken the first time");
});

test("cleared, then another draft let go while there is no line: what was typed meanwhile is never said over that, what is typed after it is", async () => {
  const w = world();
  const phone = await w.open(w.browser({ skew: 20_000 }));
  const laptop = await w.open(w.browser());
  const puts = () => w.hub.named("composer_draft.put").filter((c) => c.from === laptop.name).map((c) => c.why);
  phone.type(A, "hi");
  await w.pass(3_000);
  phone.sends(A);
  laptop.type(A, "hi there");
  laptop.Y.flushDraftSync(A);
  await w.pass(1_000);
  laptop.offline();
  phone.type(A, "the phone's");
  await w.pass(3_000);
  phone.sends(A);
  laptop.type(A, "typed offline");
  await w.pass(1_000);
  await laptop.online();
  await w.pass(20_000);
  assert.deepEqual([puts(), laptop.words(A), w.hub.draft(A)], [["cleared", "cleared"], "typed offline", null]);
  laptop.offline();
  await laptop.online();
  laptop.type(A, "typed online");
  await w.pass(1_000);
  assert.deepEqual([puts(), w.hub.draft(A)?.words], [["cleared", "cleared", ""], "typed online"]);
});

test("sent as the line drops, and answered `cleared` only once the copy has caught up: what was typed with no line is never said over that", async () => {
  const w = world();
  const phone = await w.open(w.browser({ skew: 20_000 }));
  const laptop = await w.open(w.browser());
  const puts = () => w.hub.named("composer_draft.put").filter((c) => c.from === laptop.name).map((c) => c.why);
  phone.type(A, "hi");
  await w.pass(3_000);
  laptop.latency = 3_000;
  laptop.type(A, "hi there");
  laptop.Y.flushDraftSync(A);
  laptop.offline();
  phone.sends(A);
  laptop.type(A, "typed offline");
  await w.pass(1_000);
  await laptop.online();
  await w.pass(500);
  assert.deepEqual([puts(), laptop.engine.status.caughtUp], [[], true], "caught up, with that one still on its way");
  laptop.latency = 10;
  await w.pass(30_000);
  assert.deepEqual([puts(), w.hub.draft(A), phone.words(A)], [["cleared", "cleared"], null, ""], "the draft sent is not back on the phone");
  assert.equal(laptop.words(A), "typed offline");
  laptop.type(A, "typed online");
  await w.pass(1_000);
  assert.deepEqual([puts(), w.hub.draft(A)?.words], [["cleared", "cleared", ""], "typed online"]);
});

for (const reload of [false, true]) {
  const how = reload ? "loaded again" : "the page open all along";

  test(`the hub put back from a backup: a draft written since, or changed since, is given to it again, one let go since goes again (${how})`, async () => {
    const w = world();
    const b = w.browser();
    let one = await w.open(b);
    const other = await w.open(w.browser());
    one.type(A, "before");
    one.type(PRJ, "to be sent");
    await w.pass(3_000);
    const was = w.hub.backup();
    for (let i = 0; i < 10; i++) (one.type(A, `changed since ${i}`), await w.pass(2_000));
    one.type(B, "written since");
    one.D.clearDraft(PRJ);
    await w.pass(5_000);
    assert.equal(other.words(A), "changed since 9");
    for (const p of [one, other]) p.offline();
    if (reload) await one.close();
    w.hub.restore(was);
    if (reload) one = await w.open(b);
    else await one.online();
    await w.pass(5_000);
    const now = () => [A, B, PRJ].map((key) => w.hub.draft(key)?.words ?? "");
    const here = (p) => [A, B, PRJ].map((key) => p.words(key));
    const all = ["changed since 9", "written since", ""];
    assert.deepEqual([now(), here(one)], [all, all]);
    assert.ok(w.hub.rev < 12, "still behind what was kept here");
    // It goes on from there, past what was kept here too: nothing is blanked, nor given back once more.
    await other.online();
    await w.pass(5_000);
    assert.deepEqual([now(), here(other)], [all, all]);
    const said = w.hub.named("composer_draft.put").length;
    for (let i = 0; i < 30; i++) w.hub.run("composer_draft.put", { target: HOME, words: `${i}`, client_updated_at: w.now() + i });
    await w.pass(5_000);
    assert.deepEqual([now(), here(one), here(other)], [all, all, all]);
    assert.equal(w.hub.named("composer_draft.put").length, said + 30);
    other.type(A, "changed there");
    await w.pass(5_000);
    assert.equal(one.words(A), "changed there");
  });

  test(`the hub put back from a backup, and past what is kept here before this device is back: the later words stand, on either side (${how})`, async () => {
    const w = world();
    const b = w.browser();
    let one = await w.open(b);
    const other = await w.open(w.browser());
    for (const key of [A, B]) one.type(key, "before");
    await w.pass(3_000);
    const was = w.hub.backup();
    for (const key of [A, B]) one.type(key, "changed since");
    await w.pass(5_000);
    for (const p of [one, other]) p.offline();
    if (reload) await one.close();
    w.hub.restore(was);
    // Another device writes one of them again, at a revision before the one kept here; then the hub goes past both.
    const fresh = await w.open(w.browser());
    await w.pass(2_000);
    fresh.type(B, "written there after");
    await w.pass(2_000);
    for (let i = 0; i < 30; i++) w.hub.run("composer_draft.put", { target: HOME, words: `${i}`, client_updated_at: w.now() + i });
    if (reload) one = await w.open(b);
    else await one.online();
    await w.pass(10_000);
    const now = () => [A, B].map((key) => w.hub.draft(key)?.words);
    assert.deepEqual([now(), [one.words(A), one.words(B)]], [["changed since", "written there after"], ["changed since", "written there after"]]);
    one.type(B, "and typed on here");
    await w.pass(5_000);
    assert.deepEqual([now(), fresh.words(A), fresh.words(B)], [["changed since", "and typed on here"], "changed since", "and typed on here"]);
  });

  test(`the hub put back from a backup: another device's later write stands though its revision is before the one kept here (${how})`, async () => {
    const w = world();
    const b = w.browser();
    let one = await w.open(b);
    one.type(A, "before");
    await w.pass(3_000);
    const was = w.hub.backup();
    for (let i = 0; i < 10; i++) (one.type(A, `changed since ${i}`), await w.pass(2_000));
    one.offline();
    if (reload) await one.close();
    w.hub.restore(was);
    const fresh = await w.open(w.browser());
    await w.pass(2_000);
    fresh.type(A, "written there after");
    await w.pass(2_000);
    if (reload) one = await w.open(b);
    else await one.online();
    await w.pass(5_000);
    assert.deepEqual([w.hub.draft(A).words, one.words(A), fresh.words(A)], Array(3).fill("written there after"));
  });

  for (const later of ["there", "here"]) test(`the hub put back from a backup, and come to the very revision kept here with another device's words: the later stand, those written ${later} (${how})`, async () => {
    const w = world();
    const b = w.browser();
    let one = await w.open(b);
    one.type(A, "before");
    await w.pass(3_000);
    const was = w.hub.backup();
    one.type(A, "changed since");
    await w.pass(3_000);
    one.offline();
    if (reload) await one.close();
    w.hub.restore(was);
    // A clock behind dates its words just past those they were written over: before the ones kept here.
    const fresh = await w.open(w.browser({ skew: later === "there" ? 0 : -600_000 }));
    fresh.type(A, "written there after");
    await w.pass(2_000);
    const kept = JSON.parse(b.local.getItem(`pill:draftsync:${A}`));
    assert.equal(w.hub.draft(A).rev, kept.rev, "the same revision");
    assert.equal(w.hub.draft(A).client_updated_at > kept.at, later === "there");
    if (reload) one = await w.open(b);
    else await one.online();
    await w.pass(5_000);
    assert.deepEqual([w.hub.draft(A).words, one.words(A), fresh.words(A)], Array(3).fill(later === "there" ? "written there after" : "changed since"));
  });
}

test("a clock ahead, and the line lost before its own word came back: caught up, the hub's time for it is taken, and it is not said again", async () => {
  const w = world();
  const b = w.browser({ skew: 600_000 });
  const one = await w.open(b);
  const kept = () => JSON.parse(b.local.getItem(`pill:draftsync:${A}`));
  one.type(A, "hello");
  one.Y.flushDraftSync(A);
  // Answered, its row not told yet.
  await w.pass(20);
  one.offline();
  const row = w.hub.draft(A);
  assert.equal(kept().rev, row.rev);
  assert.ok(kept().at > row.client_updated_at, "by this screen's clock until then");
  await one.online();
  await w.pass(5_000);
  assert.deepEqual([kept().at, kept().rev, one.words(A)], [row.client_updated_at, row.rev, "hello"]);
  assert.equal(w.hub.named("composer_draft.put").length, 1);
});

test("a tab whose catch-up is slow still shows a draft another tab saw go: no backup put back, and nothing is let go of again", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const tab = await w.open(b, { writer: false });
  const other = await w.open(w.browser());
  other.type(A, "written there");
  await w.pass(5_000);
  assert.deepEqual([one.words(A), tab.words(A)], ["written there", "written there"]);
  tab.offline();
  // Its catch-up is of the hub as it is now; what goes meanwhile comes after.
  await tab.online(undefined, { lag: 5_000 });
  const { rev } = w.hub.draft(A);
  other.D.clearDraft(A);
  await w.pass(3_000);
  const kept = JSON.parse(b.local.getItem(`pill:draftsync:${A}`));
  assert.deepEqual([kept.print, kept.rev, one.words(A)], ["", rev, ""], "let go, at the revision it was last seen at");
  const said = drafting(w).length;
  await w.pass(10_000);
  assert.deepEqual(drafting(w).slice(said).map((c) => [c.from, c.name]), []);
  other.type(A, "another");
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(A)?.words, one.words(A), tab.words(A)], Array(3).fill("another"));
});

test("a clock far ahead, and the line lost as the hub took the message: another device's draft from after it stands", async () => {
  const w = world();
  const one = await w.open(w.browser({ skew: 600_000 }));
  const two = await w.open(w.browser());
  one.type(A, "hello");
  await w.pass(5_000);
  assert.equal(two.words(A), "hello");
  one.sends(A);
  // The message is answered, what it made of the draft not told yet.
  await w.pass(20);
  const took = w.hub.rev;
  one.offline();
  await w.pass(1_000);
  two.type(A, "from after it");
  await w.pass(5_000);
  assert.ok(w.hub.draft(A).rev > took);
  await one.online();
  await w.pass(10_000);
  assert.deepEqual([w.hub.draft(A)?.words, one.words(A), two.words(A)], Array(3).fill("from after it"));
  assert.equal(w.hub.named("composer_draft.clear").length, 0);
});

test("the hub put back from a backup right after a message was sent: another device's draft there is not held back until the hub comes to where it took that", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const was = w.hub.backup();
  for (let i = 0; i < 10; i++) (one.type(A, `hello ${i}`), await w.pass(1_000));
  one.sends(A);
  // The message is answered, what it made of the draft not told yet.
  await w.pass(20);
  const took = w.hub.rev;
  one.offline();
  w.hub.restore(was);
  const fresh = await w.open(w.browser());
  fresh.type(A, "written there after");
  await w.pass(1_000);
  await one.online();
  await w.pass(5_000);
  assert.ok(w.hub.rev < took, "still behind the message");
  assert.deepEqual([w.hub.draft(A)?.words, one.words(A)], ["written there after", "written there after"]);
});

test("two screens with exact clocks, after one draft dated far ahead: each one typed and sent in turn is on the other", async () => {
  const w = world();
  const pages = [await w.open(w.browser()), await w.open(w.browser())];
  const phone = await w.open(w.browser({ skew: 20_000 }));
  phone.type(A, "hi");
  await w.pass(1_000);
  phone.sends(A);
  await w.pass(2_000);
  for (let i = 0; i < 20; i++) {
    const [here, there] = i % 2 ? pages : [...pages].reverse();
    here.type(A, `burst ${i}`);
    await w.pass(2_500);
    assert.deepEqual([w.hub.draft(A)?.words, there.words(A)], [`burst ${i}`, `burst ${i}`]);
    here.sends(A);
    await w.pass(i % 3 ? 27_500 : 2_000);
    assert.deepEqual([w.hub.draft(A), there.words(A)], [null, ""]);
  }
  assert.equal(w.hub.log.filter((c) => c.why === "cleared").length, 1, "the first alone, after the clock that was ahead");
});

test("cleared by a clock ahead: the words stay here, are not said again, and what is typed next is dated past it", async () => {
  const w = world();
  const fast = await w.open(w.browser({ skew: 240_000 }));
  const p = await w.open(w.browser());
  fast.type(A, "x");
  await w.pass(1_000);
  fast.sends(A);
  await w.pass(100);
  // Its page has not heard of the draft's clock, and the words were typed before it had a line.
  p.b.local.removeItem(`pill:draftsync:${A}`);
  await p.close();
  const late = await w.open(p.b, { online: false });
  late.type(A, "typed after");
  await w.pass(1_000);
  await late.online();
  await w.pass(20_000);
  const puts = () => w.hub.named("composer_draft.put").filter((c) => c.from === late.name);
  assert.equal(puts().length, 1, "`cleared`: never tried again as it is");
  assert.equal(w.hub.draft(A), null);
  assert.equal(late.words(A), "typed after", "and never lost here");
  late.type(A, "typed after that");
  const at = w.now();
  await w.pass(5_000);
  assert.equal(puts().length, 2);
  assert.ok(puts()[1].args.client_updated_at >= at + 305_000);
  assert.equal(w.hub.draft(A).words, "typed after that");
  assert.ok(w.hub.draft(A).client_updated_at <= w.now() + 300_000);
  assert.equal(fast.words(A), "typed after that");
  // The same words typed over again are new ones too.
  w.hub.run("composer_draft.clear", { target: A, client_updated_at: w.now() + 300_000 });
  await w.pass(3_000);
  assert.equal(late.words(A), "");
  late.type(A, "ok");
  await w.pass(1_000);
  assert.equal(w.hub.draft(A).words, "ok");
});

test("stale: another device wrote later, and its words are waited for, never written over", async () => {
  const w = world();
  const one = await w.open(w.browser());
  w.hub.run("composer_draft.put", { target: A, words: "later", client_updated_at: w.now() + 2_000, origin_device: "elsewhere" });
  // Typed before that row came.
  one.type(A, "earlier");
  one.Y.flushDraftSync(A);
  await w.pass(5_000);
  assert.equal(w.hub.draft(A).words, "later");
  assert.equal(one.words(A), "later");
  assert.equal(w.hub.named("composer_draft.put").length, 2);
});

test("with no line: what was typed goes as it is back, unless it was written later elsewhere; what was thrown away stays so", async () => {
  const w = world();
  const oneB = w.browser();
  let one = await w.open(oneB);
  const two = await w.open(w.browser());
  const [C, D, E] = [thread(3), thread(4), thread(5)];
  for (const key of [A, B, C, D, E]) one.type(key, "first");
  await w.pass(3_000);
  one.offline();
  await w.pass(1_000);
  one.type(A, "typed offline");
  one.D.clearDraft(B);
  one.type(C, "older");
  one.D.clearDraft(E);
  await w.pass(1_000);
  assert.equal(drafting(w).length, 5, "nothing is said with no line");
  two.type(C, "newer");
  two.D.clearDraft(D);
  two.type(E, "still wanted");
  await w.pass(3_000);
  // A reload with no line between: the drafts say what changed by themselves.
  await one.close();
  one = await w.open(oneB, { online: false });
  await w.pass(1_000);
  await one.online();
  await w.pass(5_000);
  const each = (p) => [A, B, C, D, E].map((key) => p.words(key));
  assert.deepEqual(each(one), ["typed offline", "", "newer", "", "still wanted"]);
  assert.deepEqual(each(two), each(one));
  const said = drafting(w).length;
  one.offline();
  await one.online();
  await w.pass(5_000);
  assert.equal(drafting(w).length, said, "alike: nothing more to say");
});

test("sent with no line: the message takes its draft as it goes, and nothing brings it back", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  one.type(A, "hello");
  await w.pass(3_000);
  one.offline();
  one.sends(A);
  await w.pass(60_000);
  assert.equal(two.words(A), "hello");
  await one.online();
  await w.pass(10_000);
  assert.deepEqual([w.hub.draft(A), one.words(A), two.words(A)], [null, "", ""]);
});

test("drafts from before the hub kept any go to it once; one thrown away here before then is no word on another device's", async () => {
  const w = world();
  const b = w.browser();
  let p = await w.open(b, { features: [] });
  p.type(A, "kept here only");
  p.type(B, "thrown away");
  p.D.clearDraft(B);
  await w.pass(1_000);
  w.hub.run("composer_draft.put", { target: B, words: "another's", client_updated_at: w.now() - 60_000, origin_device: "elsewhere" });
  p.offline();
  await p.online(["synced_drafts"]);
  await w.pass(5_000);
  assert.equal(w.hub.draft(A).words, "kept here only");
  assert.equal(p.words(B), "another's");
  // The very words thrown away here are: an older copy of this device's store never brings them back.
  const c = thread(6);
  p.offline();
  await p.online([]);
  p.type(c, "gone");
  p.D.clearDraft(c);
  w.hub.run("composer_draft.put", { target: c, words: "gone", client_updated_at: w.now() - 60_000, origin_device: "elsewhere" });
  p.offline();
  await p.online(["synced_drafts"]);
  await w.pass(5_000);
  assert.deepEqual([p.words(c), w.hub.draft(c)], ["", null]);
});

test("the sync not here yet, just after a launch: words typed meanwhile go over a draft another device left, which this page never showed; older ones, or none, give way to it", async () => {
  const w = world();
  const [C, D] = [thread(3), thread(4)];
  const b = w.browser();
  const before = await w.open(b, { late: true });
  before.type(C, "older");
  await w.pass(1_000);
  await before.close();
  const two = await w.open(w.browser());
  for (const key of [A, B, C]) two.type(key, "left there");
  await w.pass(3_000);

  const one = await w.open(b, { late: true });
  one.type(A, "typed here");
  one.type(D, "only here");
  await w.pass(1_000);
  const each = (p) => [A, B, C, D].map((key) => p.words(key));
  assert.deepEqual(each(one), ["typed here", "", "older", "only here"], "the line open and its copy whole, the hub's drafts are not known here yet");
  assert.equal(w.hub.draft(A).words, "left there");
  assert.ok(w.hub.log.every((c) => c.from === two.name), "nor is it told anything");

  await one.startSync();
  await w.pass(5_000);
  assert.deepEqual(each(one), ["typed here", "left there", "left there", "only here"]);
  assert.deepEqual(each(two), each(one));
  assert.deepEqual([A, B, C, D].map((key) => w.hub.draft(key).words), each(one));
  const said = drafting(w).length;
  await w.pass(60_000);
  assert.equal(drafting(w).length, said, "alike: nothing more to say");
});

test("a word being composed or keys just typed: another device's words wait, and what is typed after them stands", async () => {
  const w = world();
  const p = await w.open(w.browser());
  p.type(A, "mine");
  await w.pass(3_000);
  let composing = true;
  const off = p.Y.holdDraftSync((key) => key === A && composing);
  const from = (words) => w.hub.run("composer_draft.put", { target: A, words, client_updated_at: w.now(), origin_device: "elsewhere" });
  from("theirs");
  await w.pass(10_000);
  assert.equal(p.words(A), "mine", "never under a word being composed");
  composing = false;
  await w.pass(600);
  assert.equal(p.words(A), "theirs");
  // Typed just now: only once 1.5 s went by with no key.
  p.type(A, "mine again");
  await w.pass(1_000);
  from("theirs again");
  await w.pass(300);
  assert.equal(p.words(A), "mine again");
  await w.pass(1_500);
  assert.equal(p.words(A), "theirs again");
  // Typed on over them: later, so they stand.
  p.type(A, "x");
  await w.pass(1_000);
  from("lost");
  await w.pass(100);
  p.type(A, "x and on");
  await w.pass(5_000);
  assert.deepEqual([p.words(A), w.hub.draft(A).words], ["x and on", "x and on"]);
  // Thrown away elsewhere, the same.
  composing = true;
  w.hub.run("composer_draft.clear", { target: A, client_updated_at: w.now() });
  await w.pass(5_000);
  assert.equal(p.words(A), "x and on");
  composing = false;
  await w.pass(1_000);
  assert.equal(p.words(A), "");
  off();
});

test("two tabs of one browser: the one typed in tells the hub, and neither writes an older word over the other's", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const two = await w.open(b, { writer: false });
  let words = "";
  for (let i = 0; i < 40; i++) {
    one.type(A, (words += "ab "));
    await w.pass(i % 7 === 0 ? 700 : 120);
    assert.equal(b.local.getItem(`pill:draft:${A}`), words);
  }
  await w.pass(10_000);
  assert.deepEqual([one.words(A), two.words(A), w.hub.draft(A).words], [words, words, words]);
  assert.ok(w.hub.named("composer_draft.put").every((c) => c.from === one.name));
  assert.equal(new Set(w.hub.named("composer_draft.put").map((c) => c.args.origin_device)).size, 1);
  two.D.clearDraft(A);
  await w.pass(5_000);
  assert.deepEqual([one.words(A), w.hub.draft(A)], ["", null]);
  one.type(B, "one");
  await w.pass(1_000);
  two.type(B, "two");
  await w.pass(5_000);
  const origins = w.hub.named("composer_draft.put").map((c) => c.args.origin_device);
  assert.notEqual(origins.at(-1), origins[0], "each tab by its own name");
  assert.deepEqual([one.words(B), w.hub.draft(B).words], ["two", "two"]);
});

test("a new thread's draft moved to another place moves on the hub, whole and once", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  one.type(HOME, "start");
  await w.pass(3_000);
  one.type(HOME, "start this");
  assert.equal(one.D.transferDraft(HOME, PRJ), true);
  await w.pass(5_000);
  assert.deepEqual(drafting(w).map((c) => c.name), ["composer_draft.put", "composer_draft.put", "composer_draft.transfer"]);
  assert.deepEqual([w.hub.draft(HOME), w.hub.draft(PRJ).words], [null, "start this"]);
  for (const p of [one, two]) assert.deepEqual([p.words(HOME), p.words(PRJ)], ["", "start this"]);
  // Moved with no line: said as it is, once there is one.
  one.offline();
  assert.equal(one.D.transferDraft(PRJ, HOME), true);
  await one.online();
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(HOME)?.words, w.hub.draft(PRJ), two.words(HOME), two.words(PRJ)], ["start this", null, "start this", ""]);
});

test("more than the hub keeps: it stays on this device, whole, and is not tried again and again", async () => {
  const w = world();
  const p = await w.open(w.browser());
  const long = "é".repeat(40_000);
  p.type(A, long);
  p.type(B, "refs");
  p.D.keepPart("refs", B, Array.from({ length: 33 }, (_, i) => ({ kind: "thread", id: thread(i), title: "" })));
  await w.pass(5_000);
  p.window.dispatchEvent(new Event("blur"));
  await w.pass(5_000);
  assert.equal(w.hub.log.length, 0);
  assert.equal(p.words(A), long);
});

test("as many drafts as the hub keeps: one more stays here, is not said again as it is, and goes as it is typed in once there is room", async () => {
  const w = world();
  for (let i = 0; i < 200; i++) w.hub.run("composer_draft.put", { target: thread(1_000 + i), words: "x", client_updated_at: w.now() });
  const b = w.browser();
  let p = await w.open(b);
  const puts = () => w.hub.named("composer_draft.put").filter((c) => c.from === p.name);
  p.type(HOME, "one more");
  p.type(A, "and another");
  await w.pass(5_000);
  p.window.dispatchEvent(new Event("blur"));
  p.offline();
  await p.online();
  await w.pass(5_000);
  assert.deepEqual(puts().map((c) => /at most 200 drafts/.test(c.why)), [true, true], "each said once: `invalid` stands");
  assert.deepEqual([p.words(HOME), p.words(A)], ["one more", "and another"]);
  for (const n of [1_000, 1_001]) w.hub.run("composer_draft.clear", { target: thread(n), client_updated_at: w.now() });
  p.type(HOME, "one more word");
  await w.pass(5_000);
  assert.deepEqual([puts().length, w.hub.draft(HOME)?.words, w.hub.draft(A)], [3, "one more word", null]);
  // Or as the app is loaded again.
  await p.close();
  p = await w.open(b);
  await w.pass(5_000);
  assert.equal(w.hub.draft(A)?.words, "and another");
});

test("signing out: only this device's copies go, in every tab, and the hub hears nothing", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const tab = await w.open(b, { writer: false });
  const two = await w.open(w.browser());
  one.type(A, "hello");
  await w.pass(3_000);
  one.type(B, "not said yet");
  const said = w.hub.log.length;
  assert.ok(one.listening() > 0);
  one.D.clearAllDrafts();
  one.window.dispatchEvent(new Event("pagehide"));
  await w.pass(10_000);
  assert.equal(w.hub.log.length, said);
  assert.equal(one.listening(), 0, "nothing of the hub's is followed, or kept, any more");
  // Nor is anything put back from what the hub still sends.
  two.type(A, "hello again");
  await w.pass(10_000);
  assert.equal(w.hub.draft(A).words, "hello again");
  assert.deepEqual([...b.local.kept.keys()].filter((k) => /^pill:(draft|cites|notes|refs|pastes|dictated|draftsync)/.test(k) && k !== "pill:drafts:gen" && k !== "pill:drafts:at"), []);
  assert.deepEqual([one.words(A), tab.words(A)], ["", ""]);
  // Signed in again: what the hub has is given back.
  await one.close();
  await tab.close();
  const again = await w.open(b);
  await w.pass(3_000);
  assert.equal(again.words(A), "hello again");
});

for (const journal of [true, false])
  test(`signed out and in again, the draft as it was: nothing is let go of, on the hub or any device (${journal ? "with" : "no"} journal)`, async () => {
    const w = world();
    const b = w.browser({ journal });
    const phone = await w.open(w.browser());
    let one = await w.open(b);
    for (const key of [A, B, HOME]) one.type(key, "hello");
    await w.pass(3_000);
    const before = new Map(b.local.kept);
    const said = drafting(w).length;
    const all = () => [A, B, HOME].flatMap((key) => [w.hub.draft(key)?.words, phone.words(key)]);
    const kept = Array(6).fill("hello");
    const again = async (between = () => {}) => {
      one.D.clearAllDrafts();
      await w.pass(1_000);
      await one.close();
      between();
      one = await w.open(b, { online: false });
    };
    await again();
    await one.online();
    await w.pass(5_000);
    assert.equal(drafting(w).length, said);
    assert.deepEqual([all(), one.words(A)], [kept, "hello"]);
    // Something else typed and thrown away there before the line is back: those words alone were the member's to let go of.
    await again();
    one.type(A, "other words");
    one.D.clearDraft(A);
    one.D.clearDraft(B);
    await w.pass(1_000);
    await one.online();
    await w.pass(5_000);
    assert.deepEqual([all(), one.words(A), one.words(B)], [kept, "hello", "hello"]);
    // An older copy of the device's store put back, from before the sign-out (WebKit): the journal takes the drafts out.
    if (journal) {
      await again(() => (b.local.kept = new Map(before)));
      await one.online();
      await w.pass(5_000);
      assert.deepEqual([all(), one.words(A)], [kept, "hello"]);
    }
    assert.equal(w.hub.named("composer_draft.clear").length, 0);
    // Thrown away since, it is gone everywhere.
    one.D.clearDraft(A);
    await w.pass(5_000);
    assert.deepEqual([w.hub.draft(A), phone.words(A)], [null, ""]);
  });

test("a catch-up that began before the hub took a draft lacks it: the draft stays on screen, in every tab", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const two = await w.open(b, { writer: false });
  const phone = await w.open(w.browser());
  const steady = async (ms) => {
    for (let i = 0; i < ms; i += 100) {
      await w.pass(100);
      assert.deepEqual([one.words(A), two.words(A)], ["the original", "the original"], `${i} ms on`);
    }
  };
  // One's line falls behind, and what it types is taken while the hub sends what it held before.
  one.behind({ lag: 12_000 });
  one.type(A, "the original");
  await steady(20_000);
  // The other tab the same, of what this one told the hub.
  one.D.clearDraft(A);
  await w.pass(3_000);
  two.offline();
  await two.online(undefined, { lag: 12_000 });
  one.type(A, "the original");
  await steady(20_000);
  assert.deepEqual([w.hub.draft(A).words, phone.words(A)], ["the original", "the original"]);
  // Let go of elsewhere, it goes here, though this copy never showed it.
  one.behind({ lag: 5_000 });
  one.type(B, "seen by the phone alone");
  await w.pass(3_000);
  phone.D.clearDraft(B);
  await w.pass(10_000);
  assert.deepEqual([one.words(B), two.words(B), w.hub.draft(B)], ["", "", null]);
});

test("a row late to come, however late, never blanks what the hub took", async () => {
  const w = world();
  const p = await w.open(w.browser());
  p.behind({ lag: 60_000 });
  p.type(A, "hello");
  for (let i = 0; i < 700; i++) {
    await w.pass(100);
    assert.equal(p.words(A), "hello");
  }
  assert.equal(w.hub.named("composer_draft.put").length, 1);
});

test("a status ahead of its rows, by however long: a draft goes by the rows, never by a revision said before them", async () => {
  const w = world();
  const p = await w.open(w.browser());
  const phone = await w.open(w.browser());
  p.rowsLag = 5_000;
  p.type(A, "hello");
  for (let i = 0; i < 100; i++) {
    await w.pass(100);
    assert.equal(p.words(A), "hello", `${i * 100} ms on`);
  }
  // Let go of elsewhere, it goes as the rows say so, and with them.
  phone.D.clearDraft(A);
  await w.pass(4_000);
  assert.equal(p.words(A), "hello");
  await w.pass(1_100);
  assert.equal(p.words(A), "");
  // Said come on with no rows of it (they changed nothing here): what waited for that is looked at then, with no timer.
  p.type(B, "hi");
  await w.pass(3_000);
  assert.equal(p.words(B), "hi");
  p.engine.status.rev = w.hub.rev;
  p.rows(w.hub.rev);
  assert.equal(p.words(B), "", "the copy, come to what the hub took, holds none");
});

test("another device's edit from just before a message was sent is never back in the composer it was sent from", async () => {
  for (const skew of [0, 600_000]) {
    const w = world();
    const one = await w.open(w.browser({ skew }));
    const two = await w.open(w.browser());
    two.type(A, "hi");
    await w.pass(5_000);
    assert.equal(one.words(A), "hi");
    // What it sends takes its time; what is written there comes at once.
    one.latency = 1_000;
    two.type(A, "hi there");
    two.Y.flushDraftSync(A);
    await w.pass(5);
    one.sends(A);
    const known = () => JSON.parse(one.b.local.getItem(`pill:draftsync:${A}`)).at;
    const was = known();
    for (let i = 0; i < 60; i++) {
      await w.pass(100);
      assert.equal(one.words(A), "", `${skew}: ${i * 100} ms on`);
      assert.ok(known() >= was, "nor is an earlier clock taken for the last");
    }
    assert.deepEqual([w.hub.draft(A), two.words(A)], [null, ""]);
    assert.equal(w.hub.named("composer_draft.clear").length, 0);
    // One begun there since is another: it comes here, though this clock is far ahead.
    one.sends(A);
    await w.pass(1_100);
    two.type(A, "a new one");
    await w.pass(6_000);
    assert.deepEqual([w.hub.draft(A)?.words, one.words(A)], ["a new one", "a new one"], `${skew}`);
  }
});

test("a message long on its way, with no line: what comes meanwhile waits for what the hub makes of it", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  one.type(A, "hello");
  await w.pass(3_000);
  one.offline();
  one.sends(A);
  await w.pass(10_000);
  // Written after it was sent, though before the hub heard of that: a later draft, which stands.
  two.type(A, "hello, and more");
  await w.pass(3_000);
  await one.online();
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(A)?.words, one.words(A), two.words(A)], Array(3).fill("hello, and more"));
  assert.equal(w.hub.named("composer_draft.clear").length, 0);
});

test("refused for a reason that may pass: said again once the copy has caught up again; for one that stands, not", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  one.type(A, "to be cleared");
  await w.pass(3_000);
  w.hub.refuse = (name) => (name.startsWith("composer_draft.") ? { ok: false, reason: "the hub is busy", rejected: { why: "full" } } : null);
  one.D.clearDraft(A);
  one.type(B, "to be kept");
  await w.pass(10_000);
  assert.deepEqual([w.hub.draft(A).words, w.hub.draft(B)], ["to be cleared", null]);
  const tried = drafting(w).length;
  await w.pass(60_000);
  assert.equal(drafting(w).length, tried, "not again and again");
  w.hub.refuse = null;
  one.offline();
  await one.online();
  await w.pass(3_000);
  assert.deepEqual([w.hub.draft(A), two.words(A), w.hub.draft(B)?.words, two.words(B)], [null, "", "to be kept", "to be kept"]);
});

test("the tab's own storage cleared is no sign-out: drafts and snippets go on being carried", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const e = Object.assign(new Event("storage"), { key: null, oldValue: null, newValue: null, storageArea: one.session });
  one.window.dispatchEvent(e);
  one.type(A, "still carried");
  one.N.saveSnippet("home", { title: "Ship", slug: "ship", body: "Ship it" });
  await w.pass(3_000);
  assert.equal(w.hub.draft(A)?.words, "still carried");
  assert.equal(w.hub.live().length, 1);
});

test("moved there and back at once, by a clock far ahead: it is where it was moved last, on every device", async () => {
  const w = world();
  const one = await w.open(w.browser({ skew: 3_600_000 }));
  const two = await w.open(w.browser());
  one.type(HOME, "start this");
  await w.pass(3_000);
  one.D.transferDraft(HOME, PRJ);
  one.D.transferDraft(PRJ, HOME);
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(HOME)?.words, w.hub.draft(PRJ), one.words(HOME), two.words(HOME), two.words(PRJ)], ["start this", null, "start this", "start this", ""]);
  // More than the hub had of it, moved onto a composer let go of in the same millisecond.
  one.D.clearDraft(HOME);
  await w.pass(3_000);
  one.type(PRJ, "one");
  await w.pass(3_000);
  one.D.keepPart("refs", PRJ, Array.from({ length: 33 }, (_, i) => ({ kind: "thread", id: thread(i), title: "" })));
  one.D.transferDraft(PRJ, HOME);
  one.D.keepPart("refs", HOME, []);
  one.type(HOME, "one, and more");
  w.at(10, () => w.hub.run("composer_draft.clear", { target: HOME, client_updated_at: w.now() + 900_000 }));
  await w.pass(5_000);
  assert.deepEqual([w.hub.draft(HOME)?.words, two.words(HOME), w.hub.draft(PRJ)], ["one, and more", "one, and more", null]);
});

test("many devices, keys, clocks and lost lines: they come to agree, and every page to what the hub has", async () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  for (let trial = 0; trial < 12; trial++) {
    const w = world();
    const pages = [];
    for (const skew of [0, 90_000, -120_000]) pages.push(await w.open(w.browser({ skew, journal: trial % 3 > 0 })));
    const up = pages.map(() => true);
    for (let i = 0; i < 60; i++) {
      const n = rnd(3);
      const p = pages[n];
      const key = [A, HOME][rnd(2)];
      const act = rnd(10);
      if (act < 5) p.type(key, `${p.words(key)}${i} `);
      else if (act === 5) p.D.clearDraft(key);
      else if (act === 6 && p.words(key)) p.sends(key);
      else if (act === 7 && up[n]) (p.offline(), (up[n] = false));
      else if (act === 8 && !up[n]) (await p.online(undefined, { lag: [0, 2_000][rnd(2)] }), (up[n] = true));
      await w.pass([5, 100, 700, 4_000][rnd(4)]);
    }
    for (const [n, p] of pages.entries()) if (!up[n]) await p.online();
    await w.pass(30_000);
    // A last word from one device, once all have a line: every one has it.
    for (const key of [A, HOME]) pages[rnd(3)].type(key, `the last ${trial}`);
    await w.pass(1_000);
    for (const key of [A, HOME]) if (!w.hub.draft(key)) pages.find((p) => p.words(key).startsWith("the last"))?.type(key, `the last ${trial}.`);
    await w.pass(30_000);
    for (const key of [A, HOME]) {
      assert.match(w.hub.draft(key)?.words ?? "", /^the last/, `trial ${trial}`);
      for (const p of pages) assert.equal(p.words(key), w.hub.draft(key).words, `trial ${trial}`);
    }
    const said = w.hub.log.length;
    await w.pass(60_000);
    assert.equal(w.hub.log.length, said, "and nothing goes back and forth");
  }
});

test("only a composer's own sends say a draft; every other message leaves them alone", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const composer = src("thread/Composer.tsx");
  const sends = [...composer.matchAll(/^.*"thread\.(?:send|steer|send_attached)".*$/gm)].map((m) => m[0]).filter((l) => /send\("/.test(l));
  assert.equal(sends.length, 8);
  for (const line of sends) assert.ok(/\.\.\.sentIn/.test(line) || /\bargs\b|queuedArgs/.test(line), line);
  assert.match(composer, /const args = \{ \.\.\.sendArgs\(thread, words, x\.notes, x\.refs, steer, tagged, inline\), \.\.\.sentIn \};/);
  assert.match(composer, /const args: Record<string, Json> = \{ \.\.\.said\(thread, words\), \.\.\.sentIn \};/);
  assert.match(composer, /const sentIn = editing\(\) \? \{\} : sentDraft\(draftKey\(\)\);/, "never a queued message's edit");
  for (const f of ["viz/HtmlView.tsx", "settings/integrations/api.ts", "cua/CuaAccessPanel.tsx", "voice/PlayAloud.tsx", "deliverables/hubBridge.ts", "thread/MoveTo.tsx", "thread/moveResume.ts", "thread/queuedSteer.ts", "tray/TrayPopover.tsx"]) assert.doesNotMatch(src(f), /sentDraft|draftSync/, f);
});
