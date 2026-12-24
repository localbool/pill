// Track 5A · Documents 9.5/10: the owner's sign-off pictures, taken in the running app (its shell, its routes, a real
// hub), never a mock-up, and checked as they are taken. A Word file whose "Gulf report" links to an address, opened as a
// deliverable on a desktop (1440×900, a mouse), a tablet upright (834×1194) and a phone (390×844), under a finger on
// both, Dark and Light:
//
//   - `strip`: the caret in the link: the strip's Link on (`aria-pressed`), beside B, I and U under a finger (right
//     after Underline, a short reach), in Insert under a mouse.
//   - `image` (Desktop Dark, Phone Light): Insert image from the strip, a real PNG through the file picker: drawn at
//     once in its own paragraph, never wider than the page; one Undo takes it away whole. `image-pages` (Desktop
//     Light): the same in Pages. `insert-menu` (Desktop Light): Insert › Image… in the menu bar.
//   - `view-only` (Desktop Light, Phone Dark): the file's proposal, read only: a bare click (a finger's tap on the
//     phone) on the link opens it in a tab of its own, once, with no way back; a drag that selects words does not.
//   - Mi-2/Mi-3 (Desktop Dark): the Link panel open on a link (Edit), Undo takes that link away: the panel goes, and
//     nothing more is staged.
//
// Measured beside each (`docs-track5a-facts.json`); exits 1 on any fault.
//
//   CHROME=… node test/docs-track5a-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-track5a-shots");
mkdirSync(out, { recursive: true });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAIN = "section.dlv:not([data-placement=inline])";
const Q = (s) => J(`${MAIN} ${s}`);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const LINE = "Read the Gulf report for the year's figures.";
const LINKED = "Gulf report";
const URL = "https://pill.dev/reports/gulf";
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

/** The file: a title, the paragraph whose "Gulf report" links to an address (the engine's own op), a closing line; and a proposal of it. */
async function linkedDoc() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  let b = glue.create_blank("docx");
  b = glue.apply_operations(b, J([{ op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: "Regional review" }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 0, text: LINE }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 1, text: "The Levant held its line." }]));
  const at = LINE.indexOf(LINKED);
  b = glue.apply_operations(b, J([{ op: "docx_set_hyperlink", block_index: 1, start: at, end: at + LINKED.length, expect_text: LINKED, url: URL }]));
  const proposal = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 2, text: "Proposed: hold the Levant line through Q1." }]));
  return { bytes: Buffer.from(b), proposal: Buffer.from(proposal) };
}

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
const fault = (s) => {
  faults.push(s);
  console.log(`FAULT ${s}`);
};
try {
  const { bytes, proposal } = await linkedDoc();
  const png = chartPng();
  const pngPath = join(out, "q3-chart.png.src");
  writeFileSync(pngPath, png);
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs 5A ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  // The read-only file: its head, and a proposal on it (opened from Version history, as a person would).
  const roId = registerKept(app.hub, { project, thread, name: "Regional Review (proposal).docx", mime: DOCX, bytes });
  const propAtt = uploadKept(app.hub, "Regional Review (proposal).docx", DOCX, proposal);
  cmd(app.hub, "deliverable.commit_revision", { deliverable: roId, state: "proposed", content_ref: { kind: "attachment", attachment: propAtt }, sha256: sha(proposal), byte_size: proposal.length, summary: "Hold the Levant line" }, thread);

  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const key = (k, code, vk, modifiers = 0, text) =>
    app.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  /** `sel`: a selector as JSON (`Q(…)`), or `{ el: "<an expression giving the element>" }`. */
  const center = (sel) => app.run(`(() => { const e = ${typeof sel === "string" ? `document.querySelector(${sel})` : sel.el}; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
  const click = async (sel) => {
    const c = await center(sel);
    if (!c) throw new Error(`${sel} is not on screen`);
    for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  };
  const tap = async (sel) => {
    const c = await center(sel);
    if (!c) throw new Error(`${sel} is not on screen`);
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x, y: c.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const base = (extra) =>
    app.run(`(() => {
      const coarse = matchMedia("(pointer: coarse)").matches;
      const steer = [...document.querySelectorAll(".dlv-steer, [class*=steer-bar], [data-steer]")].filter((e) => e.getClientRects().length > 0).length;
      return { coarse, steer, overflowX: document.documentElement.scrollWidth > innerWidth + 1, ...${extra} };
    })()`);
  const shot = async (name, said) => {
    await settled();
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
  /** The caret put in the link's words, in its paragraph's box, as a press and the keys would leave it. */
  const caretInLink = async (device) => {
    await (device.touch ? tap : click)(Q('[data-block="1"] [data-text]'));
    await until(`!!document.querySelector(${Q('[data-block="1"] textarea')})`);
    const at = LINE.indexOf(LINKED) + 3;
    await app.run(`(() => { const t = document.querySelector(${Q('[data-block="1"] textarea')}); t.focus(); t.setSelectionRange(${at}, ${at}); t.dispatchEvent(new Event("select")); return true; })()`);
  };
  const linkTool = Q(".dlv-office-tools .dlv-docs-linktool");
  /** Insert image as a person reaches it: the strip's tool under a finger, Insert › Image… in the menu bar under a mouse. */
  const pickImage = async (device) => {
    if (device.touch) return tap(Q(".dlv-office-tools .dlv-docs-imagetool"));
    await click({ el: `[...document.querySelectorAll(${Q(".dlv-docs-menubar .dlv-docs-menu")})].find((m) => m.textContent.trim() === "Insert")` });
    await until(`!!document.querySelector(".dlv-docs-image-item")`, 5_000);
    await click(J(".dlv-docs-image-item"));
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      const tag = `docs-5a-${device.name}-${theme}`;
      const id = registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} ${theme}).docx`, mime: DOCX, bytes });
      await open(id, `[...document.querySelectorAll(${Q('[data-block="1"] .dlv-doc-link')})].some((e) => e.dataset.link === ${J(URL)}) && !!document.querySelector(${linkTool})`);

      // (1) + (2) The caret in the link: Link on, beside B, I and U under a finger.
      await caretInLink(device);
      await until(`document.querySelector(${linkTool})?.getAttribute("aria-pressed") === "true"`).catch(() => {});
      const strip = await base(`(() => {
        const link = document.querySelector(${linkTool});
        const row = link.closest("[data-strip]");
        const reach = (e) => Math.round(e.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft);
        const u = row.querySelector('[aria-label="Underline"]');
        const off = row.querySelector('[aria-label="Strikethrough"]');
        const on = document.querySelector(${Q(".dlv-office-viewswitch [aria-pressed=true]")});
        // Under a mouse the strip is seen as it rests (scrolled to its start); under a finger, scrolled to Link.
        if (matchMedia("(pointer: coarse)").matches) link.scrollIntoView({ block: "nearest", inline: "center" });
        else row.scrollLeft = 0;
        const inside = (e) => { if (!e) return false; const a = e.getBoundingClientRect(), b = row.getBoundingClientRect(); return a.width > 0 && a.left >= b.left - 0.5 && a.right <= b.right + 0.5; };
        const pagesBtn = [...row.querySelectorAll(".dlv-office-viewswitch button")].find((b) => b.textContent.trim() === "Pages");
        return {
          fits: row.scrollWidth <= row.clientWidth + 1, scrollLeft: Math.round(row.scrollLeft), clientWidth: row.clientWidth,
          undoShown: inside(row.querySelector('[aria-label="Undo"]')), pagesShown: inside(pagesBtn) && pagesBtn.scrollWidth <= pagesBtn.clientWidth + 1,
          imageTool: !!row.querySelector(".dlv-docs-imagetool"),
          pressed: link.getAttribute("aria-pressed"),
          after: link.previousElementSibling?.getAttribute("aria-label") ?? null,
          inInsert: !!link.closest(".dlv-docs-insert"),
          reach: reach(link), underline: reach(u), stripWidth: row.scrollWidth,
          lit: getComputedStyle(link).backgroundColor, rest: getComputedStyle(off).backgroundColor, onToken: on ? getComputedStyle(on).backgroundColor : null,
          links: document.querySelectorAll(${Q(".dlv-docs-linktool")}).length,
        };
      })()`);
      if (device.touch) await app.run(`(document.querySelector(${linkTool}).scrollIntoView({ block: "nearest", inline: "center" }), true)`);
      else await app.run(`(document.querySelector(${linkTool}).closest("[data-strip]").scrollLeft = 0, true)`);
      await shot(`${tag}-strip`, strip);
      // Under a mouse (1440 wide): the strip fits unscrolled, Undo through a whole Edit | Pages; Insert › Image… is the
      // menu bar's, never a strip tool. Under a finger the strip keeps Insert image (no menu bar there).
      if (!device.touch && (!strip.fits || strip.scrollLeft !== 0 || !strip.undoShown || !strip.pagesShown)) fault(`${tag}-strip: the strip does not fit unscrolled (${J(strip)})`);
      if (!device.touch && strip.imageTool) fault(`${tag}-strip: Insert image drawn in the strip under a mouse`);
      if (device.touch && !strip.imageTool) fault(`${tag}-strip: no Insert image in the strip under a finger`);
      if (strip.pressed !== "true") fault(`${tag}-strip: Link not on with the caret in the link`);
      if (strip.links !== 1) fault(`${tag}-strip: ${strip.links} Link tools drawn`);
      if (strip.lit === strip.rest) fault(`${tag}-strip: Link on reads as a tool at rest (${strip.lit})`);
      if (device.touch && (strip.after !== "Underline" || strip.inInsert || strip.reach - strip.underline > 60)) fault(`${tag}-strip: under a finger Link is not beside U (${J(strip)})`);
      if (!device.touch && !strip.inInsert) fault(`${tag}-strip: under a mouse Link left Insert`);
      // A caret moved off the link: Link off again.
      await app.run(`(() => { const t = document.querySelector(${Q('[data-block="1"] textarea')}); t.focus(); t.setSelectionRange(1, 1); t.dispatchEvent(new Event("select")); return true; })()`);
      await until(`document.querySelector(${linkTool})?.getAttribute("aria-pressed") === "false"`).catch(() => fault(`${tag}: Link stays on off the link`));
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${Q('[data-block="1"] textarea')})`).catch(() => {});

      // (3) Desktop Dark: Mi-2/Mi-3 in the app. "Levant" linked (⌘K, an address, Enter); the caret in it, ⌘K: the panel
      // in its Edit state; Undo takes the link away under it: the panel goes, nothing more is staged.
      if (device.name === "desktop" && theme === "dark") {
        await click(Q('[data-block="2"] [data-text]'));
        await until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`);
        await app.run(`(() => { const t = document.querySelector(${Q('[data-block="2"] textarea')}); t.focus(); t.setSelectionRange(4, 10); return true; })()`);
        await key("k", "KeyK", 75, 2);
        await until(`document.activeElement === document.querySelector(${Q('.dlv-doclink input[aria-label="Link address"]')})`);
        await app.send("Input.insertText", { text: "pill.dev/levant" });
        await key("Enter", "Enter", 13);
        await until(`!document.querySelector(${Q(".dlv-doclink")}) && [...document.querySelectorAll(${Q('[data-block="2"] .dlv-doc-link')})].some((e) => e.dataset.link === "https://pill.dev/levant")`);
        // Apply leaves the words selected again (`reselect`) once they are drawn: wait for it, never press into it.
        await until(`getSelection().toString() === "Levant"`, 5_000).catch(() => {});
        await sleep(150);
        await click(Q('[data-block="2"] [data-text]'));
        await until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`);
        await app.run(`(() => { const t = document.querySelector(${Q('[data-block="2"] textarea')}); t.focus(); t.setSelectionRange(6, 6); return true; })()`);
        await key("k", "KeyK", 75, 2);
        await until(`!!document.querySelector(${Q(".dlv-doclink-remove")})`);
        // The file's Undo: the strip's lead, or (a phone, whose strip is at the foot) its top bar.
        const undo = `[...document.querySelectorAll('button[aria-label="Undo"]')].find((b) => b.getClientRects().length > 0 && !b.disabled)`;
        const had = await app.run(`!!(${undo})`);
        if (!had) fault(`${tag}: no Undo in the strip`);
        else {
          await app.run(`(${undo}).click(), true`);
          const gone = await until(`!document.querySelector(${Q(".dlv-doclink")}) && ![...document.querySelectorAll(${Q('[data-block="2"] .dlv-doc-link')})].length`, 10_000).then(
            () => true,
            () => false,
          );
          facts.push({ name: `${tag}-mi3`, panelGoneWithLink: gone });
          if (!gone) fault(`${tag}: the Link panel stays open on a link Undo took away (Mi-2)`);
        }
      }

      // (4) Insert image from the strip (Desktop Dark, Phone Light; Desktop Light for Pages and the menu).
      if (device.name !== "tablet") {
        await app.run(`(() => { const orig = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.classList.contains("dlv-docs-imagefile")) { window.__picked = (window.__picked ?? 0) + 1; return; } return orig.call(this); }; return true; })()`);
        // The caret in the link's paragraph: the picture goes after it.
        await caretInLink(device);
        await key("Escape", "Escape", 27);
        await until(`!document.querySelector(${Q('[data-block="1"] textarea')})`).catch(() => {});
        const before = await app.run(`document.querySelectorAll(${Q(".dlv-para")}).length`);
        await pickImage(device);
        await until(`window.__picked === 1`, 5_000).catch(() => fault(`${tag}: Insert image opened no picker`));
        const { root } = await app.send("DOM.getDocument", { depth: 0 });
        const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector: `${MAIN} .dlv-docs-imagefile` });
        await app.send("DOM.setFileInputFiles", { nodeId, files: [pngPath] });
        const drawn = await until(`(() => { const i = document.querySelector(${Q('[data-block="2"] .dlv-doc-pic')}); return !!i && i.complete && i.naturalWidth > 0; })()`, 30_000).then(
          () => true,
          () => false,
        );
        if (!drawn) fault(`${tag}: the inserted picture is not drawn in Edit`);
        await app.run(`(document.querySelector(${Q('[data-block="2"] .dlv-doc-pic')})?.scrollIntoView({ block: "center" }), document.activeElement?.blur?.(), true)`);
        const pic = await base(`(() => {
          const i = document.querySelector(${Q('[data-block="2"] .dlv-doc-pic')});
          const page = document.querySelector(${Q(".dlv-office-doc")});
          const r = i?.getBoundingClientRect(); const p = page.getBoundingClientRect();
          return { drawn: !!i, natural: i ? [i.naturalWidth, i.naturalHeight] : null, box: r ? [Math.round(r.width), Math.round(r.height)] : null, inside: r ? r.left >= p.left - 0.5 && r.right <= p.right + 0.5 : null, paragraphs: document.querySelectorAll(${Q(".dlv-para")}).length, before: ${before}, ratio: r ? Math.round((r.width / r.height) * 100) / 100 : null };
        })()`);
        if (pic.paragraphs !== before + 1) fault(`${tag}: ${pic.paragraphs - before} paragraphs added for one picture`);
        if (pic.inside === false) fault(`${tag}: the picture runs past the page`);
        if (pic.ratio && Math.abs(pic.ratio - 1200 / 640) > 0.03) fault(`${tag}: the picture's proportions changed (${pic.ratio})`);
        // The pointer off the strip, so the tool it pressed shows as it rests (never a hover read as pressed).
        if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
        if ((device.name === "desktop" && theme === "dark") || (device.name === "phone" && theme === "light")) await shot(`${tag}-image`, pic);
        else facts.push({ name: `${tag}-image`, ...pic });

        // Desktop Light: the same picture in Pages, then Insert › Image… in the menu bar.
        if (device.name === "desktop" && theme === "light") {
          await click({ el: `[...document.querySelectorAll(${Q(".dlv-office-viewswitch button")})].find((b) => b.textContent.trim() === "Pages")` });
          const painted = await until(`[...document.querySelectorAll(${Q(".dlv-pages-page canvas[data-painted]")})].some((c) => c.getClientRects().length > 0)`, 60_000).then(
            () => true,
            () => false,
          );
          if (!painted) fault(`${tag}: Pages not painted`);
          // The picture painted on the first page: ink-blue pixels where the chart's bars are.
          const inked = await app.run(`(() => { const c = document.querySelector(${Q('.dlv-pages-page[data-page="1"] canvas')}); const x = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < x.length; i += 16) if (x[i + 2] > 150 && x[i] < 90 && x[i + 1] < 140) n++; return n; })()`).catch(() => -1);
          await shot(`${tag}-image-pages`, { painted, inked });
          if (inked === 0) fault(`${tag}: the picture is not painted in Pages`);
          await click(Q(".dlv-office-viewswitch button:first-child"));
          await until(`!!document.querySelector(${Q('[data-block="2"] .dlv-doc-pic')})`, 20_000).catch(() => fault(`${tag}: back in Edit, the picture is gone`));
          await click({ el: `[...document.querySelectorAll(${Q(".dlv-docs-menubar .dlv-docs-menu")})].find((m) => m.textContent.trim() === "Insert")` });
          await until(`!!document.querySelector(".dlv-docs-image-item")`, 5_000).catch(() => fault(`${tag}: Insert › Image… missing`));
          const item = await app.run(`(() => { const i = document.querySelector(".dlv-docs-image-item"); return i ? { text: i.textContent.trim(), disabled: i.hasAttribute("data-disabled") || i.getAttribute("aria-disabled") === "true" } : null; })()`);
          await shot(`${tag}-insert-menu`, { item });
          if (item?.text !== "Image…" || item?.disabled) fault(`${tag}: Insert › Image… not offered (${J(item)})`);
          await key("Escape", "Escape", 27);
          await sleep(200);
        }
        // One Undo takes the picture away whole.
        // The file's Undo: the strip's lead, or (a phone, whose strip is at the foot) its top bar.
        const undo = `[...document.querySelectorAll('button[aria-label="Undo"]')].find((b) => b.getClientRects().length > 0 && !b.disabled)`;
        await app.run(`((${undo})?.click(), true)`);
        const undone = await until(`!document.querySelector(${Q(".dlv-doc-pic")}) && document.querySelectorAll(${Q(".dlv-para")}).length === ${before}`, 15_000).then(
          () => true,
          () => false,
        );
        facts.push({ name: `${tag}-image-undo`, undone });
        if (!undone) fault(`${tag}: one Undo does not take the picture away`);

        // (4b) Desktop Dark and Phone Light: a phone's portrait photo, stored as landscape pixels (600 × 300) and EXIF
        // Orientation 6, as a camera writes it: inserted upright (300 × 600 pixels and extent), never squashed or on its side.
        if ((device.name === "desktop" && theme === "dark") || (device.name === "phone" && theme === "light")) {
          const b64 = await app.run(`(async () => {
            const c = document.createElement("canvas"); c.width = 600; c.height = 300;
            const g = c.getContext("2d");
            g.fillStyle = "#1155CC"; g.fillRect(0, 0, 300, 300);
            g.fillStyle = "#F6F4EE"; g.fillRect(300, 0, 300, 300);
            g.fillStyle = "#3A6DB8"; g.fillRect(320, 20, 260, 120);
            const raw = new Uint8Array(await (await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))).arrayBuffer());
            // APP1 Exif, big-endian TIFF, one IFD0 entry: Orientation (0x0112) SHORT 6.
            const exif = [0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
            const out = new Uint8Array(raw.length + exif.length);
            out.set(raw.subarray(0, 2), 0); out.set(exif, 2); out.set(raw.subarray(2), 2 + exif.length);
            let s = ""; for (const x of out) s += String.fromCharCode(x); return btoa(s);
          })()`);
          const photoPath = join(out, "portrait-o6.jpg.src");
          writeFileSync(photoPath, Buffer.from(b64, "base64"));
          await app.run(`(window.__picked = 0, true)`);
          await pickImage(device);
          await until(`window.__picked === 1`, 5_000).catch(() => fault(`${tag}: Insert image opened no picker (photo)`));
          const { root: r2 } = await app.send("DOM.getDocument", { depth: 0 });
          const { nodeId: n2 } = await app.send("DOM.querySelector", { nodeId: r2.nodeId, selector: `${MAIN} .dlv-docs-imagefile` });
          await app.send("DOM.setFileInputFiles", { nodeId: n2, files: [photoPath] });
          await until(`(() => { const i = document.querySelector(${Q(".dlv-doc-pic")}); return !!i && i.complete && i.naturalWidth > 0; })()`, 30_000).catch(() => fault(`${tag}: the photo is not drawn`));
          await app.run(`(document.querySelector(${Q(".dlv-doc-pic")})?.scrollIntoView({ block: "center" }), document.activeElement?.blur?.(), true)`);
          if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: device.height - 4, button: "none", buttons: 0 });
          const photo = await base(`(() => {
            const i = document.querySelector(${Q(".dlv-doc-pic")});
            const r = i.getBoundingClientRect();
            return { natural: [i.naturalWidth, i.naturalHeight], box: [Math.round(r.width), Math.round(r.height)], ratio: Math.round((r.width / r.height) * 100) / 100, orientation: getComputedStyle(i).imageOrientation };
          })()`);
          await shot(`${tag}-photo-upright`, photo);
          if (!(photo.natural[0] < photo.natural[1])) fault(`${tag}: the photo's pixels are not upright (${J(photo.natural)})`);
          if (Math.abs(photo.ratio - 0.5) > 0.03) fault(`${tag}: the photo is drawn out of proportion (${photo.ratio})`);
          if (photo.orientation !== "none") fault(`${tag}: the editor would turn a picture by its EXIF (${photo.orientation})`);
          await app.run(`((${undo})?.click(), true)`);
          await until(`!document.querySelector(${Q(".dlv-doc-pic")})`, 15_000).catch(() => fault(`${tag}: one Undo does not take the photo away`));
        }
      }

      // (5) View only (Desktop Light by a click, Phone Dark by a finger): the proposal, its link a tap away.
      if ((device.name === "desktop" && theme === "light") || (device.name === "phone" && theme === "dark")) {
        await open(roId, `!!document.querySelector(${Q('[data-block="1"] .dlv-doc-link')})`);
        await app.run(`(document.querySelector(${Q(".dlv-bar .dlv-rev-btn")}).click(), true)`);
        await until(`!!document.querySelector('[role=menu][aria-label="Version history"] .dlv-rev-row')`, 8_000);
        await app.run(`(() => { const r = [...document.querySelectorAll('[role=menu][aria-label="Version history"] .dlv-rev-row')].find((x) => /Proposed/.test(x.querySelector(".dlv-rev-tag")?.textContent ?? "")); r?.click(); return !!r; })()`);
        await until(`!!document.querySelector(${Q('[data-readonly-chrome="true"]')}) && !!document.querySelector(${Q('.dlv-office-doc[data-follow="true"] [data-block="1"] .dlv-doc-link')})`, 30_000);
        await app.run(`(document.activeElement?.blur?.(), window.__opened = [], window.open = (...a) => (window.__opened.push(a), null), true)`);
        await sleep(400);
        const ro = await base(`(() => { const l = document.querySelector(${Q('[data-block="1"] .dlv-doc-link')}); return { cursor: getComputedStyle(l).cursor, viewOnly: [...document.querySelectorAll(${Q(".dlv-view-only")})].filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()), boxes: document.querySelectorAll(${Q(".dlv-office-doc textarea")}).length }; })()`);
        await shot(`${tag}-view-only`, ro);
        // A drag that selects words over the link: nothing opens.
        await app.run(`(() => { const t = document.querySelector(${Q('[data-block="1"] [data-text]')}); const r = document.createRange(); r.selectNodeContents(t); const s = getSelection(); s.removeAllRanges(); s.addRange(r); t.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 })); return true; })()`);
        const afterDrag = await app.run(`window.__opened.length`);
        await app.run(`(getSelection().removeAllRanges(), true)`);
        // The keys: the link is a link (role, Tab stop); Enter follows it.
        const keyed = await app.run(`(() => { const l = document.querySelector(${Q('[data-block="1"] .dlv-doc-link')}); l.focus(); return { role: l.getAttribute("role"), tab: l.getAttribute("tabindex"), focused: document.activeElement === l }; })()`);
        await key("Enter", "Enter", 13, 0, "\r");
        await sleep(200);
        const byKey = await app.run(`window.__opened.length`);
        if (keyed.role !== "link" || keyed.tab !== "0" || !keyed.focused) fault(`${tag}: the link is not reachable by the keys (${J(keyed)})`);
        if (byKey !== 1) fault(`${tag}: Enter on the link did not follow it once (${byKey})`);
        await app.run(`(window.__opened = [], document.activeElement?.blur?.(), true)`);
        await (device.touch ? tap : click)(Q('[data-block="1"] .dlv-doc-link'));
        await sleep(400);
        const opened = await app.run(`window.__opened`);
        facts.push({ name: `${tag}-view-only-follow`, afterDrag, opened });
        if (afterDrag !== 0) fault(`${tag}: a drag's end followed the link`);
        if (opened.length !== 1 || opened[0][0] !== URL || opened[0][1] !== "_blank" || !/noopener/.test(opened[0][2] ?? "")) fault(`${tag}: a tap did not follow the link once, in a tab of its own (${J(opened)})`);
        if (ro.cursor !== "pointer") fault(`${tag}: the link does not read as pressable (${ro.cursor})`);
        if (ro.boxes) fault(`${tag}: an edit box in a file only read`);
      }
    }
  }
  for (const f of facts) {
    if (f.overflowX) fault(`${f.name}: scrolls sideways`);
    if (f.steer) fault(`${f.name}: a Steer bar is drawn`);
  }
} catch (e) {
  fault(String(e?.stack ?? e));
} finally {
  await app.close();
}
writeFileSync(join(out, "docs-track5a-facts.json"), J({ facts, faults }, null, 2));
console.log(`docs-track5a-shots: ${facts.length} facts, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length ? 1 : 0);
