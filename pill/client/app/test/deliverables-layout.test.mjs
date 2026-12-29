// The Deliverable Surface measured in a real Chromium on the real demo hub (DELIVERABLES_UNIFIED_SPEC 2.4, 3.1, 5.5, 8.1,
// 10): a workbook registered as a thread's deliverable (two revisions committed, a third proposed, deliverables-seed.mjs)
// is opened Expanded and in Compare, and beside its thread, and the surface's own width is set the way its host sets it
// (an inline width on `section.dlv`, the container its queries read). At each width:
//
//   - Notes, opened, has a visible box: a sheet over the foot under 720px of surface, a rail beside the file from 720.
//   - Every control of the bar and of the file's tools has a box and is the element at its own centre (nothing clips it
//     to nothing, nothing lies over it); under 880 the file's tools stand in the tool row under the bar, from 880 in the
//     bar's middle slot, and the middle slot never hides what it holds (its scroll width is its width).
//   - Compare is side by side from 1100px of surface, one revision at a time under it (the two-way control shown).
//   - The surface itself never scrolls: its scroll height is its height.
//   - Read-only (Compare, the Files reader), a sheet's tabs are whole (24px at least) and inside their canvas, and the
//     canvas has nothing to scroll: the grid scrolls inside the sheet, never a second bar beside it.
//
// The Side Panel is also measured as a thread opens it (its default 440), and the phone's Full screen at 390.
//
// A Markdown file is measured on the phone, a tablet and the desktop: a to-do's box is the text's size with no marker
// (never the 44px a control takes under a finger), and a diagram wider than the page of words scrolls in its own box,
// so the page itself never scrolls sideways; its larger view opens over the file and closes back to it.
//
// The bar is one row at every width (the header restructure, waves/active #18077): its three slots are flex boxes
// (.dlv-bar-slot; the shared surface's display:contents host slot never takes them apart), an empty middle draws
// nothing, the phone's Find mount after them (.dlv-bar-find) is empty and undrawn while no Find is open, every control
// and the name stand 8px clear of the bar's top and bottom on one centre line, and Expand, Show beside the thread, More
// and Close are icons no wider than a finger.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables, seedTextDeliverable, workbook } from "./deliverables-seed.mjs";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32 } from "node:zlib";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The surface being measured: never a thread card's cropped one (`inline`), which comes first in a thread. */
const SURFACE = "section.dlv:not([data-placement=inline])";

/** Sets the surface's width, as its host would, and waits two frames and a beat for what reads it (container queries, a ResizeObserver). */
const setWidth = (w) => `(async () => {
  const s = document.querySelector(${J(SURFACE)});
  if (!s) return false;
  Object.assign(s.style, { width: ${J(`${w}px`)}, maxWidth: ${J(`${w}px`)}, minWidth: ${J(`${w}px`)}, flex: "none", justifySelf: "start", alignSelf: "stretch" });
  s.getBoundingClientRect();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 200));
  return Math.round(s.getBoundingClientRect().width);
})()`;

/** Every drawn control of the bar and of any toolbar in the surface: its box, and whether it is the element at its centre. */
const CONTROLS = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const sr = s.getBoundingClientRect();
  const drawn = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const seen = new Set();
  const out = [];
  for (const el of s.querySelectorAll(".dlv-bar button, .dlv-bar input, .dlv-bar [role=button], [role=toolbar] button, [role=toolbar] input, .dlv-tool-row button, .dlv-tool-row input")) {
    if (seen.has(el) || !drawn(el) || el.closest("[inert]")) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    // An editor's one strip (Iter 1.5, \`[data-strip]\`) scrolls sideways inside itself, its far end faded: a tool past
    // its edge is a swipe away, not cut off. The strip itself must stand inside the surface.
    const strip = el.closest("[data-strip]");
    if (strip) {
      const st = strip.getBoundingClientRect();
      if (st.left < sr.left - 1 || st.right > sr.right + 1) out.push({ label: "strip", where: "strip", tool: false, kept: false, w: Math.round(st.width), h: Math.round(st.height), inside: false, hit: true, over: null });
      if (r.right > st.right + 1 || r.left < st.left - 1) continue;
    }
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = r.width > 0 && r.height > 0 ? document.elementFromPoint(x, y) : null;
    out.push({
      label: (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.tagName).trim().slice(0, 40),
      where: el.closest(".dlv-tool-row") ? "row" : el.closest("[data-slot=center]") ? "center" : el.closest(".dlv-bar") ? "bar" : el.closest(".dlv-nav") ? "nav" : "body",
      tool: !!el.closest(".dlv-tools"),
      kept: !!el.closest(".dlv-tools-kept"),
      w: Math.round(r.width), h: Math.round(r.height),
      inside: r.left >= sr.left - 1 && r.right <= sr.right + 1 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1,
      hit: !!hit && (hit === el || el.contains(hit)),
      over: hit && !(hit === el || el.contains(hit)) ? (hit.className || hit.tagName).toString().slice(0, 60) : null,
    });
  }
  const center = s.querySelector(".dlv-bar [data-slot=center]");
  return {
    controls: out,
    center: center ? { w: center.clientWidth, scroll: center.scrollWidth } : null,
    row: !!s.querySelector(".dlv-tool-row"),
    // Iter 1.5: a document's and a workbook's tools are the editor's own strip (\`[data-strip]\`), not the surface's.
    tools: s.querySelectorAll(".dlv-tools, [data-strip]").length,
  };
})()`;

/** Takes back the widths `setWidth` set, on every surface (a shared one moves between hosts with its inline style). */
const UNSET_WIDTHS = `(() => { for (const s of document.querySelectorAll("section.dlv")) for (const k of ["width", "maxWidth", "minWidth", "flex", "justifySelf", "alignSelf"]) s.style[k] = ""; return true; })()`;

/** The bar: its slots, its height, and every drawn control and the name, measured against it. */
const BAR = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const bar = s && s.querySelector(":scope > .dlv-bar");
  if (!bar) return null;
  const br = bar.getBoundingClientRect();
  const drawn = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  // The bar's children: its three slots, then the phone's Find mount (\`.dlv-bar-find\`, \`host.findBarMount\`), which
  // takes the bar whole while an Office file's Find is open and otherwise holds nothing and draws nothing.
  const kids = [...bar.children];
  const slots = kids.filter((el) => !el.classList.contains("dlv-bar-find")).map((el) => ({ cls: el.className, slot: el.dataset.slot, display: getComputedStyle(el).display, empty: el.dataset.slot === "center" ? !el.querySelector(".dlv-tools>*,.dlv-find,.dlv-stepper") : el.childElementCount === 0, kids: el.childElementCount }));
  const finds = kids.filter((el) => el.classList.contains("dlv-bar-find")).map((el) => ({ last: el === bar.lastElementChild, display: getComputedStyle(el).display, kids: el.childNodes.length, rects: el.getClientRects().length }));
  const controls = [...bar.querySelectorAll("button, input, [role=button], .dlv-title")].filter(drawn).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      label: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40),
      icon: el.classList.contains("dlv-icon-btn"),
      title: el.classList.contains("dlv-title"),
      rev: el.classList.contains("dlv-rev-btn"),
      glyph: el.classList.contains("dlv-icon-btn") ? el.textContent.trim() : "",
      sprite: !!el.querySelector(":scope > svg.ic > use"),
      top: Math.round(r.top - br.top), bottom: Math.round(br.bottom - r.bottom), cy: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height),
    };
  });
  return { w: br.width, two: bar.dataset.steps === "2", h: Math.round(br.height), slots, finds, controls, stale: document.querySelectorAll(".dlv-slot").length, coarse: matchMedia("(pointer: coarse)").matches };
})()`;

function assertBar(b, where) {
  assert.ok(b, `${where}: a bar`);
  assert.equal(b.stale, 0, `${where}: no .dlv-slot is left in the page (${J(b)})`);
  assert.deepEqual(b.slots.map((x) => x.slot), ["left", "center", "right"], `${where}: three slots in order (${J(b.slots)})`);
  // The phone's Find mount follows the slots: one at most, last, and with no Find open it is empty and draws nothing
  // (it never takes a slot's place or leaves a gap in the row).
  assert.ok(b.finds.length <= 1, `${where}: one Find mount at most (${J(b.finds)})`);
  for (const f of b.finds) {
    assert.ok(f.last, `${where}: the Find mount comes after the three slots (${J(f)})`);
    assert.equal(f.kids, 0, `${where}: no Find is open, so its mount is empty (${J(f)})`);
    assert.equal(f.display, "none", `${where}: an empty Find mount draws nothing (${J(f)})`);
    assert.equal(f.rects, 0, `${where}: an empty Find mount has no box (${J(f)})`);
  }
  // Among other files, under 600px of surface, the name stands over the revision, in the bar's own height.
  const rev = b.controls.find((k) => k.rev);
  const two = !!rev && b.two && b.w < 600;
  for (const x of b.slots) {
    assert.match(x.cls, /\bdlv-bar-slot\b/, `${where}: the ${x.slot} slot is a .dlv-bar-slot (${J(x)})`);
    if (x.slot === "center" && x.empty) assert.equal(x.display, "none", `${where}: an empty middle draws nothing (${J(x)})`);
    else if (x.slot === "left" && two) assert.equal(x.display, "grid", `${where}: the name's two lines are the left slot's own grid (${J(x)})`);
    else assert.equal(x.display, "flex", `${where}: the ${x.slot} slot is a flex row, never dissolved (${J(x)})`);
  }
  assert.ok(b.controls.length >= 2, `${where}: the name and the bar's actions are drawn (${J(b.controls)})`);
  // The name keeps room to be read at every width, never squeezed to an ellipsis by the actions (#18388 M5).
  const title = b.controls.find((k) => k.title);
  assert.ok(title && title.w >= 40, `${where}: the name has room to be read (${J(b.controls)})`);
  const tallest = Math.max(...b.controls.map((k) => k.h));
  assert.ok(b.h <= tallest + 30, `${where}: the bar is one row, ${b.h}px for ${tallest}px controls (${J(b)})`);
  // On two lines the name and the revision are centred as one, on the line every other control is on, and neither lies
  // over the other.
  if (two) assert.ok(title.cy + title.h / 2 <= rev.cy - rev.h / 2 + 1, `${where}: the name stands over the revision (${J([title, rev])})`);
  const cys = two
    ? [...b.controls.filter((k) => k !== title && k !== rev).map((k) => k.cy), (title.cy - title.h / 2 + rev.cy + rev.h / 2) / 2]
    : b.controls.map((k) => k.cy);
  assert.ok(Math.max(...cys) - Math.min(...cys) <= 6, `${where}: every control on one centre line (${J(b.controls)})`);
  for (const k of b.controls) {
    // Iter 1.5: a slim bar, 6px clear under a mouse; under a finger a 44px target stands 3px clear and paints its face
    // 6px further in (9px).
    const clear = b.coarse ? 3 : 6;
    assert.ok(k.top >= clear, `${where}: "${k.label}" stands ${clear}px clear of the bar's top (${J(k)})`);
    assert.ok(k.bottom >= clear, `${where}: "${k.label}" stands ${clear}px clear of the bar's foot (${J(k)})`);
    if (k.icon) {
      assert.ok(k.w <= 48, `${where}: "${k.label}" is an icon, not a stretched pill (${J(k)})`);
      assert.ok(k.sprite && k.glyph === "", `${where}: "${k.label}" draws the sprite's icon, never a typed glyph (${J(k)})`);
    }
  }
  for (const label of ["Expand", "Show beside the thread"]) {
    const k = b.controls.find((c) => c.label === label);
    if (k) assert.ok(k.icon, `${where}: ${label} is an icon button (${J(k)})`);
  }
}

const NOTES = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const n = s.querySelector(".dlv-notes");
  if (!n) return { open: s.dataset.notes, box: null };
  const r = n.getBoundingClientRect(), sr = s.getBoundingClientRect();
  // Diagnostics for a failure: its motion now, where it is moved to, and the grid's size beside it.
  const diag = { anims: n.getAnimations().map((a) => a.playState), translate: getComputedStyle(n).translate, transform: getComputedStyle(n).transform, top: Math.round(r.top), sTop: Math.round(sr.top), sBottom: Math.round(sr.bottom), cells: s.querySelectorAll(".dlv-grid td").length };
  const visW = Math.max(0, Math.min(r.right, sr.right) - Math.max(r.left, sr.left));
  const visH = Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
  const hit = visW > 0 && visH > 0 ? document.elementFromPoint(Math.max(r.left, sr.left) + visW / 2, Math.max(r.top, sr.top) + visH / 2) : null;
  return { open: s.dataset.notes, box: { w: Math.round(r.width), h: Math.round(r.height), visW: Math.round(visW), visH: Math.round(visH), position: getComputedStyle(n).position, hit: !!hit && n.contains(hit), diag } };
})()`;

const OVERFLOW = `(() => { const s = document.querySelector(${J(SURFACE)}); return { scroll: s.scrollHeight, client: s.clientHeight, scrollW: s.scrollWidth, clientW: s.clientWidth }; })()`;

const COMPARE = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const sides = [...s.querySelectorAll(".dlv-compare > .dlv-side")].map((d) => ({ side: d.dataset.side, w: Math.round(d.getBoundingClientRect().width), shown: d.getClientRects().length > 0 && getComputedStyle(d).display !== "none" }));
  const row = s.querySelector(".dlv-cmp-row");
  return { compare: !!s.querySelector(".dlv-compare"), sides, row: !!row && row.getClientRects().length > 0 && getComputedStyle(row).display !== "none" && row.getBoundingClientRect().height > 0 };
})()`;

/**
 * A read-only sheet's tabs, on every side shown: each tab's box and its canvas's, and whether the canvas scrolls on its
 * own (the grid scrolls inside the sheet; the canvas around it never draws a second bar).
 */
const SHEET_TABS = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  if (!s) return null;
  return [...s.querySelectorAll(".dlv-canvas")].filter((c) => c.getClientRects().length > 0 && getComputedStyle(c.closest(".dlv-side") ?? c).display !== "none").map((c) => {
    const cr = c.getBoundingClientRect();
    return {
      side: c.dataset.side,
      canvas: { top: Math.round(cr.top), bottom: Math.round(cr.bottom), scroll: c.scrollHeight, client: c.clientHeight, overflowY: getComputedStyle(c).overflowY },
      formula: !!c.querySelector(".dlv-formula"),
      tabs: [...c.querySelectorAll(".dlv-tabs .dlv-tab")].map((t) => { const r = t.getBoundingClientRect(); return { name: t.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; }),
    };
  });
})()`;

function assertSheetTabs(sides, where) {
  assert.ok(Array.isArray(sides) && sides.length > 0, `${where}: a canvas is shown (${J(sides)})`);
  for (const c of sides) {
    assert.ok(c.tabs.length > 0, `${where} (${c.side}): the sheet's tabs are drawn (${J(c)})`);
    for (const t of c.tabs) {
      assert.ok(t.h >= 24, `${where} (${c.side}): "${t.name}" is a whole tab, not a sliver (${J(t)})`);
      assert.ok(t.bottom <= c.canvas.bottom + 1, `${where} (${c.side}): "${t.name}" ends inside its canvas (${J({ tab: t, canvas: c.canvas })})`);
      assert.ok(t.top >= c.canvas.top - 1, `${where} (${c.side}): "${t.name}" starts inside its canvas (${J({ tab: t, canvas: c.canvas })})`);
    }
    assert.ok(c.canvas.scroll <= c.canvas.client + 1, `${where} (${c.side}): the canvas has nothing to scroll; the grid scrolls inside the sheet (${J(c.canvas)})`);
  }
}

async function openNotes(app) {
  const open = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open"`);
  if (open) return;
  await app.run(`document.querySelector(${J(`${SURFACE} .dlv-notes-btn`)})?.click()`);
  await app.until(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open"`, 5_000);
  // Measured once it has come to rest: a sheet slides up into place, and a busy page (a full-bleed workbook drawn
  // again at its new width) may start its motion late; a fixed wait read it mid-slide (Iter 1.6).
  await app.until(`(() => { const n = document.querySelector(${J(`${SURFACE} .dlv-notes`)}); return !!n && n.getAnimations().every((a) => a.playState !== "running"); })()`, 5_000).catch(() => {});
  await sleep(250);
}
async function closeNotes(app) {
  const open = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open"`);
  if (!open) return;
  await app.run(`document.querySelector(${J(`${SURFACE} .dlv-notes-btn`)})?.click()`);
  await app.until(`document.querySelector(${J(SURFACE)})?.dataset.notes !== "open"`, 5_000);
  await sleep(150);
}

function assertNotes(n, w) {
  assert.equal(n.open, "open", `${w}px: Notes is open`);
  assert.ok(n.box, `${w}px: Notes is drawn`);
  assert.ok(n.box.visW >= 200, `${w}px: Notes has a visible width (${J(n.box)})`);
  assert.ok(n.box.visH >= 120, `${w}px: Notes has a visible height (${J(n.box)})`);
  assert.ok(n.box.hit, `${w}px: Notes is what is at its centre (${J(n.box)})`);
  if (w < 720) assert.equal(n.box.position, "absolute", `${w}px: Notes is a sheet under 720`);
  else assert.notEqual(n.box.position, "absolute", `${w}px: Notes is a rail from 720`);
}

function assertControls(c, w) {
  assert.ok(c.controls.length > 0, `${w}px: the bar has controls`);
  for (const k of c.controls) {
    assert.ok(k.w > 0 && k.h > 0, `${w}px: "${k.label}" (${k.where}) has a box: ${J(k)}`);
    assert.ok(k.inside, `${w}px: "${k.label}" (${k.where}) is inside the surface: ${J(k)}`);
    assert.ok(k.hit, `${w}px: "${k.label}" (${k.where}) can be pressed, nothing lies over it: ${J(k)}`);
  }
  if (c.center) assert.ok(c.center.scroll <= c.center.w + 1, `${w}px: the bar's middle slot hides nothing (${J(c.center)})`);
  const tools = c.controls.filter((k) => k.tool);
  if (tools.length) {
    // But for a tool the file keeps in the bar at any width (ChromeTools' `kept`: a PDF's Edit): never a row for one icon.
    if (w < 880) assert.ok(tools.every((k) => k.where === "row" || k.where === "nav" || k.where === "body" || (k.kept && k.where === "center")), `${w}px: under 880 the file's tools are in the tool row: ${J(tools)}`);
    else assert.ok(tools.every((k) => k.where === "center" || k.where === "body"), `${w}px: from 880 the file's tools are in the bar's middle slot: ${J(tools)}`);
  }
}

async function assertNoOverflow(app, w) {
  const o = await app.run(OVERFLOW);
  assert.ok(o.scroll <= o.client + 1, `${w}px: the surface never scrolls (${J(o)})`);
  assert.ok(o.scrollW <= o.clientW + 1, `${w}px: the surface never scrolls sideways (${J(o)})`);
}

// ------------------------------------------------------------------------ DL-3B-UI (#16553): Track 3B-B QA fixes

/** A zip with its entries stored, enough for a .docx or a .pptx the Files reader opens. */
function storedZip(files) {
  const locals = [];
  const centrals = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const n = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    at += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";

function docx() {
  const paras = Array.from({ length: 40 }, (_, i) => `<w:p><w:r><w:t>Paragraph ${i + 1} of the Q4 board pack.</w:t></w:r></w:p>`).join("");
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr/></w:body></w:document>`,
  });
}

function pptx() {
  const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const tree = (body) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${body}</p:spTree></p:cSld>`;
  const title = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Q4 board pack</a:t></a:r></a:p></p:txBody></p:sp>`;
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="${P}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${REL}/theme" Target="theme/theme1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `${XML}<p:sld xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="${P}">${tree(title)}</p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
    "ppt/slideLayouts/slideLayout1.xml": `${XML}<p:sldLayout xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="${P}">${tree("")}</p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    "ppt/slideMasters/slideMaster1.xml": `${XML}<p:sldMaster xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="${P}">${tree("")}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`,
    "ppt/theme/theme1.xml": `${XML}<a:theme xmlns:a="${A}" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  });
}

/** A file Expanded from Files (or any surface shown): its box and its canvases' heights, and the page that holds it. */
const EXPANDED_BOXES = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  if (!s) return null;
  const r = s.getBoundingClientRect();
  const page = s.closest(".dlv-page");
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).display !== "none";
  return {
    placement: s.dataset.placement,
    w: Math.round(r.width), h: Math.round(r.height),
    canvases: [...s.querySelectorAll(".dlv-canvas")].filter(shown).map((e) => ({ cls: e.className.toString().slice(0, 40), h: Math.round(e.getBoundingClientRect().height) })),
    alert: [...s.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()).join(" | ").slice(0, 200),
    page: page ? { cls: page.className, rows: getComputedStyle(page).gridTemplateRows, h: Math.round(page.getBoundingClientRect().height) } : null,
  };
})()`;

/** The Inbox's notices that deliver a file: each file's one line beside its words' and its row's. */
const NOTICE_LINES = `(() => [...document.querySelectorAll("li.akno")].filter((li) => li.querySelector(".akno-att")).map((li) => {
  const a = li.querySelector(".akno-att").getBoundingClientRect();
  const t = li.querySelector(".akno-t").getBoundingClientRect();
  const face = li.querySelector(":scope > .akno-face");
  const f = face.getBoundingClientRect();
  const x = li.querySelector(":scope > .akno-x").getBoundingClientRect();
  return { w: Math.round(a.width), h: Math.round(a.height), left: Math.round(a.left), right: Math.round(a.right), wordsLeft: Math.round(t.left), faceRight: Math.round(f.right), faceH: Math.round(f.height), xLeft: Math.round(x.left), col: getComputedStyle(face).gridColumnStart, says: li.querySelector(".akno-att-s")?.textContent ?? "", name: li.querySelector(".akno-att-n")?.textContent ?? "" };
}))()`;

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

test("the Deliverable Surface: Notes, the tools and Compare at every width they are shown at", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = seedDeliverables(app.hub);
    step(`seeded ${J(w)}`);
    // The app reads the deliverables over its line once they are in the hub's record.
    await sleep(500);

    await t.test("Expanded: Notes and the tools at 440, 720, 880 and 1000px of surface", async () => {
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.deliverable)} } })`);
      await app.until(`!!document.querySelector(${J(`${SURFACE}[data-placement=fullpage]`)})`, 30_000);
      // The workbook opened (its sheet drawn), or the surface said why not.
      await app.until(`!!document.querySelector(${J(`${SURFACE} .dlv-grid, ${SURFACE} [role=alert]`)})`, 30_000).catch(() => null);
      await sleep(500);
      const said = await app.run(`[...document.querySelectorAll(${J(`${SURFACE} [role=alert]`)})].map((e) => e.textContent.trim()).join(" | ")`);
      if (said) console.log(`the surface said: ${said}`);
      let tools = 0;
      for (const width of [440, 720, 880, 1000]) {
        const got = await app.run(setWidth(width));
        step(`Expanded at ${width}px (measured ${got})`);
        assert.ok(Math.abs(got - width) <= 2, `the surface took ${width}px (${got})`);
        await closeNotes(app);
        const c = await app.run(CONTROLS);
        console.log(`  controls ${J(c)}`);
        tools += c.tools;
        assertControls(c, width);
        const b = await app.run(BAR);
        console.log(`  bar ${J(b)}`);
        assertBar(b, `Expanded ${width}px`);
        await openNotes(app);
        const n = await app.run(NOTES);
        console.log(`  notes ${J(n)}`);
        assertNotes(n, width);
        await assertNoOverflow(app, width);
        await closeNotes(app);
      }
      assert.ok(tools > 0, "the workbook's own tools were drawn at some width (its editor opened)");
    });

    await t.test("Compare: side by side from 1100px of surface, one at a time under it", async () => {
      // Wide enough that a 1240px surface beside the sidebar is still on the screen (elementFromPoint sees only that).
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1000, deviceScaleFactor: 0, mobile: false });
      await sleep(300);
      try {
        await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.deliverable)}, view: "compare" } })`);
        await app.until(`!!document.querySelector(${J(`${SURFACE}[data-placement=compare]`)})`, 30_000);
        await app.until(`!!document.querySelector(${J(`${SURFACE} .dlv-compare`)})`, 30_000);
        for (const width of [1240, 1100, 1099, 1000, 880, 720]) {
          const got = await app.run(setWidth(width));
          const m = await app.run(COMPARE);
          step(`Compare at ${width}px (measured ${got}): ${J(m)}`);
          assert.ok(m.compare, `${width}px: two revisions are compared`);
          const shown = m.sides.filter((s) => s.shown && s.w > 0);
          if (width >= 1100) {
            assert.equal(shown.length, 2, `${width}px: both revisions side by side (${J(m)})`);
            assert.ok(Math.abs(shown[0].w - shown[1].w) <= 2, `${width}px: two equal columns (${J(m)})`);
            assert.equal(m.row, false, `${width}px: no two-way control while both show (${J(m)})`);
          } else {
            assert.equal(shown.length, 1, `${width}px: one revision at a time (${J(m)})`);
            assert.equal(m.row, true, `${width}px: the two-way control under the bar (${J(m)})`);
          }
          assertBar(await app.run(BAR), `Compare ${width}px`);
          const c = await app.run(CONTROLS);
          for (const k of c.controls) assert.ok(k.w > 0 && k.h > 0 && k.hit, `${width}px: Compare's "${k.label}" (${k.where}) can be pressed: ${J(k)}`);
          await assertNoOverflow(app, width);
        }
      } finally {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      }
    });

    await t.test("Read-only: a sheet's tabs whole and inside the canvas, in Compare and the Files reader", async () => {
      const views = [
        { label: "Compare 1920", size: { width: 1920, height: 1000, deviceScaleFactor: 0, mobile: false }, screen: { kind: "deliverable", id: w.deliverable, view: "compare" }, project: w.project },
        { label: "Compare 1440", size: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, screen: { kind: "deliverable", id: w.deliverable, view: "compare" }, project: w.project },
        ...(w.node
          ? [
              { label: "Files reader 1440", size: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, screen: { kind: "files", node: w.node, path: w.filePath }, project: null },
              { label: "Files reader 834", size: { width: 834, height: 1194, deviceScaleFactor: 2, mobile: true }, screen: { kind: "files", node: w.node, path: w.filePath }, project: null },
            ]
          : []),
      ];
      try {
        for (const v of views) {
          await app.send("Emulation.setDeviceMetricsOverride", v.size);
          await sleep(300);
          await app.run(`__pill.go({ project: ${J(v.project)}, screen: ${J(v.screen)} })`);
          await app.until(`!!document.querySelector(${J(SURFACE)})`, 30_000);
          // The sheet is read, then drawn: wait for every shown side's tabs.
          await app.until(`(() => { const m = ${SHEET_TABS}; return !!m && m.length > 0 && m.every((c) => c.tabs.length > 0); })()`, 30_000);
          await sleep(400);
          const m = await app.run(SHEET_TABS);
          step(`${v.label}: ${J(m)}`);
          if (v.label.startsWith("Compare")) assert.ok(m.every((c) => !c.formula), `${v.label}: read-only, no formula bar (${J(m)})`);
          assertSheetTabs(m, v.label);
        }
      } finally {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      }
    });

    await t.test("Beside the thread: the Side Panel at its own width, with Notes", async () => {
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
      // The crop opens the file beside the thread; the card's button reads Review while a proposal waits (Compare).
      const card = `.dlc[data-deliverable=${J(w.deliverable)}]`;
      await app.until(`!!document.querySelector(${J(card)})`, 30_000);
      await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act")).click(); return true; })()`);
      await app.until(`!!document.querySelector(${J(`${SURFACE}[data-placement=panel]`)})`, 15_000);
      await sleep(500);
      const got = await app.run(`Math.round(document.querySelector(${J(SURFACE)}).getBoundingClientRect().width)`);
      step(`Side Panel at ${got}px`);
      assert.ok(got >= 360 && got <= 720, `the panel is 360 to 720 wide (${got})`);
      await closeNotes(app);
      assertControls(await app.run(CONTROLS), got);
      const b = await app.run(BAR);
      console.log(`  bar ${J(b)}`);
      assertBar(b, `Side Panel ${got}px`);
      assert.ok(b.controls.some((k) => k.label === "Expand" && k.icon), `the panel offers Expand as an icon (${J(b.controls)})`);
      // The narrow panel a person can drag it to: still one row, the name keeps what the actions leave it.
      const narrowGot = await app.run(setWidth(360));
      const nb = await app.run(BAR);
      console.log(`  bar at ${narrowGot}px ${J(nb)}`);
      assertBar(nb, `Side Panel ${narrowGot}px`);
      const title = nb.controls.find((k) => k.title);
      assert.ok(title && title.w >= 40, `at ${narrowGot}px the name still has room to be read (${J(nb.controls)})`);
      await app.run(UNSET_WIDTHS);
      await sleep(200);
      await openNotes(app);
      const n = await app.run(NOTES);
      console.log(`  notes ${J(n)}`);
      assertNotes(n, got);
      await assertNoOverflow(app, got);
    });

    await t.test("A file that did not load beside the thread: Try again at its own size, and Close (waves/active #18129)", async () => {
      // A deliverable whose file is on the demo's Home server, which goes away as the demo starts: its stream ticket is
      // refused (the machine is offline, so Try again is offered), and the view fails before the surface mounts, as a
      // DOCX did in the owner's Side Panel.
      const home = rows(app.hub, "node").find((n) => /home server/i.test(String(n.name ?? "")))?.id;
      assert.ok(home, "the demo's Home server is paired");
      const name = `Product launch brief ${Date.now().toString(36)}.docx`;
      cmd(app.hub, "deliverable.register", { ...(w.project ? { project: w.project } : {}), thread: w.thread, name, media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", source: { kind: "node", node: home, path: `/home/user/${name}` } });
      const failing = rows(app.hub, "deliverable").find((d) => d.name === name)?.id;
      assert.ok(failing, "the failing deliverable was registered");
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
      const card = `.dlc[data-deliverable=${J(failing)}]`;
      await app.until(`!!document.querySelector(${J(card)})`, 30_000);
      // The card's crop opens its file once near: brought near, it says its own trouble, never left on the skeleton.
      await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "center" }), true)`);
      await app.until(`!!document.querySelector(${J(`${card} .dlv-trouble`)})`, 45_000).catch(async (e) => {
        // Diagnostics for a failure: what the card shows, where it is, and what the page said meanwhile.
        const seen = await app.run(`(() => { const c = document.querySelector(${J(card)}); if (!c) return null; const r = c.getBoundingClientRect(); return { html: c.outerHTML.slice(0, 1500), top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, sbOff: document.querySelector(".app.r27")?.classList.contains("sb-off"), place: JSON.stringify(__pill.place?.() ?? null) }; })()`).catch(() => null);
        console.log(`#18129 diag ${J(seen)}`);
        throw e;
      });
      const inCard = await app.run(`(() => { const t = document.querySelector(${J(`${card} .dlv-trouble`)}); const r = t.getBoundingClientRect(); return { words: t.textContent.trim(), buttons: t.querySelectorAll("button").length, w: Math.round(r.width), h: Math.round(r.height) }; })()`);
      step(`card trouble ${J(inCard)}`);
      // Its words name the file and why (#18388 M5); the crop is inert, so it carries no Retry it could never press.
      assert.ok(inCard.words.startsWith(`${name} did not load. `), `the card says the file did not load (${J(inCard)})`);
      assert.match(inCard.words, /offline|machine/i, `the card says why: its machine (${J(inCard)})`);
      assert.equal(inCard.buttons, 0, `the inert card crop draws no Retry (${J(inCard)})`);
      await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
      await app.until(`!!document.querySelector(".dlp .dlv-state-shell [data-reader-trouble]")`, 45_000);
      await sleep(400);
      const m = await app.run(`(() => {
        const shell = document.querySelector(".dlp .dlv-state-shell");
        const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), hit: !!hit && (hit === el || el.contains(hit)) }; };
        const retry = [...shell.querySelectorAll("[data-reader-trouble] button")].find((b) => /try again/i.test(b.textContent));
        return { shell: box(shell), bar: box(shell.querySelector(":scope > .dlv-bar")), title: shell.querySelector(".dlv-title")?.textContent, retry: box(retry), close: box(shell.querySelector('.dlv-bar [aria-label="Close"]')), sprite: !!shell.querySelector('.dlv-bar [aria-label="Close"] use[href="#i-x"]') };
      })()`);
      m.words = await app.run(`document.querySelector(".dlp .dlv-state-shell [data-reader-trouble]")?.textContent.trim().slice(0, 160)`);
      step(`failed beside ${J(m)}`);
      assert.equal(m.title, name, "the bar names the file");
      // The reader names the file's machine, never "The machine" (#18388 M2).
      assert.match(m.words, /Home server is offline/, `the trouble names the machine (${J(m.words)})`);
      assert.ok(m.retry, `Try again is offered (${J(m)})`);
      assert.ok(m.retry.h <= 52 && m.retry.w < 160, `Try again is a button at its own size, never a pane-wide oval (${J(m.retry)})`);
      assert.ok(m.retry.hit, "Try again can be pressed");
      assert.ok(m.close && m.close.hit && m.close.w <= 48, `Close is in the bar, an icon, and can be pressed (${J(m.close)})`);
      assert.ok(m.sprite, "Close draws the sprite's i-x");
      assert.ok(m.bar.h <= 32 + 30, `the bar is one row (${J(m.bar)})`);
      await app.run(`document.querySelector('.dlp .dlv-state-shell .dlv-bar [aria-label="Close"]').click()`);
      await app.until(`!document.querySelector(".dlp .dlv-state-shell")`, 10_000);
      step("Close let the failed file go");
    });

    await t.test("The phone's Full screen: Notes and the tools at 390", async () => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      try {
        await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.deliverable)} } })`);
        await app.until(`!!document.querySelector(${J(SURFACE)})`, 30_000);
        await sleep(800);
        const got = await app.run(`Math.round(document.querySelector(${J(SURFACE)}).getBoundingClientRect().width)`);
        const placement = await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`);
        step(`phone: ${placement} at ${got}px`);
        await closeNotes(app);
        const c = await app.run(CONTROLS);
        console.log(`  controls ${J(c)}`);
        assertControls(c, got);
        const b = await app.run(BAR);
        console.log(`  bar ${J(b)}`);
        assertBar(b, `phone ${placement} ${got}px`);
        for (const k of b.controls.filter((x) => x.icon)) assert.ok(k.h >= 44 && k.w >= 44, `phone: "${k.label}" takes a finger (${J(k)})`);
        await openNotes(app);
        const n = await app.run(NOTES);
        console.log(`  notes ${J(n)}`);
        assertNotes(n, got);
        await assertNoOverflow(app, got);
      } finally {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }).catch(() => {});
      }
    });

    await t.test("A Markdown file: a to-do's box at the text's size, a diagram wider than the page of words in its own box", async () => {
      // A flowchart far wider than any page of words here (its column is 760px at most), a to-do list and a plain one.
      const text = [
        "# Rollout",
        "",
        "```mermaid",
        "flowchart LR",
        "  A[Thursday check] --> B{All three done?}",
        "  B -- yes --> C[Opens on Monday]",
        "  B -- no --> D[Moves a fortnight]",
        "  D --> E[Second check] --> F[The regional lead signs] --> G[Opens the Monday after] --> H[First orders ship] --> K[Support rota starts]",
        "```",
        "",
        "## Still open",
        "",
        "- [x] Four plans in place of eleven",
        "- [ ] December renewals signed",
        "",
        "Kept as they are:",
        "",
        "- The price list",
        "",
      ].join("\n");
      const md = seedTextDeliverable(app.hub, { name: "rollout.md", mime: "text/markdown", text });
      const pair = seedTextDeliverable(app.hub, {
        name: "handover.md",
        mime: "text/markdown",
        title: `Handover ${Date.now().toString(36)}`,
        text: ["# Handover", "", "```mermaid", "flowchart LR", "  A[Draft] --> B[Review]", "```", "", "```mermaid", "flowchart LR", "  C[Signed] --> D[Sent]", "```", "", "Both run on the Thursday.", ""].join("\n"),
      });
      await sleep(500);
      const PAGE = `${SURFACE} .dla-md`;
      const devices = [
        { label: "phone 390", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true, placement: "mobile" },
        { label: "tablet 834", size: { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false }, touch: true, placement: "fullpage" },
        { label: "desktop 1440", size: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, touch: false, placement: "fullpage" },
      ];
      // From the Inbox each time: a file is opened at this size, never carried over from the last.
      const open = async (file) => {
        await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
        await app.until(`!document.querySelector(${J(SURFACE)})`, 15_000);
        await app.run(`__pill.go({ project: ${J(file.project)}, screen: { kind: "deliverable", id: ${J(file.deliverable)} } })`);
      };
      try {
        for (const d of devices) {
          await app.send("Emulation.setDeviceMetricsOverride", d.size);
          await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
          await sleep(300);
          await open(md);
          await app.until(`!!document.querySelector(${J(`${PAGE} .dla-md-body [data-markdown=li] input[type=checkbox]`)})`, 30_000);
          const todo = await app.run(`(() => {
            const items = [...document.querySelectorAll(${J(`${PAGE} .dla-md-body [data-markdown=li]`)})];
            const li = items.find((x) => x.querySelector("input[type=checkbox]"));
            const plain = items.find((x) => !x.querySelector("input"));
            const r = li.querySelector("input[type=checkbox]").getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height), marker: getComputedStyle(li).listStyleType, plain: plain ? getComputedStyle(plain).listStyleType : null, placement: document.querySelector(${J(SURFACE)}).dataset.placement };
          })()`);
          step(`${d.label}: a to-do ${J(todo)}`);
          assert.equal(todo.placement, d.placement, `${d.label}: the file is open in this device's own placement (${J(todo)})`);
          assert.ok(todo.w >= 10 && todo.w <= 24 && todo.h >= 10 && todo.h <= 24, `${d.label}: a to-do's box is the text's size, never a 44px control (${J(todo)})`);
          assert.equal(todo.marker, "none", `${d.label}: no marker beside a to-do's box (${J(todo)})`);
          assert.equal(todo.plain, "disc", `${d.label}: a plain item keeps its marker (${J(todo)})`);
          // The diagram, once drawn: wider than the page of words, scrolled in its own box, which ends inside the page.
          await app.until(`(() => { const i = document.querySelector(${J(`${PAGE} .wk-mmd[data-state=ok] .wk-mmd-i`)}); return !!i && i.complete && i.naturalWidth > 0; })()`, 60_000);
          await sleep(300);
          const g = await app.run(`(() => {
            const page = document.querySelector(${J(PAGE)});
            const body = page.querySelector(".dla-md-body");
            const words = body.getBoundingClientRect();
            const pad = getComputedStyle(body);
            const box = page.querySelector(".wk-mmd-x");
            const b = box.getBoundingClientRect();
            const cap = page.querySelector(".wk-cap").getBoundingClientRect();
            const zoom = page.querySelector(".wk-zoom");
            const z = zoom.getBoundingClientRect();
            const at = document.elementFromPoint(z.left + z.width / 2, z.top + z.height / 2);
            // The box that scrolls is a tab stop (wiki/Mermaid.tsx): focused, it still draws no ring.
            box.focus({ preventScroll: true });
            const focused = document.activeElement === box;
            const ring = getComputedStyle(box).outlineStyle;
            box.blur();
            return {
              page: [page.scrollWidth, page.clientWidth],
              box: [box.scrollWidth, box.clientWidth],
              picture: Math.round(page.querySelector(".wk-mmd-i").getBoundingClientRect().width),
              words: [Math.round(words.left), Math.round(words.right)],
              // The page of words inside its own margins: where a paragraph's lines begin and end.
              column: [Math.round(words.left + Number.parseFloat(pad.paddingLeft)), Math.round(words.right - Number.parseFloat(pad.paddingRight))],
              frame: [Math.round(b.left), Math.round(b.right)],
              caption: [Math.round(cap.left), Math.round(cap.right)],
              zoom: { w: Math.round(z.width), h: Math.round(z.height), right: Math.round(z.right), glyph: Math.round(zoom.querySelector("svg").getBoundingClientRect().right), hit: !!at && (at === zoom || zoom.contains(at)), label: zoom.getAttribute("aria-label") },
              pageRight: Math.round(page.getBoundingClientRect().right),
              focused,
              ring,
              view: innerWidth,
            };
          })()`);
          step(`${d.label}: the diagram ${J(g)}`);
          assert.ok(g.picture > g.words[1] - g.words[0], `${d.label}: the diagram is wider than the page of words (${J(g)})`);
          assert.ok(g.page[0] <= g.page[1] + 1, `${d.label}: the page of words never scrolls sideways (${J(g)})`);
          assert.ok(g.box[0] > g.box[1] + 1, `${d.label}: the diagram's own box does (${J(g)})`);
          const spans = (x) => Math.abs(x[0] - g.column[0]) <= 1 && Math.abs(x[1] - g.column[1]) <= 1;
          assert.ok(g.column[0] > g.words[0] && g.column[1] < g.words[1] && g.column[1] <= g.view, `${d.label}: the page of words keeps a margin each side (${J(g)})`);
          assert.ok(spans(g.frame), `${d.label}: the box begins and ends where a paragraph's lines do (${J(g)})`);
          assert.ok(spans(g.caption), `${d.label}: so does its caption (${J(g)})`);
          assert.equal(g.focused, true, `${d.label}: the box that scrolls takes the keyboard (${J(g)})`);
          assert.equal(g.ring, "none", `${d.label}: focused, it draws no ring (${J(g)})`);
          // The larger view's button: named, pressed where it is drawn, its glyph on the box's edge, inside the page.
          assert.equal(g.zoom.label, "Open the diagram larger", `${d.label} (${J(g)})`);
          assert.equal(g.zoom.hit, true, `${d.label}: nothing lies over the larger view's button (${J(g)})`);
          assert.ok(Math.abs(g.zoom.glyph - g.frame[1]) <= 2, `${d.label}: its glyph ends on the box's edge (${J(g)})`);
          assert.ok(g.zoom.right <= g.pageRight, `${d.label}: its press area stays inside the page (${J(g)})`);
          if (d.touch) assert.ok(g.zoom.w >= 44 && g.zoom.h >= 44, `${d.label}: it takes a finger (${J(g)})`);
          // Pressed, it opens the diagram as a picture in the Deliverable Overlay, over the file; Escape goes back to it.
          await app.run(`(document.querySelector(${J(`${PAGE} .wk-zoom`)}).click(), true)`);
          await app.until(`!!document.querySelector(".dlo section.dlv .dla-img")`, 20_000);
          await app.run(`(document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true)`);
          await app.until(`!document.querySelector(".dlo") && !!document.querySelector(${J(`${PAGE} .wk-mmd-i`)})`, 10_000);
          step(`${d.label}: the larger view opened over the file and closed back to it`);
          // Two diagrams with only a blank line between them stand one gap apart: the blank line is no part of its own.
          await open(pair);
          await app.until(`document.querySelectorAll(${J(`${PAGE} .wk-mmd[data-state=ok] .wk-mmd-i`)}).length === 2 && [...document.querySelectorAll(${J(`${PAGE} .wk-mmd-i`)})].every((i) => i.complete && i.naturalWidth > 0)`, 60_000);
          await sleep(300);
          const two = await app.run(`(() => {
            const parts = [...document.querySelectorAll(${J(`${PAGE} .dla-md-part`)})];
            const drawn = parts.filter((x) => x.querySelector(".wk-mmd"));
            const [a, b] = drawn.map((x) => x.getBoundingClientRect());
            return { parts: parts.map((x) => (x.querySelector(".wk-mmd") ? "diagram" : "words")), gap: Math.round((b.top - a.bottom) * 10) / 10, empty: parts.filter((x) => x.getBoundingClientRect().height < 1).length };
          })()`);
          step(`${d.label}: two diagrams in a row ${J(two)}`);
          assert.deepEqual(two.parts, ["words", "diagram", "diagram", "words"], `${d.label}: a blank line between two diagrams is no part of the page (${J(two)})`);
          assert.equal(two.empty, 0, `${d.label}: no part of the page is empty (${J(two)})`);
          assert.ok(Math.abs(two.gap - 12) <= 0.5, `${d.label}: the second diagram stands one gap under the first (${J(two)})`);
        }
      } finally {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }).catch(() => {});
      }
    });
    await t.test("DL-3B-UI #3: Panel to Expanded and back is the same surface, its state kept (#16411)", async () => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
      const card = `.dlc[data-deliverable=${J(w.deliverable)}]`;
      await app.until(`!!document.querySelector(${J(card)})`, 30_000);
      await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act")).click(); return true; })()`);
      await app.until(`!!document.querySelector(${J(`${SURFACE}[data-placement=panel]`)})`, 15_000);
      await app.until(`!!document.querySelector(${J(`${SURFACE} .dlv-grid, ${SURFACE} [role=alert]`)})`, 30_000).catch(() => null);
      // The widths earlier steps set (Expanded, Compare) go with a shared surface from host to host: this step is about
      // the move, so the surface takes its hosts' own widths.
      await app.run(UNSET_WIDTHS);
      await sleep(600);
      await openNotes(app);
      // The node itself, marked, and a scroller in it moved off its start: both must come through the move as they were.
      const marked = await app.run(`(() => {
        const s = document.querySelector(${J(SURFACE)});
        window.__dl3b = { node: s };
        const sc = [...s.querySelectorAll("*")].find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY));
        if (sc) { sc.scrollTop = 30; window.__dl3b.scroller = sc; }
        return { scroller: !!sc, top: sc ? sc.scrollTop : null, notes: s.dataset.notes };
      })()`);
      step(`panel marked ${J(marked)}`);
      const pressed = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${SURFACE} .dlv-bar button`)})].find((x) => x.getAttribute("aria-label") === "Expand"); if (!b) return false; b.click(); return true; })()`);
      assert.ok(pressed, "the panel offers Expand");
      await app.until(`location.hash.includes("/deliverable/") && !!document.querySelector(${J(`${SURFACE}[data-placement=fullpage]`)})`, 15_000);
      await sleep(400);
      const expanded = await app.run(`(() => {
        const s = document.querySelector(${J(SURFACE)});
        const sc = window.__dl3b.scroller;
        return { same: s === window.__dl3b.node, inPage: !!s.closest(".dlv-page"), hash: location.hash, notes: s.dataset.notes, top: sc ? sc.scrollTop : null, connected: sc ? sc.isConnected && s.contains(sc) : null };
      })()`);
      step(`Expanded ${J(expanded)}`);
      assert.equal(expanded.same, true, `Expanded is the very same section.dlv, not a new mount (${J(expanded)})`);
      assert.equal(expanded.inPage, true, "it is shown in Expanded's page");
      assert.match(expanded.hash, new RegExp(`/deliverable/${w.deliverable}`), "the address is the file's own (2.2)");
      assert.equal(expanded.notes, "open", "Notes stays open as it was");
      if (marked.scroller) {
        assert.equal(expanded.connected, true, "the same scroller, still in the surface");
        assert.ok(Math.abs(expanded.top - marked.top) <= 2, `the scroll is where it was (${J({ marked, expanded })})`);
      }
      // And back beside the thread: still the same surface.
      const back = await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${SURFACE} .dlv-bar button`)})].find((x) => x.getAttribute("aria-label") === "Show beside the thread"); if (!b) return false; b.click(); return true; })()`);
      const why = back ? null : await app.run(`(() => { const s = document.querySelector(${J(SURFACE)}); return { w: Math.round(s.getBoundingClientRect().width), style: s.style.cssText, narrow: s.dataset.narrow ?? null, bar: [...s.querySelectorAll(".dlv-bar button")].map((b) => b.getAttribute("aria-label") || b.textContent.trim()) }; })()`);
      assert.ok(back, `Expanded offers Show beside the thread (its thread read from the surface already loaded): ${J(why)}`);
      await app.until(`location.hash.includes(${J(`/t/${w.thread}`)}) && !!document.querySelector(${J(`${SURFACE}[data-placement=panel]`)})`, 15_000);
      await sleep(400);
      const beside = await app.run(`(() => { const s = document.querySelector(${J(SURFACE)}); return { same: s === window.__dl3b.node, inPanel: !!s.closest(".dlp"), notes: s.dataset.notes }; })()`);
      step(`back beside ${J(beside)}`);
      assert.equal(beside.same, true, `beside the thread again it is the same section.dlv (${J(beside)})`);
      assert.equal(beside.inPanel, true);
      // Leaving both screens lets it go.
      await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
      await sleep(900);
      assert.equal(await app.run(`!!document.querySelector(".dlv-park section.dlv, .dlv-host-slot section.dlv")`), false, "nothing holds it: it is let go");
      await app.run(`delete window.__dl3b`);
    });

    await t.test("DL-3B-UI Review 1 P1-2: closing the file beside a thread (Close, Escape) lets it go, with nothing thrown", async () => {
      await app.listen();
      app.said.splice(0);
      const card = `.dlc[data-deliverable=${J(w.deliverable)}]`;
      const openBeside = async () => {
        await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
        await app.until(`!!document.querySelector(${J(card)})`, 30_000);
        await sleep(400);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act")).click(); return true; })()`);
        await app.until(`!!document.querySelector(".dlp section.dlv:not([data-placement=inline])")`, 15_000);
        await sleep(500);
      };
      const gone = async (how) => {
        await app.until(`!document.querySelector(".dlp")`, 10_000);
        // Let go at once: nothing parked, not even for the moment a screen change waits (HANDOFF_MS 400).
        await sleep(150);
        const left = await app.run(`({ park: document.querySelectorAll(".dlv-park section.dlv").length, slot: document.querySelectorAll(".dlv-host-slot section.dlv").length })`);
        const thrown = app.said.filter((x) => /TypeError|Cannot read properties|Uncaught/.test(x.text) || (x.level === "error" && !/^\[network\]/.test(x.text)));
        step(`${how}: ${J({ left, thrown: thrown.map((x) => x.text.slice(0, 200)) })}`);
        assert.equal(left.park + left.slot, 0, `${how}: nothing is left of the surface (${J(left)})`);
        assert.deepEqual(thrown.map((x) => x.text.slice(0, 300)), [], `${how}: nothing thrown`);
      };
      try {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
        await openBeside();
        const pressed = await app.run(`(() => { const b = document.querySelector(".dlp section.dlv .dlv-bar [aria-label=Close]"); if (!b) return false; b.click(); return true; })()`);
        assert.ok(pressed, "the panel has its Close");
        await gone("Close");
        // Escape closes the panel where it lies over the thread: opened beside, then the window made narrow (a card
        // opens the file Expanded under 900px of host, so it is opened wide first).
        await openBeside();
        await app.send("Emulation.setDeviceMetricsOverride", { width: 760, height: 900, deviceScaleFactor: 2, mobile: false });
        await app.until(`document.querySelector(".dlp")?.dataset.mode === "over"`, 10_000).catch(() => null);
        await sleep(300);
        const mode = await app.run(`document.querySelector(".dlp")?.dataset.mode`);
        step(`Escape: the panel is ${mode}`);
        assert.equal(mode, "over", "under the panel's room the file lies over the thread");
        await app.run(`(document.activeElement && document.activeElement !== document.body ? document.activeElement.blur() : 0, document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })), true)`);
        await gone("Escape");
      } finally {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }).catch(() => {});
      }
    });

    await t.test("DL-3B-UI #1: a notice's file is one line in the Inbox, on its words' edge, never the file drawn (#16390)", async () => {
      const devices = [
        { label: "desktop 1440", size: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, touch: false },
        { label: "tablet 834", size: { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false }, touch: true },
        { label: "tablet 1194", size: { width: 1194, height: 834, deviceScaleFactor: 2, mobile: false }, touch: true },
      ];
      try {
        for (const d of devices) {
          await app.send("Emulation.setDeviceMetricsOverride", d.size);
          await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
          await sleep(300);
          await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
          // Every notice shown (Show N more), so each one that delivers a file is there to measure.
          await app.until(`(document.querySelector(".main.akn .gp[data-group=notices] .lk.sa")?.click(), !!document.querySelector("li.akno .akno-att"))`, 30_000);
          await sleep(500);
          const lines = await app.run(NOTICE_LINES);
          step(`${d.label}: ${J(lines)}`);
          assert.ok(lines.length > 0, `${d.label}: a notice's file line is drawn`);
          assert.equal(await app.run(`document.querySelectorAll(".main.akn :is(.akn-card, .dlc-crop, .dlv)").length`), 0, `${d.label}: no file drawn in the list`);
          for (const l of lines) {
            assert.equal(l.col, "1", `${d.label}: the row's button is in the words' column (${J(l)})`);
            assert.ok(l.h <= 40 && l.w >= 120, `${d.label}: one line, wide enough to name the file (${J(l)})`);
            assert.ok(Math.abs(l.left - l.wordsLeft) <= 2, `${d.label}: the line's edge is the words' edge (${J(l)})`);
            assert.ok(l.right <= l.faceRight + 1 && l.faceRight <= l.xLeft + 1, `${d.label}: nothing runs past the row or under Dismiss (${J(l)})`);
            assert.ok(l.faceH <= 120, `${d.label}: the row stays compact (${J(l)})`);
            assert.match(l.says, /delivered$|^Delivered$/i, `${d.label}: it says it was delivered (${J(l)})`);
          }
        }
        // The row opens the file in Notice Focus (desktop).
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await sleep(300);
        await app.run(`(document.querySelector("li.akno .akno-att").closest(".akno-face").click(), true)`);
        await app.until(`location.hash.includes("/notice/")`, 10_000);
        await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
        // The phone's own Inbox (MobileInbox.tsx, owner 16 Dec 2026): Notices are their own tab, and a notice's file is one
        // line on a panel under its words (its name, Delivered and a chevron), never the file drawn in the list. The line
        // spans the row, is a finger's 44 high, and opens Notice Focus.
        await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await sleep(300);
        await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
        await app.until(`!!document.querySelector(".main.mbi #mbi-tab-notices")`, 30_000);
        await app.run(`(document.querySelector(".main.mbi #mbi-tab-notices").click(), true)`);
        await app.until(`!!document.querySelector(".main.mbi li.mbi-no > .mbi-att")`, 30_000);
        const lines = await app.run(`[...document.querySelectorAll(".main.mbi li.mbi-no")].filter((li) => li.querySelector(":scope > .mbi-att")).map((li) => {
          const a = li.querySelector(":scope > .mbi-att").getBoundingClientRect(), row = li.getBoundingClientRect(), t = li.querySelector(".mbi-t").getBoundingClientRect();
          return { w: Math.round(a.width), h: Math.round(a.height), left: Math.round(a.left), right: Math.round(a.right), rowW: Math.round(row.width), wordsLeft: Math.round(t.left), vw: innerWidth, says: li.querySelector(".mbi-att-s")?.textContent ?? "" };
        })`);
        step(`phone 390: ${J(lines)}`);
        assert.ok(lines.length > 0, "phone 390: a notice's file line is drawn");
        assert.equal(await app.run(`document.querySelectorAll(".main.mbi .dlc-crop, .main.mbi .akn-card").length`), 0, "phone 390: no file drawn in the list");
        for (const l of lines) {
          assert.ok(l.h >= 44 && l.w >= l.rowW - 1, `phone 390: the file's line is a finger's 44 and spans the row (${J(l)})`);
          assert.ok(Math.abs(l.left - l.wordsLeft) <= 2 && l.left >= 8 && l.right <= l.vw - 8, `phone 390: on the words' edge, clear of the screen's (${J(l)})`);
          assert.match(l.says, /delivered$|^Delivered$/i, `phone 390: it says it was delivered (${J(l)})`);
        }
        await app.run(`(document.querySelector(".main.mbi li.mbi-no > .mbi-att").click(), true)`);
        await app.until(`location.hash.includes("/notice/")`, 10_000);
      } finally {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }).catch(() => {});
      }
    });

    await t.test("DL-3B-UI #2 and #5: Files Expanded fills the pane; a grid's sort buttons take a finger (#16455, #16505)", async () => {
      assert.ok(w.node, "the demo has a Studio machine for Files");
      const dir = dirname(w.filePath);
      const extra = {
        docx: join(dir, "Board pack.docx"),
        pptx: join(dir, "Board pack.pptx"),
        csv: join(dir, "Regions.csv"),
      };
      writeFileSync(extra.docx, docx());
      writeFileSync(extra.pptx, pptx());
      writeFileSync(extra.csv, ["Region,Budget,Spent", ...Array.from({ length: 30 }, (_, i) => `Region ${i + 1},${1000 * (i + 1)},${500 * (i + 1)}`)].join("\n"));
      try {
        /** The read-only kinds whose bar's middle was empty: M1's collapse, measured in the page, never only in the CSS. */
        let folded = false;
        const collapsed = [];
        for (const [kind, path] of [["xlsx", w.filePath], ["docx", extra.docx], ["pptx", extra.pptx], ["csv", extra.csv]]) {
          await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
          await sleep(200);
          await app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${J(w.node)}, path: ${J(path)}, view: "expanded" } })`);
          await app.until(`!!document.querySelector(${J(SURFACE)})`, 30_000);
          await app.until(`(() => { const m = ${EXPANDED_BOXES}; return !!m && (m.canvases.some((c) => c.h > 0) || !!m.alert); })()`, 30_000).catch(() => null);
          await sleep(600);
          const m = await app.run(EXPANDED_BOXES);
          step(`Files Expanded ${kind}: ${J(m)}`);
          assert.ok(m.page, `${kind}: shown in the Files page`);
          assert.doesNotMatch(m.page.cls, /\bu-page\b/, `${kind}: not a page with a bar row`);
          assert.ok(m.h >= 600, `${kind}: the surface fills the pane (${J(m)})`);
          assert.ok(m.canvases.length > 0, `${kind}: the file's canvas is drawn (${J(m)})`);
          for (const c of m.canvases) assert.ok(c.h > 200, `${kind}: ${c.cls} is drawn tall, never 0px (${J(m)})`);
          // The bar at 1440px: a read-only file's empty portaled .dlv-tools never takes the middle slot and its gap
          // (#18388 M1, #23934).
          const b = await app.run(BAR);
          step(`Files Expanded ${kind} bar: ${J(b)}`);
          assertBar(b, `Files Expanded ${kind} 1440px`);
          const center = b.slots.find((x) => x.slot === "center");
          // Only a middle that holds an empty portaled .dlv-tools counts: a childless middle (the CSV grid's) would pass
          // the collapse without ever meeting M1's \`:has()\` guard (#24614 minor 2).
          if (kind !== "xlsx" && center.empty && center.kids > 0) collapsed.push(kind);
          // Iter 1.5: a document's tools (its disclosure included) are its own strip's: none is portaled to the middle.
          if (kind === "docx") {
            assert.equal(center.kids, 0, `docx: the bar's middle holds nothing of the document's (${J(center)})`);
            folded = true;
          }
        }
        // M1 held in the page whatever the kinds above portal: an empty toolbar put in the bar's middle draws nothing.
        const guard = await app.run(`(() => { const c = document.querySelector(${J(`${SURFACE} .dlv-bar [data-slot=center]`)}); if (!c) return null; const held = [...c.children]; held.forEach((x) => x.remove()); const t = document.createElement("div"); t.className = "dlv-tools"; c.append(t); const none = getComputedStyle(c).display === "none"; t.remove(); held.forEach((x) => c.append(x)); return none; })()`);
        assert.equal(guard, true, `an empty portaled toolbar collapses the bar's middle (M1, measured in the page; kinds collapsed by themselves: ${J(collapsed)}, a document's tools in its strip: ${folded})`);
        // The data grid's sort buttons on a phone, under a finger: 44px at least.
        await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await sleep(300);
        await app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${J(w.node)}, path: ${J(extra.csv)} } })`);
        await app.until(`!!document.querySelector("button.dla-grid-h")`, 30_000);
        await sleep(400);
        const heads = await app.run(`[...document.querySelectorAll("button.dla-grid-h")].filter((b) => b.getClientRects().length > 0).map((b) => ({ name: b.textContent.trim().slice(0, 20), h: b.getBoundingClientRect().height, tap: getComputedStyle(document.documentElement).getPropertyValue("--u-tap").trim() }))`);
        step(`phone grid heads ${J(heads)}`);
        assert.ok(heads.length > 0, "the grid's heads are drawn");
        for (const h of heads) assert.ok(h.h >= 44, `"${h.name}" is a finger's target (${J(h)})`);
      } finally {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
        await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }).catch(() => {});
      }
    });

    await t.test("DL-3B-UI #4: an edit saved under an ask's pin turns Approve into Approve with my edits, with no reload (#16423)", async () => {
      assert.ok(w.ask, "the demo has an ask that pins the workbook");
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "needs", ask: ${J(w.ask)} } })`);
      const PRIMARY = ".main.akv .akp-answers .btn.pri";
      await app.until(`!!document.querySelector(${J(PRIMARY)})`, 30_000);
      await app.until(`!!document.querySelector(".akpin section.dlv .dlv-grid, .akpin section.dlv [role=alert]")`, 30_000).catch(() => null);
      await sleep(500);
      const first = await app.run(`document.querySelector(${J(PRIMARY)}).textContent.trim()`);
      step(`the pin's answer: ${first}`);
      assert.equal(first, "Approve");
      await app.run(`window.__dl3bLoad = performance.timeOrigin`);
      // The member saves an edit of the pinned workbook (a revision on the head, written as the member).
      const bytes = workbook([["Region", "Budget", "Spent"], ["Gulf", 42500, 31200], ["Levant", 25000, 14980], ["Maghreb", 18000, 2100], ["Total", 85500, 48280]]);
      const up = cmd(app.hub, "attachment.upload", { name: "Q4 budget.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: bytes.toString("base64") });
      const att = up?.output?.id ?? up?.result?.id ?? J(up).match(/"(att_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1];
      assert.ok(att, `uploaded (${J(up).slice(0, 300)})`);
      cmd(app.hub, "deliverable.commit_revision", { deliverable: w.deliverable, content_ref: { kind: "attachment", attachment: att }, sha256: sha256(bytes), byte_size: bytes.length, summary: "Gulf budget up 500", expect_head: w.head });
      // The surface reads the file again (at most every 15s) and the answer follows at once, the page never reloaded.
      await app.until(`document.querySelector(${J(PRIMARY)})?.textContent.trim() === "Approve with my edits (1)"`, 40_000);
      const after = await app.run(`({ label: document.querySelector(${J(PRIMARY)}).textContent.trim(), cue: document.querySelector(".akpin .akp-cue")?.textContent.trim() ?? "", same: window.__dl3bLoad === performance.timeOrigin })`);
      step(`after the save: ${J(after)}`);
      assert.equal(after.label, "Approve with my edits (1)");
      assert.equal(after.cue, "Includes your edits");
      assert.equal(after.same, true, "the page was never reloaded");
    });
  } finally {
    await app.close();
  }
});
