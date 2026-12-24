// `#38144` (`itm_01MAACZHQNBAKQ81RZYM6HNT1K`) against the real hub and app: a picture deliverable opened beside its
// thread (Side Panel), Expanded, in Compare and on a phone, left open across `DeliverableView`'s reads again
// (`REREAD_MS`, 15 s): its loading surface (`.dla-media-wait`) never stands over it again, its `W × H` readout and its
// zoom stay, and its `<img>` stays the one drawn with its natural size. Then the revision shown changes on the hub (a
// proposal accepted from elsewhere) while its address stays: the same. A PNG and an SVG.
//
// `DLV_SHOTS=<folder>` keeps a picture of the file after a read again: Desktop 1440x900, Tablet 834x1194 (a finger) and
// Phone 390x844 (a finger), each in Dark and in Light. Needs `pill-hub` and the stand-in node built (`browser.mjs`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, rows, uploadKept } from "./deliverables-seed.mjs";
import { createHash } from "node:crypto";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const SHOTS = process.env.DLV_SHOTS ? resolve(process.env.DLV_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** One read again and a margin: `DeliverableView`'s `REREAD_MS` is 15 s. */
const REREAD = 16_500;

/** A PNG of `w` by `h`, a gradient with a disc. */
function png(w, h) {
  const row = w * 4 + 1;
  const raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * row + 1 + x * 4;
      const disc = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (Math.min(w, h) / 3) ** 2;
      raw[o] = disc ? 229 : Math.round(15 + (x / w) * 200);
      raw[o + 1] = disc ? 72 : Math.round(42 + (y / h) * 120);
      raw[o + 2] = disc ? 77 : 74;
      raw[o + 3] = 255;
    }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#3a6ea5"/><circle cx="400" cy="300" r="200" fill="#d9a441"/></svg>`, "utf8");

const idIn = (v, prefix) => J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1] ?? null;

/** A thread with a PNG (one committed revision and a proposal waiting) and an SVG, as its deliverables. */
function seed(hub) {
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = `Reread ${Date.now().toString(36)}`;
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").filter((t) => t.title === title).at(-1)?.id;
  assert.ok(thread, "the thread was made");
  const register = (name, mime, bytes, summary) => {
    const att = uploadKept(hub, name, mime, bytes);
    const deliverable = idIn(cmd(hub, "deliverable.register", { ...(project ? { project } : {}), thread, name, media_type: mime, source: { kind: "artifact", attachment: att } }, thread), "del");
    assert.ok(deliverable, `${name} registered`);
    cmd(hub, "deliverable.commit_revision", { deliverable, content_ref: { kind: "attachment", attachment: att }, sha256: sha(bytes), byte_size: bytes.length, summary }, thread);
    return deliverable;
  };
  // Larger than any view it opens in (Expanded is the whole 1440 × 900 window), so it is fitted below 1:1 everywhere.
  const a = png(1920, 1080);
  const b = png(1200, 800);
  const art = register("Launch key art.png", "image/png", a, "Key art on a clear ground");
  const head = hubRead(hub, "deliverables.get", { deliverable: art }).head?.id;
  const att = uploadKept(hub, "Launch key art.png", "image/png", b);
  cmd(hub, "deliverable.commit_revision", { deliverable: art, state: "proposed", content_ref: { kind: "attachment", attachment: att }, sha256: sha(b), byte_size: b.length, summary: "Key art, warmer", expect_head: head }, thread);
  const proposal = hubRead(hub, "deliverables.get", { deliverable: art }).proposed?.[0];
  assert.ok(proposal?.id && proposal.seq, "the proposal waits");
  const mark = register("Launch mark.svg", "image/svg+xml", SVG, "The mark");
  return { project, thread, art, proposal, mark };
}

const SURFACE = "section.dlv:not([data-placement=inline])";
const PANEL = ".th > .dlp section.dlv";

/** In the page: watches `root`'s main side for the wait standing again, the readout going and the `<img>` changing. */
const WATCH = `
  window.__img = (root) => {
    const side = root?.querySelector('.dlv-side[data-side=main]') ?? root;
    const i = side?.querySelector("img.dla-img");
    return {
      waits: root ? root.querySelectorAll(".dla-media-wait").length : -1,
      natural: i ? i.naturalWidth + "x" + i.naturalHeight : null,
      readout: side?.querySelector(".dla-readout.dla-tools-end")?.textContent ?? null,
      zoom: side?.querySelector(".dla-zoom")?.textContent?.trim() ?? null,
      imgs: root ? [...root.querySelectorAll("img.dla-img")].filter((x) => x.naturalWidth > 0).length : 0,
    };
  };
  window.__watch = (sel) => {
    const root = document.querySelector(sel);
    const side = root.querySelector('.dlv-side[data-side=main]') ?? root;
    const img0 = side.querySelector("img.dla-img");
    const readout0 = !!side.querySelector(".dla-readout.dla-tools-end");
    const seen = { wait: 0, readoutGone: 0, imgSwapped: 0, surfaceGone: 0 };
    const look = () => {
      if (!root.isConnected) return void seen.surfaceGone++;
      if (root.querySelector(".dla-media-wait")) seen.wait++;
      if (readout0 && !side.querySelector(".dla-readout.dla-tools-end")) seen.readoutGone++;
      if (side.querySelector("img.dla-img") !== img0) seen.imgSwapped++;
    };
    const mo = new MutationObserver(look);
    mo.observe(document.body, { subtree: true, childList: true, attributes: true });
    let on = true;
    const frame = () => { if (!on) return; look(); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    window.__w = { stop: () => { on = false; mo.disconnect(); return { ...seen }; } };
    return true;
  };
  true;
`;

async function device(app, { width, height, mobile = false, touch = false }) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile });
  await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(300);
}
async function reload(app, mode) {
  if (mode) await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
  await app.send("Page.reload", { ignoreCache: false });
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
  await sleep(300);
  await app.run(WATCH);
}
const go = async (app, project, screen) => {
  await app.run(`(__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
  await app.run(WATCH);
};
async function press(app, sel) {
  const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.ok(at, `${sel} is on the page`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
}
async function shot(app, name) {
  if (!SHOTS) return;
  const v = await app.run(`({ w: innerWidth, h: innerHeight })`);
  const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: v.w, height: v.h, scale: 1 } });
  (await import("node:fs")).writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(g.data, "base64"));
  console.log(`SHOT ${name}.png`);
}

/** The picture in `sel` loaded and fitted: no wait, its size read out (`readout`, when its bar shows one) and drawn. */
async function loaded(app, sel, readout, { both = false } = {}) {
  await app.until(`(() => { const s = __img(document.querySelector(${J(sel)})); return s.waits === 0 && s.imgs >= ${both ? 2 : 1} && (s.readout === null || s.readout === ${J(readout)}); })()`, 45_000);
  await sleep(300);
  return app.run(`__img(document.querySelector(${J(sel)}))`);
}

/** Left open across `n` reads again: nothing waited again, the same `<img>`, size and zoom. */
async function heldAcross(app, sel, label, before, n = 1) {
  await app.run(`__watch(${J(sel)})`);
  await sleep(REREAD * n);
  const saw = await app.run("__w.stop()");
  const now = await app.run(`__img(document.querySelector(${J(sel)}))`);
  console.log(`${label}: ${J({ before, now, saw })}`);
  assert.deepEqual(saw, { wait: 0, readoutGone: 0, imgSwapped: 0, surfaceGone: 0 }, `${label}: nothing went back to waiting`);
  assert.deepEqual(now, before, `${label}: the same picture, size and zoom`);
  return now;
}

test("#38144: a picture left open across reads again, beside the thread, Expanded, in Compare, on a phone and after its revision changed", { timeout: 900_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = seed(app.hub);
    await sleep(600);
    await app.run(WATCH);

    // ── Expanded (fullpage), the PNG: two reads again ─────────────────────────────────────────────────────────────
    await go(app, w.project, { kind: "deliverable", id: w.art });
    const expanded = await loaded(app, SURFACE, "1920 × 1080");
    assert.equal(expanded.natural, "1920x1080");
    assert.notEqual(expanded.zoom, "100%", "fitted");
    await heldAcross(app, SURFACE, "Expanded PNG", expanded, 2);

    // ── Expanded, the SVG ────────────────────────────────────────────────────────────────────────────────────────
    await go(app, w.project, { kind: "deliverable", id: w.mark });
    await heldAcross(app, SURFACE, "Expanded SVG", await loaded(app, SURFACE, "800 × 600"));

    // ── The Side Panel beside the thread ─────────────────────────────────────────────────────────────────────────
    await go(app, w.project, { kind: "deliverable", id: w.art });
    await loaded(app, SURFACE, "1920 × 1080");
    await press(app, `${SURFACE} .dlv-bar .dlv-beside`);
    await app.until(`location.hash.includes(${J(w.thread)}) && !!document.querySelector(${J(PANEL)})`, 30_000);
    await heldAcross(app, PANEL, "Side Panel PNG", await loaded(app, PANEL, "1920 × 1080"));

    // ── Compare: the proposal beside the head, both pictures ─────────────────────────────────────────────────────
    await go(app, w.project, { kind: "deliverable", id: w.art, view: "compare" });
    await heldAcross(app, SURFACE, "Compare PNG", await loaded(app, SURFACE, "1200 × 800", { both: true }));

    // ── The revision shown changes (its proposal accepted elsewhere), its address the same ───────────────────────
    await go(app, w.project, { kind: "deliverable", id: w.art, rev: String(w.proposal.seq) });
    const proposed = await loaded(app, SURFACE, "1200 × 800");
    const word = () => app.run(`document.querySelector(${J(`${SURFACE} .dlv-rev-word`)})?.textContent ?? ""`);
    const was = await word();
    await app.run(`__watch(${J(SURFACE)})`);
    cmd(app.hub, "deliverable.resolve_proposal", { revision: w.proposal.id, decision: "accept" });
    await app.until(`(document.querySelector(${J(`${SURFACE} .dlv-rev-word`)})?.textContent ?? "") !== ${J(was)}`, 40_000);
    await sleep(REREAD);
    const accepted = await app.run("__w.stop()");
    const after = await app.run(`__img(document.querySelector(${J(SURFACE)}))`);
    console.log(`accepted elsewhere: ${J({ was, now: await word(), proposed, after, accepted })}`);
    assert.deepEqual(accepted, { wait: 0, readoutGone: 0, imgSwapped: 0, surfaceGone: 0 }, "the revision's words changed, its picture never waited again");
    // Accepted, the proposal's banner goes and the view grows: a fitted picture fits again (its zoom may change); its
    // size, its `<img>` and its readout stay, and it never waits.
    const { zoom: _z0, ...proposedRest } = proposed;
    const { zoom: _z1, ...afterRest } = after;
    assert.deepEqual(afterRest, proposedRest);
    assert.match(after.zoom ?? "", /^\d+%$/);

    // ── The phone (Full screen, `mobile`) ────────────────────────────────────────────────────────────────────────
    await device(app, { width: 390, height: 844, mobile: true, touch: true });
    await reload(app);
    await go(app, w.project, { kind: "deliverable", id: w.art });
    await app.until(`document.querySelector(${J(SURFACE)})?.getAttribute("data-placement") === "mobile"`, 30_000);
    await heldAcross(app, SURFACE, "Phone PNG", await loaded(app, SURFACE, "1200 × 800"));

    // ── After a read again, on every device in Dark and Light ────────────────────────────────────────────────────
    const DEVICES = [
      ["desktop", { width: 1440, height: 900 }],
      ["tablet", { width: 834, height: 1194, touch: true }],
      ["phone", { width: 390, height: 844, mobile: true, touch: true }],
    ];
    for (const [name, d] of DEVICES) {
      await device(app, d);
      for (const mode of ["dark", "light"]) {
        await reload(app, mode);
        await go(app, w.project, { kind: "deliverable", id: w.art });
        const at = await loaded(app, SURFACE, "1200 × 800");
        await heldAcross(app, SURFACE, `${name} ${mode}`, at);
        await shot(app, `reread-${name}-${mode}`);
      }
    }
  } finally {
    await app.close();
  }
});
