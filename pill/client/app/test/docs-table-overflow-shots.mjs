// Docs table overflow: the owner's sign-off pictures, taken in the running app (its shell, its routes, a real hub),
// never a mock-up. A Word file with two tables past what `crates/office` sends an editor (500 rows, 50 columns), opened
// as a deliverable on a desktop (1440×900, a mouse), a tablet upright (834×1194) and a phone (390×844), under a finger
// on both, Dark and Light:
//
//   - `rows`: a 1,800-row ledger: its last drawn rows and, under them, `1,300 more rows` with a Pages pill.
//   - `both`: a 520-row × 62-column survey: `20 more rows · 12 more columns`, the footer at the table's start.
//
// Beside each, measured (`docs-table-overflow-facts.json`): the rows drawn (exactly the 500 sent, no empty kept rows),
// the footer's words, its flat ground (no rule, ring or shadow), the Pages pill's radius and a finger's 44px under a
// coarse pointer, the footer inside the screen and no sideways scroll of the page, 6px from its table and clearly
// further from the next block, and (the wide table scrolled to its far end) still at the table's start. On the desktop
// in Dark, the pill pressed: Pages on. Exits 1 on any fault.
//
//   CHROME=… node test/docs-table-overflow-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-table-overflow-shots");
mkdirSync(out, { recursive: true });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAIN = "section.dlv:not([data-placement=inline])";
const Q = (s) => J(`${MAIN} ${s}`);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const TABLES = [
  { name: "rows", block: 1, rows: 1800, cols: 5, words: "1,300 more rows" },
  { name: "both", block: 3, rows: 520, cols: 62, words: "20 more rows · 12 more columns" },
];

/** A zip of `entries` ({ name: text }), each deflated: what a `.docx` is. */
function zipOf(entries) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text, "utf8");
    const body = deflateRawSync(data);
    const n = Buffer.from(name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc32(data), 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(n.length, 28);
    cd.writeUInt32LE(at, 42);
    locals.push(head, n, body);
    central.push(cd, n);
    at += 30 + n.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const para = (text) => `<w:p><w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
const BORDER = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="A0A0A0"/>`).join("");
function tableXml(nRows, nCols, cell) {
  const grid = `<w:tblGrid>${`<w:gridCol w:w="${Math.max(400, Math.floor(9000 / Math.min(nCols, 8)))}"/>`.repeat(nCols)}</w:tblGrid>`;
  let body = "";
  for (let r = 0; r < nRows; r++) {
    body += "<w:tr>";
    for (let c = 0; c < nCols; c++) body += `<w:tc>${para(cell(r, c))}</w:tc>`;
    body += "</w:tr>";
  }
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${BORDER}</w:tblBorders></w:tblPr>${grid}${body}</w:tbl>`;
}

/** The file: a title, a 1,800-row ledger, a line, a 520 × 62 survey, a closing line. */
function overflowDoc() {
  const REGIONS = ["Gulf", "Levant", "Maghreb", "Caucasus", "Anatolia", "Horn"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const ledger = tableXml(TABLES[0].rows, TABLES[0].cols, (r, c) => {
    if (r === 0) return ["#", "Region", "Month", "Orders", "Revenue"][c];
    return [String(r), REGIONS[r % REGIONS.length], MONTHS[r % 12], String(40 + ((r * 37) % 260)), `${(1200 + ((r * 7919) % 48000)).toLocaleString("en-US")} AED`][c];
  });
  const survey = tableXml(TABLES[1].rows, TABLES[1].cols, (r, c) => (r === 0 ? (c === 0 ? "Respondent" : `Q${c}`) : c === 0 ? `R-${String(r).padStart(4, "0")}` : String(1 + ((r * 31 + c * 17) % 5))));
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${para("Regional ledger and survey")}${ledger}${para("Survey responses, every question.")}${survey}${para("End of report.")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
  return zipOf({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": doc,
  });
}

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
try {
  const bytes = overflowDoc();
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs table overflow ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const shot = async (name, said) => {
    await settled();
    await sleep(300);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    facts.push({ name, ...said });
    console.log(`SHOT ${name} ${J(said)}`);
  };
  const measure = (block) =>
    app.run(`(() => {
      const coarse = matchMedia("(pointer: coarse)").matches;
      const wrap = document.querySelector(${Q(`.dlv-office-tablewrap[data-table="${block}"]`)});
      const more = wrap?.querySelector(".dlv-doc-table-more");
      const pill = more?.querySelector(".dlv-doc-table-more-pages");
      const tbl = wrap?.querySelector("table.dlv-doc-table");
      const trs = tbl ? [...tbl.querySelectorAll("tr")] : [];
      const emptyKept = trs.filter((tr) => [...tr.children].every((td) => td.classList.contains("is-cut") && !td.textContent)).length;
      const ms = more ? getComputedStyle(more) : null;
      const next = wrap?.nextElementSibling;
      const tb = tbl?.getBoundingClientRect();
      const box = more?.getBoundingClientRect();
      const pb = pill?.getBoundingClientRect();
      const ps = pill ? getComputedStyle(pill) : null;
      return {
        coarse,
        drawnRows: trs.length,
        widestRow: Math.max(0, ...trs.map((tr) => tr.children.length)),
        emptyKept,
        words: more?.querySelector(".dlv-doc-table-more-n")?.textContent ?? null,
        flat: ms ? ms.borderTopWidth === "0px" && ms.borderBottomWidth === "0px" && ms.boxShadow === "none" && ms.outlineStyle === "none" : null,
        ground: ms?.backgroundColor ?? null,
        pill: pill ? { text: pill.textContent.trim(), h: Math.round(pb.height), w: Math.round(pb.width), radius: ps.borderTopLeftRadius, border: ps.borderTopWidth, shadow: ps.boxShadow } : null,
        tableToFooterPx: box && tb ? Math.round((box.top - tb.bottom) * 10) / 10 : null,
        footerToNextPx: box && next ? Math.round((next.getBoundingClientRect().top - box.bottom) * 10) / 10 : null,
        inside: box ? box.left >= -0.5 && box.right <= innerWidth + 0.5 : null,
        onScreen: box ? box.top >= 0 && box.bottom <= innerHeight : null,
        overflowX: document.documentElement.scrollWidth > innerWidth + 1,
      };
    })()`);

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      const id = registerKept(app.hub, { project, thread, name: `Regional Ledger (${device.name} ${theme}).docx`, mime: DOCX, bytes });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
      for (const t of TABLES) await until(`!!document.querySelector(${Q(`.dlv-office-tablewrap[data-table="${t.block}"] .dlv-doc-table-more`)})`, 90_000);
      await sleep(600);
      const base = `docs-table-overflow-${device.name}-${theme}`;
      for (const t of TABLES) {
        // The footer in view, a few of the last drawn rows above it.
        await app.run(`(() => { const e = document.querySelector(${Q(`.dlv-office-tablewrap[data-table="${t.block}"] .dlv-doc-table-more`)}); e.scrollIntoView({ block: "center", inline: "nearest" }); return true; })()`);
        await sleep(300);
        const m = await measure(t.block);
        await shot(`${base}-${t.name}`, { table: t.name, ...m });
        const n = `${base}-${t.name}`;
        if (m.drawnRows !== 500) faults.push(`${n}: ${m.drawnRows} rows drawn, not the 500 sent`);
        if (m.emptyKept) faults.push(`${n}: ${m.emptyKept} empty kept rows drawn`);
        if (m.widestRow !== Math.min(50, t.cols)) faults.push(`${n}: widest row ${m.widestRow}`);
        if (m.words !== t.words) faults.push(`${n}: footer says ${J(m.words)}, not ${J(t.words)}`);
        if (!m.flat) faults.push(`${n}: the footer has a rule, ring or shadow`);
        if (!m.pill || m.pill.text !== "Pages") faults.push(`${n}: no Pages pill`);
        else {
          if (parseFloat(m.pill.radius) < m.pill.h / 2) faults.push(`${n}: the Pages control is not a pill (${m.pill.radius} at ${m.pill.h}px)`);
          if (m.pill.border !== "0px" || m.pill.shadow !== "none") faults.push(`${n}: the Pages pill has a rule or shadow`);
          if (m.coarse && (m.pill.h < 43.5 || m.pill.w < 43.5)) faults.push(`${n}: the Pages pill under a finger's 44px (${m.pill.w}×${m.pill.h})`);
        }
        if (m.inside === false) faults.push(`${n}: the footer runs off the screen`);
        if (m.onScreen === false) faults.push(`${n}: the footer is not on screen`);
        if (m.overflowX) faults.push(`${n}: the page scrolls sideways`);
        // Close under its table, clearly apart from what follows (Review 1 P2-1).
        if (m.tableToFooterPx === null || Math.abs(m.tableToFooterPx - 6) > 1) faults.push(`${n}: ${m.tableToFooterPx}px from the table to the footer, not 6`);
        if (m.footerToNextPx === null || m.footerToNextPx < 12 || m.footerToNextPx < m.tableToFooterPx + 6) faults.push(`${n}: ${m.footerToNextPx}px from the footer to the next block: it kisses what follows`);
        // The wide table scrolled to its far end: the footer stays at the table's start (Review 1 M4).
        if (t.cols > 50) {
          const sticky = await app.run(`(async () => {
            const wrap = document.querySelector(${Q(`.dlv-office-tablewrap[data-table="${t.block}"]`)});
            const more = wrap.querySelector(".dlv-doc-table-more");
            wrap.scrollLeft = wrap.scrollWidth;
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const w = wrap.getBoundingClientRect();
            const f = more.getBoundingClientRect();
            const out = { scrolled: Math.round(wrap.scrollLeft), scrollable: wrap.scrollWidth - wrap.clientWidth, leftGap: Math.round((f.left - w.left) * 10) / 10, rightIn: f.right <= w.right + 0.5 };
            wrap.scrollLeft = 0;
            return out;
          })()`);
          facts.push({ name: `${n}-scrolled`, ...sticky });
          console.log(`FACT ${n}-scrolled ${J(sticky)}`);
          if (sticky.scrollable < 50 || sticky.scrolled < sticky.scrollable - 1) faults.push(`${n}: the wide table did not scroll to its end (${J(sticky)})`);
          if (Math.abs(sticky.leftGap) > 1 || !sticky.rightIn) faults.push(`${n}: scrolled to its end, the footer left the table's start (${J(sticky)})`);
        }
      }
      // The pill takes the document to Pages (once: the desktop in Dark).
      if (device.name === "desktop" && theme === "dark") {
        await app.run(`(document.querySelector(${Q('.dlv-office-tablewrap[data-table="1"] .dlv-doc-table-more-pages')}).click(), true)`);
        const on = await until(`document.querySelector(${Q(".dlv-office-viewswitch button[aria-pressed=true]")})?.textContent.trim() === "Pages"`, 30_000).then(() => true, () => false);
        facts.push({ name: `${base}-pages-pressed`, pagesOn: on });
        console.log(`FACT ${base}-pages-pressed ${J({ pagesOn: on })}`);
        if (!on) faults.push(`${base}: the Pages pill did not switch to Pages`);
      }
    }
  }
} catch (e) {
  faults.push(String(e?.stack ?? e));
} finally {
  await app.close();
}
writeFileSync(join(out, "docs-table-overflow-facts.json"), J({ facts, faults }, null, 2));
const pictures = facts.filter((f) => f.table).length;
console.log(`docs-table-overflow-shots: ${pictures} pictures, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length || pictures !== 12 ? 1 : 0);
