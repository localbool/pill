// A note made on one of the many things an ask brings says which one it is on (itm_01MAET6T06WR340JJYKXYBPGEE): its
// kind and its place among all the ask brings as the asker gave them, counted from 1 (`Picture #39`), and its own name
// when it has one (`Picture #39 (Delivery Matrix, Phone Detail)`), never its attachment id. Alone, it reads as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const src = (p) => readFileSync(resolve(SRC, p), "utf8");

const k = await load("asks/attachmentKind");
const T = await load("files/threadFile", {
  "../sync": "const the = () => ({ row: () => null }), read = () => null;",
  "../deliverables/overlayStore": "const openDeliverableOverlay = () => {};",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../md/imageRef": "const SVG = 'image/svg+xml', SVG_MOST = 4 << 20, dropUrl = () => {}, fileUrl = () => '';",
  "../route": "const go = () => {}, place = () => ({ project: null, screen: { kind: 'none' } }), onLeave = () => () => {};",
  "../kit/Toast": "const toast = () => {}, dismissToast = () => {};",
  "../thread/besideStore": "const openBeside = () => {};",
  "./heicDecode": "const decodeHeic = async () => null;",
});
const [B, A] = await loadMany(["deliverables/noteSinkBridge", "asks/askNotes"], {
  "../attach/batch": "const notesFor = () => [], addNote = () => 'dn0', changeNote = () => {}, dropNote = () => {};",
  "../asks/pageCache": "const notesOf = () => [];",
  "../asks/pageNotes": "const shownOf = () => [], addPageNote = async () => null, dismissPageNote = async () => null;",
});

const pic = (i) => ({ kind: "picture", at: `pill-att://att_01MAENHYNPSTFCR2P6RMHBX${String(i).padStart(3, "0")}`.slice(0, 41) });
const THIRTY_NINE = Array.from({ length: 39 }, (_, i) => pic(i));

test("each thing an ask brings has its place among them all, counted from 1", () => {
  const keys = k.attachmentKeys(THIRTY_NINE);
  assert.deepEqual(keys.map((x) => x.n), Array.from({ length: 39 }, (_, i) => i + 1));
  assert.equal(keys[38].item, THIRTY_NINE[38]);
  // The same picture twice keeps its own place each time, as its own key.
  const twice = k.attachmentKeys([pic(1), pic(1)]);
  assert.deepEqual(twice.map((x) => x.n), [1, 2]);
  assert.notEqual(twice[0].key, twice[1].key);
});

test("a note's name says which of many it is on: by place, and by its own name when it has one", () => {
  // The ask of the report: 39 untitled pictures kept by the hub.
  assert.equal(k.attachmentNoteName(THIRTY_NINE[38], 39, 39), "Picture #39");
  assert.equal(k.attachmentNoteName({ ...THIRTY_NINE[38], title: "Delivery Matrix, Phone Detail" }, 39, 39), "Picture #39 (Delivery Matrix, Phone Detail)");
  assert.equal(k.attachmentNoteName({ kind: "file", at: "shots/views/delivery-phone.png" }, 3, 5), "Picture #3 (delivery-phone.png)");
  assert.equal(k.attachmentNoteName({ kind: "file", at: "docs/brief.pdf" }, 2, 4), "PDF #2 (brief.pdf)");
  assert.equal(k.attachmentNoteName({ kind: "file", at: "out/launch.mov" }, 4, 4), "Clip #4 (launch.mov)");
  assert.equal(k.attachmentNoteName({ kind: "file", at: "pill-att://att_01M98Y1Y9GG2TKC4C0RK5FWGDM" }, 2, 2), "File #2");
  // Never an id or a hash, whatever it is kept as.
  for (const n of [1, 17, 39]) assert.doesNotMatch(k.attachmentNoteName(THIRTY_NINE[n - 1], n, 39), /att_|sha256|pill-att/);
  // Alone, it is called as it shows: no number to tell it from others.
  assert.equal(k.attachmentNoteName(THIRTY_NINE[0], 1, 1), "Picture");
  assert.equal(k.attachmentNoteName({ kind: "file", at: "docs/brief.pdf" }, 1, 1), "brief.pdf");
});

test("an ask's notes on one picture are named by it, and the answer's words say which one", () => {
  const at = THIRTY_NINE[38].at;
  const sink = T.noteSinkOf({ kind: "ask", ask: "ask_1", part: "p1", noteAs: "Picture #39" }, at, "Picture");
  assert.deepEqual(sink, { kind: "ask", ask: "ask_1", part: "p1", subjectName: at, title: "Picture #39" });
  // With no name of its own given, as before.
  assert.deepEqual(T.noteSinkOf({ kind: "ask", ask: "ask_1", part: "p1" }, at, "Picture"), { kind: "ask", ask: "ask_1", part: "p1", subjectName: at, title: "Picture" });

  const store = B.noteStoreOf(sink);
  store.add({ on: "image", name: at, shape: { shape: "box", x: 0.22, y: 0.54, w: 0.37, h: 0.04 } }, "Text sizing is not uniform", sink.title);
  store.add({ on: "image", name: at, shape: { shape: "box", x: 0, y: 0, w: 1, h: 1 } }, "Too dense", sink.title);
  assert.equal(
    A.askNotesText(A.askNotesFor("ask_1", "p1")),
    "2 notes on what the ask brings:\n" +
      "1. Picture #39, a box from 22% across, 54% down, 37% wide and 4% high: Text sizing is not uniform\n" +
      "2. Picture #39, the whole picture: Too dense",
  );
  A.clearAskNotes("ask_1", "p1");

  const titled = T.noteSinkOf({ kind: "ask", ask: "ask_2", part: "p1", noteAs: "Picture #39 (Delivery Matrix, Phone Detail)" }, at, "Delivery Matrix, Phone Detail");
  B.noteStoreOf(titled).add({ on: "image", name: at, shape: { shape: "pin", x: 0.5, y: 0.25 } }, "Too dark", titled.title);
  assert.equal(A.askNotesText(A.askNotesFor("ask_2", "p1")), "A note on what the ask brings:\n1. Picture #39 (Delivery Matrix, Phone Detail), a pin at 50% across, 25% down: Too dark");
  A.clearAskNotes("ask_2", "p1");
});

test("every list of what an ask brings gives each its place and the count", () => {
  const att = src("asks/AskAttached.tsx");
  assert.match(att, /to=\{notesToOne\(props\.to, t\(\)\.item, t\(\)\.n, props\.items\.length\)\}/, "the card's strip");
  assert.match(att, /const to = \(\) => notesToOne\(props\.to, props\.item, props\.n, props\.of\)/, "each row read in full");
  assert.doesNotMatch(att.slice(att.indexOf("export function Evidence"), att.indexOf("function PageEvidence")), /props\.to\b(?!, props\.item)/, "a row's notes never go by the bare `to`");
  assert.match(src("asks/Ledger.tsx"), /n=\{e\(\)\.n\} of=\{attached\(\)\.length\}/);
});
