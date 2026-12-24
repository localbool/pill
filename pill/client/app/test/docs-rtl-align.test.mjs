// A document's paragraphs and cells stand at their own direction's start edge (itm_01MAGK27FNHHKNGY983YJRSS3W): the
// app's screen is `.scr{text-align:left}` (board9c.css), which the page took over, so Arabic and Hebrew paragraphs, and
// a picture in one, stood at the left. `.dlv-office-doc` says `text-align:start` again.
//
//   - a right-to-left paragraph (`w:bidi`), with no alignment of its own or with Word's `left` (its start edge): right;
//   - one with no direction of its own (`dir="auto"`): Arabic and Hebrew right, Latin left, whichever way the app runs;
//   - center, right and justify, as the file says them;
//   - a table's cells, each by its own words; the count under a cut table (`.dlv-doc-table-more`), by the app.
//
// The first test reads the stylesheet. The second opens the real app on a real hub (test/browser.mjs) and measures where
// the lines are drawn: in Edit (and an open paragraph's and cell's box, from the picture's own pixels), Text (an older
// revision), Compare and the thread's card; on a desktop (1440×900, a mouse), a tablet (834×1194, a finger) and a phone
// (390×844, a finger); Dark and Light; in a left-to-right and a right-to-left app.
//
//   CHROME=… node --test test/docs-rtl-align.test.mjs
//   DOCS_RTL_ALIGN_SHOTS=<folder>       also write a picture of each, and what was measured (manifest.json)
//   DOCS_RTL_ALIGN_DIST=<a built app>   measure another build (the one before the change)
//   DOCS_RTL_ALIGN_DEVICES=desktop,phone   only these

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the page resets the screen's physical alignment to `start`, and nothing in its stylesheet puts a side back", () => {
  const css = readFileSync(join(OFFICE, "css/document.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /(?:^|\n)\.dlv-office-doc\{[^}]*\btext-align:start\b[^}]*\}/);
  assert.doesNotMatch(css, /text-align:\s*(?:left|right)\b/);
  assert.doesNotMatch(css, /(?:margin|padding|border)-(?:left|right)\s*:/, "indents, bars and rules on the start side, never a physical one");
});

// ------------------------------------------------------------------------------------------------- the file

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const LONG = "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan everywhere but the Levant, where hiring ran ahead of budget by two roles and travel by a fifth.";
const LONG_AR = "نمت الإيرادات خلال الربع بقيادة منطقة الخليج، وبقي الإنفاق ضمن الخطة في كل مكان باستثناء بلاد الشام، حيث سبق التوظيف الميزانية بوظيفتين وزاد السفر بمقدار الخمس.";

/** The paragraphs, in the file's order. `edge`: where each is drawn; `dir`: the direction it is drawn in. */
const PARAS = [
  { key: "latin", text: "Regional review", edge: "left", dir: "ltr" },
  { key: "bidi", bidi: true, text: "نمت الإيرادات.", edge: "right", dir: "rtl" },
  { key: "bidi-left", bidi: true, jc: "left", text: "ההכנסות צמחו.", edge: "right", dir: "rtl" },
  { key: "bidi-picture", bidi: true, picture: true, edge: "right", dir: "rtl" },
  { key: "bidi-long", bidi: true, text: LONG_AR, edge: "right", dir: "rtl" },
  { key: "bidi-list", bidi: true, list: true, text: "بند أول", edge: "right", dir: "rtl" },
  { key: "bidi-center", bidi: true, jc: "center", text: "في الوسط", edge: "center", dir: "rtl" },
  { key: "auto-arabic", text: "ملخص الربع", edge: "right", dir: "rtl" },
  { key: "auto-hebrew", text: "סיכום הרבעון", edge: "right", dir: "rtl" },
  { key: "center", jc: "center", text: "In the middle", edge: "center", dir: "ltr" },
  { key: "right", jc: "right", text: "At the right", edge: "right", dir: "ltr" },
  { key: "justify", jc: "both", text: LONG, edge: "justify", dir: "ltr" },
];
const AT = Object.fromEntries(PARAS.map((p, i) => [p.key, i]));
const CELLS = [
  ["Region", "المنطقة", "אזור"],
  ["Gulf", "الخليج", "המפרץ"],
];
const CELL_DIRS = ["ltr", "rtl", "rtl"];
const DRAFT = "Draft.";
const CLOSING = "Signed for the finance team.";

/** A 576 × 288 PNG: ink bars on a paper ground. */
function chartPng(w = 576, h = 288) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const bars = [0.42, 0.66, 0.51, 0.83, 0.9];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const slot = Math.floor((x - 38) / 104);
      const ink = slot >= 0 && slot < bars.length && (x - 38) % 104 < 72 && y < h - 32 && y > h - 32 - bars[slot] * (h - 64);
      raw.set(ink ? [58, 109, 184] : [236, 233, 224], y * (w * 3 + 1) + 1 + x * 3);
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
  ihdr.set([8, 2], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PICTURE = `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="2286000" cy="1143000"/><wp:docPr id="1" name="Chart" descr="Revenue by region"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="chart.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdChart"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const paraXml = (p) =>
  `<w:p><w:pPr>${p.list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ""}${p.bidi ? "<w:bidi/>" : ""}${p.jc ? `<w:jc w:val="${p.jc}"/>` : ""}</w:pPr>${p.picture ? PICTURE : run(p.text)}</w:p>`;
const BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="A0A0A0"/>`).join("");
const tableXml = (cells) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${BORDERS}</w:tblBorders></w:tblPr><w:tblGrid>${cells[0].map(() => '<w:gridCol w:w="3000"/>').join("")}</w:tblGrid>${cells.map((row) => `<w:tr>${row.map((c) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p>${run(c)}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;

/** The engine's own blank document with `body` as its body and the chart among its parts. */
async function docWith(body) {
  const { zipEntries, zipOf } = await import("./zip.mjs");
  const glue = await import(pathToFileURL(join(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(join(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  const put = (e, from, to) => {
    const was = e.data.toString("utf8");
    assert.ok(was.includes(from), `${e.name} holds ${from}`);
    return { name: e.name, data: Buffer.from(was.replace(from, to), "utf8") };
  };
  const parts = zipEntries(glue.create_blank("docx")).map((e) => {
    if (e.name === "word/document.xml") return put(e, "<w:body><w:p/>", `<w:body>${body}`);
    if (e.name === "word/_rels/document.xml.rels") return put(e, "</Relationships>", '<Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/></Relationships>');
    if (e.name === "[Content_Types].xml") return put(e, '<Default Extension="xml"', '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"');
    return { name: e.name, data: e.data };
  });
  return zipOf([...parts, { name: "word/media/chart.png", data: chartPng() }]);
}

// ------------------------------------------------------------------------------------------------- the page

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
].filter((d) => !process.env.DOCS_RTL_ALIGN_DEVICES || process.env.DOCS_RTL_ALIGN_DEVICES.split(",").includes(d.name));
const MODES = ["dark", "light"];
const DIRS = ["ltr", "rtl"];
const MAIN = "section.dlv:not([data-placement=inline]):not([data-placement=compare])";

/**
 * A page expression: every page drawn under `root`, with where each paragraph's and cell's lines stand: the gap from
 * the content box's left and right edge to each line of words (or to the picture), in the box's own unzoomed pixels.
 */
const measure = (root) => `(() => {
  const shown = (e) => e.getClientRects().length > 0;
  const gaps = (box, rects) => {
    const s = getComputedStyle(box), b = box.getBoundingClientRect(), zoom = b.width / (box.offsetWidth || b.width) || 1;
    const l = b.left + (parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth)) * zoom, r = b.right - (parseFloat(s.paddingRight) + parseFloat(s.borderRightWidth)) * zoom;
    const lines = [];
    for (const q of rects) {
      if (q.width < 0.5) continue;
      const mid = (q.top + q.bottom) / 2, line = lines.find((x) => mid > x.top && mid < x.bottom);
      if (line) { line.l = Math.min(line.l, q.left); line.r = Math.max(line.r, q.right); }
      else lines.push({ top: q.top, bottom: q.bottom, l: q.left, r: q.right });
    }
    const px = (v) => Math.round((v / zoom) * 10) / 10;
    return { dir: box.getAttribute("dir"), direction: s.direction, align: s.textAlign, padL: parseFloat(s.paddingLeft), padR: parseFloat(s.paddingRight), lines: lines.map((x) => [px(x.l - l), px(r - x.r)]) };
  };
  const words = (el) => { const r = document.createRange(); r.selectNodeContents(el); return [...r.getClientRects()]; };
  return {
    app: getComputedStyle(document.documentElement).direction,
    docs: [...document.querySelectorAll(${J(`${root} .dlv-office-doc`)})].filter(shown).map((doc) => ({
      editable: doc.dataset.editable === "true",
      align: getComputedStyle(doc).textAlign,
      paras: ${J(PARAS.map((p) => p.key))}.map((key, i) => {
        const p = doc.querySelector('.dlv-para[data-block="' + i + '"]');
        if (!p) return { key, missing: true };
        const pic = p.querySelector("img.dlv-doc-pic"), text = p.querySelector("[data-text]");
        return { key, ...gaps(p, pic ? [pic.getBoundingClientRect()] : text ? words(text) : []) };
      }),
      cells: [...doc.querySelectorAll('[data-table="${PARAS.length}"] td')].map((td) => ({ words: td.textContent, ...gaps(td, words(td)) })),
    })),
  };
})()`;

/**
 * A page expression: the pages under `root` are drawn with what the drawing engine says of them (directions,
 * alignments, the list's room, cells, pictures). `last`: the revision asked for, by its closing words, one for each
 * page side by side, never the one still on screen as it goes.
 */
const drawn = (root, { docs = 1, pictures = true, last = [] } = {}) => `(() => {
  const last = ${J(last)};
  const all = [...document.querySelectorAll(${J(`${root} .dlv-office-doc`)})].filter((e) => e.getClientRects().length > 0);
  return all.length >= ${docs} && (!last.length || all.length === last.length) && all.every((d, n) => {
    const p = (i) => d.querySelector('.dlv-para[data-block="' + i + '"]');
    const pic = p(${AT["bidi-picture"]})?.querySelector("img.dlv-doc-pic");
    const aligned = (i, at) => !!p(i) && getComputedStyle(p(i)).textAlign === at;
    return (!last.length || p(${PARAS.length + 1})?.textContent === last[n]) && p(${AT.bidi})?.getAttribute("dir") === "rtl" && ${["center", "right", "justify"].map((k) => `aligned(${AT[k]}, ${J(k)})`).join(" && ")} && parseFloat(getComputedStyle(p(${AT["bidi-list"]})).paddingRight) > 0 && d.querySelectorAll('[data-table="${PARAS.length}"] td').length === ${CELLS.length * CELLS[0].length} && ${pictures ? "!!pic && pic.complete && pic.naturalWidth > 0" : "true"};
  });
})()`;

/** Why lines `[left gap, right gap][]` do not stand at `edge`; null when they do. A lone short line must leave the other side open. */
function offEdge(lines, edge) {
  if (!lines.length) return "nothing drawn";
  const near = (g) => g >= -1.5 && g <= 2;
  if (edge === "justify") return near(lines[0][0]) && (lines.length < 2 || lines[0][1] <= 2) && near(lines.at(-1)[0]) ? null : "not set to both edges";
  if (edge === "center") return lines.every(([l, r]) => Math.abs(l - r) <= 3) ? null : "not in the middle";
  const [at, other] = edge === "right" ? [1, 0] : [0, 1];
  if (!lines.every((g) => near(g[at]))) return `not against the ${edge}`;
  return lines.length > 1 || lines[0][other] > lines[0][at] + 2 ? null : `fills its box: the ${edge} edge is not told apart`;
}

/** What a measured view gets wrong, a line each. */
function wrongs(m, dir, { docs, pictures, editable }) {
  const out = [];
  if (m.app !== dir) out.push(`the app is ${m.app}`);
  if (m.docs.length < docs) out.push(`${m.docs.length} pages drawn, not ${docs}`);
  m.docs.forEach((doc, n) => {
    const at = m.docs.length > 1 ? `page ${n + 1} ` : "";
    if (doc.editable !== editable) out.push(`${at}${doc.editable ? "may" : "may not"} be edited`);
    if (doc.align !== "start") out.push(`${at}is text-align:${doc.align}`);
    for (const [i, want] of PARAS.entries()) {
      const p = doc.paras[i];
      if (p.missing) out.push(`${at}${want.key} is not drawn`);
      else if (!want.picture || pictures) {
        const off = offEdge(p.lines, want.edge);
        if (off) out.push(`${at}${want.key}: ${off} ${J(p.lines)}`);
        if (p.direction !== want.dir) out.push(`${at}${want.key} runs ${p.direction}`);
        const align = { center: "center", justify: "justify" }[want.edge] ?? (want.jc === "right" ? "right" : "start");
        if (p.align !== align) out.push(`${at}${want.key} is text-align:${p.align}, not ${align}`);
        if (want.list && !(p.padR > 0 && p.padL === 0)) out.push(`${at}${want.key}: its marker's room is not on its start side (${p.padL}, ${p.padR})`);
      }
    }
    doc.cells.forEach((c, k) => {
      const cellDir = CELL_DIRS[k % CELL_DIRS.length];
      const off = offEdge(c.lines, cellDir === "rtl" ? "right" : "left");
      if (off || c.direction !== cellDir || c.align !== "start") out.push(`${at}cell ${J(c.words)}: ${off ?? "drawn in place"}, ${c.direction}, text-align:${c.align} ${J(c.lines)}`);
    });
  });
  return out;
}

const HUB = resolve(here, "../../../target/release/pill-hub");
const canDrive =
  !!process.env.CHROME &&
  (() => {
    try {
      return statSync(HUB).isFile();
    } catch {
      return false;
    }
  })();

test("in a real app: Arabic and Hebrew stand at the right, Latin at the left, in Edit, Text, Compare and the card, on every device", { skip: canDrive ? false : "needs CHROME and a built pill-hub", timeout: 1_500_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { cmd, hubRead, registerKept, rows, uploadKept } = await import("./deliverables-seed.mjs");
  const { pngPixels } = await import("./docs-paper-selection-probe.mjs");
  const SHOTS = process.env.DOCS_RTL_ALIGN_SHOTS ? resolve(process.env.DOCS_RTL_ALIGN_SHOTS) : null;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const DIST = process.env.DOCS_RTL_ALIGN_DIST ? resolve(process.env.DOCS_RTL_ALIGN_DIST) : "";
  const app = await openApp({ width: 1440, height: 900, signal: t.signal, ...(DIST ? { dist: DIST } : {}) });
  const manifest = [];
  const failures = [];
  try {
    // The report, twice committed (its older revision reads as Text, and is Compare's other side), and a table cut at 500 rows.
    const body = PARAS.map(paraXml).join("") + tableXml(CELLS);
    const first = await docWith(body + paraXml({ text: DRAFT }));
    const second = await docWith(body + paraXml({ text: CLOSING }));
    const project = rows(app.hub, "project")[0]?.id ?? null;
    const title = `Regional review ${Date.now().toString(36)}`;
    cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
    assert.ok(thread, "the thread was made");
    const ledger = registerKept(app.hub, { project, thread, name: "Ledger.docx", mime: DOCX, bytes: await docWith(paraXml({ text: "Ledger" }) + tableXml(Array.from({ length: 503 }, (_, r) => [`Row ${r + 1}`, "الخليج"])) + paraXml({ text: CLOSING })) });
    const report = registerKept(app.hub, { project, thread, name: "Regional review.docx", mime: DOCX, bytes: first });
    const older = hubRead(app.hub, "deliverables.get", { deliverable: report }).head.id;
    const att = uploadKept(app.hub, "Regional review.docx", DOCX, second);
    cmd(app.hub, "deliverable.commit_revision", { deliverable: report, content_ref: { kind: "attachment", attachment: att }, sha256: createHash("sha256").update(second).digest("hex"), byte_size: second.length, summary: "Signed", expect_head: older }, thread);
    await sleep(500);

    const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
    const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
    const picture = async (tag) => {
      if (!SHOTS) return;
      await sleep(300);
      const { data } = await app.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(SHOTS, `${tag}.png`), Buffer.from(data, "base64"));
    };
    const note = (tag, bad, m) => {
      if (bad.length) failures.push(`${tag}: ${bad.join("; ")}`);
      manifest.push({ tag, ok: bad.length === 0, bad, m });
      console.log(`${bad.length ? "WRONG" : "ok"} ${tag}${bad.length ? `: ${bad.join("; ")}` : ""}`);
    };
    /** One look at the page: a step that does not come is a fault of that view, and the rest are still measured. */
    const look = async (tag, f) => {
      try {
        const { bad, m } = await f();
        note(tag, bad, m);
      } catch (e) {
        note(tag, [String(e?.message ?? e).slice(0, 400)], null);
      }
      await picture(tag).catch((e) => console.log(`no picture of ${tag}: ${e.message}`));
    };
    const view = (tag, dir, screen, root, { docs = 1, pictures = true, editable = false, last = [] } = {}) =>
      look(tag, async () => {
        await go(screen);
        // Never drawn so: said, with what stands wrong in what is there.
        const late = await app.until(drawn(root, { docs, pictures, last }), 45_000).then(() => [], () => ["not drawn in 45 s"]);
        await settled();
        const m = await app.run(measure(root));
        return { m, bad: [...late, ...wrongs(m, dir, { docs, pictures, editable })] };
      });

    /** A box opened as a person opens it (a click, a tap), and which of its edges its words' ink stands against. */
    const box = (tag, device, open, sel, want) =>
      look(tag, async () => {
        const at = await app.run(`(() => { const e = document.querySelector(${J(open)}); e.scrollIntoView({ block: "center", inline: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        if (device.touch) {
          await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
          await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
        await app.until(`!!document.querySelector(${J(sel)})`, 15_000);
        await sleep(300);
        await settled();
        const m = await app.run(`(() => {
          const e = document.querySelector(${J(sel)}), s = getComputedStyle(e), r = e.getBoundingClientRect(), p = e.closest(".dlv-para");
          const bar = p && getComputedStyle(p, "::before");
          return { direction: s.direction, align: s.textAlign, x: r.left, y: r.top, w: r.width, h: r.height, pad: parseFloat(s.paddingLeft), bar: bar ? { left: parseFloat(bar.left), right: parseFloat(bar.right) } : null };
        })()`);
        const { data } = await app.send("Page.captureScreenshot", { format: "png" });
        const img = pngPixels(Buffer.from(data, "base64"));
        const scale = img.w / (await app.run("innerWidth"));
        let [l, r] = [Infinity, -Infinity];
        for (let y = Math.ceil((m.y + 3) * scale); y < (m.y + m.h - 3) * scale && y < img.h; y++)
          for (let x = Math.ceil((m.x + 3) * scale); x < (m.x + m.w - 3) * scale && x < img.w; x++) if (Math.max(...img.rgb(x, y)) < 110) [l, r] = [Math.min(l, x), Math.max(r, x)];
        m.ink = [Math.round(l / scale - m.x - m.pad), Math.round(m.x + m.w - m.pad - r / scale)];
        const bad = [];
        if (m.direction !== want.dir) bad.push(`the box runs ${m.direction}`);
        const [near, far] = want.dir === "rtl" ? [m.ink[1], m.ink[0]] : m.ink;
        if (!(near >= -2 && near <= 6 && far > near + 4)) bad.push(`its words are not at its ${want.dir === "rtl" ? "right" : "left"}: ink ${J(m.ink)} in ${Math.round(m.w)}px`);
        if (want.bar && !(want.dir === "rtl" ? m.bar.right < 0 : m.bar.left < 0)) bad.push(`the bar is not on its start side: ${J(m.bar)}`);
        return { bad, m };
      });
    const shut = async () => {
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await app.until(`!document.querySelector(${J(`${MAIN} .dlv-office-edit, ${MAIN} .dlv-office-cell-edit`)})`, 5_000).catch(() => {});
    };

    for (const device of DEVICES) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const mode of MODES) {
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), window.__leaving = true, true)`);
        await app.send("Page.reload", { ignoreCache: false });
        await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
        for (const dir of DIRS) {
          await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
          const tag = (what) => `${what}-${device.name}-${mode}-${dir}`;
          const para = (key) => `${MAIN} [data-block="${AT[key]}"]`;
          const cell = (c) => `${MAIN} [data-table="${PARAS.length}"] td[data-cell="1:${c}"]`;

          await view(tag("edit"), dir, { kind: "deliverable", id: report }, MAIN, { editable: true, last: [CLOSING] });
          for (const [key, want] of [["bidi", { dir: "rtl", bar: true }], ["auto-arabic", { dir: "rtl" }], ["latin", { dir: "ltr", bar: true }]]) {
            await box(tag(`edit-box-${key}`), device, `${para(key)} [data-text]`, `${para(key)} textarea.dlv-office-edit`, want);
            await shut();
          }
          for (const [c, name] of [[1, "arabic"], [0, "latin"]]) {
            await box(tag(`edit-cell-${name}`), device, cell(c), `${cell(c)} input.dlv-office-cell-edit`, { dir: CELL_DIRS[c] });
            await shut();
          }
          await view(tag("text"), dir, { kind: "deliverable", id: report, rev: older }, MAIN, { last: [DRAFT] });
          // Side by side where there is room for both; the newer side alone on a narrow surface. Told by their closing words:
          // the older revision just read as Text stays drawn on the newer side until the newer one takes its place.
          await view(tag("compare"), dir, { kind: "deliverable", id: report, view: "compare" }, "section.dlv[data-placement=compare]", device.name === "desktop" ? { docs: 2, last: [DRAFT, CLOSING] } : { last: [CLOSING] });
          const card = `.dlc[data-deliverable="${report}"]`;
          await go({ kind: "thread", id: thread });
          await app.until(`(document.querySelector(${J(card)})?.scrollIntoView({ block: "center" }), !!document.querySelector(${J(`${card} .dlv-office-doc`)}))`, 30_000).catch(() => {});
          // A card draws no pictures of its own (`compact`).
          await view(tag("card"), dir, { kind: "thread", id: thread }, card, { pictures: false });

          if (mode === MODES[0])
            await look(tag("more"), async () => {
              await go({ kind: "deliverable", id: ledger });
              await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-doc-table-more`)})`, 60_000);
              await app.run(`(document.querySelector(${J(`${MAIN} .dlv-doc-table-more`)}).scrollIntoView({ block: "center" }), true)`);
              await settled();
              const m = await app.run(`(() => {
                const e = document.querySelector(${J(`${MAIN} .dlv-doc-table-more`)}), s = getComputedStyle(e), b = e.getBoundingClientRect(), n = e.querySelector(".dlv-doc-table-more-n");
                const r = document.createRange(); r.selectNodeContents(n); const q = r.getBoundingClientRect();
                return { words: n.textContent, direction: s.direction, align: s.textAlign, start: Math.round(s.direction === "rtl" ? b.right - parseFloat(s.paddingRight) - q.right : q.left - b.left - parseFloat(s.paddingLeft)) };
              })()`);
              const ok = m.words === "3 more rows" && m.direction === dir && m.align === "start" && Math.abs(m.start) <= 2;
              return { m, bad: ok ? [] : [`the count is not at the app's start: ${J(m)}`] };
            });
        }
      }
    }
    assert.deepEqual(failures, [], `out of place:\n${failures.join("\n")}`);
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "manifest.json"), J(manifest, null, 1));
    await app.close();
  }
});
