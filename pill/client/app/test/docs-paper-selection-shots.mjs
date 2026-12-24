// A selection on the document's paper: pictures for the visual audit and the owner's sign-off, taken in the running
// app (its shell, its routes, a real hub), with what each one really drew measured beside it from its own pixels
// (`facts.json`). One file (docs-paper-selection-probe.mjs `reportDoc`): a line with a link, a line with highlighted
// and red words, a table. On a desktop (1440×900, a mouse), a tablet upright (834×1194) and a phone (390×844), under a
// finger on both, Dark and Light:
//
//   - `page`: words selected across the two lines, from the link to the red words (dragged with the mouse on the
//     desktop).
//   - `box`: the second line's box, its words selected.
//   - `link`: "Levant" linked with Ctrl+K, the frame after Apply: its words still selected.
//   - `cell`: a table cell's box, its word selected.
//
//   CHROME=… node test/docs-paper-selection-shots.mjs <folder>
//   DOCS_SELECTION_DIST=<a built app>       (another build's look: before and after; nothing is held against it)
//
// Exits 1 when a picture of this build shows a selection that is not the paper's blue, or a link that lost its blue.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { DOCX, INK, LINK_INK, LINKED, MAIN, MIX_LINE, ON_BOX, ON_PAPER, PAPER, RED, RED_INK, SELECT, WORD, apart, census, pageDrawn, pngPixels, reportDoc, selectOnPage } from "./docs-paper-selection-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-paper-selection-shots");
mkdirSync(out, { recursive: true });
const DIST = process.env.DOCS_SELECTION_DIST ? resolve(process.env.DOCS_SELECTION_DIST) : "";
const Q = (s) => J(`${PAPER} ${s}`);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const INKS = { ink: INK, link: LINK_INK, red: RED_INK };

const app = await openApp({ width: 1440, height: 900, hover: true, ...(DIST ? { dist: DIST } : {}) });
const facts = [];
const faults = [];
try {
  const bytes = await reportDoc();
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Paper selection ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const key = (k, code, vk, modifiers = 0) =>
    app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  // A move with the button held is the drag's own: it names the button as the press did.
  const mouse = (type, x, y, buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const click = async (sel) => {
    const c = await app.run(`(() => { const e = document.querySelector(${sel}); if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
    if (!c) throw new Error(`${sel} is not on screen`);
    await mouse("mousePressed", c.x, c.y, 1);
    await mouse("mouseReleased", c.x, c.y, 0);
  };
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  /** The picture, written, and what it drew in each named box of the page. */
  const shot = async (name, boxes, said = {}) => {
    await settled();
    await sleep(250);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    const png = Buffer.from(data, "base64");
    writeFileSync(join(out, `${name}.png`), png);
    const img = pngPixels(png);
    const scale = img.w / (await app.run("innerWidth"));
    const drew = Object.fromEntries(Object.entries(boxes).map(([k, box]) => [k, box ? census(img, box, scale, INKS) : null]));
    facts.push({ name, ...said, drew });
    console.log(`SHOT ${name} ${J({ ...said, drew: Object.fromEntries(Object.entries(drew).map(([k, v]) => [k, v && { ground: v.ground, ...v.counts }])) })}`);
    return drew;
  };
  const held = (name, ok, said) => {
    if (ok || DIST) return;
    faults.push(`${name}: ${said}`);
    console.log(`FAULT ${name}: ${said}`);
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      faults.push(`${name}: ${String(e?.message ?? e).slice(0, 300)}`);
      console.log(`FAULT ${name}: ${String(e?.message ?? e).slice(0, 300)}`);
    }
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      const base = `docs-paper-selection-${device.name}-${theme}`;
      let open = false;
      await step(`${base} open`, async () => {
        await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
        await app.send("Page.reload", { ignoreCache: false });
        await sleep(500);
        await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
        const id = registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} ${theme}).docx`, mime: DOCX, bytes });
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await until(pageDrawn, 45_000);
        await settled();
        open = true;
      });
      if (!open) continue;

      // (a) Words selected on the page, from the link in one line to the red words in the next.
      await step(`${base}-page`, async () => {
        const parts = { link: { block: 1, words: LINKED }, plain: { block: 1, words: "for the year's figures." }, marked: { block: 2, words: "held its line" }, red: { block: 2, words: RED } };
        let sel = await app.run(selectOnPage({ block: 1, words: LINKED }, { block: 2, words: RED }, parts));
        if (!sel) throw new Error("the words are not drawn");
        let how = "set";
        if (!device.touch) {
          // A mouse drags it: from the link's first letter to the red words' last.
          const [a, b] = [sel.parts.link, sel.parts.red];
          await app.run(`(getSelection().removeAllRanges(), true)`);
          await mouse("mousePressed", a.x + 1, a.y + a.h / 2, 1);
          for (let i = 1; i <= 8; i++) await mouse("mouseMoved", a.x + 1 + ((b.x + b.w - 1 - a.x - 1) * i) / 8, a.y + a.h / 2 + ((b.y + b.h / 2 - a.y - a.h / 2) * i) / 8, 1);
          await mouse("mouseReleased", b.x + b.w - 1, b.y + b.h / 2, 0);
          how = "dragged";
          const words = await app.run(`getSelection().toString()`);
          if (!words.includes("Gulf report") || !words.includes("fell")) {
            // The drag chose something else (a press that opened a box): the box put away, the words set instead.
            for (let i = 0; i < 2 && (await app.run(`!!document.querySelector(${Q("[data-block] textarea")})`)); i++) await key("Escape", "Escape", 27);
            await until(pageDrawn, 15_000);
            await settled();
            sel = await app.run(selectOnPage({ block: 1, words: LINKED }, { block: 2, words: RED }, parts));
            if (!sel) throw new Error("the words are not drawn after the drag");
            how = `set (the drag chose ${J(words.slice(0, 60))})`;
          }
        }
        const ground = await app.run(`getComputedStyle(document.querySelector(${Q('[data-block="1"] .dlv-doc-link')}), "::selection").backgroundColor`);
        const drew = await shot(`${base}-page`, sel.parts, { how, ground, words: await app.run(`getSelection().toString()`) });
        held(`${base}-page`, ground === SELECT, `a selection computes ${ground}, not the paper's blue`);
        held(`${base}-page`, apart(drew.plain.ground, ON_PAPER) <= 3, `plain words stand on ${drew.plain.ground}, not the blue ${ON_PAPER}`);
        held(`${base}-page`, drew.link.counts.link > 40, `the link lost its blue while selected (${drew.link.counts.link} pixels of it)`);
        held(`${base}-page`, drew.red.counts.red > 20, `the red words lost their red while selected (${drew.red.counts.red} pixels of it)`);
        await app.run(`(getSelection().removeAllRanges(), true)`);
      });

      // (b) The second line's box, its words selected.
      await step(`${base}-box`, async () => {
        await click(Q('[data-block="2"] [data-text]'));
        await until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`);
        const box = await app.run(`(() => {
          const t = document.querySelector(${Q('[data-block="2"] textarea')});
          t.focus();
          t.setSelectionRange(0, t.value.length);
          const r = t.getBoundingClientRect();
          const line = parseFloat(getComputedStyle(t).lineHeight) || r.height;
          return { ground: getComputedStyle(t, "::selection").backgroundColor, row: { x: r.left + 2, y: r.top + 2, w: Math.min(180, r.width - 4), h: Math.min(r.height, line) - 4 } };
        })()`);
        const drew = await shot(`${base}-box`, { row: box.row }, { ground: box.ground });
        held(`${base}-box`, box.ground === SELECT, `a selection in the box computes ${box.ground}`);
        held(`${base}-box`, apart(drew.row.ground, ON_BOX) <= 3, `in the box the words stand on ${drew.row.ground}, not the blue ${ON_BOX}`);
      });

      // (c) "Levant" linked from the box with Ctrl+K: the frame after Apply, its words still selected.
      await step(`${base}-link`, async () => {
        const from = MIX_LINE.indexOf(WORD);
        await app.run(`(() => { const t = document.querySelector(${Q('[data-block="2"] textarea')}); t.focus(); t.setSelectionRange(${from}, ${from + WORD.length}); t.dispatchEvent(new Event("select")); return true; })()`);
        await key("k", "KeyK", 75, 2);
        const FIELD = J(`${MAIN} .dlv-doclink input[aria-label="Link address"]`);
        await until(`document.activeElement === document.querySelector(${FIELD})`);
        await app.send("Input.insertText", { text: "pill.dev/levant" });
        await key("Enter", "Enter", 13);
        const made = `[...document.querySelectorAll(${Q('[data-block="2"] .dlv-doc-link')})].find((e) => e.textContent === ${J(WORD)})`;
        await until(`!document.querySelector(${J(`${MAIN} .dlv-doclink`)}) && !!${made}`);
        await until(`getSelection().toString() === ${J(WORD)}`, 5_000).catch(() => {});
        const after = await app.run(`(() => { const r = ${made}.getBoundingClientRect(); return { box: { x: r.left, y: r.top, w: r.width, h: r.height }, selected: getSelection().toString(), noBox: !document.querySelector(${Q("[data-block] textarea")}) }; })()`);
        const drew = await shot(`${base}-link`, { link: after.box }, { selected: after.selected, noBox: after.noBox });
        held(`${base}-link`, after.selected === WORD, `the new link's words are not selected (${J(after.selected)})`);
        held(`${base}-link`, apart(drew.link.ground, ON_PAPER) <= 3, `the new link stands on ${drew.link.ground}, not the blue ${ON_PAPER}`);
        held(`${base}-link`, drew.link.counts.link > 20, `the new link is not a link's blue (${drew.link.counts.link} pixels of it)`);
        await app.run(`(getSelection().removeAllRanges(), true)`);
      });

      // (d) A table cell's box, its word selected.
      await step(`${base}-cell`, async () => {
        const has = await app.run(`!!document.querySelector(${Q(".dlv-doc-table td.is-editable")})`);
        if (!has) {
          console.log(`# ${base}-cell: no cell that may be written; left out`);
          return;
        }
        await click(Q(".dlv-doc-table td.is-editable"));
        await until(`!!document.querySelector(${Q(".dlv-office-cell-edit")})`);
        const cell = await app.run(`(() => {
          const t = document.querySelector(${Q(".dlv-office-cell-edit")});
          t.focus();
          t.select();
          const r = t.getBoundingClientRect();
          const s = getComputedStyle(t);
          return { ground: getComputedStyle(t, "::selection").backgroundColor, value: t.value, row: { x: r.left + parseFloat(s.paddingLeft), y: r.top + r.height / 2 - 7, w: 36, h: 14 } };
        })()`);
        const drew = await shot(`${base}-cell`, { row: cell.row }, { ground: cell.ground, value: cell.value });
        held(`${base}-cell`, cell.ground === SELECT, `a selection in a cell's box computes ${cell.ground}`);
        if (cell.value) held(`${base}-cell`, apart(drew.row.ground, ON_BOX) <= 3, `in a cell's box the word stands on ${drew.row.ground}, not the blue ${ON_BOX}`);
        await key("Escape", "Escape", 27);
        await sleep(200);
      });
    }
  }
} catch (e) {
  faults.push(String(e?.stack ?? e));
} finally {
  await app.close();
}
writeFileSync(join(out, "facts.json"), J({ dist: DIST || "dist", facts, faults }, null, 2));
console.log(`docs-paper-selection-shots: ${facts.length} pictures, ${faults.length} faults${DIST ? " (another build: nothing held against it)" : ""}`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length ? 1 : 0);
