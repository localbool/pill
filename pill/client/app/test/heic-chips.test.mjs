// A phone's HEIC photo in a message, in Chrome (which draws no HEIC) against a real hub that made no JPEG preview of it
// (no converter where it runs, as on a Linux hub with none installed): its chip opens the photo in Review, decoded in
// the page, whether it is still uploading, kept by the hub, or sent. libheif is loaded only then, in the decode worker
// (never on the page's own thread), from a chunk of its own, never with the app, under the app's own
// Content-Security-Policy: from its own address, nothing fetched from anywhere else, nothing the policy refuses. A
// damaged one opens in the Deliverable Surface beside its thread, named, with Download.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
/** A 960x640 HEIC (made from a drawn picture with macOS `sips`): what an iPhone's photo is, small. */
const DUSK = readFileSync(resolve(HERE, "fixtures/dusk-960x640.heic")).toString("base64");

const FIELD = `document.querySelector('#msg')`;
const msg = `${FIELD}.value`;
const setMsg = (v) => `(() => { const t = ${FIELD}; t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const caretEnd = `(() => { const t = ${FIELD}; t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`;
const FILES = `(() => {
  const dusk = Uint8Array.from(atob(${J(DUSK)}), (c) => c.charCodeAt(0));
  window.__files = {
    'dusk.heic': () => new File([dusk], 'dusk.heic', { type: 'image/heic' }),
    'broken.heic': () => new File([dusk.slice(0, 600)], 'broken.heic', { type: 'image/heic' }),
  };
  return true;
})()`;
const paste = (name) => `(() => { const t = ${FIELD}; t.focus(); const d = new DataTransfer(); d.items.add(window.__files[${J(name)}]()); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`;
/**
 * Every read the page makes, noted; and the hub's preview of a kept photo refused as a hub with no converter refuses
 * it (it keeps none), whatever converters this machine has. Sends noted, an upload held back while `__holdUpload`.
 */
const SPY = `(() => {
  const p = __pill.the();
  if (p.__heicSpy) return true;
  p.__heicSpy = true;
  window.__reads = [];
  window.__sent = [];
  const read = p.read.bind(p), send = p.send.bind(p);
  p.read = (n, a) => { window.__reads.push(n); return n === 'attachment.picture' ? Promise.reject(new Error('no picture is kept under that id')) : read(n, a); };
  p.send = (n, a, x) => {
    window.__sent.push([n, a]);
    const r = send(n, a, x);
    return n === 'attachment.upload' && window.__holdUpload ? { ...r, answer: new Promise((ok) => (window.__letUpload = () => ok(r.answer))) } : r;
  };
  return true;
})()`;
/** What the page's own thread loaded of libheif (a worker's loads are its own, never the page's). */
const LIBHEIF = `performance.getEntriesByType('resource').filter((e) => /libheif/.test(e.name)).map((e) => e.name)`;
/** The decode worker's script and libheif's chunk, as requested by the page or the worker since `from`. */
const decoderLoads = (app, from) =>
  app.requests.slice(from).filter((r) => /^\/assets\/(heic\.worker|libheif)[^/]*\.js$/.test(new URL(r.url).pathname));

async function press(app, sel) {
  const at = await app.until(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : false; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
}

const REVIEW = `document.querySelector('.dlo')`;
/** The Deliverable Overlay's picture once drawn: its title, its address and the size the browser drew it at. */
const review = `(() => { const r = ${REVIEW}; const img = r?.querySelector('img.dla-img'); if (!img || !img.complete || !img.naturalWidth) return false; return { title: r.querySelector('.dlv-title')?.textContent ?? '', src: img.getAttribute('src') ?? '', width: img.naturalWidth, height: img.naturalHeight }; })()`;
const closeReview = async (app) => {
  await app.run(`(${REVIEW}.querySelector('.dlo-done').click(), true)`);
  await app.until(`!${REVIEW}`);
};
// Anything the overlay does not show opens in the Deliverable Surface beside its thread, never a popup (2.5; 19, point 11).
const SURFACE = `document.querySelector('section.dlv:not([data-placement=inline]):not(.dlo section.dlv)')`;
/**
 * The surface once it has said what it shows: the bar's title, the canvas's notice (its adapter's, once the picture
 * failed to draw, or the fallback card's), and where it is placed.
 */
const surface = `(() => { const s = ${SURFACE}; const n = s?.querySelector('.dlv-canvas[data-side=main] :is(.dla-notice, .dlv-fallback)'); if (!n) return false; return { title: s.querySelector('.dlv-title')?.textContent ?? '', body: n.textContent ?? '', placement: s.dataset.placement }; })()`;

test("in Chrome, against a hub that made no preview, a HEIC chip opens its photo decoded in the page", async (t) => {
  // Under the app's production headers (`pages`: `dist/_headers`, the policy the hub's `APP_CSP` mirrors), opened at
  // the address that reaches the hub; every policy violation noted from the page's first script on.
  const app = await openApp({ pages: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.effectiveDirective + ' ' + e.blockedURI));` });
    await app.send("Page.navigate", { url: `http://localhost:${app.port}/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    // A thread of work of its own, made here: never a contact's conversation (the seed makes one as the app runs,
    // where the hub rightly shows none of the owner's files), on the harness the seeded node runs.
    execFileSync(HUB, ["cmd", "thread.create", J({ title: "HEIC photos", harness: "claude-code" }), "--data", app.hub]);
    const home = rows(app.hub, "thread").find((t) => t.title === "HEIC photos");
    assert.ok(home, "the thread is made");
    await app.run(`__pill.go({ project: ${J(home.project ?? null)}, screen: { kind: "thread", id: ${J(home.id)} } })`);
    await app.until(`!!document.querySelector('.th #msg')`);
    assert.equal(await app.run(`createImageBitmap(new Blob([Uint8Array.from(atob(${J(DUSK)}), (c) => c.charCodeAt(0))], { type: 'image/heic' })).then(() => true, () => false)`), false, "this browser draws no HEIC of its own");
    assert.deepEqual(await app.run(LIBHEIF), [], "libheif is not loaded with the app");
    // The policy the hub serves the app under, as a browser holds it: WebAssembly allowed, scripts only its own.
    const csp = await app.run(`fetch(location.href).then((r) => r.headers.get('content-security-policy') ?? '')`);
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'(;|$)/, `served under the app's policy: ${csp}`);
    assert.doesNotMatch(csp, /'unsafe-eval'|script-src[^;]*(https?:|\*)/, "no other script source");
    // Every request from here on, the page's and its workers', and anything the policy refuses.
    await app.watchFrames();
    const seen = app.requests.length;
    // A request the page itself makes: its session is the page's, so the worker's are told apart from it.
    await app.run(`fetch('/pill-build.json?from-the-page').then((r) => r.status)`);
    const page = app.requests.find((r) => r.url.includes("from-the-page"))?.session;
    assert.ok(page !== undefined, "the page's own request is seen");
    await app.run(SPY);
    await app.run(FILES);

    step("still uploading: the chip opens the photo at once, decoded from this device's bytes");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    await app.run(`window.__holdUpload = true`);
    await app.run(paste("dusk.heic"));
    await app.until(`!!document.querySelector('#msg .ich[data-pending]')`);
    await press(app, "#msg .ich[data-pending] .icht");
    let got = await app.until(review, 30_000);
    assert.deepEqual([got.title, got.width, got.height], ["dusk.heic", 960, 640]);
    assert.match(got.src, /^blob:/);
    assert.deepEqual(await app.run(`window.__reads.filter((n) => n.startsWith('attachment.'))`), [], "the hub is never asked: it keeps nothing yet");
    // Decoded in the worker: its script and libheif, each a chunk of the app's own, libheif fetched by the worker alone.
    const loads = decoderLoads(app, seen);
    assert.ok(loads.some((r) => /\/heic\.worker[^/]*\.js$/.test(r.url)), `the decode worker started, on demand: ${J(loads)}`);
    const libs = loads.filter((r) => /\/libheif[^/]*\.js$/.test(r.url));
    assert.ok(libs.length >= 1, `libheif loaded, on demand: ${J(loads)}`);
    assert.ok(libs.every((r) => r.session !== page), `by the worker, never the page: ${J(libs)}`);
    assert.deepEqual(await app.run(LIBHEIF), [], "never on the page's own thread");
    await closeReview(app);
    assert.equal(await app.run(`document.querySelectorAll('.dlo img.dla-img').length`), 0);

    step("kept by the hub, which made no preview: the chip asks for the preview, then decodes its own bytes");
    await app.run(`(window.__holdUpload = false, window.__letUpload?.(), true)`);
    await app.until(`!document.querySelector('#msg .ich[data-pending]') && /\\[\\[pill:att:att_[0-9A-Z]{26}:dusk\\.heic\\]\\]/.test(${msg})`, 20_000);
    await app.run(`window.__reads.length = 0`);
    await press(app, "#msg .ich[data-token-type=att] .icht");
    got = await app.until(review, 30_000);
    assert.deepEqual([got.title, got.width, got.height], ["dusk.heic", 960, 640]);
    assert.deepEqual(await app.run(`window.__reads.filter((n) => n.startsWith('attachment.'))`), ["attachment.picture"], "the preview first; the photo never read back");
    await closeReview(app);

    step("sent: the bubble's chip opens it from the hub's copy, decoded in the page");
    const token = await app.run(`(/\\[\\[pill:att:att_[0-9A-Z]{26}:dusk\\.heic\\]\\]/.exec(${msg}) ?? [''])[0]`);
    await app.run(setMsg(`Sunset from the hill ${token}`));
    await app.run(`window.__sent.length = 0`);
    await app.run(`document.querySelector('.th .comp .snd').click()`);
    await app.until(`window.__sent.some(([n]) => n === 'thread.send_attached' || n === 'thread.send')`);
    const sentChip = `.th .me[data-k] button.ech.file`;
    await app.until(`[...document.querySelectorAll(${J(sentChip)})].some((b) => b.textContent.includes('dusk.heic'))`, 30_000);
    await app.run(`window.__reads.length = 0`);
    await press(app, sentChip);
    got = await app.until(review, 30_000);
    assert.deepEqual([got.title, got.width, got.height], ["dusk.heic", 960, 640]);
    assert.match(got.src, /^blob:/);
    const reads = await app.run(`window.__reads.filter((n) => n.startsWith('attachment.'))`);
    assert.deepEqual([reads[0], reads[1]], ["attachment.file", "attachment.picture"], `its head, then the preview, then the photo: ${J(reads)}`);
    assert.ok(reads.slice(2).every((n) => n === "attachment.file"), J(reads));
    await closeReview(app);
    assert.deepEqual(await app.run(LIBHEIF), [], "the page's own thread never loaded libheif for any of the three");

    step("a damaged HEIC opens in the Deliverable Surface beside its thread, named, with Download");
    await app.run(setMsg(""));
    await app.run(caretEnd);
    await app.run(paste("broken.heic"));
    await app.until(`!document.querySelector('#msg .ich[data-pending]') && /broken\\.heic/.test(${msg})`, 20_000);
    await press(app, `#msg .ich[title^="broken.heic"] .icht`);
    const named = await app.until(surface, 30_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`(document.querySelector('.rvw') ?? ${SURFACE})?.outerHTML?.slice(0, 1500) ?? 'nothing open'`)}`);
    });
    assert.equal(named.title, "broken.heic");
    assert.equal(named.placement, "panel", "beside its thread");
    assert.match(named.body, /can.t be shown/);
    assert.equal(await app.run(`!${REVIEW}`), true, "never Review: nothing in it to draw");
    // Download, from the surface's More menu: its own bytes, as they are.
    await press(app, `section.dlv .dlv-bar [aria-label="More"]`);
    await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === 'Download')`, 10_000);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });

    const refused = app.said.filter((s) => s.level === "error" && /Content Security Policy|wasm|libheif/i.test(s.text));
    assert.deepEqual(refused, [], "no policy refused the decoder");
    assert.deepEqual(await app.run(`window.__violations`), [], "no Content-Security-Policy violation");
    // Only the app's own address was reached: the chunk, the hub's reads, nothing elsewhere.
    const own = new URL(await app.run("location.href")).host;
    const elsewhere = app.requests.slice(seen).map((r) => r.url).filter((u) => !/^(blob|data):/.test(u) && new URL(u).host !== own);
    assert.deepEqual(elsewhere, [], "nothing fetched from anywhere else");
    // The worker and libheif from the app's own address alone, by the worker (started again after it was idle a while,
    // so perhaps more than once), and nothing of theirs refused by the policy.
    const fetched = decoderLoads(app, seen);
    assert.ok(fetched.length >= 2, J(fetched));
    assert.ok(fetched.every((r) => new URL(r.url).host === own), `from the app's own address: ${J(fetched)}`);
    assert.ok(fetched.filter((r) => /libheif/.test(r.url)).every((r) => r.session !== page), J(fetched));
    assert.deepEqual(app.failures.filter((f) => f.blockedReason === "csp"), [], "nothing the policy blocked, the worker's requests included");
  } finally {
    await app.close();
  }
});
