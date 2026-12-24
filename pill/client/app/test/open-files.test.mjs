// What a chip opens, with no page: a file the hub keeps opened with no thread (a new discussion's draft) reads only as
// the member's own and goes to the Deliverable Overlay with nowhere for notes; a recording opens there too; a file still on
// this device (a composer's chip, uploading or not sent yet) opens from its own bytes at once, a phone's photo this
// browser cannot draw falling back to the hub's preview once the hub keeps it, else decoded in the page from its own
// bytes; and a file on a node named in a new discussion is read on that node with no thread.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAY";
const NODE = "nod_01ARZ3NDEKTSV4RRFFQ69G5FB0";
const b64 = (s) => Buffer.from(s).toString("base64");

function browser(drawn) {
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: CHROME }, configurable: true, writable: true });
  globalThis.createImageBitmap = async (blob) => {
    if (!drawn.includes(blob.type)) throw new Error("The source image could not be decoded.");
    return { close() {} };
  };
}

/**
 * The hub keeping `kept` (id to file) and `pictures` (id to preview), and machines holding `files`: every read noted.
 * `decodes`: whether the page's own HEIC decoder finds a picture in what it is given (each noted).
 */
function world({ kept = {}, pictures = {}, files = {}, decodes = false, decodeWith = null } = {}) {
  const asked = [];
  const opened = [];
  const decoded = [];
  globalThis.__beside = {};
  globalThis.__toasts = [];
  globalThis.__dismissed = [];
  globalThis.__open = {
    asked,
    opened,
    decode: async (data, opts) => {
      decoded.push(data);
      if (decodeWith) return decodeWith(data, opts);
      return decodes ? new Blob(["decoded jpeg"], { type: "image/jpeg" }) : null;
    },
    the: () => ({
      row: () => undefined,
      files: async (ask) => {
        asked.push({ files: ask.path, thread: ask.thread ?? null, node: ask.node ?? null });
        const words = files[ask.path];
        // Words come back as words, as a node reads a text file; anything else as bytes.
        if (words === undefined) return { piece: { error: "No such file or directory" } };
        return { piece: /\.(txt|html)$/.test(ask.path) ? { size: words.length, text: words } : { size: words.length, base64: b64(words) } };
      },
    }),
    read: async (name, args) => {
      asked.push({ read: name, attachment: args.attachment, thread: "thread" in args ? args.thread : "none" });
      const k = kept[args.attachment];
      // A file said to be larger than its words (`size`) comes in pieces: only its first is given.
      if (name === "attachment.file" && k) return { bytes_b64: b64(k.words), media_type: k.mime, name: k.name, size: k.size ?? k.words.length, offset: 0, eof: k.size === undefined };
      if (name === "attachment.picture" && pictures[args.attachment]) return { bytes_b64: b64(pictures[args.attachment]), media_type: "image/jpeg" };
      throw new Error("no file is kept under that id");
    },
  };
  return { asked, opened, decoded };
}

const T = await load("files/threadFile", {
  "../sync": "const the = () => globalThis.__open.the(), read = (...a) => globalThis.__open.read(...a);",
  "../deliverables/overlayStore": "const openDeliverableOverlay = (r) => globalThis.__open.opened.push(r);",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../md/imageRef": "const SVG = 'image/svg+xml', SVG_MOST = 4 << 20, dropUrl = () => {}, fileUrl = (bytes, mime) => `data:${mime};${new TextDecoder().decode(bytes)}`;",
  "../route": "const go = (p) => (globalThis.__went ??= []).push(p), place = () => ({ project: null, screen: { kind: 'none' } }), onLeave = (fn) => ((globalThis.__leave ??= []).push(fn), () => {});",
  "../kit/Toast": "const toast = (w) => (globalThis.__toasts ??= []).push(w), dismissToast = (id) => (globalThis.__dismissed ??= []).push(id);",
  "../thread/besideStore": "const openBeside = (t, b) => ((globalThis.__beside ??= {})[t] = b);",
  "./heicDecode": "const decodeHeic = (...a) => globalThis.__open.decode(...a);",
});

/**
 * What the Deliverable Overlay was opened on: its target's kind and the type it is shown as, what its notes are on, and
 * where they go (a thread's draft by its id, an ask's answer, or nowhere).
 */
const seen = (r) =>
  r && {
    target: r.target.kind,
    type: r.target.kind === "local" ? r.target.blob.type : (r.target.mime ?? r.mime ?? null),
    name: r.noteSink?.subjectName ?? r.target.name ?? r.target.path,
    to: !r.noteSink ? null : r.noteSink.kind === "draft" ? r.noteSink.thread : r.noteSink,
  };

test("a kept file opened with no thread is asked for with none, and the overlay takes no notes on it", async () => {
  browser(["image/png"]);
  const { asked, opened } = world({ kept: { [ATT]: { words: "png bytes", mime: "image/png", name: "shot.png" } } });
  await T.openKeptFile(null, ATT, "shot.png", true);
  assert.deepEqual(asked, [{ read: "attachment.file", attachment: ATT, thread: "none" }], "no thread named");
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].target, { kind: "artifact", attachment: ATT, name: "shot.png", mime: "image/png", thread: null }, "the hub's own copy, read by the surface");
  assert.equal(opened[0].noteSink, null, "nowhere for notes: a new discussion's draft is not a thread's");
  // In a thread that takes messages: its notes go on that thread's draft.
  const again = world({ kept: { [ATT]: { words: "png bytes", mime: "image/png", name: "shot.png" } } });
  await T.openKeptFile("thr_1", ATT, "shot.png", true);
  assert.equal(again.asked[0].thread, "thr_1");
  assert.deepEqual(seen(again.opened[0]), { target: "artifact", type: "image/png", name: "shot.png", to: "thr_1" });
  // An ask's answer, when the ask is open: the notes go with it.
  const ask = world({ kept: { [ATT]: { words: "png bytes", mime: "image/png", name: "shot.png" } } });
  await T.openKeptFile("thr_1", ATT, "shot.png", false, { kind: "ask", ask: "ask_1", part: "p1" });
  assert.deepEqual(ask.opened[0].noteSink, { kind: "ask", ask: "ask_1", part: "p1", subjectName: "shot.png" });
  assert.equal(ask.opened[0].context, "ask");
  assert.equal(ask.opened[0].backLabel, "Back to the ask");
});

test("a kept PDF is never read past its first piece: the overlay opens it at once, read by range", async () => {
  browser([]);
  const { asked, opened } = world({ kept: { [ATT]: { words: "%PDF-1.7", mime: "application/pdf", name: "report.pdf", size: 400 << 20 } } });
  await T.openKeptFile("thr_1", ATT, "report.pdf");
  assert.deepEqual(asked.map((a) => a.read), ["attachment.file"], "the first piece alone");
  assert.deepEqual(seen(opened[0]), { target: "artifact", type: "application/pdf", name: "report.pdf", to: "thr_1" });
});

test("a kept recording opens in the overlay, typed; one of an unknown type is named with Download", async () => {
  browser([]);
  const { opened } = world({ kept: { [ATT]: { words: "mp3 bytes", mime: "audio/mpeg", name: "memo.mp3" } } });
  await T.openKeptFile("thr_1", ATT, "memo.mp3", false);
  assert.equal(opened.length, 1);
  assert.deepEqual(seen(opened[0]), { target: "artifact", type: "audio/mpeg", name: "memo.mp3", to: null });
  for (const mime of ["audio/mp4", "audio/x-m4a", "audio/wav", "audio/ogg", "audio/webm", "audio/aac", "audio/flac"]) {
    const w = world({ kept: { [ATT]: { words: "bytes", mime, name: "r" } } });
    await T.openKeptFile("thr_1", ATT, "r", true);
    assert.equal(seen(w.opened[0])?.type, mime, mime);
  }
  const w = world({ kept: { [ATT]: { words: "caf bytes", mime: "audio/x-caf", name: "voice.caf" } } });
  await T.openKeptFile("thr_1", ATT, "voice.caf");
  assert.equal(w.opened.length, 0);
  // No popup (2.5; 19, point 11): beside its thread, in the Deliverable Surface, which names it with Download.
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "artifact", attachment: ATT, name: "voice.caf", thread: "thr_1" });
});

test("a file still on this device opens from its own bytes at once, never asking the hub", async () => {
  browser(["image/png"]);
  const { asked, opened } = world();
  await T.openLocalFile(new File(["png bytes"], "shot.png", { type: "image/png" }), { name: "shot.png", thread: "thr_1", messageable: true });
  assert.deepEqual(asked, [], "nothing read");
  assert.deepEqual(seen(opened[0]), { target: "local", type: "image/png", name: "shot.png", to: "thr_1" });
  // A PDF, a recording and a video too; in a new discussion, with nowhere for notes.
  for (const [name, type, shown] of [
    ["deck.pdf", "application/pdf", "application/pdf"],
    ["memo.m4a", "audio/mp4", "audio/mp4"],
    ["clip.mp4", "video/mp4", "video/mp4"],
    ["memo.mp3", "", "audio/mpeg"],
  ]) {
    const w = world();
    await T.openLocalFile(new File(["bytes"], name, { type }), { name, thread: null });
    assert.deepEqual(seen(w.opened[0]), { target: "local", type: shown, name, to: null }, name);
  }
  // Words, and anything else: beside the thread in the Deliverable Surface, from its own bytes (never a popup).
  world();
  const notes = new File(["# Plan\n- one"], "plan.md", { type: "text/markdown" });
  await T.openLocalFile(notes, { name: "plan.md", thread: "thr_1" });
  let t = globalThis.__beside.thr_1.target;
  assert.deepEqual([t.kind, t.name, t.blob.type, await t.blob.text()], ["local", "plan.md", "text/markdown", "# Plan\n- one"]);
  const zip = new File(["PK"], "a.zip", { type: "application/zip" });
  await T.openLocalFile(zip, { name: "a.zip", thread: "thr_1" });
  t = globalThis.__beside.thr_1.target;
  assert.deepEqual([t.kind, t.name], ["local", "a.zip"]);
});

test("a phone's photo still on this device: drawn where it can be, else the hub's preview once kept, else named", async () => {
  const heic = () => new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  browser(["image/heic", "image/jpeg"]);
  let { asked, opened } = world();
  await T.openLocalFile(heic(), { name: "IMG_0454.HEIC", thread: "thr_1" });
  assert.deepEqual([asked.length, seen(opened[0])?.type], [0, "image/heic"], "drawn from its own bytes");

  browser(["image/jpeg"]);
  ({ asked, opened } = world({ kept: { [ATT]: { words: "heic bytes", mime: "image/heic", name: "IMG_0454.HEIC" } }, pictures: { [ATT]: "jpeg bytes" } }));
  await T.openLocalFile(heic(), { name: "IMG_0454.HEIC", attId: ATT, thread: null });
  // Only the hub's preview is asked for, with no thread: the photo's bytes are already here.
  assert.deepEqual(asked.map((a) => [a.read, a.thread]), [["attachment.picture", "none"]], "the hub's preview, asked for with no thread");
  assert.deepEqual([seen(opened[0])?.type, await opened[0]?.target.blob.text(), seen(opened[0])?.to], ["image/jpeg", "jpeg bytes", null]);

  // Still on its way (no id yet), and not a photo the page decodes: named, with Download of its own bytes; it never
  // asks the hub.
  let decoded;
  ({ asked, opened, decoded } = world());
  const file = heic();
  await T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  assert.deepEqual([asked.length, opened.length, decoded], [0, 0, [file]]);
  assert.deepEqual([globalThis.__beside.thr_1.target.kind, globalThis.__beside.thr_1.target.name], ["local", "IMG_0454.HEIC"], "named beside the thread, with Download");
});

test("a file on a node named in a new discussion is read on that node with no thread, and only shown", async () => {
  browser([]);
  const { asked, opened } = world({ files: { "/work/memo.m4a": "m4a bytes", "/work/notes.txt": "hello" } });
  await T.openThreadFile(null, "/work/memo.m4a", true, { node: NODE });
  assert.deepEqual(asked, [], "nothing read here: the surface reads it from its machine");
  assert.deepEqual(opened[0]?.target, { kind: "node", node: NODE, path: "/work/memo.m4a", thread: null });
  assert.equal(opened[0]?.noteSink, null);
  // Words on a machine go to Files, with the file in the reader (2.5).
  await T.openThreadFile(null, "/work/notes.txt", true, { node: NODE });
  assert.deepEqual(globalThis.__went.at(-1), { project: null, screen: { kind: "files", node: NODE, path: "/work/notes.txt" } });
  // In a thread: read for it, as before; a recording there opens in the player too.
  const w = world({ files: { "/work/memo.m4a": "m4a bytes" } });
  await T.openThreadFile("thr_1", "/work/memo.m4a");
  assert.deepEqual(seen(w.opened[0]), { target: "node", type: null, name: "/work/memo.m4a", to: "thr_1" });
  assert.equal(w.opened[0].target.thread, "thr_1");
});

test("a file still on this device goes to the overlay typed as worked out, even when the File says no type", async () => {
  browser([]);
  for (const [name, mime] of [
    ["memo.mp3", "audio/mpeg"],
    ["memo.m4a", "audio/mp4"],
    ["deck.pdf", "application/pdf"],
    ["clip.mp4", "video/mp4"],
  ]) {
    const w = world();
    await T.openLocalFile(new File(["bytes"], name, { type: "" }), { name, thread: "thr_1" });
    assert.equal(w.opened[0].target.blob.type, mime, `${name}: the Blob the surface plays is typed`);
  }
});

test("a page a thread names opens in the Deliverable Surface, never in a popup (2.5); an open ask's, over the ask (#26567 P2-1)", async () => {
  browser([]);
  const w = world({ files: { "/work/page.html": "<!doctype html><p>Hi</p>" } });
  globalThis.__beside = {};
  // On a named machine, with no thread: Files, with the page in the reader.
  await T.openThreadFile(null, "/work/page.html", true, { node: NODE });
  assert.deepEqual(globalThis.__went.at(-1), { project: null, screen: { kind: "files", node: NODE, path: "/work/page.html" } });
  // A thread whose machine is not known here: beside the thread, read by the thread's own paths.
  await T.openThreadFile("thr_1", "/work/page.html", true);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "node", node: null, path: "/work/page.html", thread: "thr_1" });
  assert.equal(w.opened.length, 0, "never in the overlay for a thread's draft");
  // Brought by an open ask: in the overlay over the ask, its notes going with the answer, never beside the thread.
  globalThis.__beside = {};
  const went = globalThis.__went.length;
  await T.openThreadFile("thr_1", "/work/page.html", { kind: "ask", ask: "ask_1", part: "p1" });
  assert.equal(globalThis.__beside.thr_1, undefined, "never beside the thread");
  assert.equal(globalThis.__went.length, went, "never to Files");
  assert.equal(w.opened.length, 1);
  assert.deepEqual(w.opened[0].target, { kind: "node", node: null, path: "/work/page.html", thread: "thr_1" });
  assert.equal(w.opened[0].noteSink?.kind, "ask");
  assert.equal(w.opened[0].context, "ask");
  assert.equal(T.sheet, undefined, "no popup state");
});

test("a composer's HEIC chip in Chrome, with no hub preview (no converter on the hub), is decoded from its own bytes", async () => {
  const heic = () => new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  browser(["image/jpeg"]);
  // Uploaded: the hub keeps it, but made no preview of it. Decoded here, from the bytes this device holds.
  let file = heic();
  let { asked, opened, decoded } = world({ kept: { [ATT]: { words: "heic bytes", mime: "image/heic", name: "IMG_0454.HEIC" } }, decodes: true });
  await T.openLocalFile(file, { name: "IMG_0454.HEIC", attId: ATT, thread: "thr_1", messageable: true });
  assert.deepEqual(asked.map((a) => [a.read, a.thread]), [["attachment.picture", "thr_1"]], "the hub's preview is looked for first, the file never read back");
  assert.deepEqual(decoded, [file], "its own bytes, never read again from the hub");
  assert.deepEqual(seen(opened[0]), { target: "local", type: "image/jpeg", name: "IMG_0454.HEIC", to: "thr_1" });
  assert.deepEqual(globalThis.__beside, {}, "the overlay alone, nothing beside the thread");

  // Still on its way (no id yet): decoded at once, and the hub is never asked.
  file = heic();
  ({ asked, opened, decoded } = world({ decodes: true }));
  await T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: null });
  assert.deepEqual([asked.length, decoded, seen(opened[0])?.type, seen(opened[0])?.to], [0, [file], "image/jpeg", null]);

  // A hub preview there is shown instead: nothing decoded.
  ({ opened, decoded } = world({ pictures: { [ATT]: "jpeg bytes" }, decodes: true }));
  await T.openLocalFile(heic(), { name: "IMG_0454.HEIC", attId: ATT, thread: "thr_1" });
  assert.deepEqual([decoded, await opened[0]?.target.blob.text()], [[], "jpeg bytes"]);

  // A browser that draws HEIC itself: never decoded, never asks the hub.
  browser(["image/heic", "image/jpeg"]);
  ({ asked, decoded } = world({ decodes: true }));
  await T.openLocalFile(heic(), { name: "IMG_0454.HEIC", attId: ATT, thread: "thr_1" });
  assert.deepEqual([asked.length, decoded.length], [0, 0]);
});

test("a damaged HEIC chip that neither the hub nor the page can show opens beside the thread, with Download of its own bytes", async () => {
  browser(["image/jpeg"]);
  let file = new File(["not a photo"], "IMG_0454.HEIC", { type: "image/heic" });
  let { opened, decoded } = world();
  await T.openLocalFile(file, { name: "IMG_0454.HEIC", attId: ATT, thread: "thr_1" });
  assert.deepEqual([opened.length, decoded.length], [0, 1]);
  let t = globalThis.__beside.thr_1.target;
  assert.deepEqual([t.kind, t.name, t.blob.type, await t.blob.text()], ["local", "IMG_0454.HEIC", "image/heic", "not a photo"]);
  assert.equal(T.sheet, undefined, "no popup");

  file = new File(["not a photo"], "IMG_0454.HEIC", { type: "" });
  ({ opened, decoded } = world());
  await T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  t = globalThis.__beside.thr_1.target;
  assert.deepEqual([opened.length, decoded.length, t.kind, t.blob.type], [0, 1, "local", "image/heic"], "typed by its name");
});

test("an AVIF this browser cannot draw is never read whole to be decoded: the page has no AV1 decoder", async () => {
  browser(["image/jpeg"]);
  // On this device, kept with no preview: beside the thread, nothing decoded.
  let file = new File(["avif bytes"], "shot.avif", { type: "image/avif" });
  let { asked, opened, decoded } = world({ decodes: true });
  await T.openLocalFile(file, { name: "shot.avif", attId: ATT, thread: "thr_1" });
  assert.deepEqual(asked.map((a) => a.read), ["attachment.picture"], "the hub's preview is still looked for");
  assert.deepEqual([opened.length, decoded.length, globalThis.__beside.thr_1.target.name], [0, 0, "shot.avif"]);
  // Not kept yet (and typed by its name alone): never decoded, the hub never asked.
  file = new File(["avif bytes"], "shot.avif", { type: "" });
  ({ asked, opened, decoded } = world({ decodes: true }));
  await T.openLocalFile(file, { name: "shot.avif", thread: "thr_1" });
  assert.deepEqual([asked.length, opened.length, decoded.length, globalThis.__beside.thr_1.target.kind], [0, 0, 0, "local"]);
  // A hub preview there is shown, as for a HEIC.
  ({ opened, decoded } = world({ pictures: { [ATT]: "jpeg bytes" }, decodes: true }));
  await T.openLocalFile(new File(["avif bytes"], "shot.avif", { type: "image/avif" }), { name: "shot.avif", attId: ATT, thread: "thr_1" });
  assert.deepEqual([decoded.length, await opened[0]?.target.blob.text()], [0, "jpeg bytes"]);

  // Kept by the hub, in pieces, with no preview: its first piece alone is read, and nothing decoded.
  ({ asked, opened, decoded } = world({ kept: { [ATT]: { words: "avif", mime: "image/avif", name: "shot.avif", size: 4096 } }, decodes: true }));
  await T.openKeptFile("thr_1", ATT, "shot.avif");
  assert.deepEqual(asked.map((a) => a.read), ["attachment.file", "attachment.picture"], "never read whole");
  assert.deepEqual([opened.length, decoded.length], [0, 0]);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "artifact", attachment: ATT, name: "shot.avif", thread: "thr_1" });
});

test("a HEIC larger than is read whole, with no preview, is never decoded: it opens beside the thread", async () => {
  browser(["image/jpeg"]);
  const { asked, opened, decoded } = world({ kept: { [ATT]: { words: "heic", mime: "image/heic", name: "IMG_0454.HEIC", size: (32 << 20) + 1 } }, decodes: true });
  await T.openKeptFile("thr_1", ATT, "IMG_0454.HEIC");
  assert.deepEqual(asked.map((a) => a.read), ["attachment.file", "attachment.picture"], "its first piece, then the preview: never read whole");
  assert.deepEqual([opened.length, decoded.length], [0, 0]);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "artifact", attachment: ATT, name: "IMG_0454.HEIC", thread: "thr_1" });
  // The same on this device.
  const big = new File([new Uint8Array((32 << 20) + 1)], "IMG_0454.HEIC", { type: "image/heic" });
  const w = world({ decodes: true });
  await T.openLocalFile(big, { name: "IMG_0454.HEIC", attId: ATT, thread: "thr_1" });
  assert.deepEqual([w.opened.length, w.decoded.length, globalThis.__beside.thr_1.target.name], [0, 0, "IMG_0454.HEIC"]);
});

// ------------------------------------------------------------------ a slow open: "Opening…", one at a time, stopped

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const jpeg = () => new Blob(["decoded jpeg"], { type: "image/jpeg" });
/** A decode held until let go: each asked for noted with its signal, answered by `release(i)`. */
function heldDecodes() {
  const held = [];
  return {
    held,
    decodeWith: (data, opts) => new Promise((done) => held.push({ data, signal: opts?.signal, done })),
    release: (i, out = jpeg()) => held[i].done(out),
  };
}
const openingToasts = () => globalThis.__toasts.filter((t) => typeof t === "object" && t.id === T.OPENING_TOAST);

test("a slow HEIC open says \"Opening…\" in the shared toast, with Cancel, and takes it down once shown; a quick one never flashes it", async () => {
  browser(["image/jpeg"]);
  const d = heldDecodes();
  const { opened } = world({ decodeWith: d.decodeWith });
  const file = new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  const going = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(T.OPENING_SHOW_MS / 2);
  assert.deepEqual(openingToasts(), [], "not before it has run a while");
  assert.equal(T.isOpening(file), true);
  await sleep(T.OPENING_SHOW_MS);
  const [shown] = openingToasts();
  assert.ok(shown, "shown once it runs long");
  assert.deepEqual([shown.text, shown.loading, shown.duration, shown.actions.map((a) => a.label)], ["Opening IMG_0454.HEIC…", true, 0, ["Cancel"]]);
  assert.equal(opened.length, 0);
  d.release(0);
  await going;
  assert.deepEqual([opened.length, seen(opened[0]).type, seen(opened[0]).name], [1, "image/jpeg", "IMG_0454.HEIC"]);
  assert.deepEqual(globalThis.__dismissed, [T.OPENING_TOAST], "taken down as it opens");
  assert.equal(T.isOpening(), false);

  // A quick one (a PNG, or a decode that answers at once): no toast at all, nothing to take down.
  const w = world({ decodes: true });
  await T.openLocalFile(new File(["heic"], "IMG_1.HEIC", { type: "image/heic" }), { name: "IMG_1.HEIC", thread: "thr_1" });
  await T.openLocalFile(new File(["png"], "a.png", { type: "image/png" }), { name: "a.png", thread: "thr_1" });
  await sleep(T.OPENING_SHOW_MS + 50);
  assert.deepEqual([w.opened.length, openingToasts().length, globalThis.__dismissed.length], [2, 0, 0]);
});

test("a second press on a chip that is opening is the same open: one decode, one Review", async () => {
  browser(["image/jpeg"]);
  const d = heldDecodes();
  const { opened, decoded } = world({ decodeWith: d.decodeWith });
  const file = new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  const a = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(0);
  const b = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await b;
  assert.equal(decoded.length, 1, "never a second decode queued behind the first");
  assert.equal(d.held[0].signal.aborted, false, "the first goes on");
  d.release(0);
  await a;
  assert.equal(opened.length, 1, "one overlay");
  // Once open, a press opens it again, as ever.
  const c = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(0);
  d.release(1);
  await c;
  assert.deepEqual([decoded.length, opened.length], [2, 2]);
  // The same for a kept file and a thread's file, by their own keys.
  assert.notEqual(T.openKey.kept("att_1"), T.openKey.kept("att_2"));
  assert.equal(T.openKey.path("thr_1", "/a.heic", null), T.openKey.path("thr_1", "/a.heic", null));
});

test("a newer open of another file drops the older one's decode before it runs, and the older never pops up", async () => {
  browser(["image/jpeg", "image/png"]);
  const d = heldDecodes();
  const { opened } = world({ decodeWith: d.decodeWith });
  const heic = new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  const older = T.openLocalFile(heic, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(0);
  const { signal } = d.held[0];
  await T.openLocalFile(new File(["png"], "shot.png", { type: "image/png" }), { name: "shot.png", thread: "thr_1" });
  assert.equal(signal.aborted, true, "the older's decode is told to stop: dropped from the queue (heicDecode)");
  assert.deepEqual(opened.map((o) => seen(o).name), ["shot.png"]);
  d.release(0);
  await older;
  assert.deepEqual(opened.map((o) => seen(o).name), ["shot.png"], "the older never opens over it");
  assert.deepEqual(globalThis.__beside, {}, "nor beside the thread");
});

test("leaving the screen, or taking the chip off, stops a slow open: its \"Opening…\" goes, and Review never pops up", async () => {
  browser(["image/jpeg"]);
  assert.ok((globalThis.__leave ?? []).length >= 1, "threadFile follows the screen being left (route's onLeave)");
  const leave = () => globalThis.__leave.forEach((fn) => fn({ project: null, screen: { kind: "board" } }));

  // Left while it decodes, after "Opening…" is up.
  let d = heldDecodes();
  let w = world({ decodeWith: d.decodeWith });
  const file = new File(["heic bytes"], "IMG_0454.HEIC", { type: "image/heic" });
  let going = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(T.OPENING_SHOW_MS + 50);
  assert.equal(openingToasts().length, 1);
  leave();
  assert.equal(d.held[0].signal.aborted, true);
  assert.deepEqual(globalThis.__dismissed, [T.OPENING_TOAST], "taken down at once");
  d.release(0);
  await going;
  assert.deepEqual([w.opened.length, Object.keys(globalThis.__beside).length], [0, 0], "nothing shown where the member went");

  // A chip taken off (`stopOpening` with its file): only its own open stops.
  d = heldDecodes();
  w = world({ decodeWith: d.decodeWith });
  going = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(0);
  T.stopOpening(new File(["other"], "other.HEIC"));
  T.stopOpening(T.openKey.kept("att_other"));
  assert.equal(d.held[0].signal.aborted, false, "another chip taken off leaves it be");
  T.stopOpening(file);
  assert.equal(d.held[0].signal.aborted, true);
  d.release(0);
  await going;
  assert.equal(w.opened.length, 0);
  assert.deepEqual(globalThis.__dismissed, [], "never shown, nothing to take down");

  // Cancel on "Opening…" (or the toast swiped away) stops it too.
  d = heldDecodes();
  w = world({ decodeWith: d.decodeWith });
  going = T.openLocalFile(file, { name: "IMG_0454.HEIC", thread: "thr_1" });
  await sleep(T.OPENING_SHOW_MS + 50);
  openingToasts()[0].actions[0].run();
  assert.equal(d.held[0].signal.aborted, true);
  d.release(0);
  await going;
  assert.equal(w.opened.length, 0);
});

test("a kept HEIC with no preview, decoded here, is stopped the same way: by a newer open or by its chip's key", async () => {
  browser(["image/jpeg"]);
  const d = heldDecodes();
  const w = world({ kept: { [ATT]: { words: "heic bytes", mime: "image/heic", name: "IMG_0454.HEIC" } }, decodeWith: d.decodeWith });
  const going = T.openKeptFile("thr_1", ATT, "IMG_0454.HEIC");
  for (let i = 0; i < 20 && !d.held.length; i++) await sleep(1);
  assert.equal(d.held.length, 1, "decoding");
  // A second press while it decodes: nothing more.
  await T.openKeptFile("thr_1", ATT, "IMG_0454.HEIC");
  assert.equal(w.decoded.length, 1);
  T.stopOpening(T.openKey.kept(ATT));
  assert.equal(d.held[0].signal.aborted, true);
  d.release(0);
  await going;
  assert.deepEqual([w.opened.length, Object.keys(globalThis.__beside).length], [0, 0]);
});
