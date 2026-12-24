// Notes made in the Deliverable Surface on a file that is no deliverable (an ask's PDF, a thread's picture) land where
// that file's notes always went: an ask's part (`askNotes`), or a thread's draft (`attach/batch`). The bridge maps the
// surface's selectors to the anchors an ask or a message carries and back, lossless for what the surface makes, and
// stands in for the hub's `deliverable.note_*` commands.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const drafts = new Map();
const STUBS = {
  // A page's notes go through the sync client: none are made here.
  "../asks/pageCache": "const notesOf = () => [];",
  "../asks/pageNotes": "const addPageNote = async () => null, dismissPageNote = async () => null, shownOf = (n) => n;",
  "../attach/batch": `
    const __d = (globalThis.__drafts ??= new Map());
    let __n = 0;
    const notesFor = (d) => __d.get(d) ?? [];
    const addNote = (d, anchor, text, voice = false, title) => { const id = "dn" + ++__n; __d.set(d, [...notesFor(d), { id, anchor, text, ...(title ? { title } : {}) }]); return id; };
    const changeNote = (d, id, text) => { if (!text.trim()) return dropNote(d, id); __d.set(d, notesFor(d).map((n) => (n.id === id ? { ...n, text } : n))); };
    const dropNote = (d, id) => __d.set(d, notesFor(d).filter((n) => n.id !== id));
  `,
};
globalThis.__drafts = drafts;
const [B, A, F] = await loadMany(["deliverables/noteSinkBridge", "asks/askNotes", "attach/format"], STUBS);

const ME = { kind: "member", member: "mem_1" };
const ASK = { kind: "ask", ask: "ask_1", part: "p1", subjectName: "reports/q3.pdf", title: "Q3 report" };

test("a page note with a box and a quote goes to the ask's part as a PDF anchor, and comes back as made", async () => {
  const send = B.bridgeSendCommand(ASK);
  const sel = { kind: "page", page_index: 1, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, text_quote: "Net revenue" };
  const out = await send("deliverable.note_add", { deliverable: "file:n:reports/q3.pdf", selector: sel, body: "Check this number" });
  assert.ok(out.note.id);
  const kept = A.askNotesFor("ask_1", "p1");
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0].anchor, { on: "pdf", name: "reports/q3.pdf", page: 2, shape: { shape: "box", x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, quote: "Net revenue" });
  assert.equal(kept[0].title, "Q3 report", "the chip's title, never the path");
  assert.equal(kept[0].text, "Check this number");
  // What the ask's answer says of it: page 2, the box and the quote's page.
  assert.match(A.askNotesText(kept), /Q3 report, page 2, a box from 10% across/);
  const notes = B.bridgedNotes(ASK, { deliverable: "file:x", me: ME });
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0].selector, sel, "drawn back exactly as made");
  assert.equal(notes[0].batch_state, "draft");
  assert.deepEqual(notes[0].author, ME);
  assert.equal(B.noteCount(ASK), 1);
});

test("a note's words change, emptied it is taken off; a discard drops it; a batch send keeps it where it is", async () => {
  const sink = { kind: "ask", ask: "ask_2", part: "p", subjectName: "a.png" };
  const send = B.bridgeSendCommand(sink);
  const { note } = await send("deliverable.note_add", { selector: { kind: "geometry", x: 0.5, y: 0.5, w: 0, h: 0 }, body: "Pin here" });
  assert.deepEqual(A.askNotesFor("ask_2", "p")[0].anchor, { on: "image", name: "a.png", shape: { shape: "pin", x: 0.5, y: 0.5 } });
  await send("deliverable.note_update", { note: note.id, body: "Pinned" });
  assert.equal(A.askNotesFor("ask_2", "p")[0].text, "Pinned");
  await send("deliverable.note_send_batch", { deliverable: "x", notes: [note.id] });
  assert.equal(A.askNotesFor("ask_2", "p").length, 1, "sent with the ask's answer, never from the surface");
  await send("deliverable.note_discard", { note: note.id });
  assert.equal(A.askNotesFor("ask_2", "p").length, 0);
  const second = await send("deliverable.note_add", { selector: { kind: "whole" }, body: "Whole" });
  await send("deliverable.note_update", { note: second.note.id, body: "  " });
  assert.equal(A.askNotesFor("ask_2", "p").length, 0, "emptied, taken off");
  await assert.rejects(send("deliverable.resolve_proposal", {}), /Not available/);
});

test("only the notes on this file are its own: an ask's part holds notes on its other attachments too", async () => {
  A.addAskNote("ask_3", "p", { on: "image", name: "other.png", shape: { shape: "pin", x: 0.1, y: 0.1 } }, "Elsewhere", false);
  A.addAskNote("ask_3", "p", { on: "pdf", name: "doc.pdf", page: 3 }, "Page three", false);
  const sink = { kind: "ask", ask: "ask_3", part: "p", subjectName: "doc.pdf" };
  const notes = B.bridgedNotes(sink, { deliverable: "d", me: ME });
  assert.deepEqual(notes.map((n) => n.body), ["Page three"]);
  assert.deepEqual(notes[0].selector, { kind: "page", page_index: 2 });
});

test("a thread's draft takes notes as a message carries them", async () => {
  const sink = { kind: "draft", thread: "thr_1", subjectName: "clips/demo.mp4" };
  const send = B.bridgeSendCommand(sink);
  await send("deliverable.note_add", { selector: { kind: "time", start_us: 12_345_000 }, body: "Cut here" });
  const d = drafts.get("thr_1");
  assert.deepEqual(d[0].anchor, { on: "media", name: "clips/demo.mp4", at_ms: 12345 });
  assert.equal(B.bridgedNotes(sink, { deliverable: "d", me: ME })[0].body, "Cut here");
});

test("selectors and anchors map both ways for every kind an ask or a draft carries", () => {
  const n = "f.txt";
  assert.deepEqual(B.selectorToAnchor({ kind: "code", path: "src/a.ts", start_line: 3, end_line: 7 }, n), { on: "diff", path: "src/a.ts", line: 3, end_line: 7 });
  assert.deepEqual(B.anchorToSelector({ on: "diff", path: "src/a.ts", line: 3, end_line: 7 }), { kind: "code", path: "src/a.ts", start_line: 3, end_line: 7 });
  assert.deepEqual(B.selectorToAnchor({ kind: "text", exact: "hello" }, n), { on: "element", name: n, selector: "body", quote: "hello" });
  assert.deepEqual(B.anchorToSelector({ on: "element", name: n, selector: "body", quote: "hello" }), { kind: "text", exact: "hello" });
  assert.deepEqual(B.selectorToAnchor({ kind: "whole" }, n), { on: "image", name: n });
  assert.deepEqual(B.anchorToSelector({ on: "image", name: n }), { kind: "whole" });
  // On a picture, the whole of it is a box over all of it: the answer reads "The whole picture", and it comes back whole.
  const whole = B.selectorToAnchor({ kind: "whole" }, "chart.png", true);
  assert.deepEqual(whole, { on: "image", name: "chart.png", shape: { shape: "box", x: 0, y: 0, w: 1, h: 1 } });
  assert.equal(A.whereWords({ id: "x", anchor: whole, text: "t" }), "chart.png, the whole picture");
  assert.deepEqual(B.anchorToSelector(whole), { kind: "whole" });
  assert.deepEqual(B.selectorToAnchor({ kind: "page", page_index: 0 }, n), { on: "pdf", name: n, page: 1 });
  assert.deepEqual(B.anchorToSelector({ on: "pdf", name: n, page: 4, shape: { shape: "pin", x: 0.2, y: 0.3 } }), { kind: "page", page_index: 3 });
  assert.deepEqual(B.anchorToSelector({ on: "image", name: n, shape: { shape: "circle", cx: 0.5, cy: 0.5, r: 0.25 } }), { kind: "geometry", x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  assert.deepEqual(B.anchorToSelector({ on: "media", name: n, at_ms: 1500 }), { kind: "time", start_us: 1_500_000 });
  // Every anchor made is one the hub takes (`Anchor::check`): pages counted from 1, lines from 1, a name given.
  for (const sel of [{ kind: "page", page_index: 0 }, { kind: "code", start_line: 0, end_line: 0 }, { kind: "geometry", x: 1.2, y: -1, w: 0, h: 0 }]) {
    const a = B.selectorToAnchor(sel, n);
    if (a.on === "pdf") assert.ok(a.page >= 1);
    if (a.on === "diff") assert.ok(a.line >= 1 && a.path);
    if (a.on === "image") assert.ok(a.shape.x <= 1 && a.shape.y >= 0);
    assert.ok(F.placeOf(a));
  }
});
