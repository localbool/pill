// Word's symbols in tracked changes: the owner's sign-off pictures, taken in the running app (its shell, its routes, a
// real hub told to offer `docx_track_changes_ui`), never a mock-up. A release checklist two people changed, its ticks and
// crosses struck, put in and written over among their words, in a table's cells and alone, opened on a desktop
// (1440×900, a mouse), a tablet upright (834×1194) and a phone (390×844), under a finger on both, Dark and Light:
//
//   - `all`: what was struck where it stood, its symbols too, before what was put in for it; each in its author's colour.
//   - `chosen` (Desktop): a struck symbol pressed, and the card it opens.
//   - `simple`, `clean` (Desktop): no struck symbol in either.
//   - `moved`, `contrast` (Desktop, Light): the strikes as a move's double line, and under a high-contrast theme.
//
// Checked beside each (`docs-symbols-tracked-facts.json`): the page's text holds nothing struck and no symbol, each mark
// has its author's colour, a struck symbol has the struck words' own colour, one line at one height runs through all
// that was struck together (read off the pixels; two for a move, and still there under a high-contrast theme), no
// sideways scroll. Exits 1 on any fault.
//
//   CHROME=… node test/docs-symbols-tracked-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { apart, pngPixels } from "./docs-paper-selection-probe.mjs";
import { docxOf, para, section } from "./docx-fixture.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-symbols-tracked-shots");
mkdirSync(out, { recursive: true });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAIN = "section.dlv:not([data-placement=inline])";
const DOC = `${MAIN} .dlv-office-doc`;
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MAYA = "Maya Haddad";
const DANIEL = "Daniel Okafor";

const look = ({ size = 22, color, bold } = {}) => `<w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:cs="Aptos"/>${bold ? "<w:b/>" : ""}${color ? `<w:color w:val="${color}"/>` : ""}<w:sz w:val="${size}"/>`;
const say = (t, o) => `<w:r><w:rPr>${look(o)}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
const gone = (t, o) => `<w:r><w:rPr>${look(o)}</w:rPr><w:delText xml:space="preserve">${t}</w:delText></w:r>`;
const sym = (font, char, o) => `<w:r><w:rPr>${look(o)}</w:rPr><w:sym w:font="${font}" w:char="${char}"/></w:r>`;
const TICK = sym("Wingdings", "F0FC", { color: "1F7A3D" });
const CROSS = sym("Wingdings", "F0FB", { color: "B3261E" });
const LOGO = sym("Wingdings", "F0FF");
let id = 100;
const change = (tag) => (who, inner) => `<w:${tag} w:id="${++id}" w:author="${who}" w:date="2026-12-${who === MAYA ? 14 : 15}T09:30:00Z">${inner}</w:${tag}>`;
const ins = change("ins");
const del = change("del");
const line = (...runs) => para(runs.join(""), '<w:spacing w:after="160"/>');
const cell = (w, inner) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${para(inner)}</w:tc>`;
const row = (...cells) => `<w:tr>${cells.map((c, i) => cell(i ? 2200 : 4600, c)).join("")}</w:tr>`;
const edge = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
const TABLE = `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(edge).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4600"/><w:gridCol w:w="2200"/><w:gridCol w:w="2200"/></w:tblGrid>${[
  row(say("Check", { bold: true }), say("Staging", { bold: true }), say("Live", { bold: true })),
  row(say("Sign in"), TICK, del(MAYA, TICK) + ins(MAYA, CROSS)),
  row(say("Payments"), TICK, del(DANIEL, TICK + gone(" with notes"))),
].join("")}</w:tbl>`;

/** Each paragraph, the text the page holds of it, and its marks: `[author, struck, what is drawn]`. */
const LINES = [
  [line(say("Release checklist", { size: 40, bold: true })), "Release checklist", []],
  [line(say("Security review: "), del(MAYA, TICK + gone(" yes")), say(" signed off on Friday")), "Security review:  signed off on Friday", [[MAYA, true, "\u2713 yes"]]],
  [line(say("Load test: "), del(MAYA, TICK + gone(" passed")), ins(DANIEL, CROSS + say(" failed twice"))), "Load test:  failed twice", [[MAYA, true, "\u2713 passed"], [DANIEL, false, "\u{1F5F6}"], [DANIEL, false, " failed twice"]]],
  [line(say("Rollback plan "), ins(MAYA, say("written ")), ins(DANIEL, TICK), ins(MAYA, say(" and rehearsed"))), "Rollback plan written  and rehearsed", [[MAYA, false, "written "], [DANIEL, false, "\u2713"], [MAYA, false, " and rehearsed"]]],
  [line(say("Draft "), del(DANIEL, sym("Wingdings", "F0E8") + gone(" Review ") + sym("Wingdings", "F0E8") + gone(" Legal")), say(" Approved")), "Draft  Approved", [[DANIEL, true, "\u{1F87A} Review \u{1F87A} Legal"]]],
  [line(say("Runs on "), del(MAYA, LOGO), say(" and "), ins(DANIEL, LOGO)), "Runs on  and ", [[MAYA, true, ""], [DANIEL, false, ""]]],
  [line(del(DANIEL, sym("Webdings", "F059", { size: 36 }) + sym("Wingdings", "F0AB", { size: 36 }))), "", [[DANIEL, true, "\u{1F394}\u2605"]]],
];
const FILE = docxOf([...LINES.map(([x]) => x), TABLE, line(say("Signed off."))].join("") + section(11906, 16838), Buffer.alloc(0));

process.env.PILL_DEMO_HUB_ENV = J({ ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}"), PILL_HUB_FEATURES: "docx_track_changes_ui" });
const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs tracked symbols ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const until = (expr, ms = 30_000) => app.until(expr, ms);
  const shot = async (name, said) => {
    await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
    await sleep(400);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    facts.push({ name, ...said });
    console.log(`SHOT ${name} ${J(said)}`);
  };
  const press = async (sel, words = "") => {
    const at = await app.run(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find((x) => x.getClientRects().length > 0 && x.textContent.includes(${J(words)})); if (!e) return null; const b = e.getClientRects()[0]; return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!at) return faults.push(`nothing to press: ${sel} ${words}`);
    for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  };
  /** What is drawn: each paragraph's text and marks, and each struck symbol's own look. */
  const SEEN = `(() => {
    const doc = document.querySelector(${J(DOC)});
    const drawn = (e) => e.matches(".dlv-doc-sym") ? e.dataset.sym : (e.dataset.words ?? "") + [...e.childNodes].map((n) => (n.nodeType === 3 ? n.data : drawn(n))).join("");
    const lines = [...Array(${LINES.length}).keys()].map((k) => doc.querySelector('[data-block="' + k + '"]'));
    const marks = (e) => [...e.querySelectorAll(".dlv-rl-ins,.dlv-rl-del")].map((m) => [m.dataset.author, m.matches(".dlv-rl-del"), drawn(m)]);
    return {
      text: lines.map((e) => e.querySelector("[data-text]").textContent),
      marks: lines.map(marks),
      cells: ["1:2", "2:2"].map((c) => marks(doc.querySelector('td[data-cell="' + c + '"]'))),
      struck: [...doc.querySelectorAll(".dlv-rl-del .dlv-doc-sym")].filter((e) => e.getClientRects().length).map((e) => { const d = e.closest("del"); return { sym: e.dataset.sym, own: getComputedStyle(e).color === getComputedStyle(d).color, wide: e.getBoundingClientRect().width, line: parseFloat(getComputedStyle(e, "::after").width) }; }),
      bars: doc.querySelectorAll(".dlv-rl-changebar").length,
      size: getComputedStyle(lines[6].querySelector(".dlv-doc-sym") ?? doc).fontSize,
      overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    };
  })()`;

  /**
   * The rows of `sel` that are its author's colour from side to side, as shares of its height from the top: where the
   * line through it is seen. None where the line steps from the words to a symbol, or is lost on a solid one. A line
   * under it stands past 0.6.
   */
  const lineOf = async (sel, as) => {
    const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); const b = e.getBoundingClientRect(); const c = getComputedStyle(e).textDecorationColor.match(/\\d+/g).map(Number); return { x: b.left, y: b.top - 14, width: b.width, height: b.height + 28, ink: c.slice(0, 3) }; })()`);
    const { ink: own, ...clip } = at;
    const ink = as ?? own;
    const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
    const px = pngPixels(Buffer.from(data, "base64"));
    const rows = [];
    for (let y = 0; y < px.h; y++) {
      let hit = 0;
      for (let x = 3; x < px.w - 3; x++) if (apart(px.rgb(x, y), ink) < 40) hit++;
      if (hit / (px.w - 6) > 0.97) rows.push(Math.round((y / px.h) * 1000) / 1000);
    }
    return rows;
  };

  /** How many lines those rows are: rows that touch are one. */
  const linesIn = (rows) => rows.filter((y, i) => !i || y - rows[i - 1] > 0.016).length;

  /** How many pixels inside `sel` are bare paper: none in a change that is chosen, which its tint fills. */
  const paperIn = async (sel) => {
    const clip = await app.run(`(() => { const b = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: b.left + 2, y: b.top + 2, width: b.width - 4, height: b.height - 4 }; })()`);
    const { data } = await app.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
    const px = pngPixels(Buffer.from(data, "base64"));
    let bare = 0;
    for (let y = 0; y < px.h; y++) for (let x = 0; x < px.w; x++) if (apart(px.rgb(x, y), [255, 255, 255]) < 12) bare++;
    return bare;
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      const base = `docs-symbols-tracked-${device.name}-${theme}`;
      const fault = (what) => faults.push(`${base}: ${what}`);
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && !!__pill.the()?.status?.features");
      const file = registerKept(app.hub, { project, thread, name: `Release checklist (${device.name} ${theme}).docx`, mime: DOCX, bytes: Buffer.from(FILE) });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(file)} } })`);
      await until(`document.querySelectorAll(${J(`${DOC} .dlv-rl-del .dlv-doc-sym`)}).length >= 8`).catch(() => fault("struck symbols were not drawn"));
      await until(`[...document.fonts].some((f) => /Pill Office Symbols/.test(f.family) && f.status === "loaded")`);

      const seen = await app.run(SEEN);
      await shot(`${base}-all`, seen);
      if (J(seen.text) !== J(LINES.map(([, t]) => t))) fault(`the text reads ${J(seen.text)}`);
      const colours = new Map();
      for (const [k, [, , want]] of LINES.entries()) {
        const got = seen.marks[k];
        if (J(got.map(([, s, d]) => [s, d])) !== J(want.map(([, s, d]) => [s, d]))) fault(`line ${k} is marked ${J(got)}`);
        for (const [i, [who]] of want.entries()) if ((colours.get(who) ?? colours.set(who, got[i]?.[0]).get(who)) !== got[i]?.[0]) fault(`line ${k}: ${who}'s mark ${i} has another's colour`);
      }
      if (new Set(colours.values()).size !== 2) fault(`two people, colours ${J([...colours])}`);
      if (J(seen.cells.map((c) => c.map(([, s, d]) => [s, d]))) !== J([[[true, "\u2713"], [false, "\u{1F5F6}"]], [[true, "\u2713 with notes"]]])) fault(`the cells are marked ${J(seen.cells)}`);
      for (const s of seen.struck) if (!s.own || s.wide < 3 || Math.abs(s.line - s.wide) > 0.5) fault(`a struck symbol ${J(s)}`);
      for (const k of [1, 2, 4, 5, 6]) {
        const rows = await lineOf(`${DOC} [data-block="${k}"] .dlv-rl-del`);
        console.log(`LINE ${base} ${k}: ${J(rows)}`);
        if (!rows.length || rows[0] < 0.38 || rows.at(-1) > 0.58) fault(`line ${k}: what was struck is lined through at ${J(rows)}`);
      }
      if (seen.bars) fault(`${seen.bars} change bars beside changes the words show`);
      if (seen.overflowX) fault("scrolls sideways");

      if (device.name !== "desktop") continue;
      await press(`${DOC} [data-block="2"] .dlv-rl-del .dlv-doc-sym`);
      await until(`document.querySelector(".dlv-rl-card[data-on]")?.textContent.includes("passed")`).catch(() => fault("a struck symbol pressed did not open its card"));
      await sleep(1200);
      await shot(`${base}-chosen`, { card: await app.run(`document.querySelector(".dlv-rl-card[data-on]")?.textContent ?? null`) });
      const on = `${DOC} [data-block="2"] .dlv-rl-del.is-on`;
      const bare = await paperIn(on);
      const through = await lineOf(on);
      console.log(`CHOSEN ${base}: ${bare} bare pixels, line ${J(through)}`);
      if (bare) fault(`${bare} pixels of a chosen change are bare paper`);
      if (!through.length || through[0] < 0.38 || through.at(-1) > 0.58) fault(`a chosen change is lined through at ${J(through)}`);
      await press(`${DOC} [data-block="3"] .dlv-rl-ins .dlv-doc-sym`);
      const cardOf = await app.run(`document.querySelector(".dlv-rl-card[data-on]")?.textContent ?? ""`);
      if (theme === "dark") console.log(`CARD of a symbol put in alone: ${J(cardOf)}`);
      // The press opened its paragraph's box, which hides its symbols until it closes.
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until(`!document.querySelector(${J(`${DOC} textarea`)})`).catch(() => fault("the box did not close"));
      for (const view of ["Simple", "Clean"]) {
        await press(".dlv-rl-row [role=radio]", view);
        await until(`!document.querySelector(${J(`${DOC} .dlv-rl-del`)})`).catch(() => fault(`${view} shows words struck`));
        const left = await app.run(`({ symbols: [...document.querySelectorAll(${J(`${DOC} .dlv-doc-sym`)})].map((e) => e.dataset.sym).join(" "), marks: document.querySelectorAll(${J(`${DOC} :is(.dlv-rl-ins,.dlv-rl-del)`)}).length, bars: document.querySelectorAll(${J(`${DOC} .dlv-rl-changebar`)}).length })`);
        await shot(`${base}-${view.toLowerCase()}`, left);
        if (left.symbols !== "\u{1F5F6} \u2713  \u2713 \u{1F5F6} \u2713" || left.marks) fault(`${view}: ${J(left)}`);
        if ((view === "Simple") !== left.bars > 0) fault(`${view}: ${left.bars} change bars`);
      }
      await press(".dlv-rl-row [role=radio]", "All");
      if (theme === "dark") continue;
      /** One run of `lines` lines through all that was struck together, in `view`. */
      const struckBy = async (view, lines, ink) => {
        for (const k of [1, 2, 4, 5, 6]) {
          const rows = await lineOf(`${DOC} [data-block="${k}"] .dlv-rl-del`, ink);
          console.log(`LINE ${base} ${view} ${k}: ${J(rows)}`);
          if (linesIn(rows) !== lines || rows[0] < 0.38 || rows.at(-1) > 0.58) fault(`${view}, line ${k}: what was struck is lined through at ${J(rows)}`);
        }
      };
      const strikes = `document.querySelectorAll(${J(`${DOC} .dlv-rl-del`)})`;
      await until(`${strikes}.length > 0`).catch(() => fault("All shows nothing struck again"));
      await app.run(`(${strikes}.forEach((e) => e.classList.add("is-move")), true)`);
      await shot(`${base}-moved`, { strikes: await app.run(`${strikes}.length`) });
      await struckBy("moved", 2);
      await app.run(`(${strikes}.forEach((e) => e.classList.remove("is-move")), true)`);
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
      await shot(`${base}-contrast`, { forced: await app.run(`matchMedia("(forced-colors: active)").matches`) });
      await struckBy("contrast", 1, [0, 0, 0]);
      // The capsule put in is as black as its underline: two bands, or the underline is gone.
      const under = await lineOf(`${DOC} [data-block="5"] .dlv-rl-ins`, [0, 0, 0]);
      console.log(`UNDER ${base} contrast: ${J(under)}`);
      if (linesIn(under) !== 2) fault(`contrast: the capsule put in is underlined at ${J(under)}`);
      await app.send("Emulation.setEmulatedMedia", { features: [] });
    }
  }
} catch (e) {
  faults.push(String(e?.stack ?? e));
  const { data } = await app.send("Page.captureScreenshot", { format: "png" }).catch(() => ({}));
  if (data) writeFileSync(join(out, "fault.png"), Buffer.from(data, "base64"));
} finally {
  await app.close();
}
writeFileSync(join(out, "docs-symbols-tracked-facts.json"), J({ facts, faults }, null, 2));
console.log(`docs-symbols-tracked-shots: ${facts.length} pictures, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length || facts.length !== 14 ? 1 : 0);
