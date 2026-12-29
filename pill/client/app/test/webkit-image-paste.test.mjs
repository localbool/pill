// A macOS HDR screenshot pasted in Safari or the desktop app (WKWebView) (attach/webkitImagePaste.ts): WebKit gives
// the page a paste whose types say `Files` with no file, no item and no words, and hands the picture over only to an
// editable area the paste lands in, as `<img src="data:image/tiff;base64,…">` on its `beforeinput`.
// - such a paste is told from every other (a real file, words, a spreadsheet's cells, nothing);
// - only raster `data:` pictures are read from the markup: never a web, file or script address, never SVG;
// - PNG, JPEG, WebP and GIF go up as they are; TIFF, HEIC and BMP are drawn again as a PNG, or go up as they are
//   when the browser cannot read them; base64 that does not read is nothing, never a throw;
// - in the app: the composer and a paste on the thread each take it through the trap, once, with
//   the focus and the caret given back; a queued message being edited takes none; a paste WebKit hands nothing for
//   leaves the trap empty and the focus where it was; a pasted picture's loading chip opens from this device while
//   it uploads, its bytes let go once it settles, kept or refused; a send while it is drawn goes at once as a waiting
//   message (`uploadSend.ts`), never an error, and what is sent after it goes after it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openApp, ownThread } from "./browser.mjs";

const W = await load("attach/webkitImagePaste");

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A clipboard as WebKit gives one: its types, `files`, `items` and words by type. */
function clip({ types = [], files = [], items = [], plain = "", html = "" } = {}) {
  return { types, files, items, getData: (t) => (t === "text/plain" ? plain : t === "text/html" ? html : "") };
}

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const TIFF_BYTES = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** A 2×2 24-bit BMP: a picture every Chrome reads and no clipboard would send as it is. */
function bmp() {
  const row = 2 * 3 + 2; // padded to 4 bytes
  const size = 54 + row * 2;
  const b = Buffer.alloc(size);
  b.write("BM", 0, "ascii");
  b.writeUInt32LE(size, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(2, 18);
  b.writeInt32LE(2, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * 2, 34);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) b.set([0x20, 0x80 + x * 0x40, 0xf0 - y * 0x60], 54 + y * row + x * 3);
  return new Uint8Array(b);
}

// ------------------------------------------------------------------------------------------------------ no page

test("a ghost file paste is told from a real file, words, cells and nothing", () => {
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files"] })), true, "Files listed, nothing in it");
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files"], html: "   ", plain: " \n" })), true, "only space is no words");
  const f = new File([PNG_BYTES], "shot.png", { type: "image/png" });
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files"], files: [f] })), false, "a real file");
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files"], items: [{ kind: "file", type: "image/png", getAsFile: () => f }] })), false, "a file only in items");
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files", "text/plain"], plain: "hello" })), false, "words");
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files", "text/html", "text/plain"], plain: "Q1\t120", html: "<table><tr><td>Q1</td></tr></table>" })), false, "a spreadsheet's cells");
  assert.equal(W.isGhostFilePaste(clip({ types: ["Files", "text/html"], html: '<img src="data:image/png;base64,AAAA">' })), false, "markup of its own");
  assert.equal(W.isGhostFilePaste(clip({ types: [] })), false, "an empty clipboard");
  assert.equal(W.isGhostFilePaste(clip({ types: ["text/plain"] })), false, "no Files");
  assert.equal(W.isGhostFilePaste(null), false);
  assert.equal(W.isGhostFilePaste(undefined), false);
});

test("only raster data: pictures, by an allowlist, are read from pasted markup", () => {
  const tiff = `data:image/tiff;base64,${b64(TIFF_BYTES)}`;
  const png = `data:image/png;base64,${b64(PNG_BYTES)}`;
  assert.deepEqual(W.extractDataUriImages(`<meta charset="utf-8"><img src="${tiff}">`), [tiff], "WebKit's HDR screenshot");
  assert.deepEqual(W.extractDataUriImages(`<img src='${tiff}'><p>x</p><IMG alt="b" SRC="${png}">`), [tiff, png], "many, in order");
  assert.deepEqual(W.extractDataUriImages(`<img src="${png}"><img src="${png}">`), [png], "once each");
  for (const mime of ["image/jpeg", "image/gif", "image/webp", "image/x-tiff", "image/heic", "image/heif", "image/bmp", "image/avif"])
    assert.equal(W.dataImageUris([`data:${mime};base64,AAAA`]).length, 1, mime);
  const none = [
    '<img src="https://example.com/a.png">',
    '<img src="http://example.com/a.png">',
    '<img src="file:///Users/me/a.png">',
    '<img src="javascript:alert(1)">',
    '<img src="blob:https://example.com/1">',
    '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
    '<img src="data:image/svg;base64,PHN2Zz48L3N2Zz4=">',
    '<img src="data:image/x-icon;base64,AAAA">',
    '<img src="data:image/vnd.microsoft.icon;base64,AAAA">',
    '<img src="data:text/html;base64,PGI+eDwvYj4=">',
    '<img src="data:image/png,%89PNG">',
    `<a href="${png}">a link</a>`,
    "",
  ];
  for (const html of none) assert.deepEqual(W.extractDataUriImages(html), [], html);
  assert.deepEqual(W.extractDataUriImages(null), []);
  assert.deepEqual(W.dataImageUris([" " + png + " ", "data:IMAGE/PNG;base64,AAAA", "data:image/svg+xml;base64,AA==", "data:image/svg;base64,AA==", "https://x/y.png"]), [png, "data:IMAGE/PNG;base64,AAAA"]);
});

test("base64 pictures decode cleanly, with the platform's decoder or without; base64 that does not read is nothing, never a throw", () => {
  const native = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  let used = 0;
  try {
    for (const fromBase64 of [(s) => (used++, new Uint8Array(Buffer.from(s, "base64"))), undefined]) {
      if (fromBase64) Object.defineProperty(Uint8Array, "fromBase64", { value: fromBase64, configurable: true, writable: true });
      else delete Uint8Array.fromBase64;
      const got = W.decodeBase64Image(`data:image/png;base64,${b64(PNG_BYTES)}`);
      assert.equal(got.mime, "image/png");
      assert.deepEqual([...got.bytes], [...PNG_BYTES]);
      // Line breaks and spaces inside the base64, a parameter before it, an upper-case type, space around it.
      const wrapped = b64(TIFF_BYTES).replace(/(.{4})/g, "$1\n ");
      const t = W.decodeBase64Image(`  data:Image/TIFF;name=shot.tiff;base64,${wrapped}\n`);
      assert.equal(t.mime, "image/tiff");
      assert.deepEqual([...t.bytes], [...TIFF_BYTES]);
      // `image/x-tiff` is read as the TIFF it is.
      assert.equal(W.decodeBase64Image(`data:image/x-tiff;base64,${b64(TIFF_BYTES)}`).mime, "image/tiff");
    }
    assert.equal(used, 3, "the platform's decoder where there is one");
  } finally {
    if (native) Object.defineProperty(Uint8Array, "fromBase64", native);
    else delete Uint8Array.fromBase64;
  }
  for (const bad of ["data:image/png;base64,", "data:image/png;base64,***", "data:image/png;base64,A", "data:image/png;base64,AB=C", "data:image/svg+xml;base64,PHN2Zz4=", "data:image/svg;base64,PHN2Zz4=", "data:image/x-icon;base64,AAAA", "data:image/png,plain", "https://example.com/a.png", "", null])
    assert.equal(W.decodeBase64Image(bad), null, String(bad));
});

test("PNG, JPEG, WebP and GIF go up as they are; TIFF and HEIC as a PNG, or as they are when they cannot be read", async () => {
  let drawn = 0;
  const never = async () => (drawn++, new Blob(["never"], { type: "image/png" }));
  for (const [mime, name] of [["image/png", "pasted-image.png"], ["image/jpeg", "pasted-image.jpg"], ["image/webp", "pasted-image.webp"], ["image/gif", "pasted-image.gif"]]) {
    const f = await W.dataUriToFile(`data:${mime};base64,${b64(PNG_BYTES)}`, never);
    assert.equal(f.name, name);
    assert.equal(f.type, mime);
    assert.deepEqual(new Uint8Array(await f.arrayBuffer()), PNG_BYTES, `${mime} byte for byte`);
  }
  assert.equal(drawn, 0, "never drawn again");

  // Drawn again as a PNG.
  const seen = [];
  const toPng = async (bytes, mime) => (seen.push([mime, bytes.length]), new Blob([PNG_BYTES], { type: "image/png" }));
  for (const mime of ["image/tiff", "image/x-tiff", "image/heic", "image/heif", "image/bmp", "image/avif"]) {
    const f = await W.dataUriToFile(`data:${mime};base64,${b64(TIFF_BYTES)}`, toPng);
    assert.equal(f.name, "pasted-image.png", mime);
    assert.equal(f.type, "image/png", mime);
    assert.equal(f.size, PNG_BYTES.length);
  }
  assert.deepEqual(seen[0], ["image/tiff", TIFF_BYTES.length]);
  assert.deepEqual(seen[1], ["image/tiff", TIFF_BYTES.length], "x-tiff drawn as the TIFF it is");

  // Not readable (no answer, a throw, no page at all): the picture as it came, so it is still attached.
  for (const fail of [async () => null, async () => { throw new Error("decode"); }, W.transcodeToPng]) {
    const f = await W.dataUriToFile(`data:image/tiff;base64,${b64(TIFF_BYTES)}`, fail);
    assert.equal(f.name, "pasted-image.tiff");
    assert.equal(f.type, "image/tiff");
    assert.deepEqual(new Uint8Array(await f.arrayBuffer()), TIFF_BYTES);
  }
  const xtiff = await W.dataUriToFile(`data:image/x-tiff;base64,${b64(TIFF_BYTES)}`, async () => null);
  assert.deepEqual([xtiff.name, xtiff.type], ["pasted-image.tiff", "image/tiff"], "never pasted-image.bin");
  const heic = await W.dataUriToFile(`data:image/heic;base64,${b64(TIFF_BYTES)}`, async () => null);
  assert.deepEqual([heic.name, heic.type], ["pasted-image.heic", "image/heic"]);

  assert.equal(await W.dataUriToFile("data:image/png;base64,!!!!"), null, "invalid base64");
  assert.equal(await W.dataUriToFile("data:image/svg;base64,PHN2Zz4="), null, "SVG by any name");
  const many = await W.filesFromDataUris([`data:image/png;base64,${b64(PNG_BYTES)}`, "data:image/png;base64,!!!!", `data:image/tiff;base64,${b64(TIFF_BYTES)}`], async () => null);
  assert.deepEqual(many.map((f) => f.name), ["pasted-image.png", "pasted-image.tiff"]);
});

test("each picture is decoded in a task of its own, after the paste's turn, and its promise never rejects", async () => {
  const drawn = [];
  const slow = (ms) => async (bytes, mime) => (await sleep(ms), drawn.push(mime), new Blob([PNG_BYTES], { type: "image/png" }));
  const native = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  let decoded = 0;
  Object.defineProperty(Uint8Array, "fromBase64", { value: (s) => (decoded++, new Uint8Array(Buffer.from(s, "base64"))), configurable: true, writable: true });
  try {
    const works = W.fileWorks([`data:image/bmp;base64,${b64(TIFF_BYTES)}`, "data:image/png;base64,!!!!", `data:image/jpeg;base64,${b64(PNG_BYTES)}`], slow(30));
    assert.equal(works.length, 3);
    assert.equal(decoded, 0, "nothing decoded in the paste's own turn");
    await Promise.resolve();
    assert.equal(decoded, 0, "nor in its microtasks");
    const got = await Promise.all(works);
    assert.deepEqual(got.map((f) => f && [f.name, f.type]), [["pasted-image.png", "image/png"], null, ["pasted-image.jpg", "image/jpeg"]]);
    assert.deepEqual(drawn, ["image/bmp"]);
    assert.deepEqual((await W.settledFiles([Promise.reject(new Error("x")), Promise.resolve(null), works[2]])).map((f) => f.name), ["pasted-image.jpg"]);
  } finally {
    if (native) Object.defineProperty(Uint8Array, "fromBase64", native);
    else delete Uint8Array.fromBase64;
  }
});

test("a paste that is no ghost, or already prevented, is left alone without a page", () => {
  const e = { defaultPrevented: false, clipboardData: clip({ types: ["text/plain"], plain: "hi" }) };
  assert.equal(W.captureGhostFilePaste(e, () => assert.fail("no files")), false);
  const prevented = { defaultPrevented: true, clipboardData: clip({ types: ["Files"] }) };
  assert.equal(W.captureGhostFilePaste(prevented, () => assert.fail("no files")), false);
});

// ---------------------------------------------------------------------------------------------------------- the app

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const spy = `(() => { const p = __pill.the(); if (p.__spy) return true; const o = p.send.bind(p); p.__spy = true; window.__sent = []; p.send = (n, a, x) => { window.__sent.push([n, a]); return o(n, a, x); }; return true; })()`;
const setMsg = (v) => `(() => { const t = document.querySelector('.th #msg'); t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const caretEnd = `(() => { const t = document.querySelector('.th #msg'); t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`;
const msg = `document.querySelector('.th #msg').value`;
// The first bytes as base64, whether the line carried them as base64 or as bytes (`binary_bytes`).
const uploads = `window.__sent.filter(([n]) => n === 'attachment.upload').map(([, a]) => ({ name: a.name, mime: a.mime, head: typeof a.data === 'string' || a.data == null ? String(a.data ?? '').slice(0, 12) : btoa(String.fromCharCode(...new Uint8Array(a.data.buffer ?? a.data, a.data.byteOffset ?? 0, 9))) }))`;
// A message as it goes: with what it carries in place (`thread.send_attached`), or words alone.
const sends = `window.__sent.filter(([n]) => ['thread.send', 'thread.steer', 'thread.send_attached'].includes(n)).map(([n, a]) => ({ n, text: String(a.text ?? ''), attachments: a.attachments ?? [] }))`;
// Each chip is its host and, drawn a moment later, its token inside: counted by host, read by token.
const attChips = `new Set([...document.querySelectorAll('.th #msg [data-token-type=att]')].map((c) => c.closest('[contenteditable=false]') ?? c)).size`;
const chips = `[...document.querySelectorAll('.th #msg .ich[data-token-type=att]')].map((c) => ({ label: c.querySelector('.icht')?.textContent ?? '', pending: c.hasAttribute('data-pending') || !!c.querySelector('[data-pending]') || !!c.closest('[data-pending]') }))`;
const pendingNow = `document.querySelector('.th #msg').__api.serialized().pending`;
const why = `document.querySelector('.th .comp .why')?.textContent ?? ''`;
const TRAP = "[data-pill-paste-trap]";
/** Holds every canvas's PNG back `ms` (a large TIFF drawn again), until `release`. */
const slowCanvas = (ms) => `(() => { const P = HTMLCanvasElement.prototype; if (!P.__toBlob) P.__toBlob = P.toBlob; P.toBlob = function (cb, ...a) { return P.__toBlob.call(this, (b) => setTimeout(() => cb(b), ${ms}), ...a); }; return true; })()`;
const release = `(() => { const P = HTMLCanvasElement.prototype; if (P.__toBlob) (P.toBlob = P.__toBlob, delete P.__toBlob); return true; })()`;

/**
 * A ghost paste as WebKit sends one, on the element `target` names; then, as WebKit does in the same turn, `html` on
 * the trap's `beforeinput` (left out: WebKit hands nothing over). What the page looked like at each point: whether the
 * trap had the focus and where it stood, every scroller's place before and after, whether each event was cancelled,
 * the chips loading in the words at once, and whether the trap is still in the page.
 */
const ghost = (target, html) => `(() => {
  const scrolls = () => J([window.scrollX, window.scrollY, ...[...document.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e.className, e.scrollTop, e.scrollLeft])]);
  const J = JSON.stringify;
  const t = ${target};
  const before = scrolls();
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { types: ['Files'], files: [], items: [], getData: () => '' } });
  window.__lastGhost = e;
  t.dispatchEvent(e);
  const a = document.activeElement;
  const trap = document.querySelector(${J(TRAP)});
  const out = { trapFocused: !!a && a.matches(${J(TRAP)}), pasteCancelled: e.defaultPrevented, scrolled: scrolls() !== before };
  out.trapIn = trap ? (trap.closest('[role=dialog]') ? 'dialog' : trap.parentElement === document.body ? 'body' : 'elsewhere') : null;
  ${html === undefined ? "" : `
  if (trap) {
    const d = new DataTransfer(); d.setData('text/html', ${J(html)});
    const bi = new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true });
    trap.dispatchEvent(bi);
    out.beforeinputCancelled = bi.defaultPrevented;
    out.loadingAtOnce = ${attChips};
  }`}
  const b = document.activeElement;
  out.after = b ? (b.id || b.tagName) : null;
  out.trapAfter = !!b && b.matches(${J(TRAP)});
  out.trapLeft = !!document.querySelector(${J(TRAP)});
  out.scrolledAfter = scrolls() !== before;
  return out;
})()`;

/** Until no upload is on its way in the composer: no chip loading, nothing pending. */
async function settle(app) {
  await app.until(`!document.querySelector('.th #msg [data-pending]') && !${pendingNow}`, 15_000);
}

test("an HDR screenshot pasted in WebKit is read through the trap: at the caret at once, on the thread; once each, in order", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await ownThread(app, "A pasted screenshot");
    await app.run(spy);
    const bmpUri = `data:image/bmp;base64,${b64(bmp())}`;
    const xtiffUri = `data:image/x-tiff;base64,${b64(TIFF_BYTES)}`;
    const jpegUri = `data:image/jpeg;base64,${b64(PNG_BYTES)}`;

    step("in the words: a loading chip at the caret at once; the picture uploaded once as a PNG; nothing of the markup runs");
    await app.run(setMsg("hello world"));
    await app.run(`(() => { const t = document.querySelector('.th #msg'); t.focus(); const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !n.data.includes('hello')); const r = document.createRange(); r.setStart(n, n.data.indexOf('hello') + 5); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
    await sleep(50);
    await app.run(`(window.__sent.length = 0, delete window.__ran, true)`);
    // A web address, a script and an image whose failure would run code, beside the picture: none is read or run (the
    // markup is read in an inert document, never the page's).
    const html = `<meta charset="utf-8"><img src="${bmpUri}"><img src="https://example.com/x.png"><img src="x" onerror="window.__ran = 1"><script>window.__ran = 2</script>`;
    const r1 = await app.run(ghost(`document.querySelector('.th #msg')`, html));
    assert.deepEqual(r1, { trapFocused: true, pasteCancelled: false, scrolled: false, trapIn: "body", beforeinputCancelled: true, loadingAtOnce: 1, after: "msg", trapAfter: false, trapLeft: false, scrolledAfter: false }, J(r1));
    const up = await app.until(`(() => { const u = ${uploads}; return u.length ? u : false; })()`, 10_000);
    assert.equal(up.length, 1, J(up));
    assert.deepEqual([up[0].name, up[0].mime], ["pasted-image.png", "image/png"]);
    assert.ok(up[0].head.startsWith("iVBORw0KGgo"), `PNG bytes: ${up[0].head}`);
    const placed = await app.run(`(() => {
      const t = document.querySelector('.th #msg');
      const chip = t.querySelector('[data-token-type=att]');
      const host = chip?.closest('[contenteditable=false]') ?? chip;
      if (!host) return null;
      const r = document.createRange(); r.setStart(t, 0); r.setEndBefore(host);
      return { before: r.toString().replace(/[\\u200B\\uFEFF]/g, ''), imgs: t.querySelectorAll('img:not(.icth)').length, active: document.activeElement?.id };
    })()`);
    assert.deepEqual(placed, { before: "hello", imgs: 0, active: "msg" }, J(placed));
    await sleep(500);
    assert.equal((await app.run(uploads)).length, 1, "the page's own paste listener took nothing more");
    assert.equal(await app.run(`window.__ran ?? 0`), 0, "nothing in the markup ran");
    await settle(app);

    step("a picture that does not read: its loading chip goes, with nothing said, and nothing waits");
    await app.run(`window.__sent.length = 0`);
    const r2 = await app.run(ghost(`document.querySelector('.th #msg')`, '<img src="data:image/png;base64,!!!!">'));
    assert.equal(r2.loadingAtOnce, 2, `the bad one's chip stands at once beside the first: ${J(r2)}`);
    await app.until(`${attChips} === 1`, 5_000);
    await settle(app);
    assert.deepEqual(await app.run(`({ why: ${why}, sent: ${uploads}.length })`), { why: "", sent: 0 });

    step("markup with no raster picture (SVG, web, script, file): the insertion cancelled, the trap gone at once");
    const r3 = await app.run(ghost(`document.querySelector('.th #msg')`, '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="><img src="data:image/svg;base64,PHN2Zz48L3N2Zz4="><img src="https://example.com/a.png"><img src="javascript:alert(1)"><img src="file:///etc/passwd">'));
    assert.deepEqual([r3.beforeinputCancelled, r3.trapLeft, r3.after, r3.loadingAtOnce], [true, false, "msg", 1], J(r3));
    await sleep(300);
    assert.equal((await app.run(uploads)).length, 0);

    step("WebKit hands nothing over: the trap waits its moment, then goes, the focus back in the words");
    const r4 = await app.run(ghost(`document.querySelector('.th #msg')`));
    assert.deepEqual([r4.trapFocused, r4.pasteCancelled, r4.trapLeft], [true, false, true], J(r4));
    await app.until(`document.activeElement?.id === 'msg' && !document.querySelector(${J(TRAP)})`, 2_000);

    step("a key while the trap waits: it goes at once, the focus back before the key lands");
    await app.run(ghost(`document.querySelector('.th #msg')`));
    const k = await app.run(`(() => { document.querySelector(${J(TRAP)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })); return { active: document.activeElement?.id, trap: !!document.querySelector(${J(TRAP)}) }; })()`);
    assert.deepEqual(k, { active: "msg", trap: false });

    step("the same paste seen again (by the page after the words): captured once, the first capture still waiting");
    await app.run(`window.__sent.length = 0`);
    await app.run(ghost(`document.querySelector('.th #msg')`));
    const again = await app.run(`(() => { document.querySelector('.th').dispatchEvent(window.__lastGhost); return { trap: document.activeElement?.matches(${J(TRAP)}) ?? false, traps: document.querySelectorAll(${J(TRAP)}).length }; })()`);
    assert.deepEqual(again, { trap: true, traps: 1 });
    await app.run(`(() => { const d = new DataTransfer(); d.setData('text/html', ${J(`<img src="${jpegUri}">`)}); document.querySelector(${J(TRAP)}).dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`${uploads}.length === 1`, 10_000);
    await sleep(400);
    assert.deepEqual((await app.run(uploads)).map((u) => u.name), ["pasted-image.jpg"]);
    await settle(app);

    step("two pastes back to back: the first wait ended, the focus back, the second taken");
    await app.run(`window.__sent.length = 0`);
    await app.run(ghost(`document.querySelector('.th #msg')`));
    const r5 = await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="data:image/png;base64,${b64(PNG_BYTES)}">`));
    assert.deepEqual([r5.trapFocused, r5.after, r5.trapLeft], [true, "msg", false], J(r5));
    await app.until(`${uploads}.length === 1`, 10_000);
    assert.deepEqual((await app.run(uploads)).map((u) => [u.name, u.mime]), [["pasted-image.png", "image/png"]], "a PNG through the trap as it is");
    await settle(app);

    step("two pictures pasted one after the other keep their order, the slow one first");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    await app.run(`window.__sent.length = 0`);
    await app.run(slowCanvas(800));
    await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="${bmpUri}">`));
    await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="${jpegUri}">`));
    await app.until(`${uploads}.length === 2`, 10_000);
    await settle(app);
    await app.run(release);
    assert.deepEqual((await app.run(chips)).map((c) => c.label), ["pasted-image.png", "pasted-image.jpg"]);

    step("on the thread, nothing focused: a loading chip in the composer at once; an x-tiff the browser cannot read goes up as a TIFF");
    await app.run(setMsg(""));
    await app.run(`(document.activeElement?.blur?.(), getSelection().removeAllRanges(), true)`);
    await app.run(`window.__sent.length = 0`);
    const r6 = await app.run(ghost(`document.querySelector('.th')`, `<img src="${xtiffUri}">`));
    assert.deepEqual([r6.trapFocused, r6.trapAfter, r6.loadingAtOnce, r6.trapLeft], [true, false, 1, false], J(r6));
    const stray = await app.until(`(() => { const u = ${uploads}; return u.length ? u : false; })()`, 10_000);
    assert.deepEqual(stray.map((u) => [u.name, u.mime]), [["pasted-image.tiff", "image/tiff"]]);
    await sleep(500);
    assert.equal((await app.run(uploads)).length, 1, "once");
    await settle(app);

    step("a send while the picture is drawn: no error, the composer empty at once, the message waiting as a bubble");
    await app.run(setMsg("see this"));
    await app.run(caretEnd);
    await sleep(50);
    await app.run(`window.__sent.length = 0`);
    await app.run(slowCanvas(1500));
    const r8 = await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="${bmpUri}">`));
    assert.equal(r8.loadingAtOnce, 1, J(r8));
    assert.equal(await app.run(pendingNow), true, "the field has an upload on its way at once");
    await app.run(`(document.querySelector('.th form.comp').requestSubmit(), true)`);
    await app.until(`!!document.querySelector('.th .msgs .me-up')`, 2_000);
    assert.equal(await app.run(why), "", "nothing said wrong");
    assert.equal(await app.run(`document.querySelector('#msg-err')?.textContent ?? ''`), "");
    assert.equal(await app.run(msg), "", "the composer emptied at once");
    assert.equal(await app.run(pendingNow), false, "the picture went with the message");
    assert.deepEqual(await app.run(sends), [], "nothing sent while it is drawn");

    step("words typed and sent meanwhile wait behind it; both go in order once the picture is kept");
    await app.run(caretEnd);
    await app.send("Input.insertText", { text: "more" });
    await app.until(`${msg}.includes('more')`, 2_000);
    await app.run(`(document.querySelector('.th form.comp').requestSubmit(), true)`);
    await app.until(`document.querySelectorAll('.th .msgs .me-up').length === 2`, 2_000);
    assert.equal(await app.run(msg), "");
    assert.deepEqual(await app.run(sends), [], "the second waits behind the first");
    await app.until(`${uploads}.length === 1`, 10_000);
    await app.run(release);
    const sent = await app.until(`(() => { const s = ${sends}; return s.length === 2 ? s : false; })()`, 10_000);
    assert.equal(sent[0].n, "thread.send_attached", J(sent));
    assert.match(sent[0].text, /^see this ?\[\[pill:att:att_[0-9A-Z]{26}:pasted-image\.png\]\]$/, J(sent));
    assert.equal(sent[0].attachments.length, 1, `the picture goes with the words: ${J(sent)}`);
    assert.ok(sent[0].text.includes(sent[0].attachments[0]), `the chip's attachment is the one sent: ${J(sent)}`);
    assert.equal(sent[1].text, "more", `after it: ${J(sent)}`);
    await app.until(`!document.querySelector('.th .msgs .me-up')`, 10_000);
  } finally {
    await app.close();
  }
});

test("a queued message being edited takes no pasted screenshot", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    // A thread of its own that takes no turn: never a seeded one, whose state (a turn running, a question waiting, a
    // slot) the demo moves as the test runs. A blocking ask of the thread's own holds every message sent there in its
    // queue (the hub's `blocked_by`), and the composer queues instead of starting a turn once the device has the ask.
    const { id: thread } = await ownThread(app, "A queued message", app.world.projects[0]);
    const raised = JSON.parse(execFileSync(HUB, ["cmd", "ask.raise", J({ thread, title: "Hold the next turn", blocking: true, parts: [{ kind: "approve", action: "Take the next turn", does: "Lets the thread run what waits in its queue", where: "This thread", undo: "Nothing to undo" }] }), "--data", app.hub]).toString());
    const ask = raised?.result?.output?.ask?.id ?? null;
    assert.ok(ask, `raised a blocking ask: ${J(raised).slice(0, 500)}`);
    await app.until(`!!__pill.the().row('ask', ${J(ask)})`, 20_000);
    await app.run(spy);
    await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = 'Queued words'; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.run(`document.querySelector('.comp').requestSubmit(); true`);
    // Held by the ask, it waits in the queue strip, folded until it is opened (its head says how many wait).
    await app.until(`!!document.querySelector('.th .qs .qh')`, 30_000);
    await app.run(`(() => { const h = document.querySelector('.th .qs .qh'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await app.until(`[...document.querySelectorAll('.th .qs .qt')].some((m) => m.textContent.includes('Queued words'))`, 15_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(`(() => { const r = __pill.the().row('thread', ${J(thread)}); const a = __pill.the().row('ask', ${J(ask)}); return { state: r?.state, queued: (r?.queued ?? []).map((m) => String(m.text ?? '')), ask: a && { state: a.state, blocking: a.blocking, thread: a.thread }, sent: (window.__sent ?? []).map(([n]) => n), pending: [...document.querySelectorAll('.th .me-snt')].map((m) => m.textContent.slice(0, 80)), qs: !!document.querySelector('.th .qs'), err: document.querySelector('#msg-err')?.textContent ?? '', msg: document.querySelector('#msg')?.value ?? null }; })()`))}`);
    });
    // Its words show at once, from this device; what can be done with it comes once the hub has it.
    await app.until(`!!document.querySelector('.th .qs button[aria-label="Edit in the composer"]')`, 15_000);
    await app.run(`document.querySelector('.th .qs button[aria-label="Edit in the composer"]').click()`);
    await app.until(`document.querySelector('#msg').value === 'Queued words'`);
    await app.run(`(document.querySelector('#msg').focus(), window.__sent.length = 0, true)`);
    const r = await app.run(ghost(`document.querySelector('#msg')`, `<img src="data:image/png;base64,${b64(PNG_BYTES)}">`));
    assert.equal(r.trapFocused, false, `not even captured: ${J(r)}`);
    assert.equal(r.loadingAtOnce, undefined, J(r));
    assert.equal(r.trapIn, null, J(r));
    await sleep(500);
    assert.equal((await app.run(uploads)).length, 0);
    assert.equal(await app.run(`document.querySelector('#msg').value`), "Queued words");
    assert.equal(await app.run(`document.querySelectorAll('#msg [data-token-type=att]').length`), 0);
  } finally {
    await app.close();
  }
});

test("a pasted screenshot's loading chip opens from this device while it uploads, and its bytes are let go once it settles", async (t) => {
  const app = await openApp({ signal: t.signal });
  // A 1x1 PNG, as the trap hands one over: it goes up as it is.
  const shot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const REVIEW = `document.querySelector('.dlo')`;
  const review = `(() => { const r = ${REVIEW}; const img = r?.querySelector('img.dla-img'); if (!img) return false; return { title: r.querySelector('.dlv-title')?.textContent ?? '', img: img.getAttribute('src') ?? null }; })()`;
  const held = `document.querySelector('.th #msg').__heldFiles()`;
  /** The hub's answer to an upload held back a while; `refuse`: then refused. */
  const slowUpload = (refuse) =>
    `(() => { const p = __pill.the(); p.__beforeSlow ??= p.send; const o = p.__beforeSlow; p.send = (n, a, x) => { if (n !== 'attachment.upload') return o(n, a, x); const r = o(n, a, x); return { ...r, answer: new Promise((ok) => setTimeout(() => ok(${refuse ? `{ ok: false, reason: 'refused' }` : "r.answer"}), 2500)) }; }; return true; })()`;
  const unslow = `(() => { const p = __pill.the(); if (p.__beforeSlow) (p.send = p.__beforeSlow, delete p.__beforeSlow); return true; })()`;
  /** A real press at the middle of `sel`, as a person's click. */
  const press = async (sel) => {
    const at = await app.until(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : false; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  };
  const opensFromDevice = async () => {
    await press(`.th #msg .ich[data-pending] .icht`);
    const got = await app.until(review, 10_000);
    assert.match(got.img ?? "", /^blob:/, `drawn from this device's bytes: ${J(got)}`);
    assert.equal(got.title, "pasted-image.png");
    await app.run(`((${REVIEW}.querySelector('.dlo-done') ?? ${REVIEW}.querySelector('.dlv-bar .dlv-close')).click(), true)`);
    await app.until(`!${REVIEW}`);
  };
  try {
    await ownThread(app, "A screenshot while it uploads");
    await app.run(spy);
    await app.run(setMsg(""));
    await app.run(caretEnd);
    assert.deepEqual(await app.run(held), [], "nothing held before a paste");

    step("pressed while it uploads: the loading chip opens the picture from its bytes here, held under the chip's own id");
    await app.run(slowUpload(false));
    await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="${shot}">`));
    await app.until(`${uploads}.length === 1 && !!document.querySelector('.th #msg .ich[data-pending]')`, 10_000);
    const loading = await app.run(held);
    assert.equal(loading.length, 1, J(loading));
    assert.match(loading[0], /^up_/, J(loading));
    await opensFromDevice();
    assert.deepEqual(await app.run(held), loading, "the press neither took the chip off nor let its bytes go");

    step("kept by the hub: held under the hub's id alone, nothing left under the loading chip's");
    await app.run(unslow);
    await settle(app);
    await app.until(`(() => { const h = ${held}; return h.length === 1 && /^att_[0-9A-Z]{26}$/.test(h[0]); })()`, 5_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(held))}`);
    });
    const kept = /att_[0-9A-Z]{26}/.exec(await app.run(msg))?.[0];
    assert.deepEqual(await app.run(held), [kept], "under the id its chip now has");

    step("its chip taken off: nothing held");
    await press(`.th #msg .ich[data-token-type=att] .icx`);
    await app.until(`document.querySelectorAll('.th #msg .ich[data-token-type=att]').length === 0`);
    await app.until(`${held}.length === 0`, 5_000);

    step("refused by the hub: it opens while it loads, then the chip goes and nothing is held");
    await app.run(`window.__sent.length = 0`);
    await app.run(slowUpload(true));
    await app.run(ghost(`document.querySelector('.th #msg')`, `<img src="${shot}">`));
    await app.until(`${uploads}.length === 1 && !!document.querySelector('.th #msg .ich[data-pending]')`, 10_000);
    assert.equal((await app.run(held)).length, 1);
    await opensFromDevice();
    await app.until(`!document.querySelector('.th #msg .ich[data-token-type=att]')`, 10_000);
    await settle(app);
    await app.until(`${held}.length === 0`, 5_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(held))}`);
    });
    await app.run(unslow);
  } finally {
    await app.close();
  }
});
