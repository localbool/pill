// A note on a page an ask brings, added or dismissed at once (Wave Instant-Client, waves/active #33256, part 4): drawn
// in the page's notes and its count of open notes (which turns the ask's main button into Send notes (N)) in the same
// call that sends it, before the hub answers; taken, it stays drawn until a read as of the hub's answer has it, never
// twice; refused, it is taken off and why is said in plain words. A note the hub has not named yet cannot be dismissed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// The browser's Solid (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);

/** Each command sent, its answer held until the test settles it. */
const sent = [];
/** What the hub's page read says, by page. */
const pages = new Map();
globalThis.__pn = {
  link: () => 0,
  the: () => ({ page: (page) => Promise.resolve(structuredClone(pages.get(page))) }),
  send: (name, args) => {
    let settle;
    const answer = new Promise((res, rej) => (settle = { res, rej }));
    sent.push({ name, args, ...settle });
    return { id: `cmd_${sent.length}`, answer };
  },
};
const [C, N] = await loadMany(["asks/pageCache", "asks/pageNotes"], {
  "solid-js": `import { createEffect, createMemo, createSignal, onCleanup, untrack } from ${JSON.stringify(SOLID)};`,
  "../sync": "const link = () => globalThis.__pn.link(), the = () => globalThis.__pn.the(), send = (n, a) => globalThis.__pn.send(n, a);",
});

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 10) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}
const note = (id, extra = {}) => ({ id, page: "pag_1", version: 1, anchor: "", kind: "text", body: `Note ${id}`, state: "open", created_rev: 5, ...extra });
const read = (rev, notes) => ({ rev, page: { id: "pag_1", title: "Plan", versions: [{ number: 1 }] }, version: 1, content: "<p>Plan</p>", notes, open_notes: notes.filter((n) => n.state === "open").length });
/** What the screens read now: the page's open notes and its notes' ids and states. */
const now = () => {
  solid.flush();
  return { open: C.openNotesOf("pag_1"), notes: C.notesOf("pag_1").map((n) => `${n.id.startsWith("pending-note-") ? "pending" : n.id}:${n.state}`) };
};

test("a note added is drawn and counted before the hub answers; refused, it goes and why is said", async () => {
  pages.set("pag_1", read(10, [note("not_a")]));
  await C.readPage("pag_1");
  await settle();
  assert.deepEqual(now(), { open: 1, notes: ["not_a:open"] });

  const going = N.addPageNote("pag_1", 1, null, "Shorter, please.", false);
  // In the same call: drawn, counted (Send notes (2)), and sent.
  assert.deepEqual(now(), { open: 2, notes: ["not_a:open", "pending:open"] }, "drawn and counted at once");
  assert.equal(sent.at(-1).name, "note.add");
  assert.deepEqual(sent.at(-1).args, { page: "pag_1", version: 1, kind: "text", anchor: "", body: "Shorter, please." });
  const pending = C.notesOf("pag_1").find((n) => n.id.startsWith("pending-note-"));
  assert.equal(C.isPendingNote(pending.id), true, "not named by the hub yet");
  assert.equal(await N.dismissPageNote("pag_1", pending.id), N.STILL_ADDING(), "nothing to dismiss yet");
  assert.equal(sent.at(-1).name, "note.add", "and nothing sent for it");

  sent.at(-1).res({ ok: false, reason: "a page holds at most 50 open notes", rejected: {} });
  assert.equal(await going, "This deliverable has too many open notes. Dismiss some first.");
  assert.deepEqual(now(), { open: 1, notes: ["not_a:open"] }, "refused: taken off");
});

test("a note added and taken stays drawn until a read as of the hub's answer has it, never twice", async () => {
  pages.set("pag_1", read(10, [note("not_a")]));
  C.refreshPage("pag_1");
  await settle();
  const going = N.addPageNote("pag_1", 1, null, "Add a date.", false);
  assert.equal(now().open, 2);
  // The hub took it at revision 12 and named it; the read that follows is still as of revision 11 (a slow replica).
  pages.set("pag_1", read(11, [note("not_a")]));
  sent.at(-1).res({ id: "cmd", ok: true, rev: 12, output: { kind: "created", row: { kind: "note", id: "not_b" } } });
  assert.equal(await going, null);
  await settle();
  assert.deepEqual(now(), { open: 2, notes: ["not_a:open", "not_b:open"] }, "named, still drawn over an older read");
  // A read as of the answer has it: drawn from the read, once.
  pages.set("pag_1", read(12, [note("not_a"), note("not_b", { created_rev: 12, body: "Add a date." })]));
  C.refreshPage("pag_1");
  await settle();
  assert.deepEqual(now(), { open: 2, notes: ["not_a:open", "not_b:open"] }, "once, from the read");
});

test("a note dismissed is drawn dismissed and the count drops at once; refused, it is open again", async () => {
  pages.set("pag_1", read(20, [note("not_a"), note("not_b")]));
  C.refreshPage("pag_1");
  await settle();
  assert.equal(now().open, 2);

  const refused = N.dismissPageNote("pag_1", "not_a");
  assert.deepEqual(now(), { open: 1, notes: ["not_a:dismissed", "not_b:open"] }, "at once");
  assert.deepEqual([sent.at(-1).name, sent.at(-1).args], ["note.address", { note: "not_a", outcome: "dismissed" }]);
  sent.at(-1).res({ ok: false, reason: "no such note", rejected: {} });
  assert.equal(typeof (await refused), "string");
  assert.deepEqual(now(), { open: 2, notes: ["not_a:open", "not_b:open"] }, "refused: open again");

  const taken = N.dismissPageNote("pag_1", "not_b");
  assert.equal(now().open, 1);
  sent.at(-1).res({ ok: true, rev: 21, output: { kind: "done" } });
  assert.equal(await taken, null);
  await settle();
  assert.deepEqual(now(), { open: 1, notes: ["not_a:open", "not_b:dismissed"] }, "kept dismissed while the read is older");
  pages.set("pag_1", read(21, [note("not_a"), note("not_b", { state: "dismissed" })]));
  C.refreshPage("pag_1");
  await settle();
  assert.deepEqual(now(), { open: 1, notes: ["not_a:open", "not_b:dismissed"] }, "the read has it");
});

test("a line that throws on send: the note is taken off and said not added", async () => {
  pages.set("pag_1", read(30, [note("not_a")]));
  C.refreshPage("pag_1");
  await settle();
  const real = globalThis.__pn.send;
  globalThis.__pn.send = () => {
    throw new Error("connection");
  };
  try {
    const why = await N.addPageNote("pag_1", 1, null, "Hello", false);
    assert.equal(typeof why, "string");
    assert.ok(why.length > 0, why);
    assert.deepEqual(now(), { open: 1, notes: ["not_a:open"] });
  } finally {
    globalThis.__pn.send = real;
  }
});

test("an answer waits for a note still on its way: taken, it goes; refused, it says why instead (P2-3)", async () => {
  pages.set("pag_1", read(40, [note("not_a")]));
  C.refreshPage("pag_1");
  await settle();
  assert.equal(N.notesGoing(["pag_1"]), false, "nothing on its way");
  const one = N.addPageNote("pag_1", 1, null, "First", false);
  assert.equal(N.notesGoing(["pag_1"]), true, "on its way");
  assert.equal(N.notesGoing(["pag_other"]), false, "another page's answer waits for nothing");
  let landed = "unsettled";
  const waits = N.notesLanded(["pag_1"]).then((why) => (landed = why));
  await settle();
  assert.equal(landed, "unsettled", "the answer waits");
  sent.at(-1).res({ ok: true, rev: 41, output: { kind: "created", row: { kind: "note", id: "not_f" } } });
  await one;
  await waits;
  assert.equal(landed, null, "taken: the answer goes");
  assert.equal(N.notesGoing(["pag_1"]), false);

  const two = N.addPageNote("pag_1", 1, null, "Second", false);
  const refused = N.notesLanded(["pag_1"]);
  sent.at(-1).res({ ok: false, reason: "a page holds at most 50 open notes", rejected: {} });
  await two;
  assert.equal(await refused, "This deliverable has too many open notes. Dismiss some first.", "refused: the answer says why, never goes");
});

test("a note the hub has named but no read holds yet is dismissed at once too (M4)", async () => {
  pages.set("pag_1", read(50, [note("not_a")]));
  C.refreshPage("pag_1");
  await settle();
  const going = N.addPageNote("pag_1", 1, null, "Named soon", false);
  // Named by the hub at 52; every read since is older.
  pages.set("pag_1", read(51, [note("not_a")]));
  sent.at(-1).res({ ok: true, rev: 52, output: { kind: "created", row: { kind: "note", id: "not_n" } } });
  await going;
  await settle();
  assert.deepEqual(now(), { open: 2, notes: ["not_a:open", "not_n:open"] });
  const dismissing = N.dismissPageNote("pag_1", "not_n");
  assert.deepEqual(now(), { open: 1, notes: ["not_a:open", "not_n:dismissed"] }, "at once, though no read holds it");
  sent.at(-1).res({ ok: true, rev: 53, output: { kind: "done" } });
  assert.equal(await dismissing, null);
});
