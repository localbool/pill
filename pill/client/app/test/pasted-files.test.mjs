// Files pasted and dropped (attach/pastedFiles.ts), and files of any size going up and coming back (attach/transfer.ts),
// with no page:
// - a screenshot pastes whether the browser lists it in `files`, in `items` or in both, once;
// - a picture copied from a page, Finder, Preview or a chat is the picture, whatever words come with it;
// - a file copied in Finder (one or many, of any kind) is the file, with its name, its path or its name sans extension;
// - a spreadsheet's or a document's picture of its own cells pastes as words;
// - a file the browser left nameless gets a clean name;
// - a file up to 4 MiB goes up in one call; a larger one in 4 MiB pieces under one upload id, in order, the last
//   named; a kept file is read back the same way, and whole from a hub that gives it whole.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const P = await load("attach/pastedFiles");
const T = await load("attach/transfer");
const S = await load("thread/strayPaste");

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * A clipboard as a browser gives one: `files`, `items` (each `kind: "file"` with `getAsFile`, or words), and its
 * words by type. `inItems`: the files listed in `items` (left out: the same as `files`).
 */
function clip({ files = [], inItems, plain = "", html = "" } = {}) {
  const itemFiles = inItems ?? files;
  const items = [
    ...(plain ? [{ kind: "string", type: "text/plain", getAsFile: () => null }] : []),
    ...(html ? [{ kind: "string", type: "text/html", getAsFile: () => null }] : []),
    // A new File each call, as Chrome's `getAsFile` gives: the same file, never the same object.
    ...itemFiles.map((f) => ({ kind: "file", type: f.type, getAsFile: () => new File([f], f.name, { type: f.type, lastModified: f.lastModified }) })),
  ];
  return { files, items, getData: (t) => (t === "text/plain" ? plain : t === "text/html" ? html : "") };
}

const png = (name = "image.png") => new File([PNG], name, { type: "image/png" });
const names = (fs) => fs.map((f) => f.name);

test("a screenshot listed only in items, with no files, pastes", () => {
  const got = P.pastedFiles(clip({ files: [], inItems: [png()] }));
  assert.deepEqual(names(got), ["image.png"]);
  assert.equal(got[0].type, "image/png");
  assert.equal(got[0].size, PNG.length);
});

test("a screenshot listed in files with no words pastes, once though listed in items too", () => {
  assert.deepEqual(names(P.pastedFiles(clip({ files: [png()] }))), ["image.png"]);
  assert.deepEqual(names(P.pastedFiles(clip({ files: [png()], inItems: [] }))), ["image.png"]);
  assert.equal(P.pastedFiles(clip({ files: [png()], plain: "" })).length, 1);
});

test("a picture copied from a page (its address in the words, an <img> in the markup) is the picture", () => {
  const got = P.pastedFiles(clip({ files: [png()], plain: "https://example.com/cat.png", html: '<meta charset="utf-8"><img src="https://example.com/cat.png" alt="A cat">' }));
  assert.deepEqual(names(got), ["image.png"]);
  // Its alt text, one line: still the picture.
  assert.equal(P.pastedFiles(clip({ files: [png()], plain: "A cat on a mat", html: '<img src="x.png" alt="A cat on a mat">' })).length, 1);
  // A data address or a blob one.
  assert.equal(P.pastedFiles(clip({ files: [png()], plain: "blob:https://example.com/1" })).length, 1);
});

test("a file copied in Finder is the file, whatever words name it", () => {
  const pdf = new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" });
  // The extension hidden, the path, a file address, CR line ends.
  for (const plain of ["report", "report.pdf", "/Users/rowan/Documents/report.pdf", "file:///Users/rowan/Documents/report.pdf", "report.pdf\r"]) assert.deepEqual(names(P.pastedFiles(clip({ files: [pdf], plain }))), ["report.pdf"], plain);
  // A picture file with its own name, words that are its name without the extension.
  assert.deepEqual(names(P.pastedFiles(clip({ files: [png("holiday.png")], plain: "holiday" }))), ["holiday.png"]);
  // A screenshot named `image.png`, with its real name as the words: kept, under that name.
  const shot = P.pastedFiles(clip({ files: [png()], plain: "Screenshot 2026-12-09 at 10.45.00 AM.png" }));
  assert.deepEqual(names(shot), ["Screenshot 2026-12-09 at 10.45.00 AM.png"]);
  assert.equal(shot[0].type, "image/png");
  // Its path: kept, its name as given.
  assert.deepEqual(names(P.pastedFiles(clip({ files: [png()], plain: "/Users/rowan/Desktop/Screenshot 2026-12-09.png" }))), ["image.png"]);
  // Even when the words are tabbed: a named file of the member's is never a spreadsheet's picture.
  assert.deepEqual(names(P.pastedFiles(clip({ files: [png("chart.png")], plain: "a\tb" }))), ["chart.png"]);
});

test("a picture or chart copied from an Office app or Sheets, with no words beside it, is the picture", () => {
  for (const html of ['<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><img src="image001.png"></body></html>', '<meta name=ProgId content=PowerPoint.Slide><img src="x">', '<google-sheets-html-origin><img src="chart.png">', "<table><tr><td><img></td></tr></table>"])
    assert.deepEqual(names(P.pastedFiles(clip({ files: [png()], plain: "", html }))), ["image.png"], html);
  assert.deepEqual(names(P.pastedFiles(clip({ files: [], inItems: [new File([PNG], "", { type: "image/png" })], plain: "  ", html: "<table></table>" }))), ["pasted-image.png"], "only space: no words");
});

test("many files copied in Finder are all the files", () => {
  const fs = [png("a.png"), new File(["x"], "b.txt", { type: "text/plain" }), new File(["PK"], "c.zip", { type: "application/zip" })];
  assert.deepEqual(names(P.pastedFiles(clip({ files: fs, plain: "a.png\rb.txt\rc.zip" }))), ["a.png", "b.txt", "c.zip"]);
  assert.deepEqual(names(P.pastedFiles(clip({ files: fs, plain: "a.png\nb.txt\nc.zip" }))), ["a.png", "b.txt", "c.zip"]);
  // Two generic pictures together: files, not a spreadsheet.
  assert.equal(P.pastedFiles(clip({ files: [png(), png("image.jpg")], plain: "Q1\t120" })).length, 2);
});

test("a file that is no picture is the file, with any words", () => {
  for (const [name, type] of [["deck.pdf", "application/pdf"], ["bundle.zip", "application/zip"], ["demo.mp4", "video/mp4"], ["notes.txt", "text/plain"], ["main.rs", "text/x-rust"]]) {
    const f = new File(["x"], name, { type });
    for (const plain of ["", "Q1\t120\nQ2\t130", "Some prose\nover two lines"]) assert.deepEqual(names(P.pastedFiles(clip({ files: [f], plain, html: "<table><tr><td>1</td></tr></table>" }))), [name], `${name} ${JSON.stringify(plain)}`);
  }
});

test("a spreadsheet's or a document's picture of its cells pastes as words", () => {
  // Tabbed columns.
  assert.deepEqual(P.pastedFiles(clip({ files: [png()], plain: "Q1\t120" })), []);
  // Excel, Google Sheets, Numbers, Word, Google Docs markup.
  for (const html of [
    "<table><tr><td>42</td></tr></table>",
    '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body>42</body></html>',
    '<google-sheets-html-origin><style></style><span data-sheets-value="42">42</span>',
    '<meta name=ProgId content=Excel.Sheet><td>42</td>',
    '<html xmlns:w="urn:schemas-microsoft-com:office:word"><p>Hello</p></html>',
    '<b style="font-weight:normal;" id="docs-internal-guid-1"><span>Hello</span></b>',
  ])
    assert.deepEqual(P.pastedFiles(clip({ files: [png()], plain: "42", html })), [], html);
  // Lines of prose with a picture of them.
  assert.deepEqual(P.pastedFiles(clip({ files: [png()], plain: "First line of a paragraph\nand its second line" })), []);
  // Listed only in items, nameless, a TIFF: the same.
  assert.deepEqual(P.pastedFiles(clip({ files: [], inItems: [new File([PNG], "", { type: "image/tiff" })], plain: "Q1\t120" })), []);
});

test("a file the browser left nameless gets a clean name by its type", () => {
  assert.deepEqual(names(P.pastedFiles(clip({ files: [], inItems: [new File([PNG], "", { type: "image/png" })] }))), ["pasted-image.png"]);
  assert.deepEqual(names(P.filesOf(clip({ files: [new File([PNG], "", { type: "image/jpeg" })] }))), ["pasted-image.jpg"]);
  assert.deepEqual(names(P.filesOf(clip({ files: [new File(["x"], "", { type: "" })] }))), ["pasted-file.bin"]);
  assert.equal(P.nameFor("video/quicktime"), "pasted-video.mov");
  assert.equal(P.nameFor("application/pdf"), "pasted-file.pdf");
  assert.equal(P.nameFor("application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "pasted-file.bin");
});

test("a drop's files come from files and items, once each", () => {
  const a = png("a.png");
  const b = new File(["b"], "b.txt", { type: "text/plain" });
  assert.deepEqual(names(P.filesOf(clip({ files: [a, b] }))), ["a.png", "b.txt"]);
  assert.deepEqual(names(P.filesOf(clip({ files: [], inItems: [a, b] }))), ["a.png", "b.txt"]);
  // Items listing more than files: each once.
  assert.deepEqual(names(P.filesOf(clip({ files: [a], inItems: [a, b] }))), ["a.png", "b.txt"]);
  assert.deepEqual(P.filesOf(null), []);
  assert.deepEqual(P.pastedFiles(undefined), []);
  // Words only: no files.
  assert.deepEqual(P.pastedFiles(clip({ plain: "hello" })), []);
});

test("a paste outside every field and window is the composer's; one in a field, a window or the words is not", () => {
  const el = (owned) => ({ nodeType: 1, closest: () => (owned ? {} : null) });
  assert.equal(P.strayPaste(el(false)), true, "the thread");
  assert.equal(P.strayPaste(el(true)), false, "a field, a window or the words");
  assert.equal(P.strayPaste({ nodeType: 3, parentElement: el(false) }), true, "a text node in the thread");
  assert.equal(P.strayPaste({ nodeType: 9 }), true, "the page");
  assert.equal(P.strayPaste(null), true);
  // The selector it asks with names every field and window.
  let asked = "";
  P.strayPaste({ nodeType: 1, closest: (s) => ((asked = s), null) });
  for (const s of ["input", "textarea", "select", "[contenteditable]", '[role="dialog"]', '[aria-modal="true"]', '[role="menu"]', '[role="listbox"]', ".rte-w"]) assert.ok(asked.includes(s), s);
});

/** A hub that keeps uploads: whole, or in pieces put together in order. */
function hub({ refuseAt } = {}) {
  const calls = [];
  const pieces = new Map();
  const send = async (name, args) => {
    calls.push([name, { ...args, data: undefined, bytes: Buffer.from(args.data, "base64").length }]);
    if (refuseAt !== undefined && args.offset === refuseAt) return { ok: false, reason: "the disk is full" };
    if (args.upload_id === undefined) return { ok: true, output: { id: "att_whole", name: args.name, mime: args.mime } };
    const got = pieces.get(args.upload_id) ?? [];
    assert.equal(args.offset, got.reduce((n, b) => n + b.length, 0), "pieces in order");
    got.push(Buffer.from(args.data, "base64"));
    pieces.set(args.upload_id, got);
    return args.done ? { ok: true, output: { id: "att_big", name: args.name, mime: args.mime } } : { ok: true, output: { kind: "done" } };
  };
  return { send, calls, pieces };
}

test("a file up to 4 MiB goes up whole, in one call", async () => {
  assert.equal(T.CHUNK_BYTES, 4 * 1024 * 1024);
  const h = hub();
  const f = new File([new Uint8Array(T.CHUNK_BYTES).fill(7)], "edge.bin", { type: "application/octet-stream" });
  const kept = await T.uploadFile(h.send, f, f.name, f.type);
  assert.deepEqual(kept, { id: "att_whole", name: "edge.bin", mime: "application/octet-stream" });
  assert.equal(h.calls.length, 1);
  const [name, args] = h.calls[0];
  assert.equal(name, "attachment.upload");
  assert.deepEqual(Object.keys(args).sort(), ["bytes", "data", "mime", "name"].sort());
  assert.equal(args.bytes, T.CHUNK_BYTES);
});

test("a file over 4 MiB goes up in 4 MiB pieces under one upload id, in order, the last named", async () => {
  const h = hub();
  const size = 2 * T.CHUNK_BYTES + 123;
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 251;
  const f = new File([bytes], "film.mov", { type: "video/quicktime" });
  const seen = [];
  const kept = await T.uploadFile(h.send, f, f.name, f.type, { onProgress: (n) => seen.push(n) });
  assert.deepEqual(kept, { id: "att_big", name: "film.mov", mime: "video/quicktime" });
  assert.equal(h.calls.length, 3);
  const ids = new Set(h.calls.map(([, a]) => a.upload_id));
  assert.equal(ids.size, 1);
  const [id] = ids;
  assert.match(id, /^ul_[A-Za-z0-9_]{1,61}$/);
  assert.deepEqual(
    h.calls.map(([, a]) => [a.offset, a.done, a.bytes, a.name, a.mime]),
    [
      [0, false, T.CHUNK_BYTES, undefined, undefined],
      [T.CHUNK_BYTES, false, T.CHUNK_BYTES, undefined, undefined],
      [2 * T.CHUNK_BYTES, true, 123, "film.mov", "video/quicktime"],
    ],
  );
  assert.deepEqual(seen, [T.CHUNK_BYTES, 2 * T.CHUNK_BYTES, size]);
  assert.ok(Buffer.concat(h.pieces.get(id)).equals(Buffer.from(bytes)), "put together, the file");
});

test("a piece refused stops the upload with the hub's reason in the app's words; stopped, the rest is not sent", async () => {
  const f = new File([new Uint8Array(3 * T.CHUNK_BYTES)], "big.iso", { type: "" });
  const h = hub({ refuseAt: T.CHUNK_BYTES });
  await assert.rejects(T.uploadFile(h.send, f, f.name, "application/octet-stream", { fail: (r) => `Couldn't upload big.iso: ${r}` }), /Couldn't upload big\.iso: the disk is full/);
  // One piece at a time (no `pipelined`: a hub that has not said it takes them so): nothing after the refusal.
  assert.equal(h.calls.length, 2, "nothing after the refusal");
  // Its chip taken off once the first piece is in: no more pieces, and the error is the quiet `UploadStopped`.
  const h2 = hub();
  let off = false;
  const send2 = async (n, a) => {
    const got = await h2.send(n, a);
    off = true;
    return got;
  };
  const stopped = await T.uploadFile(send2, f, f.name, "application/octet-stream", { stopped: () => off }).catch((e) => e);
  assert.ok(stopped instanceof T.UploadStopped, String(stopped));
  assert.match(stopped.message, /Stopped uploading big\.iso/);
  assert.equal(h2.calls.length, 1, "nothing after the chip went");
  // Taken off while it waited its turn: nothing at all is sent, small or large.
  const h3 = hub();
  await assert.rejects(T.uploadFile(h3.send, f, f.name, "", { stopped: () => true }), T.UploadStopped);
  await assert.rejects(T.uploadFile(h3.send, new File(["x"], "a.txt"), "a.txt", "text/plain", { stopped: () => true }), T.UploadStopped);
  assert.equal(h3.calls.length, 0);
  // A hub that keeps the first piece as a whole file of its own (no `done` for a held piece): the rest is never sent.
  const old = { calls: 0, send: async () => (old.calls++, { ok: true, output: { kind: "attachment", id: "att_piece", name: "big.iso" } }) };
  await assert.rejects(T.uploadFile(old.send, f, f.name, "application/octet-stream"), /update the hub/);
  assert.equal(old.calls, 1);
});

test("a kept file is read back in 4 MiB pieces, and whole from a hub that gives it whole", async () => {
  const whole = Buffer.from(Array.from({ length: 2 * T.CHUNK_BYTES + 5 }, (_, i) => i % 256));
  const asked = [];
  const pieces = async (args) => {
    asked.push(args);
    const part = whole.subarray(args.offset, args.offset + args.length);
    return { attachment: args.attachment, name: "film.mov", media_type: "video/quicktime", size: whole.length, offset: args.offset, bytes_b64: part.toString("base64"), eof: args.offset + part.length >= whole.length };
  };
  const got = await T.readKeptPieces(pieces, { attachment: "att_1", thread: "thr_1" });
  assert.equal(got.mime, "video/quicktime");
  assert.equal(got.name, "film.mov");
  assert.equal(got.size, whole.length);
  assert.equal(got.complete, true);
  assert.ok(got.blob instanceof Blob, "a Blob, never one long copy");
  assert.equal(got.blob.type, "video/quicktime");
  assert.ok(Buffer.from(await got.blob.arrayBuffer()).equals(whole));
  assert.deepEqual(
    asked.map((a) => [a.attachment, a.thread, a.offset, a.length]),
    [
      ["att_1", "thr_1", 0, T.CHUNK_BYTES],
      ["att_1", "thr_1", T.CHUNK_BYTES, T.CHUNK_BYTES],
      ["att_1", "thr_1", 2 * T.CHUNK_BYTES, T.CHUNK_BYTES],
    ],
  );
  // A hub that gives the file whole, with no `eof`: one read.
  let n = 0;
  const old = await T.readKeptPieces(async () => (n++, { bytes_b64: Buffer.from("hello").toString("base64"), media_type: "text/plain", name: "a.txt" }), { attachment: "att_2" });
  assert.equal(n, 1);
  assert.equal(old.complete, true);
  assert.equal(old.size, 5);
  assert.equal(await old.blob.text(), "hello");
  await assert.rejects(T.readKeptPieces(async () => ({}), { attachment: "att_3" }), /File unavailable/);
});

test("an empty file goes up whole; one of exactly 8 MiB in two pieces, the second the last, with no empty third", async () => {
  const h = hub();
  await T.uploadFile(h.send, new File([], "empty.txt", { type: "text/plain" }), "empty.txt", "text/plain");
  assert.deepEqual(h.calls.map(([, a]) => [a.upload_id, a.bytes, a.name]), [[undefined, 0, "empty.txt"]]);
  const h8 = hub();
  const f = new File([new Uint8Array(2 * T.CHUNK_BYTES)], "eight.bin", { type: "application/octet-stream" });
  const kept = await T.uploadFile(h8.send, f, f.name, f.type);
  assert.equal(kept.id, "att_big");
  assert.deepEqual(
    h8.calls.map(([, a]) => [a.offset, a.done, a.bytes]),
    [
      [0, false, T.CHUNK_BYTES],
      [T.CHUNK_BYTES, true, T.CHUNK_BYTES],
    ],
  );
});

test("a file the page cannot read fails in plain words, never the browser's own", async () => {
  const unreadable = new File(["x"], "Folder", { type: "" });
  unreadable.slice = () => ({ size: 1, arrayBuffer: () => Promise.reject(new DOMException("A requested file or directory could not be found", "NotFoundError")) });
  unreadable.arrayBuffer = () => Promise.reject(new DOMException("A requested file or directory could not be found", "NotFoundError"));
  const h = hub();
  await assert.rejects(T.uploadFile(h.send, unreadable, "Folder", "application/octet-stream"), (e) => e.message === "Couldn't read Folder");
  assert.equal(h.calls.length, 0);
});

test("upload ids are ul_ and 32 hex digits, from crypto's random values when randomUUID is missing", () => {
  assert.match(T.newUploadId(), /^ul_[0-9a-f]{32}$/);
  const real = globalThis.crypto;
  const seen = [];
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues: (a) => (seen.push(a.length), a.fill(171)) } });
  try {
    assert.equal(T.newUploadId(), `ul_${"ab".repeat(16)}`);
    assert.deepEqual(seen, [16]);
  } finally {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: real });
  }
});

test("base64 both ways: the same bytes as Node's", () => {
  const bytes = new Uint8Array(100_003).map((_, i) => (i * 7) % 256);
  assert.equal(T.base64OfBytes(bytes), Buffer.from(bytes).toString("base64"));
  assert.deepEqual(Buffer.from(T.bytesOfBase64(Buffer.from(bytes).toString("base64"))), Buffer.from(bytes));
});

test("at most three uploads run at once, the rest in order; one taken off while it waited sends nothing", async () => {
  const run = T.queue(3);
  let running = 0;
  let most = 0;
  const order = [];
  const gates = [];
  const tasks = Array.from({ length: 8 }, (_, i) =>
    run(async () => {
      running++;
      most = Math.max(most, running);
      order.push(i);
      await new Promise((r) => gates.push(r));
      running--;
      return i;
    }),
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(running, 3, "three at once");
  while (gates.length) {
    gates.shift()();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(await Promise.all(tasks), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(most, 3);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7], "in the order they came");
  // A failing task frees its place too.
  const run2 = T.queue(1);
  await assert.rejects(run2(() => Promise.reject(new Error("no"))), /no/);
  assert.equal(await run2(async () => "next"), "next");
  // Queued uploads whose chips went before their turn: nothing sent for them.
  const h = hub();
  const run3 = T.queue(1);
  const gone = new Set(["b.txt", "c.txt"]);
  const results = await Promise.allSettled(["a.txt", "b.txt", "c.txt", "d.txt"].map((n) => run3(() => T.uploadFile(h.send, new File([n], n), n, "text/plain", { stopped: () => gone.has(n) }))));
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "rejected", "fulfilled"]);
  assert.ok(results[1].reason instanceof T.UploadStopped);
  assert.deepEqual(h.calls.map(([, a]) => a.name), ["a.txt", "d.txt"]);
  assert.equal(T.UPLOADS_AT_ONCE, 3);
});

/** A hub that gives a kept file in pieces, counting its reads. */
function keeper(whole, { mime = "application/octet-stream", name = "f", lie } = {}) {
  const reads = [];
  const read = async (args) => {
    reads.push(args.offset);
    const part = lie ?? whole.subarray(args.offset, args.offset + args.length);
    return { name, media_type: mime, size: whole.length, offset: args.offset, bytes_b64: Buffer.from(part).toString("base64"), eof: lie ? false : args.offset + part.length >= whole.length };
  };
  return { read, reads };
}

test("a kept file's first piece decides whether more is read; a closed sheet stops the reads; a piece that ends early fails", async () => {
  const big = Buffer.alloc(3 * T.CHUNK_BYTES + 1, 7);
  // Told no more after the first piece: one read, not complete, its size from the hub.
  const k = keeper(big, { mime: "application/zip", name: "a.zip" });
  let head;
  const got = await T.readKeptPieces(k.read, { attachment: "att_z" }, { more: (h) => ((head = h), false) });
  assert.deepEqual(k.reads, [0]);
  assert.deepEqual(head, { mime: "application/zip", name: "a.zip", size: big.length });
  assert.equal(got.complete, false);
  assert.equal(got.size, big.length);
  assert.equal(got.blob.size, T.CHUNK_BYTES);
  // Stopped (the sheet closed) after the first piece: no second read.
  const k2 = keeper(big);
  await assert.rejects(T.readKeptPieces(k2.read, { attachment: "att_s" }, { stopped: () => true }), T.ReadStopped);
  assert.deepEqual(k2.reads, [0]);
  // Says more is coming, gives nothing: an error, never a short file.
  const k3 = keeper(big, { lie: new Uint8Array(0) });
  await assert.rejects(T.readKeptPieces(k3.read, { attachment: "att_e" }), /File ended early/);
  // All its size in, though the hub never said `eof`: done, no extra read.
  const small = Buffer.from("hello");
  const k4 = { reads: 0, read: async () => (k4.reads++, { size: 5, offset: 0, bytes_b64: small.toString("base64"), eof: false }) };
  const four = await T.readKeptPieces(k4.read, { attachment: "att_h" });
  assert.equal(k4.reads, 1);
  assert.equal(four.complete, true);
  assert.equal(await four.blob.text(), "hello");
});

test("a probe reads only a little of a kept file first: it stops there when told, else goes on a whole piece at a time", async () => {
  const big = Buffer.from(Array.from({ length: 2 * T.CHUNK_BYTES + 99 }, (_, i) => (i * 31) % 256));
  const asked = [];
  const read = async (args) => {
    asked.push([args.offset, args.length]);
    const part = big.subarray(args.offset, args.offset + args.length);
    return { name: "a.bin", media_type: "application/zip", size: big.length, offset: args.offset, bytes_b64: part.toString("base64"), eof: args.offset + part.length >= big.length };
  };
  // Told no more: one small read only.
  const probe = 64 * 1024;
  let head;
  const stop = await T.readKeptPieces(read, { attachment: "att_p" }, { probeLength: probe, more: (h) => ((head = h), false) });
  assert.deepEqual(asked, [[0, probe]]);
  assert.deepEqual(head, { mime: "application/zip", name: "a.bin", size: big.length });
  assert.equal(stop.complete, false);
  assert.equal(stop.blob.size, probe);
  // Told more: the rest from where the probe ended, a whole piece at a time, byte for byte.
  asked.length = 0;
  const all = await T.readKeptPieces(read, { attachment: "att_p" }, { probeLength: probe, more: () => true });
  assert.deepEqual(asked, [[0, probe], [probe, T.CHUNK_BYTES], [probe + T.CHUNK_BYTES, T.CHUNK_BYTES]]);
  assert.equal(all.complete, true);
  assert.ok(Buffer.from(await all.blob.arrayBuffer()).equals(big));
  // A file no larger than the probe: done in that one read.
  asked.length = 0;
  const small = Buffer.from("hello");
  const one = await T.readKeptPieces(async (args) => (asked.push([args.offset, args.length]), { size: 5, offset: 0, bytes_b64: small.toString("base64"), eof: true }), { attachment: "att_s" }, { probeLength: probe });
  assert.deepEqual(asked, [[0, probe]]);
  assert.equal(await one.blob.text(), "hello");
  // Clamped to at least 1 and at most a piece; left out, a whole piece as before.
  for (const [given, length] of [[0, 1], [-5, 1], [T.CHUNK_BYTES * 4, T.CHUNK_BYTES], [undefined, T.CHUNK_BYTES], [Number.NaN, T.CHUNK_BYTES]]) {
    asked.length = 0;
    await T.readKeptPieces(read, { attachment: "att_c" }, { probeLength: given, more: () => false });
    assert.deepEqual(asked, [[0, length]], String(given));
  }
});

/** `files/threadFile.ts` with the hub's reads answered by `globalThis.__keep`, and the overlay noted in `globalThis.__review`. */
const F = await load("files/threadFile", {
  "../sync": "const read = (name, args) => globalThis.__keep(name, args), the = () => ({ row: () => null });",
  "../deliverables/overlayStore": "const openDeliverableOverlay = (r) => globalThis.__review.push(r);",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../md/imageRef": "const SVG = 'image/svg+xml', SVG_MOST = 4 << 20, dropUrl = () => {}, fileUrl = () => 'data:';",
  "../route": "const go = (p) => (globalThis.__went ??= []).push(p), place = () => ({ project: null, screen: { kind: 'none' } }), onLeave = (fn) => ((globalThis.__leave ??= []).push(fn), () => {});",
  "../kit/Toast": "const toast = (w) => (globalThis.__toasts ??= []).push(w), dismissToast = (id) => (globalThis.__dismissed ??= []).push(id);",
  "../thread/besideStore": "const openBeside = (t, b) => ((globalThis.__beside ??= {})[t] = b);",
});

/** Opens a kept file of `size` bytes and type `mime` from the hub, answering each read with `on(offset)` first. */
async function openKept(size, mime, name, on = () => {}) {
  const reads = [];
  const lengths = [];
  globalThis.__review = [];
  globalThis.__keep = async (n, args) => {
    assert.equal(n, "attachment.file");
    reads.push(args.offset);
    lengths.push(args.length);
    on(args.offset);
    const len = Math.max(0, Math.min(args.length, size - args.offset));
    return { name, media_type: mime, size, offset: args.offset, bytes_b64: Buffer.alloc(len, 65).toString("base64"), eof: args.offset + len >= size };
  };
  globalThis.__beside = {};
  await F.openKeptFile("thr_1", "att_1", name);
  // Not shown in the overlay: beside its thread, in the Deliverable Surface (2.5; 19, point 11), never a popup.
  return { reads, lengths, beside: globalThis.__beside.thr_1 ?? null, review: globalThis.__review };
}

test("a kept file is read one small probe only: the overlay (or the surface beside its thread) reads the rest", async () => {
  const MiB = 1 << 20;
  const P = F.KEPT_PROBE;
  assert.equal(P, 64 * 1024);
  const beside = { target: { kind: "artifact", attachment: "att_1", name: "bundle.zip", thread: "thr_1" } };
  // A zip: whatever its size, only the probe is read, never a whole 4 MiB piece; the surface names it with Download.
  let o = await openKept(200 * MiB, "application/zip", "bundle.zip");
  assert.deepEqual(o.reads, [0]);
  assert.deepEqual(o.lengths, [P]);
  assert.deepEqual(o.beside, beside);
  // A video, a PDF and a picture of any size: one piece, then the overlay over the thread (the surface reads it by its
  // own way: a PDF by range, a video from its address).
  for (const [mime, name] of [["video/mp4", "film.mp4"], ["application/pdf", "deck.pdf"], ["image/png", "huge.png"], ["video/mp4", "clip.mp4"]]) {
    o = await openKept(33 * MiB, mime, name);
    assert.deepEqual(o.reads, [0], name);
    assert.equal(o.beside, null, name);
    assert.deepEqual(o.review[0]?.target, { kind: "artifact", attachment: "att_1", name, mime, thread: "thr_1" }, name);
  }
  // Words: the probe, then the surface.
  o = await openKept(2 * MiB, "text/plain", "log.txt");
  assert.deepEqual(o.reads, [0]);
  assert.equal(o.beside?.target.kind, "artifact");
  // A 9 MiB video under the cap: the probe alone, never read whole first.
  o = await openKept(9 * MiB, "video/mp4", "clip.mp4");
  assert.deepEqual(o.reads, [0]);
  assert.deepEqual(o.lengths, [P]);
  assert.equal(o.review.length, 1);
  assert.equal(o.beside, null);
  assert.equal(F.sheet, undefined, "no popup state is kept");
});

test("a newer open stops the reads of one still under way", async () => {
  const MiB = 1 << 20;
  // Stopped while its first piece is read: nothing opens.
  const o = await openKept(20 * MiB, "video/mp4", "film.mp4", (offset) => offset === 0 && F.stopOpening());
  assert.deepEqual(o.reads, [0], "no read after it was stopped");
  assert.equal(o.beside, null);
  assert.equal(o.review.length, 0);
});

/** A composer's box: on screen or not. */
const boxOf = (on = true) => ({ isConnected: on, getClientRects: () => (on ? [{}] : []) });

test("a stray paste goes to the composer last used, else the newest one shown and ready; never into a menu", async () => {
  const listeners = {};
  globalThis.document = { addEventListener: (t, f) => (listeners[t] = f), removeEventListener: (t) => delete listeners[t] };
  const took = [];
  const taker = (name, box, ready = () => true) => ({ box: () => box, ready, take: (fs) => took.push([name, names(fs)]) });
  const a = taker("a", boxOf());
  const b = taker("b", boxOf());
  const hidden = taker("hidden", boxOf(false));
  const letA = S.takeStrayPastes(a);
  const letB = S.takeStrayPastes(b);
  const letHidden = S.takeStrayPastes(hidden);
  assert.deepEqual(Object.keys(listeners).sort(), ["beforepaste", "paste"]);
  const page = { nodeType: 1, closest: () => null };
  const menu = { nodeType: 1, closest: (sel) => (sel.includes('[role="menu"]') ? {} : null) };
  const paste = (target, data = clip({ files: [png("shot.png")] })) => {
    const e = { target, clipboardData: data, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    listeners.paste(e);
    return e.defaultPrevented;
  };
  // Newest shown: b (the hidden one is skipped).
  assert.equal(paste(page), true);
  assert.deepEqual(took.at(-1), ["b", ["shot.png"]]);
  // Used last: a.
  S.usedLast(a);
  paste(page);
  assert.deepEqual(took.at(-1), ["a", ["shot.png"]]);
  // In a menu, or with words only: left alone.
  const n = took.length;
  assert.equal(paste(menu), false);
  assert.equal(paste(page, clip({ plain: "hello" })), false);
  assert.equal(took.length, n);
  // Before a paste outside a field, said yes to (the menu bar's Paste); in a menu, not.
  const before = (target) => {
    const e = { target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    listeners.beforepaste(e);
    return e.defaultPrevented;
  };
  assert.equal(before(page), true);
  assert.equal(before(menu), false);
  // a gone: b again; b not ready (a queued message edited): nothing takes it, and the menu bar's Paste is left alone.
  letA();
  paste(page);
  assert.deepEqual(took.at(-1), ["b", ["shot.png"]]);
  letB();
  const c = taker("c", boxOf(), () => false);
  const letC = S.takeStrayPastes(c);
  assert.equal(paste(page), false);
  assert.equal(before(page), false);
  letC();
  letHidden();
  assert.deepEqual(Object.keys(listeners), [], "the last one gone, the page's listeners go too");
  delete globalThis.document;
});

test("a kept file of many pieces is folded into its Blob as it comes: never more than BLOB_BATCH pieces held as bytes", async () => {
  assert.equal(T.BLOB_BATCH, 16);
  // 35 pieces of 1 KiB and a short last one: a hub may give less than asked, and the next read starts where it ended.
  const PIECE = 1024;
  const whole = Buffer.from(Array.from({ length: 34 * PIECE + 77 }, (_, i) => (i * 13) % 256));
  let reads = 0;
  const read = async (args) => {
    reads++;
    const part = whole.subarray(args.offset, args.offset + Math.min(PIECE, args.length));
    return { name: "log.bin", media_type: "application/octet-stream", size: whole.length, offset: args.offset, bytes_b64: part.toString("base64"), eof: args.offset + part.length >= whole.length };
  };
  let most = 0;
  const got = await T.readKeptPieces(read, { attachment: "att_many" }, { onHeld: (n) => (most = Math.max(most, n)) });
  assert.equal(reads, 35);
  assert.equal(got.complete, true);
  assert.ok(most <= T.BLOB_BATCH, `held at most ${T.BLOB_BATCH} at once: ${most}`);
  assert.equal(most, T.BLOB_BATCH, "and folded once it had that many");
  assert.equal(got.blob.size, whole.length);
  assert.equal(got.blob.type, "application/octet-stream");
  assert.ok(Buffer.from(await got.blob.arrayBuffer()).equals(whole), "byte for byte");
  // Nothing at all: an empty Blob of its type.
  const none = await T.readKeptPieces(async () => ({ media_type: "text/plain", size: 0, offset: 0, bytes_b64: "", eof: true }), { attachment: "att_0" });
  assert.equal(none.blob.size, 0);
  assert.equal(none.blob.type, "text/plain");
});

test("an empty file read by the page (`data:` with no comma) is nothing, not a bad address", async () => {
  const real = globalThis.FileReader;
  class Reader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((b) => {
        this.result = b.byteLength ? `data:${blob.type};base64,${Buffer.from(b).toString("base64")}` : "data:";
        this.onload();
      });
    }
  }
  globalThis.FileReader = Reader;
  try {
    assert.equal(await T.base64OfBlob(new Blob([])), "");
    assert.equal(await T.base64OfBlob(new Blob(["ABC"], { type: "text/plain" })), "QUJD");
  } finally {
    if (real) globalThis.FileReader = real;
    else delete globalThis.FileReader;
  }
});

test("from the first piece where the hub takes them pipelined, up to UPLOAD_PIECES_AHEAD pieces are on their way at once, in order", async () => {
  assert.equal(T.UPLOAD_PIECES_AHEAD, 3);
  const size = 6 * T.CHUNK_BYTES + 9;
  const f = new File([new Uint8Array(size).map((_, i) => i % 253)], "pipe.bin", { type: "application/octet-stream" });
  const h = hub();
  let waiting = 0;
  let most = 0;
  const gates = [];
  const send = (name, args) => {
    waiting++;
    most = Math.max(most, waiting);
    // Answered in order, a turn later: the next pieces go out meanwhile.
    return new Promise((done) => gates.push(() => h.send(name, args).then((a) => (waiting--, done(a)))));
  };
  const drain = setInterval(() => gates.shift()?.(), 1);
  try {
    const kept = await T.uploadFile(send, f, f.name, f.type, { pipelined: true });
    assert.equal(kept.id, "att_big");
  } finally {
    clearInterval(drain);
  }
  assert.equal(most, T.UPLOAD_PIECES_AHEAD);
  // A hub that does not say it takes them pipelined: one at a time, as ever.
  const h1 = hub();
  waiting = 0;
  most = 0;
  const one = (name, args) => (waiting++, (most = Math.max(most, waiting)), h1.send(name, args).finally(() => waiting--));
  await T.uploadFile(one, f, f.name, f.type);
  assert.equal(most, 1);
  assert.deepEqual(h.calls.map(([, a]) => a.offset), [0, 1, 2, 3, 4, 5, 6].map((k) => k * T.CHUNK_BYTES));
  assert.ok(Buffer.concat(h.pieces.get(h.calls[0][1].upload_id)).equals(Buffer.from(await f.arrayBuffer())));
});

test("pipelined, a piece the page cannot read stops every piece after it: none is sent past the gap, and it fails as unread", async () => {
  for (const binary of [false, true]) {
    const piece = T.pieceBytes(false, binary);
    const size = 4 * piece;
    const f = new File([new Uint8Array(size)], "gone.bin", { type: "application/octet-stream" });
    // Piece 1 (and only it) cannot be read, as a file moved since it was picked; pieces 2 and 3 read fine, and are
    // read side by side with it (UPLOAD_PIECES_AHEAD on their way at once).
    const whole = f.slice.bind(f);
    const reads = [];
    f.slice = (start, end) => {
      const s = whole(start, end);
      if (start !== piece) return s;
      return { size: s.size, arrayBuffer: () => (reads.push(start), Promise.reject(new DOMException("A requested file or directory could not be found", "NotFoundError"))) };
    };
    const calls = [];
    const send = (name, args) =>
      new Promise((done) => {
        calls.push(args.offset);
        // Answered a turn later, so the pieces after it are read and queued meanwhile.
        setTimeout(() => done({ ok: true, output: { kind: "done" } }), 5);
      });
    const err = await T.uploadFile(send, f, f.name, f.type, { pipelined: true, binary }).catch((e) => e);
    assert.ok(err instanceof Error && !(err instanceof T.UploadStopped), String(err));
    assert.equal(err.message, "Couldn't read gone.bin", `binary: ${binary}`);
    assert.deepEqual(reads, [piece], `binary: ${binary}: the bad piece was read`);
    assert.deepEqual(calls, [0], `binary: ${binary}: only the piece before the gap was sent`);
  }
});

test("a kept file of known size is read with several reads on their way at once, put back in order", async () => {
  const whole = Buffer.from(Array.from({ length: 5 * T.RELAY_READ_BYTES + 3 }, (_, i) => (i * 13) % 256));
  const asked = [];
  let waiting = 0;
  let most = 0;
  // Answered out of order: the later ones first.
  const read = async (args) => {
    asked.push(args.offset);
    waiting++;
    most = Math.max(most, waiting);
    await new Promise((r) => setTimeout(r, args.offset === 0 ? 1 : 20 - Math.min(19, args.offset / T.RELAY_READ_BYTES)));
    waiting--;
    const part = whole.subarray(args.offset, args.offset + args.length);
    return { name: "a.bin", media_type: "application/octet-stream", size: whole.length, offset: args.offset, bytes_b64: part.toString("base64"), eof: args.offset + part.length >= whole.length };
  };
  const got = await T.readKeptPieces(read, { attachment: "att_p" }, { relay: true, wide: true });
  assert.ok(Buffer.from(await got.blob.arrayBuffer()).equals(whole));
  assert.equal(got.complete, true);
  assert.deepEqual(asked, [0, 1, 2, 3, 4, 5].map((k) => k * T.RELAY_READ_BYTES));
  assert.equal(most, 5, "after the first, the other five at once");
  // Through a narrow relay (one that holds little: every message to the device waits behind them): two at once.
  asked.length = 0;
  most = 0;
  const narrow = await T.readKeptPieces(read, { attachment: "att_p" }, { relay: true });
  assert.ok(Buffer.from(await narrow.blob.arrayBuffer()).equals(whole));
  assert.equal(most, T.NARROW_RELAY_READS_AHEAD);
  // A caller that does not say which way its line goes: one at a time.
  most = 0;
  await T.readKeptPieces(read, { attachment: "att_p" });
  assert.equal(most, 1);
  // A hub that gives less than asked: the rest is read from where it got to.
  const short = async (args) => {
    const part = whole.subarray(args.offset, args.offset + Math.min(args.length, 100_000));
    return { size: whole.length, offset: args.offset, bytes_b64: part.toString("base64"), eof: args.offset + part.length >= whole.length };
  };
  const again = await T.readKeptPieces(short, { attachment: "att_s" }, { relay: true });
  assert.ok(Buffer.from(await again.blob.arrayBuffer()).equals(whole));
});

test("straight to the hub by plain HTTP: the file's own bytes PUT with a ticket, then one attachment.upload with none keeps it", async () => {
  const size = 3 * T.CHUNK_BYTES + 11;
  const f = new File([new Uint8Array(size).map((_, i) => i % 249)], "raw.bin", { type: "application/octet-stream" });
  const h = hub();
  const puts = [];
  const direct = {
    origin: () => "http://100.101.1.2:7420",
    ticket: async (upload_id) => ({ url_path: `/files/upload/${"ab".repeat(32)}`, upload_id }),
    fetch: async (url, init) => {
      puts.push({ url, method: init.method, bytes: Buffer.from(await init.body.arrayBuffer()) });
      return new Response('{"upload_id":"x","size":1}', { status: 201 });
    },
  };
  const send = async (name, args) => {
    // The hub staged the PUT's bytes under the upload id: the last piece names where they end, with none of its own.
    if (args.data === "" && args.done) h.pieces.set(args.upload_id, [puts[0].bytes]);
    return h.send(name, args);
  };
  const seen = [];
  const kept = await T.uploadFile(send, f, f.name, f.type, { direct, onProgress: (n) => seen.push(n) });
  assert.equal(kept.id, "att_big");
  assert.deepEqual(puts.map((p) => [p.url, p.method, p.bytes.length]), [[`http://100.101.1.2:7420/files/upload/${"ab".repeat(32)}`, "PUT", size]]);
  assert.ok(puts[0].bytes.equals(Buffer.from(await f.arrayBuffer())));
  assert.deepEqual(h.calls.map(([n, a]) => [n, a.offset, a.done, a.bytes, a.name]), [["attachment.upload", size, true, 0, "raw.bin"]]);
  assert.deepEqual(seen, [size]);
});

test("no direct way, a hub with no upload tickets, or a refused PUT: the file goes over the line as ever", async () => {
  const f = new File([new Uint8Array(T.CHUNK_BYTES + 5)], "line.bin", { type: "application/octet-stream" });
  for (const direct of [
    { origin: () => null, ticket: async () => assert.fail("no ticket without an address") },
    { origin: "http://127.0.0.1:7420", ticket: async () => Promise.reject(new Error("unknown read files.upload_ticket")) },
    { origin: "http://127.0.0.1:7420", ticket: async () => ({ url_path: `/files/upload/${"cd".repeat(32)}` }), fetch: async () => new Response("", { status: 404 }) },
  ]) {
    const h = hub();
    const kept = await T.uploadFile(h.send, f, f.name, f.type, { direct });
    assert.equal(kept.id, "att_big");
    assert.deepEqual(h.calls.map(([, a]) => [a.offset, a.bytes]), [[0, T.CHUNK_BYTES], [T.CHUNK_BYTES, 5]]);
  }
  // Through a relay, or a file small enough to go whole in one command: never tried.
  const small = hub();
  await T.uploadFile(small.send, new File([new Uint8Array(T.DIRECT_UPLOAD_MIN)], "s.bin"), "s.bin", "application/octet-stream", { direct: { origin: "http://127.0.0.1:7420", ticket: async () => assert.fail("not for a small file") } });
  assert.equal(small.calls.length, 1);
  const h = hub();
  await T.uploadFile(h.send, f, f.name, f.type, { relay: true, direct: { origin: "http://127.0.0.1:7420", ticket: async () => assert.fail("not through a relay") } });
  assert.ok(h.calls.length > 0);
});

test("pipelined pieces across a line drop: every unanswered piece told again in order is taken where its bytes are, and the file is whole", async () => {
  // The hub as `attachments.rs` `keep_piece` keeps pieces (pipelined_upload): one where the upload has got to is
  // added; one told again whose bytes are already in place before that is taken as it was; anything else refused.
  const held = new Map();
  const apply = (args) => {
    const bytes = Buffer.from(args.data, "base64");
    let cur = args.offset === 0 ? Buffer.alloc(0) : held.get(args.upload_id) ?? Buffer.alloc(0);
    const end = args.offset + bytes.length;
    if (args.offset === cur.length) cur = Buffer.concat([cur, bytes]);
    else if (!(end <= cur.length && cur.subarray(args.offset, end).equals(bytes) && (!args.done || end === cur.length))) {
      return { ok: false, reason: `the upload holds ${cur.length} bytes: send the piece from offset ${cur.length}` };
    }
    held.set(args.upload_id, cur);
    return args.done ? { ok: true, output: { id: "att_resent", name: args.name, mime: args.mime } } : { ok: true, output: { kind: "done" } };
  };
  // The line: each command applied as it goes, answered in order a turn later. Once two pieces are applied and not
  // yet answered, the line drops: their answers are lost, and every command not answered is sent again, in order, on
  // the next line (`engine.ts`), each applied again.
  const unanswered = [];
  let drops = 0;
  let toldAgain = 0;
  const send = (name, args) =>
    new Promise((resolve) => {
      unanswered.push({ args, resolve, answer: apply(args) });
      if (drops === 0 && unanswered.length >= 2) {
        drops++;
        for (const u of unanswered) {
          u.answer = apply(u.args);
          toldAgain++;
        }
      }
      setTimeout(() => {
        const u = unanswered.shift();
        u.resolve(u.answer);
      }, 1);
    });
  const size = 7 * T.CHUNK_BYTES + 3;
  const bytes = new Uint8Array(size).map((_, i) => (i * 7) % 253);
  const f = new File([bytes], "dropped.bin", { type: "application/octet-stream" });
  const kept = await T.uploadFile(send, f, f.name, f.type, { pipelined: true });
  assert.equal(kept.id, "att_resent");
  assert.equal(drops, 1, "the line dropped once");
  assert.ok(toldAgain >= 2, `${toldAgain} applied but unanswered pieces told again`);
  assert.ok([...held.values()][0].equals(Buffer.from(bytes)), "every piece once, in order: the file");
});
