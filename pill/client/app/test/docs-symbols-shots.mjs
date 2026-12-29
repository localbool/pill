// Word's symbols (Insert Symbol): the owner's sign-off pictures, taken in the running app (its shell, its routes, a real
// hub), never a mock-up. A release checklist with symbols of Wingdings, Webdings, Wingdings 2 and Symbol among its words,
// in a table's cells and alone, opened as a deliverable on a desktop (1440×900, a mouse), a tablet upright (834×1194)
// and a phone (390×844), under a finger on both, Dark and Light:
//
//   - `edit`: each symbol where it stands, in its run's colour and size; one no table knows (the Windows logo) a quiet mark.
//   - `pages`: the same file as Word prints it, the symbols drawn by the same font, none an empty box.
//   - `typed` (Desktop Dark): a click past the symbol, words typed at the end and left: the symbol is still drawn, and
//     the click's caret stood where it landed though the symbol before it has no text.
//
// Checked beside each (`docs-symbols-facts.json`): the words hold no character for a symbol, the font is loaded, every
// symbol has a width and none makes its line taller than its neighbour's, Pages has no font gap but the logo's, no
// sideways scroll. Exits 1 on any fault.
//
//   CHROME=… node test/docs-symbols-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { docxOf, para, section } from "./docx-fixture.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-symbols-shots");
mkdirSync(out, { recursive: true });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAIN = "section.dlv:not([data-placement=inline])";
const Q = (s) => J(`${MAIN} ${s}`);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

const look = ({ size = 22, color, bold } = {}) => `${bold ? "<w:b/>" : ""}${color ? `<w:color w:val="${color}"/>` : ""}<w:sz w:val="${size}"/>`;
const FACE = '<w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:cs="Aptos"/>';
const say = (t, o) => `<w:r><w:rPr>${FACE}${look(o)}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
const sym = (font, char, o) => `<w:r><w:rPr>${FACE}${look(o)}</w:rPr><w:sym w:font="${font}" w:char="${char}"/></w:r>`;
const line = (...runs) => para(runs.join(""), '<w:spacing w:after="160"/>');
const GREEN = { color: "1F7A3D" };
const RED = { color: "B3261E" };
const tick = sym("Wingdings", "F0FC", GREEN);
const cross = sym("Wingdings", "F0FB", RED);
const cell = (w, inner) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${para(inner)}</w:tc>`;
const row = (...cells) => `<w:tr>${cells.map((c, i) => cell(i ? 2200 : 4600, c)).join("")}</w:tr>`;
const edge = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
const TABLE = `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(edge).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4600"/><w:gridCol w:w="2200"/><w:gridCol w:w="2200"/></w:tblGrid>${[
  row(say("Check", { bold: true }), say("Staging", { bold: true }), say("Live", { bold: true })),
  row(say("Sign in"), tick, tick),
  row(say("Payments"), tick, cross),
  row(say("Reports"), tick + say(" with notes"), sym("Wingdings", "F0A8")),
].join("")}</w:tbl>`;
/** The body, and what each paragraph's words are: the symbols are no part of them. */
const WORDS = ["Release checklist", "Shipped  on Friday, and the team is happy ", "Draft  Review  Approved", "Call  or write ", "Growth: 2, with  8%", " Runs on  too", "", "Signed off."];
const FILE = docxOf(
  [
    line(say("Release checklist", { size: 40, bold: true })),
    line(say("Shipped "), tick, say(" on Friday, and the team is happy "), sym("Wingdings", "F04A")),
    line(say("Draft "), sym("Wingdings", "F0E8"), say(" Review "), sym("Wingdings", "F0E8"), say(" Approved")),
    line(say("Call "), sym("Wingdings", "F028"), say(" or write "), sym("Wingdings", "F02A")),
    line(sym("Symbol", "F044"), say("Growth: 2"), sym("Symbol", "F070"), say(", with "), sym("Symbol", "F0A3"), say(" 8%")),
    line(sym("Wingdings 2", "F052"), say(" Runs on "), sym("Wingdings", "F0FF"), say(" too")),
    line(sym("Webdings", "F059", { size: 36, ...RED }), sym("Webdings", "F0FC", { size: 36 }), sym("Wingdings", "F0AB", { size: 36, color: "B26A00" })),
    TABLE,
    line(say("Signed off.")),
  ].join("") + section(11906, 16838),
  Buffer.alloc(0),
);

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs symbols ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const until = (expr, ms = 30_000) => app.until(expr, ms);
  const press = (word) => app.run(`(() => { const b = [...document.querySelectorAll(${Q(".dlv-office-viewswitch button")})].find((x) => x.textContent.trim() === ${J(word)} && x.getClientRects().length > 0); b?.click(); return !!b; })()`);
  const shot = async (name, said) => {
    await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
    await sleep(300);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    facts.push({ name, ...said });
    console.log(`SHOT ${name} ${J(said)}`);
  };
  const overflowX = "document.documentElement.scrollWidth > innerWidth + 1";

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      const base = `docs-symbols-${device.name}-${theme}`;
      const fault = (what) => faults.push(`${base}: ${what}`);
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')");
      const id = registerKept(app.hub, { project, thread, name: `Release checklist (${device.name} ${theme}).docx`, mime: DOCX, bytes: Buffer.from(FILE) });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
      await until(`document.querySelectorAll(${Q(".dlv-doc-sym")}).length >= 19`);
      await until(`[...document.fonts].some((f) => /Pill Office Symbols/.test(f.family) && f.status === "loaded")`);

      const edit = await app.run(`(() => {
        const all = [...document.querySelectorAll(${Q(".dlv-doc-sym")})];
        const words = [...document.querySelectorAll(${Q(".dlv-para [data-text]")})].map((e) => e.textContent);
        const high = (n) => document.querySelector(${J(MAIN)} + ' [data-block="' + n + '"] [data-text]').getBoundingClientRect().height;
        return { symbols: all.length, chars: all.map((e) => e.dataset.sym).join(" "), thin: all.filter((e) => e.getBoundingClientRect().width < 3).length, unknown: all.filter((e) => e.classList.contains("is-unknown")).length, words, lines: [high(1), high(8)], para: [1, 8].map((n) => document.querySelector(${J(MAIN)} + ' [data-block="' + n + '"]').getBoundingClientRect().height), overflowX: ${overflowX} };
      })()`);
      await shot(`${base}-edit`, edit);
      if (J(edit.words) !== J(WORDS)) fault(`the words read ${J(edit.words)}`);
      if (edit.thin) fault(`${edit.thin} symbols with no width`);
      if (edit.unknown !== 1) fault(`${edit.unknown} unknown symbols, not the logo alone`);
      if (device.name === "desktop" && Math.abs(edit.para[0] - edit.para[1]) > 1) fault(`a line with symbols is ${edit.para[0]}px, one without ${edit.para[1]}px`);
      if (edit.overflowX) fault("Edit scrolls sideways");

      if (device.name === "desktop" && theme === "dark") {
        // A click in the words past the tick, its caret counted without it; words typed at the end, and left.
        const at = await app.run(`(() => { const n = [...document.querySelectorAll(${Q('[data-block="1"] [data-text] > span')})][2].firstChild; const r = document.createRange(); r.setStart(n, 3); r.setEnd(n, 4); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; })()`);
        for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
        await until(`!!document.querySelector(${Q('[data-block="1"] textarea')})`);
        await until(`document.activeElement?.matches?.('[data-block="1"] textarea')`);
        const caret = await app.run(`document.activeElement.selectionStart`);
        if (caret !== 11) fault(`a click past the tick put the caret at ${caret}, not 11`);
        await app.run(`(() => { const t = document.activeElement; t.setSelectionRange(t.value.length, t.value.length); return true; })()`);
        await app.send("Input.insertText", { text: "today" });
        await app.run(`(document.activeElement.blur(), true)`);
        await until(`!document.querySelector(${Q('[data-block="1"] textarea')}) && document.querySelector(${Q('[data-block="1"] [data-text]')})?.textContent === ${J(`${WORDS[1]}today`)} && document.querySelectorAll(${Q('[data-block="1"] .dlv-doc-sym')}).length === 2`).catch(() => fault("the symbols were not drawn again after an edit"));
        await shot(`${base}-typed`, { caret, text: await app.run(`document.querySelector(${Q('[data-block="1"] [data-text]')})?.textContent`) });
      }

      if (!(await press("Pages"))) fault("no Pages button");
      await until(`!!document.querySelector(${Q('.dlv-pages-page[data-page="1"] canvas[data-painted]')})`, 60_000);
      const pages = await app.run(`({ fontGaps: document.querySelector(${Q(".dlv-pages")})?.dataset.fontGaps ?? "", overflowX: ${overflowX} })`);
      await shot(`${base}-pages`, pages);
      if (/not drawn|fallback/.test(pages.fontGaps)) fault(`Pages: ${pages.fontGaps}`);
      if (pages.overflowX) fault("Pages scrolls sideways");
    }
  }
} catch (e) {
  faults.push(String(e?.stack ?? e));
  const { data } = await app.send("Page.captureScreenshot", { format: "png" }).catch(() => ({}));
  if (data) writeFileSync(join(out, "fault.png"), Buffer.from(data, "base64"));
} finally {
  await app.close();
}
writeFileSync(join(out, "docs-symbols-facts.json"), J({ facts, faults }, null, 2));
console.log(`docs-symbols-shots: ${facts.length} pictures, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length || facts.length !== 13 ? 1 : 0);
