// Layer 2 · Docs pictures: the owner's sign-off pictures, taken in the running app (its shell, its routes, a real hub),
// never a mock-up, and checked as they are taken. A Word file with a chart in its own paragraph, opened as a deliverable
// on a desktop (1440×900, a mouse), a tablet upright (834×1194) and a phone (390×844), both under a finger, Dark and
// Light:
//
//   - `strip`: the strip at rest. Under a finger Insert image beside B, I, U and Link (its reach from the strip's start
//     measured); under a mouse the strip fits unscrolled, Undo through Edit | Pages, and holds no Insert image.
//   - `selected`: a click (a tap) on the picture picks it: one ring (its paragraph's bar stands down), its bar (Alt text,
//     Delete) inside it, over no words of the page, its round resize corner; no paragraph box opens (no keyboard), the
//     focus on the picture.
//   - `resizing` (Desktop, Phone): its corner dragged, its size in the file's own pixels where the bar was; `resized`:
//     let go, one edit, drawn at the width it was let go at, still picked. The file the hub then keeps is read back: its
//     `wp:extent` is the first one by the share dragged, on a phone too, where the picture is drawn smaller than the
//     file has it. One Undo puts it back. Phone: a 3px nudge takes about 1% off the file, never half of it.
//   - `alt-open`: Alt text by the picture (beside it, or inside it where there is no room), over no words; a phone's
//     docked at its foot. Typed; Enter saves it as the picture's description; two lines stay two lines; a press
//     elsewhere saves it too; Escape lets it go; saved empty it is cleared (no title, no file name in its place).
//     Desktop Dark: the file opened afresh keeps the new size and words.
//   - `deleted`: Delete (Desktop Dark) or Backspace (Desktop Light) on the picked picture, the bar's Delete under a
//     finger: gone with its paragraph, no box opened; one Undo brings it back.
//   - `small`: a picture too small to hold its tools: they stand beside it, over no words. Desktop: a tall one scrolled
//     keeps its tools in sight, and at 50% and 200% they keep their size.
//   - `wide` (Tablet Light): a picture as wide as the page's text: its Alt text inside it, over no words.
//   - `right`, `center`, `rtl` (Phone Dark): a full-width picture right aligned, centred and in a right-to-left paragraph:
//     its corner stays under the finger. Right aligned, that corner is inside the phone's swipe-back edge and is dragged
//     further than a swipe back takes: the picture is resized, and the document is still open.
//   - `read-only` (Desktop Light, Phone Dark, and a phone on its side, 844×390): the file's proposal. Read-only said
//     once: the bar's word over 560px (no View only in the strip, Edit | Pages at its end), the strip's View only on the
//     phone; no picture can be picked.
//
//   - `mid` (Phone): a picture 300px wide that nobody has edited, drawn at the page's own scale: its share of the text.
//   - Zoom (Desktop at 1440 and 1000px, Phone; 50% to 200%): a picture grows and shrinks with the words round it, stopped
//     only by the column it stands in. Zoomed while picked, its tools are placed again.
//   - Undo by touch (Tablet, Phone), words typed and not saved, in Alt text and in a paragraph's box: the words are what
//     it undoes, never the resize before them, and Redo brings them back.
//   - Refused (Desktop): alt text on a picture in a tracked change, Find opened over it: said once, never tried again
//     while Find has the keys, and the words are there when its Alt text is next opened.
//   - `sections` (Desktop Light): a file that turns its page: a portrait picture as wide as its own text, on its own page.
//
// Measured beside each (`docs-picture-edit-facts.json`); exits 1 on any fault.
//
//   CHROME=… node test/docs-picture-edit-shots.mjs <folder> [desktop | tablet | phone | mid]
//
// A device named, that one alone (the three may run side by side); `mid`, that picture alone, on any build.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";
import { docxOf, drawing, para, section, words } from "./docx-fixture.mjs";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-picture-edit-shots");
mkdirSync(out, { recursive: true });
const only = process.argv[3] ?? "";
if (only && !["desktop", "tablet", "phone", "mid"].includes(only)) throw new Error(`no such part: ${only}`);
const onlyMid = only === "mid";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAIN = "section.dlv:not([data-placement=inline])";
const Q = (s) => J(`${MAIN} ${s}`);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const ALT = "Q3 revenue by region";
const PX = { w: 480, h: 256 };
const EMU_PER_PX = 9525;
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** A 1200 × 640 PNG of a quiet bar chart (paper ground, ink bars): a picture someone would put in a report. */
function chartPng(w = 1200, h = 640) {
  const row = w * 3 + 1;
  const raw = Buffer.alloc(row * h);
  const bars = [0.42, 0.66, 0.51, 0.83, 0.72, 0.9];
  const ink = [[58, 109, 184], [17, 85, 204], [58, 109, 184], [17, 85, 204], [58, 109, 184], [17, 85, 204]];
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < w; x++) {
      let c = [246, 244, 238];
      if (y === h - 80 || (y > 60 && y < h - 80 && (h - 80 - y) % 100 === 0)) c = [214, 210, 200];
      const slot = Math.floor((x - 120) / 170);
      const inBar = slot >= 0 && slot < bars.length && (x - 120) % 170 < 110;
      if (inBar && y < h - 80 && y > h - 80 - bars[slot] * (h - 160)) c = ink[slot];
      raw.set(c, y * row + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, "latin1");
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A picture's size in the file the hub keeps now (`wp:extent`, EMU), as the editor's own reader reads it; null with none. */
const D = await load("deliverables/office/docModel");
async function keptExtent(hub, deliverable, block = 2) {
  const head = hubRead(hub, "deliverables.get", { deliverable })?.head;
  const attachment = head?.content_ref?.attachment;
  if (!attachment) throw new Error(`the head names no file: ${J(head).slice(0, 400)}`);
  const file = hubRead(hub, "attachment.file", { attachment });
  const b64 = file?.bytes_b64;
  if (typeof b64 !== "string") throw new Error(`attachment.file gave no bytes: ${Object.keys(file ?? {})}`);
  const p = (await D.docxPictureRefs(new Uint8Array(Buffer.from(b64, "base64"))))?.get(block)?.[0];
  return p ? { cx: p.cx, cy: p.cy, descr: p.descr } : null;
}

/** A page expression: the words of the page `sel` stands over (its box over any line of the paper's text), or null. */
const wordsUnder = (sel) => `(() => {
  const e = document.querySelector(${sel}); if (!e) return null;
  const b = e.getBoundingClientRect(); const hit = [];
  for (const t of document.querySelectorAll('section.dlv:not([data-placement=inline]) .dlv-office-doc [data-text]')) {
    const r = document.createRange(); r.selectNodeContents(t);
    for (const l of r.getClientRects()) if (l.width > 0 && l.left < b.right - 1 && l.right > b.left + 1 && l.top < b.bottom - 1 && l.bottom > b.top + 1) { hit.push(t.textContent.slice(0, 40)); break; }
  }
  return hit;
})()`;

/** The file (a title, a line, the chart in its own paragraph, a closing line; the engine's own ops) and a proposal of it. */
async function chartDoc() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  let b = glue.create_blank("docx");
  b = glue.apply_operations(b, J([{ op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: "Regional review" }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 0, text: "Revenue by region for the third quarter:" }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 1, text: "The Levant held its line." }]));
  const blank = b;
  b = glue.apply_operations(b, J([{ op: "docx_insert_image", after_block: 1, data_base64: chartPng().toString("base64"), width_emu: PX.w * EMU_PER_PX, height_emu: PX.h * EMU_PER_PX }]));
  const proposal = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 3, text: "Proposed: hold the Levant line through Q1." }]));
  const picture = (w, h) => glue.apply_operations(blank, J([{ op: "docx_insert_image", after_block: 1, data_base64: chartPng().toString("base64"), width_emu: w * EMU_PER_PX, height_emu: h * EMU_PER_PX }]));
  // As wide as the page's text, as Insert image puts a large photo in; and the same in a right-to-left paragraph.
  const wide = picture(601, 321);
  const set = (look) => Buffer.from(glue.apply_operations(wide, J([{ op: "docx_set_paragraph_style", block_index: 2, ...look }])));
  const aligned = { right: set({ alignment: "right" }), center: set({ alignment: "center" }), rtl: set({ bidi: true }) };
  // What no engine op writes: the picture in a tracked change (the engine refuses every edit to it), and a portrait section
  // before a landscape one, each with a picture as wide as its text.
  const png = chartPng();
  const pic = (id, w) => drawing(id, "rId1", w * EMU_PER_PX, Math.round((w * 8) / 15) * EMU_PER_PX);
  const lines = [para(words("Regional review")), para(words("Revenue by region for the third quarter:"))];
  const tracked = Buffer.from(docxOf([...lines, para(`<w:ins w:id="7" w:author="Reader" w:date="2026-12-01T00:00:00Z">${pic(1, PX.w)}</w:ins>`), para(words("The Levant held its line.")), section(12240, 15840)].join(""), png));
  const turned = Buffer.from(docxOf([...lines, para(pic(1, 624)), para(words("The Levant held its line."), section(12240, 15840)), para(pic(2, 864)), section(15840, 12240)].join(""), png));
  return { tracked, turned, mid: Buffer.from(picture(300, 160)), quarter: Buffer.from(picture(240, 128)), bytes: Buffer.from(b), proposal: Buffer.from(proposal), small: Buffer.from(picture(90, 48)), tall: Buffer.from(picture(480, 1400)), wide: Buffer.from(wide), aligned };
}

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
const fault = (s) => {
  faults.push(s);
  console.log(`FAULT ${s}`);
};
try {
  const { bytes, proposal, small, tall, wide, aligned, tracked, turned, mid, quarter } = await chartDoc();
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs pictures ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const roId = registerKept(app.hub, { project, thread, name: "Regional Review (proposal).docx", mime: DOCX, bytes });
  const propAtt = uploadKept(app.hub, "Regional Review (proposal).docx", DOCX, proposal);
  cmd(app.hub, "deliverable.commit_revision", { deliverable: roId, state: "proposed", content_ref: { kind: "attachment", attachment: propAtt }, sha256: sha(proposal), byte_size: proposal.length, summary: "Hold the Levant line" }, thread);

  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const ok = (p) => p.then(() => true, () => false);
  const key = (k, code, vk, modifiers = 0) =>
    app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  const center = (sel) => app.run(`(() => { const e = ${typeof sel === "string" ? `document.querySelector(${sel})` : sel.el}; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
  const click = async (sel) => {
    const c = await center(sel);
    if (!c) throw new Error(`${J(sel)} is not on screen`);
    for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  };
  const tap = async (sel) => {
    const c = await center(sel);
    if (!c) throw new Error(`${J(sel)} is not on screen`);
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x, y: c.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  /** A drag from `from` by `dx` (a mouse held down, or a finger), in steps, `mid` run once halfway. */
  const drag = async (device, from, dx, mid) => {
    const steps = 12;
    if (device.touch) {
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
      for (let i = 1; i <= steps; i++) {
        await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (dx * i) / steps, y: from.y }] });
        await sleep(16);
        if (i === steps / 2 && mid) await mid();
      }
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      return;
    }
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y, button: "none", buttons: 0 });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + (dx * i) / steps, y: from.y, button: "left", buttons: 1 });
      await sleep(16);
      if (i === steps / 2 && mid) await mid();
    }
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: from.x + dx, y: from.y, button: "left", buttons: 0, clickCount: 1 });
  };
  /** The page drawn: its fonts in, two frames painted. Not in 10 s, that is a fault saying what never came, never a wait without end. */
  const settled = async (at = "") => {
    const seen = await app
      .run(`new Promise((done) => { let step = "fonts"; const t = setTimeout(() => done({ waitingFor: step, fonts: document.fonts.status, loading: [...document.fonts].filter((f) => f.status === "loading").map((f) => f.family + " " + f.weight), visible: document.visibilityState }), 10000); document.fonts.ready.then(() => { step = "a frame"; requestAnimationFrame(() => { step = "a second frame"; requestAnimationFrame(() => { clearTimeout(t); done(true); }); }); }); })`)
      .catch(() => true);
    if (seen !== true) fault(`${at || "the page"}: not drawn in 10 s (${J(seen)})`);
  };
  const base = (extra) =>
    app.run(`(() => {
      const coarse = matchMedia("(pointer: coarse)").matches;
      return { coarse, overflowX: document.documentElement.scrollWidth > innerWidth + 1, ...${extra} };
    })()`);
  const shot = async (name, said) => {
    await settled(name);
    await sleep(250);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    facts.push({ name, ...said });
    console.log(`SHOT ${name} ${J(said)}`);
  };
  /** Opens a file afresh (away from any first: the shared surface would take the same one up again). */
  const open = async (id, ready) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await until(`!document.querySelector(${J(MAIN)})`).catch(() => {});
    await sleep(500);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
    await until(ready, 30_000);
    await sleep(400);
  };
  const PIC = Q('[data-block="2"] .dlv-doc-pic');
  const FRAME = Q('[data-block="2"] .dlv-doc-picframe');
  const drawnReady = `(() => { const i = document.querySelector(${PIC}); return !!i && i.complete && i.naturalWidth > 0; })()`;
  const undo = `[...document.querySelectorAll('button[aria-label="Undo"]')].find((b) => b.getClientRects().length > 0 && !b.disabled)`;
  const pressUndo = async () => {
    const had = await app.run(`!!(${undo})`);
    if (had) await app.run(`((${undo}).click(), true)`);
    return had;
  };
  const picked = `!!document.querySelector(${Q('[data-block="2"] .dlv-doc-picwrap.is-selected')})`;
  const pick = async (device) => {
    await app.run(`(document.querySelector(${PIC})?.scrollIntoView({ block: "center" }), true)`);
    await sleep(150);
    await (device.touch ? tap : click)(FRAME);
    return ok(until(picked, 5_000));
  };
  const picFacts = () =>
    base(`(() => {
      const img = document.querySelector(${PIC});
      const wrap = img?.closest(".dlv-doc-picwrap");
      const frame = img?.closest(".dlv-doc-picframe");
      const bar = wrap?.querySelector(".dlv-doc-picbar");
      const handle = wrap?.querySelector(".dlv-doc-pichandle");
      const del = wrap?.querySelector(".dlv-doc-picdel");
      const alt = wrap?.querySelector(".dlv-doc-picalt");
      const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
      const page = document.querySelector(${Q(".dlv-office-doc")}).getBoundingClientRect();
      const b = bar?.getBoundingClientRect();
      return {
        selected: !!wrap?.classList.contains("is-selected"),
        boxes: document.querySelectorAll(${Q(".dlv-office-doc textarea")}).length,
        focused: document.activeElement === frame,
        img: img ? { w: img.offsetWidth, h: img.offsetHeight, natural: [img.naturalWidth, img.naturalHeight], alt: img.getAttribute("alt") } : null,
        ring: frame ? getComputedStyle(frame).boxShadow : null, handleInk: handle ? getComputedStyle(handle).borderTopColor : null,
        paragraphBar: getComputedStyle(img.closest(".dlv-para"), "::before").content !== "none",
        tools: wrap?.dataset.tools ?? null, picture: rect(frame), wordsUnderBar: ${wordsUnder(Q(".dlv-doc-picbar"))},
        bar: rect(bar), handle: rect(handle), del: rect(del),
        barInside: b ? b.left >= Math.max(0, page.left) - 0.5 && b.right <= Math.min(innerWidth, page.right) + 0.5 && b.width > 0 : null,
        barShadow: bar ? getComputedStyle(bar).boxShadow : null,
        barRadius: bar ? getComputedStyle(bar).borderRadius : null,
        altRadius: alt ? getComputedStyle(alt).borderRadius : null,
        delRadius: del ? getComputedStyle(del).borderRadius : null,
        paragraphs: document.querySelectorAll(${Q(".dlv-para")}).length,
      };
    })()`);

  /** The page zoomed from the strip, the picture picked or not; `keys`: its menu opened from the keyboard, so nothing is pressed. */
  const zoomTo = async (device, z, keys = false) => {
    if (keys) {
      await app.run(`(document.querySelector(${Q(".dlv-docs-zoom")}).focus(), true)`);
      // With its character, as a real press has it: a button is clicked by that, not by the key going down.
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    } else await (device.touch ? tap : click)(Q(".dlv-docs-zoom"));
    await until(`[...document.querySelectorAll('[role=menuitemradio]')].some((m) => m.textContent.trim() === ${J(z)})`, 5_000);
    await app.run(`([...document.querySelectorAll('[role=menuitemradio]')].find((m) => m.textContent.trim() === ${J(z)}).click(), true)`);
    await sleep(500);
  };
  /** A picture at every zoom (P2-A): its width on the screen is its width at 100% times the zoom, or its column's. */
  const zoomed = async (device, name, file, width, height) => {
    if (width) await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device.mobile });
    await open(registerKept(app.hub, { project, thread, name: `Regional Review (${name}).docx`, mime: DOCX, bytes: file }), drawnReady);
    const at = {};
    for (const z of ["100%", "50%", "75%", "90%", "125%", "150%", "200%"]) {
      if (z !== "100%") await zoomTo(device, z);
      at[z] = await app.run(`(() => { const i = document.querySelector(${PIC}); return { w: i.getBoundingClientRect().width, col: i.closest(".dlv-para").getBoundingClientRect().width }; })()`);
    }
    facts.push({ name: `docs-pic-zoom-${name}`, at });
    console.log(`ZOOM ${name} ${J(Object.fromEntries(Object.entries(at).map(([z, a]) => [z, [Math.round(a.w), Math.round(a.col)]])))}`);
    for (const [z, a] of Object.entries(at)) {
      const want = Math.min(at["100%"].w * (parseInt(z, 10) / 100), a.col);
      if (Math.abs(a.w - want) > 2) fault(`docs-pic-zoom-${name}: at ${z} the picture is ${Math.round(a.w)}px wide, not ${Math.round(want)} (${J(at)})`);
    }
    const ups = ["100%", "125%", "150%", "200%"];
    for (let i = 1; i < ups.length; i++) if (at[ups[i]].w < at[ups[i - 1]].w - 1 && at[ups[i]].w < at[ups[i]].col - 1) fault(`docs-pic-zoom-${name}: smaller at ${ups[i]} than at ${ups[i - 1]} (${J(at)})`);
  };

  for (const device of DEVICES) {
    if (only && device.name !== (onlyMid ? "phone" : only)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      const tag = `docs-pic-${device.name}-${theme}`;

      // (0) A mid-size picture as a phone opens it, nobody having edited it: its share of the text, as it prints.
      if (device.name === "phone") {
        await open(registerKept(app.hub, { project, thread, name: `Regional Review (phone mid ${theme}).docx`, mime: DOCX, bytes: mid }), drawnReady);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        const m = await base(`(() => { const i = document.querySelector(${PIC}); return { w: i.offsetWidth, h: i.offsetHeight, col: i.closest(".dlv-para").clientWidth }; })()`);
        await shot(`${tag}-mid`, m);
        if (!onlyMid && Math.abs(m.w / m.col - 300 / 602) > 0.01) fault(`${tag}-mid: a 300px picture is not its share of the page (${J(m)})`);
      }
      if (onlyMid) continue;
      const id = registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} ${theme}).docx`, mime: DOCX, bytes });
      await open(id, drawnReady);
      await app.run(`(document.activeElement?.blur?.(), true)`);
      if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });

      // (1) The strip at rest: unscrolled, as it opens.
      const strip = await base(`(() => {
        const row = document.querySelector(${Q(".dlv-office-tools[data-strip]")});
        row.scrollLeft = 0;
        const rb = row.getBoundingClientRect();
        const inside = (e) => { if (!e) return false; const a = e.getBoundingClientRect(); return a.width > 0 && a.left >= rb.left - 0.5 && a.right <= rb.right + 0.5; };
        const reach = (e) => (e ? Math.round(e.getBoundingClientRect().left - rb.left + row.scrollLeft) : null);
        const img = row.querySelector(".dlv-docs-imagetool");
        const link = row.querySelector(".dlv-docs-linktool");
        const u = row.querySelector('[aria-label="Underline"]');
        const pagesBtn = [...row.querySelectorAll(".dlv-office-viewswitch button")].find((b) => b.textContent.trim() === "Pages");
        return {
          fits: row.scrollWidth <= row.clientWidth + 1, clientWidth: row.clientWidth, stripWidth: row.scrollWidth,
          undoShown: inside(row.querySelector('[aria-label="Undo"]')), pagesShown: inside(pagesBtn),
          imageTool: !!img, imageAfter: img?.previousElementSibling?.getAttribute("aria-label") ?? null, imageInInsert: !!img?.closest(".dlv-docs-insert"),
          imageShown: inside(img), linkShown: inside(link), uShown: inside(u),
          reach: { underline: reach(u), link: reach(link), image: reach(img) },
          imageSize: img ? [Math.round(img.getBoundingClientRect().width), Math.round(img.getBoundingClientRect().height)] : null,
          imageRadius: img ? getComputedStyle(img).borderRadius : null,
          tools: row.querySelectorAll(".dlv-docs-imagetool").length,
        };
      })()`);
      await shot(`${tag}-strip`, strip);
      if (!device.touch && (!strip.fits || !strip.undoShown || !strip.pagesShown)) fault(`${tag}-strip: the strip does not fit unscrolled (${J(strip)})`);
      if (!device.touch && strip.imageTool) fault(`${tag}-strip: Insert image drawn in the strip under a mouse`);
      if (device.touch && (strip.tools !== 1 || strip.imageAfter !== "Link" || strip.imageInInsert)) fault(`${tag}-strip: Insert image not right after Link (${J(strip)})`);
      if (device.touch && strip.reach.image - strip.reach.underline > 100) fault(`${tag}-strip: Insert image is not beside U (${J(strip.reach)})`);
      if (device.touch && !(strip.uShown && strip.linkShown && strip.imageShown)) fault(`${tag}-strip: U, Link and Insert image not all in sight unscrolled (${J(strip.reach)})`);

      // (2) Picked: a click or a tap, no box, no keyboard.
      if (!(await pick(device))) fault(`${tag}: a ${device.touch ? "tap" : "click"} did not pick the picture`);
      if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
      // Measured once drawn: the tools are placed in the frame that first paints them, and a read before it finds them unplaced.
      await settled();
      const sel = await picFacts();
      await shot(`${tag}-selected`, sel);
      if (sel.boxes) fault(`${tag}-selected: a paragraph box opened under the picture`);
      if (!sel.focused) fault(`${tag}-selected: the focus is not on the picture`);
      if (!sel.bar || !sel.barInside) fault(`${tag}-selected: the bar is cut off (${J(sel.bar)})`);
      if (!sel.handle) fault(`${tag}-selected: no resize corner`);
      if (!/rgb\(58, 109, 184\).* 2px$/.test(sel.ring ?? "") || sel.handleInk !== "rgb(58, 109, 184)") fault(`${tag}-selected: no ring (${sel.ring})`);
      if (sel.paragraphBar) fault(`${tag}-selected: the paragraph's bar is drawn beside the ring`);
      if (sel.tools !== "in" || sel.bar?.t < sel.picture?.t || sel.bar?.b > sel.picture?.b || sel.bar?.l < sel.picture?.l || sel.bar?.r > sel.picture?.r) fault(`${tag}-selected: the bar is not inside the picture (${J({ tools: sel.tools, bar: sel.bar, picture: sel.picture })})`);
      if (sel.wordsUnderBar?.length) fault(`${tag}-selected: the bar covers the page's words (${J(sel.wordsUnderBar)})`);
      if (sel.barShadow !== "none") fault(`${tag}-selected: a shadow under the bar at rest (${sel.barShadow})`);
      if (![sel.barRadius, sel.altRadius, sel.delRadius].every((r) => parseFloat(r) >= 16)) fault(`${tag}-selected: a square control (${sel.barRadius} / ${sel.altRadius} / ${sel.delRadius})`);
      if (device.touch && (sel.del?.w < 44 || sel.del?.h < 44)) fault(`${tag}-selected: Delete under 44px (${J(sel.del)})`);

      // (3) Resized from its corner, one edit; one Undo puts it back.
      const w0 = sel.img?.w ?? 0;
      const corner = await app.run(`(() => { const h = document.querySelector(${Q('[data-block="2"] .dlv-doc-pichandle')}); if (!h) return null; const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      let resized = null;
      if (!corner) fault(`${tag}: no corner to drag`);
      else {
        const midShot = device.name !== "tablet";
        let during = null;
        const before = await keptExtent(app.hub, id);
        await drag(device, corner, -100, async () => {
          await sleep(60);
          during = await app.run(`(() => { const d = document.querySelector(${Q(".dlv-doc-picdims")}); return { dims: d?.textContent ?? null, w: document.querySelector(${PIC}).offsetWidth, ink: d ? getComputedStyle(d).color : null, words: ${wordsUnder(Q(".dlv-doc-picdims"))} }; })()`);
          if (midShot) await shot(`${tag}-resizing`, during);
        });
        // Halfway: 50px in. What it says is the file's pixels, by the share the picture was dragged as drawn.
        const said = /^(\d+) × (\d+) px$/.exec(during?.dims ?? "");
        if (!said) fault(`${tag}: no size figures while dragging (${J(during)})`);
        else if (Math.abs(Number(said[1]) - (PX.w * during.w) / w0) > 2) fault(`${tag}: the size says ${said[1]} px, not the file's own (${J({ during, w0 })})`);
        if (during?.words?.length) fault(`${tag}: the size covers the page's words (${J(during.words)})`);
        const done = await ok(until(`(() => { const w = document.querySelector(${Q('[data-block="2"] .dlv-doc-picwrap')}); const i = document.querySelector(${PIC}); return !!w && !w.classList.contains("is-resizing") && !!i && i.offsetWidth < ${w0} - 30; })()`, 15_000));
        await sleep(600);
        resized = await picFacts();
        if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
        await shot(`${tag}-resized`, { ...resized, w0, done });
        if (!done) fault(`${tag}: the drag did not resize the picture (${w0} → ${resized.img?.w})`);
        if (resized.img && Math.abs(resized.img.w - (w0 - 100)) > 2) fault(`${tag}: let go at ${w0 - 100}px, drawn at ${resized.img.w}px`);
        if (resized.img && Math.abs(resized.img.w / resized.img.h - PX.w / PX.h) > 0.03) fault(`${tag}: proportions changed (${resized.img.w}×${resized.img.h})`);
        if (!resized.selected) fault(`${tag}: the picture was let go by its own resize`);
        // The file itself (P1-1): its extent is the first one by the share dragged, whatever width it is drawn at.
        const kept = async (want, within = 0.012) => {
          let at = null;
          for (let i = 0; i < 40; i++) {
            at = await keptExtent(app.hub, id);
            if (at && Math.abs(at.cx - want) <= want * within) break;
            await sleep(400);
          }
          return at;
        };
        const want = Math.round((before.cx * (w0 - 100)) / w0);
        const extent = await kept(want);
        facts.push({ name: `${tag}-extent`, drawn: w0, before, want, extent });
        if (!extent || Math.abs(extent.cx - want) > want * 0.012) fault(`${tag}: wp:extent is ${extent?.cx}, not ${want} (${before.cx} by ${w0 - 100}/${w0})`);
        else if (Math.abs(extent.cx / extent.cy - before.cx / before.cy) > 0.01) fault(`${tag}: wp:extent out of proportion (${J(extent)})`);
        if (!(await pressUndo())) fault(`${tag}: no Undo after the resize`);
        const back = await ok(until(`document.querySelector(${PIC})?.offsetWidth === ${w0}`, 15_000));
        facts.push({ name: `${tag}-resize-undo`, back, w0 });
        if (!back) fault(`${tag}: one Undo does not put the size back`);
        // Phone: a nudge of 3px takes about a hundredth off the file (it took 45% while the drawn width was written).
        if (device.name === "phone" && theme === "light") {
          await sleep(300);
          if (!(await app.run(picked))) await pick(device);
          const c3 = await app.run(`(() => { const r = document.querySelector(${Q('[data-block="2"] .dlv-doc-pichandle')}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await drag(device, c3, -3);
          // Read once it has landed: 3px is 1.1% of the width, so the size before it is never taken for it.
          const nudged = await kept(Math.round((before.cx * (w0 - 3)) / w0), 0.006);
          facts.push({ name: `${tag}-nudge`, before: before.cx, after: nudged?.cx });
          if (!(nudged?.cx < before.cx && nudged.cx > before.cx * 0.97)) fault(`${tag}: a 3px drag took wp:extent from ${before.cx} to ${nudged?.cx}`);
          if (!(await pressUndo())) fault(`${tag}: no Undo after the nudge`);
          await until(`document.querySelector(${PIC})?.offsetWidth === ${w0}`, 15_000).catch(() => fault(`${tag}: one Undo does not put the nudge back`));
        }
        // Desktop Dark: resized again and kept, for the file opened afresh below.
        if (device.name === "desktop" && theme === "dark" && (await pick(device))) {
          const c2 = await app.run(`(() => { const r = document.querySelector(${Q('[data-block="2"] .dlv-doc-pichandle')}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await drag(device, c2, -100);
          await until(`document.querySelector(${PIC})?.offsetWidth < ${w0} - 30 && !document.querySelector(${Q(".dlv-doc-picwrap.is-resizing")})`, 15_000).catch(() => fault(`${tag}: the second resize did not land`));
          await sleep(600);
        }
      }

      // (4) Alt text: typed and saved as the description; its lines kept; a press elsewhere saves; saved empty, cleared.
      const BOX = Q(".dlv-docalt textarea");
      const act = device.touch ? tap : click;
      const openAlt = async () => {
        if (!(await app.run(picked))) await pick(device);
        await sleep(100);
        await act(Q('[data-block="2"] .dlv-doc-picalt'));
        return ok(until(`!!document.activeElement && document.activeElement === document.querySelector(${BOX})`, 5_000));
      };
      const altIs = (v) => ok(until(`document.querySelector(${PIC})?.getAttribute("alt") === ${J(v)} && !document.querySelector(${Q(".dlv-docalt")})`, 15_000));
      const put = (v) => app.run(`(() => { const i = document.querySelector(${BOX}); i.value = ${J(v)}; i.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
      if (!(await openAlt())) fault(`${tag}: Alt text did not open with its field focused`);
      await app.send("Input.insertText", { text: ALT });
      await sleep(200);
      const altOpen = await base(`(() => {
        const box = document.querySelector(${Q(".dlv-docalt")}); const r = box?.getBoundingClientRect();
        const save = box?.querySelector(".dlv-docalt-save"); const field = box?.querySelector("textarea"); const label = box?.querySelector(".dlv-docalt-label");
        const pic = document.querySelector(${FRAME}).getBoundingClientRect();
        const over = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const ruler = document.querySelector(${Q(".dlv-docs-ruler")})?.getBoundingClientRect(); const page = document.querySelector(${Q(".dlv-office-doc")}).getBoundingClientRect();
        const side = !r ? null : r.left >= pic.right ? r.left - pic.right : r.right <= pic.left ? pic.left - r.right : 0;
        return {
          value: field?.value ?? null, label: label?.textContent ?? null, place: box?.dataset.place ?? (box?.classList.contains("is-foot") ? "foot" : null),
          box: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null, inside: r ? r.left >= 8 && r.right <= innerWidth - 8 && r.top >= 0 && r.bottom <= innerHeight : null,
          fromPicture: side === null ? null : Math.round(side), pictureShown: pic.top < innerHeight && pic.bottom > 0 && !(box?.classList.contains("is-foot") && pic.bottom > r.top), overRuler: !!ruler && ruler.height > 0 && over(r, ruler), gapToPage: r ? Math.round(r.top - page.bottom) : null,
          words: ${wordsUnder(Q(".dlv-docalt"))}, bars: document.querySelectorAll(${Q(".dlv-doc-picbar")}).length,
          saveRadius: save ? getComputedStyle(save).borderRadius : null, saveHeight: save ? Math.round(save.getBoundingClientRect().height) : null, radius: box ? getComputedStyle(box).borderRadius : null, shadow: box ? getComputedStyle(box).boxShadow : null,
          fieldGround: field ? getComputedStyle(field).backgroundColor : null, fieldBorder: field ? getComputedStyle(field).borderTopWidth : null, picked: ${picked},
        };
      })()`);
      await shot(`${tag}-alt-open`, altOpen);
      if (altOpen.value !== ALT) fault(`${tag}: the Alt text field holds ${J(altOpen.value)}`);
      if (altOpen.label !== "Alt text") fault(`${tag}: no Alt text label (${J(altOpen.label)})`);
      if (!altOpen.inside) fault(`${tag}: the Alt text panel runs off the screen (${J(altOpen.box)})`);
      if (device.name === "phone" ? altOpen.place !== "foot" : !["after", "before"].includes(altOpen.place) || altOpen.fromPicture !== 16) fault(`${tag}: the Alt text panel is not by its picture (${J(altOpen)})`);
      if (!altOpen.pictureShown) fault(`${tag}: the picture described is not in sight (${J(altOpen)})`);
      if (altOpen.words?.length || altOpen.overRuler) fault(`${tag}: the Alt text panel covers ${altOpen.overRuler ? "the ruler" : J(altOpen.words)}`);
      if (altOpen.bars) fault(`${tag}: the bar is still drawn beside the Alt text panel`);
      if (parseFloat(altOpen.saveRadius) < 16 || parseFloat(altOpen.radius) < 14) fault(`${tag}: square Alt text controls (${altOpen.saveRadius} / ${altOpen.radius})`);
      if (altOpen.shadow !== "none" || altOpen.fieldBorder !== "0px" || altOpen.fieldGround !== "rgba(0, 0, 0, 0)") fault(`${tag}: the Alt text box is not flat and borderless (${J(altOpen)})`);
      if (device.touch && altOpen.saveHeight < 44) fault(`${tag}: Save under 44px (${altOpen.saveHeight})`);
      await key("Enter", "Enter", 13);
      const saved = await altIs(ALT);
      facts.push({ name: `${tag}-alt-saved`, saved });
      if (!saved) fault(`${tag}: Enter did not save the alt text`);
      // Desktop Dark: the file opened afresh keeps the new size and the words (the edits went into the .docx).
      if (device.name === "desktop" && theme === "dark") {
        const w1 = await app.run(`document.querySelector(${PIC})?.offsetWidth`);
        await sleep(1500);
        await open(id, drawnReady);
        const kept = await app.run(`(() => { const i = document.querySelector(${PIC}); return { w: i?.offsetWidth, alt: i?.getAttribute("alt") }; })()`);
        facts.push({ name: `${tag}-reopened`, w1, kept });
        if (kept.w !== w1 || kept.alt !== ALT) fault(`${tag}: opened afresh the file lost its edits (${J({ w1, kept })})`);
      }
      // Escape: the words typed are let go, the picture still picked.
      if (!(await openAlt())) fault(`${tag}: Alt text did not open again`);
      await put("never kept");
      await key("Escape", "Escape", 27);
      const escaped = (await altIs(ALT)) && (await app.run(picked));
      // Two lines, and a press elsewhere (the ground beside the page's foot) saves them as they were typed.
      await openAlt();
      await put(`${ALT}\n\nBars in two blues`);
      await sleep(100);
      const away = await app.run(`(() => { const r = document.querySelector(${Q('[data-block="0"]')}).getBoundingClientRect(); return { x: r.right - 12, y: r.top + r.height / 2 }; })()`);
      if (device.touch) {
        await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [away] });
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...away, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
      const pressed = await altIs(`${ALT}\n\nBars in two blues`);
      facts.push({ name: `${tag}-alt-left`, escaped, pressed });
      if (!escaped) fault(`${tag}: Escape did not let the alt text go`);
      if (!pressed) fault(`${tag}: a press elsewhere did not save the alt text (${J(await app.run(`document.querySelector(${PIC})?.getAttribute("alt")`))})`);
      await app.run(`(document.activeElement?.blur?.(), true)`);
      await sleep(300);
      await openAlt();
      await until(`document.querySelector(${BOX})?.value === ${J(`${ALT}\n\nBars in two blues`)}`, 5_000).catch(() => fault(`${tag}: Alt text reopened without the saved lines`));
      await put("");
      await act(Q(".dlv-docalt-save"));
      const cleared = await altIs("");
      const altNow = await app.run(`document.querySelector(${PIC})?.getAttribute("alt")`);
      facts.push({ name: `${tag}-alt-cleared`, cleared, alt: altNow });
      if (!cleared) fault(`${tag}: saved empty, the alt text was not cleared (${J(altNow)})`);
      if (/\.png|chart/i.test(altNow ?? "")) fault(`${tag}: a file name in the alt text (${altNow})`);

      // (5) Deleted: the keys under a mouse, the bar's Delete under a finger; one Undo brings it back.
      if (!(await app.run(picked))) await pick(device);
      const before = await app.run(`document.querySelectorAll(${Q(".dlv-para")}).length`);
      if (device.touch) await tap(Q('[data-block="2"] .dlv-doc-picdel'));
      else {
        await app.run(`(document.querySelector(${FRAME})?.focus(), true)`);
        if (theme === "dark") await key("Delete", "Delete", 46);
        else await key("Backspace", "Backspace", 8);
      }
      const gone = await ok(until(`!document.querySelector(${Q(".dlv-doc-pic")}) && document.querySelectorAll(${Q(".dlv-para")}).length === ${before - 1}`, 15_000));
      const del = await base(`({ boxes: document.querySelectorAll(${Q(".dlv-office-doc textarea")}).length, pictures: document.querySelectorAll(${Q(".dlv-doc-pic")}).length, paragraphs: document.querySelectorAll(${Q(".dlv-para")}).length, by: ${J(device.touch ? "Delete button" : theme === "dark" ? "Delete key" : "Backspace key")} })`);
      await shot(`${tag}-deleted`, { ...del, gone });
      if (!gone) fault(`${tag}: ${del.by} did not delete the picture`);
      if (del.boxes) fault(`${tag}: ${del.by} opened a paragraph box`);
      // Desktop Dark: Ctrl+Z straight after the Delete key, the focus wherever the delete left it; else the Undo button.
      if (device.name === "desktop" && theme === "dark") await key("z", "KeyZ", 90, 2);
      else if (!(await pressUndo())) fault(`${tag}: no Undo after the delete`);
      const restored = await ok(until(`${drawnReady} && document.querySelectorAll(${Q(".dlv-para")}).length === ${before}`, 15_000));
      facts.push({ name: `${tag}-delete-undo`, restored });
      if (!restored) fault(`${tag}: one Undo does not bring the picture back`);

      // (6) Read only (Desktop Light, Phone Dark): the proposal. Read-only said once; no picture can be picked.
      const readOnly = async (tag, wide) => {
        await open(roId, drawnReady);
        await app.run(`(document.querySelector(${Q(".dlv-bar .dlv-rev-btn")}).click(), true)`);
        await until(`!!document.querySelector('[role=menu][aria-label="Version history"] .dlv-rev-row')`, 8_000);
        await app.run(`(() => { const r = [...document.querySelectorAll('[role=menu][aria-label="Version history"] .dlv-rev-row')].find((x) => /Proposed/.test(x.querySelector(".dlv-rev-tag")?.textContent ?? "")); r?.click(); return !!r; })()`);
        await until(`!!document.querySelector(${Q('[data-readonly-chrome="true"]')}) && ${drawnReady}`, 30_000);
        await app.run(`(document.activeElement?.blur?.(), true)`);
        if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
        await sleep(400);
        const ro = await base(`(() => {
          const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).display !== "none" && getComputedStyle(e).clipPath === "none"; };
          const save = document.querySelector(${Q(".dlv-save")});
          const strip = document.querySelector(${Q(".dlv-office-tools[data-strip]")});
          const sw = strip?.querySelector(".dlv-office-viewswitch");
          const sr = strip?.getBoundingClientRect(); const wr = sw?.getBoundingClientRect();
          const words = [...document.querySelectorAll(${Q(".dlv-save, .dlv-view-only")})].filter(seen).map((e) => e.textContent.trim());
          return {
            barWord: save && seen(save) ? save.textContent.trim() : null,
            viewOnly: [...document.querySelectorAll(${Q(".dlv-view-only")})].filter(seen).map((e) => e.textContent.trim()),
            said: words, saidOnce: words.filter((w) => /read.?only|view only|proposed/i.test(w)).length,
            switchEndGap: sr && wr ? Math.round(sr.right - wr.right) : null,
            pickable: document.querySelectorAll(${Q(".dlv-doc-picframe[role=button]")}).length,
          };
        })()`);
        await (device.touch ? tap : click)(FRAME);
        await sleep(300);
        ro.pickedOnTap = await app.run(picked);
        ro.boxes = await app.run(`document.querySelectorAll(${Q(".dlv-office-doc textarea")}).length`);
        await shot(`${tag}-read-only`, ro);
        if (ro.saidOnce !== 1) fault(`${tag}-read-only: read-only said ${ro.saidOnce} times (${J(ro.said)})`);
        if (wide && (ro.viewOnly.length || !ro.barWord)) fault(`${tag}-read-only: the strip's View only beside the bar's word (${J(ro)})`);
        if (wide && ro.switchEndGap > 16) fault(`${tag}-read-only: Edit | Pages is not at the strip's end (${ro.switchEndGap}px)`);
        if (!wide && ro.viewOnly.length !== 1) fault(`${tag}-read-only: the phone's strip does not say View only once (${J(ro.viewOnly)})`);
        if (ro.pickable || ro.pickedOnTap || ro.boxes) fault(`${tag}-read-only: a picture can be picked or a box opened in a file only read`);
      };
      if (device.name === "desktop" && theme === "light") await readOnly(tag, true);
      if (device.name === "phone" && theme === "dark") {
        await readOnly(tag, false);
        // A phone on its side: over 560px, its strip still at the foot. The bar's word alone.
        await app.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
        await sleep(400);
        await readOnly("docs-pic-phone-landscape-dark", true);
        await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: true });
      }

      // (7) A picture too small to hold its tools: beside it, over no words.
      if (device.name !== "tablet" && theme === "light") {
        await open(registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} small).docx`, mime: DOCX, bytes: small }), drawnReady);
        if (!(await pick(device))) fault(`${tag}: a small picture was not picked`);
        if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
        await settled();
        const s = await picFacts();
        await shot(`${tag}-small`, s);
        if (s.tools !== "after" || !s.barInside || s.wordsUnderBar?.length) fault(`${tag}-small: the tools are not beside a small picture, clear of the words (${J({ tools: s.tools, bar: s.bar, words: s.wordsUnderBar })})`);
      }
      if (device.name === "tablet" && theme === "light") {
        await open(registerKept(app.hub, { project, thread, name: "Regional Review (wide).docx", mime: DOCX, bytes: wide }), drawnReady);
        if (!(await openAlt())) fault(`${tag}-wide: Alt text did not open`);
        await app.send("Input.insertText", { text: ALT });
        await sleep(200);
        const w = await app.run(`(() => { const b = document.querySelector(${Q(".dlv-docalt")}); const r = b.getBoundingClientRect(); const p = document.querySelector(${FRAME}).getBoundingClientRect(); return { place: b.dataset.place, inside: r.left >= p.left && r.right <= p.right && r.top >= p.top && r.bottom <= p.bottom, covers: Math.round((100 * r.width * r.height) / (p.width * p.height)), words: ${wordsUnder(Q(".dlv-docalt"))} }; })()`);
        await shot(`${tag}-wide`, w);
        if (w.place !== "in" || !w.inside || w.words?.length) fault(`${tag}-wide: Alt text is not inside a picture with no room beside it (${J(w)})`);
        await key("Escape", "Escape", 27);
      }
      if (device.name === "phone" && theme === "dark") {
        // Every alignment: the corner is on the side the picture can grow to, and is still under the finger as it is let go.
        for (const [how, file, by] of [["right", aligned.right, 130], ["center", aligned.center, -40], ["rtl", aligned.rtl, 0]]) {
          await open(registerKept(app.hub, { project, thread, name: `Regional Review (${how}).docx`, mime: DOCX, bytes: file }), drawnReady);
          if (!(await pick(device))) fault(`${tag}-${how}: not picked`);
          await sleep(200);
          const look = () => app.run(`(() => { const h = document.querySelector(${Q(".dlv-doc-pichandle")}); const i = document.querySelector(${PIC}); if (!h || !i) return null; const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: i.offsetWidth, cursor: getComputedStyle(h).cursor, side: h.closest(".dlv-doc-picwrap").dataset.corner, align: getComputedStyle(i).textAlign, direction: getComputedStyle(i).direction }; })()`);
          const from = await look();
          // Right to left: whichever side it is held at today, in by 60px.
          const dx = by || (from.side === "left" ? 60 : -60);
          // Right aligned and as wide as the page, its corner is inside the phone's swipe-back edge (40px).
          if (how === "right" && !(from.x < 40 && from.cursor === "nesw-resize")) fault(`${tag}-${how}: its corner is not in the swipe-back edge, so this proves nothing (${J(from)})`);
          await drag(device, from, dx);
          await sleep(900);
          const to = await look();
          await shot(`${tag}-${how}`, { from, dx, to });
          if (!to) fault(`${tag}-${how}: the drag went back out of the document`);
          else if (Math.abs(to.x - (from.x + dx)) > 2 || to.w >= from.w) fault(`${tag}-${how}: the corner did not stay under the finger (${J({ from, dx, to })})`);
        }
      }
      if (device.name === "desktop" && theme === "light") {
        // A tall one, its top scrolled away: its tools still in sight, under the head and the ruler.
        await open(registerKept(app.hub, { project, thread, name: "Regional Review (tall).docx", mime: DOCX, bytes: tall }), drawnReady);
        const at = await app.run(`(() => { const w = document.querySelector(${Q(".dlv-office-docwrap")}); w.scrollTop = 700; return { top: w.getBoundingClientRect().top }; })()`);
        await sleep(200);
        for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: 560, y: at.top + 400, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
        await until(picked, 5_000).catch(() => fault(`${tag}-tall: not picked`));
        await sleep(300);
        const seen = await app.run(`(() => { const r = document.querySelector(${Q(".dlv-doc-picbar")})?.getBoundingClientRect(); const u = document.querySelector(${Q(".dlv-docs-ruler")}).getBoundingClientRect(); const hit = r && document.elementFromPoint(r.left + 20, r.top + r.height / 2); return { bar: r ? [Math.round(r.top), Math.round(r.bottom)] : null, ruler: Math.round(u.bottom), onTop: !!hit?.closest(".dlv-doc-picbar") }; })()`);
        await shot(`${tag}-tall`, seen);
        if (!seen.bar || seen.bar[0] < seen.ruler || seen.bar[1] > device.height || !seen.onTop) fault(`${tag}-tall: the tools of a tall picture are out of sight (${J(seen)})`);
        // Zoomed, the page grows and its tools do not.
        await open(registerKept(app.hub, { project, thread, name: "Regional Review (zoom).docx", mime: DOCX, bytes }), drawnReady);
        for (const z of ["50%", "200%"]) {
          await zoomTo(device, z);
          if (!(await pick(device))) fault(`${tag}-zoom ${z}: not picked`);
          await sleep(200);
          const f = await picFacts();
          facts.push({ name: `${tag}-zoom-${z}`, tools: f.tools, bar: f.bar, handle: f.handle, picture: f.picture, words: f.wordsUnderBar });
          if (Math.abs(f.bar?.h - 36) > 1 || Math.abs(f.handle?.w - 14) > 1 || !f.barInside || f.wordsUnderBar?.length) fault(`${tag}-zoom ${z}: its tools changed size or place (${J({ bar: f.bar, handle: f.handle, tools: f.tools, words: f.wordsUnderBar })})`);
          await key("Escape", "Escape", 27);
        }
        // Zoomed with the picture picked, from the keyboard: at half the size its tools no longer fit it, so they go beside it.
        await open(registerKept(app.hub, { project, thread, name: "Regional Review (zoom picked).docx", mime: DOCX, bytes: quarter }), drawnReady);
        if (!(await pick(device))) fault(`${tag}-zoom picked: not picked`);
        await settled();
        const whole = await picFacts();
        await zoomTo(device, "50%", true);
        const half = await picFacts();
        facts.push({ name: `${tag}-zoom-picked`, from: whole.tools, to: half.tools, bar: half.bar, picture: half.picture, words: half.wordsUnderBar });
        if (!half.selected || whole.tools !== "in" || half.tools !== "after" || !half.barInside || half.wordsUnderBar?.length) fault(`${tag}-zoom picked: its tools were not placed again (${J({ selected: half.selected, from: whole.tools, to: half.tools, bar: half.bar, picture: half.picture })})`);

        // Every zoom, on a wide window and a narrow one.
        await zoomed(device, "1440-240", quarter);
        await zoomed(device, "1440-480", bytes);
        await zoomed(device, "1000-240", quarter, 1000, 900);
        await zoomed(device, "1000-480", bytes, 1000, 900);
        await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });

        // A file that turns its page (P2-B): each picture as wide as its own section's text fills the column; the portrait
        // one, dragged out, stays at its own text's width, never the landscape page's.
        const turnedId = registerKept(app.hub, { project, thread, name: "Regional Review (sections).docx", mime: DOCX, bytes: turned });
        await open(turnedId, drawnReady);
        const wides = await app.run(`[...document.querySelectorAll(${Q(".dlv-doc-pic")})].map((i) => ({ w: i.offsetWidth, col: i.closest(".dlv-para").clientWidth }))`);
        if (!(await pick(device))) fault(`${tag}-sections: not picked`);
        const grip = () => app.run(`(() => { const r = document.querySelector(${Q(".dlv-doc-pichandle")}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await drag(device, await grip(), -200);
        await until(`document.querySelector(${PIC}).offsetWidth < 500 && !document.querySelector(${Q(".dlv-doc-picwrap.is-resizing")})`, 15_000).catch(() => fault(`${tag}-sections: not resized`));
        await sleep(600);
        await drag(device, await grip(), 400);
        await until(`document.querySelector(${PIC}).offsetWidth > 500 && !document.querySelector(${Q(".dlv-doc-picwrap.is-resizing")})`, 15_000).catch(() => fault(`${tag}-sections: not resized back`));
        let grown = null;
        for (let i = 0; i < 25 && grown?.cx !== 624 * EMU_PER_PX; i++) {
          await sleep(400);
          grown = await keptExtent(app.hub, turnedId);
        }
        await shot(`${tag}-sections`, { wides, grown });
        if (wides.length !== 2 || wides.some((p) => Math.abs(p.w - p.col) > 1)) fault(`${tag}-sections: a picture as wide as its text does not fill the column (${J(wides)})`);
        if (grown?.cx !== 624 * EMU_PER_PX) fault(`${tag}-sections: dragged out, the portrait picture is ${grown?.cx / EMU_PER_PX}px in the file, not its text's 624`);

        // Refused with Find open (P2-D): the engine takes no edit to a picture in a tracked change.
        await open(registerKept(app.hub, { project, thread, name: "Regional Review (tracked).docx", mime: DOCX, bytes: tracked }), drawnReady);
        await app.run(`(() => { const post = Worker.prototype.postMessage; window.__asked = 0; Worker.prototype.postMessage = function (...a) { window.__asked++; return post.apply(this, a); }; window.__picks = 0; new MutationObserver((l) => { for (const m of l) if (m.target.classList?.contains("dlv-doc-picwrap") && m.target.classList.contains("is-selected")) window.__picks++; }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] }); return true; })()`);
        if (!(await openAlt())) fault(`${tag}-refused: Alt text did not open`);
        await app.send("Input.insertText", { text: ALT });
        await sleep(150);
        const picksBefore = await app.run("window.__picks");
        await key("f", "KeyF", 70, 2);
        await until(`document.activeElement?.classList.contains("dlv-docfind-input")`, 5_000).catch(() => fault(`${tag}-refused: Find did not take the keys`));
        await sleep(1500);
        const asked = await app.run("window.__asked");
        await sleep(1500);
        const refused = await app.run(`({ asked: window.__asked - ${asked}, repicked: window.__picks - ${picksBefore}, find: !!document.activeElement?.classList.contains("dlv-docfind-input"), panel: !!document.querySelector(${Q(".dlv-docalt")}), alt: document.querySelector(${PIC}).getAttribute("alt") })`);
        console.log(`REFUSED ${J(refused)}`);
        await key("Escape", "Escape", 27);
        await sleep(300);
        const reopened = await openAlt().catch(() => false);
        refused.kept = await app.run(`document.querySelector(${BOX})?.value ?? null`);
        facts.push({ name: `${tag}-refused`, ...refused });
        if (refused.asked || refused.repicked || !refused.find || refused.panel || refused.alt) fault(`${tag}-refused: the refused alt text did not rest while Find was open (${J(refused)})`);
        if (!reopened || refused.kept !== ALT) fault(`${tag}-refused: the words refused were lost (${J(refused.kept)})`);
        await key("Escape", "Escape", 27);
      }
      if (device.name === "phone" && theme === "light") await zoomed(device, "phone-240", quarter);
      // Undo by a finger with words typed and not saved (P2-C): the words are undone, never the resize before them.
      if (device.touch && theme === "light") {
        const again = " Again.";
        for (const what of ["alt text", "paragraph"]) {
          await open(registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} undo ${what}).docx`, mime: DOCX, bytes }), drawnReady);
          if (!(await pick(device))) fault(`${tag}-undo ${what}: not picked`);
          await settled();
          const full = await app.run(`document.querySelector(${PIC}).offsetWidth`);
          const c = await app.run(`(() => { const r = document.querySelector(${Q(".dlv-doc-pichandle")}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await drag(device, c, -60);
          await until(`document.querySelector(${PIC}).offsetWidth < ${full} - 30 && !document.querySelector(${Q(".dlv-doc-picwrap.is-resizing")})`, 15_000).catch(() => fault(`${tag}-undo ${what}: not resized`));
          await sleep(900);
          if (what === "alt text") {
            if (!(await openAlt())) fault(`${tag}-undo ${what}: Alt text did not open`);
          } else {
            await tap(Q('[data-block="3"] [data-text]'));
            await until(`!!document.activeElement?.matches(".dlv-office-doc textarea")`, 5_000).catch(() => fault(`${tag}-undo ${what}: its box did not open`));
            await app.run(`(() => { const t = document.activeElement; t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
          }
          await app.send("Input.insertText", { text: what === "alt text" ? ALT : again });
          await sleep(120);
          const redo = `[...document.querySelectorAll('button[aria-label="Redo"]')].find((b) => b.getClientRects().length > 0 && !b.disabled)`;
          const now = () => app.run(`(() => { const i = document.querySelector(${PIC}); const p = document.querySelector(${Q('[data-block="3"]')}); return { w: i.offsetWidth, alt: i.getAttribute("alt"), text: (p.querySelector("textarea")?.value ?? p.querySelector("[data-text]")?.textContent ?? "").trim(), redo: !!(${redo}) }; })()`);
          const w1 = await app.run(`document.querySelector(${PIC}).offsetWidth`);
          await tap({ el: undo });
          await sleep(1800);
          const undone = await now();
          if (undone.redo) await tap({ el: redo });
          await sleep(1200);
          const redone = await now();
          facts.push({ name: `${tag}-undo-${what}`, full, w1, undone, redone });
          console.log(`UNDO ${tag} ${what} ${J({ full, w1, undone, redone })}`);
          if (undone.w !== w1 || undone.alt || undone.text !== "The Levant held its line." || !undone.redo) fault(`${tag}-undo ${what}: Undo did not undo the words alone (${J({ full, w1, undone })})`);
          if (redone.w !== w1 || (what === "alt text" ? redone.alt !== ALT : !redone.text.endsWith(again.trim()))) fault(`${tag}-undo ${what}: Redo did not bring the words back (${J({ w1, redone })})`);
        }
      }
    }
  }
  for (const f of facts) if (f.overflowX) fault(`${f.name}: scrolls sideways`);
} catch (e) {
  fault(String(e?.stack ?? e));
} finally {
  await app.close();
}
writeFileSync(join(out, `docs-picture-edit-facts${only && `-${only}`}.json`), J({ facts, faults }, null, 2));
console.log(`docs-picture-edit-shots: ${facts.length} facts, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length ? 1 : 0);
