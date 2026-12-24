// Track 3B-Link: the owner's sign-off pictures, taken in the running app (its shell, its routes, a real hub), never a
// mock-up. A Word file with a link to an address, opened as a deliverable on a desktop (1440×900, a mouse), a tablet
// upright (834×1194) and a phone (390×844), under a finger on both, Dark and Light:
//
//   - `link`: the caret in the link, ⌘K (Ctrl+K): the Link panel in its Edit state, the address there, Open and Remove.
//   - `palette`: Highlight colour open from the strip, a swatch aimed at by the keyboard (`data-highlighted`).
//
// Beside each, measured (`docs-links-facts.json`): no sideways scroll, the panel inside the screen, a finger's 44px for
// every target under a coarse pointer, and the aimed-at swatch's ground told apart from the menu's own (Dark and Light).
// Exits 1 on any fault.
//
//   CHROME=… node test/docs-links-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "docs-links-shots");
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

/** The file: a title, a paragraph whose "Gulf report" links to an address (the engine's own op), a closing line. */
async function linkedDoc() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  let b = glue.create_blank("docx");
  b = glue.apply_operations(b, J([{ op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: "Regional review" }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 0, text: LINE }]));
  b = glue.apply_operations(b, J([{ op: "docx_insert_paragraph_after", block_index: 1, text: "The Levant held its line." }]));
  const at = LINE.indexOf(LINKED);
  b = glue.apply_operations(b, J([{ op: "docx_set_hyperlink", block_index: 1, start: at, end: at + LINKED.length, expect_text: LINKED, url: URL }]));
  return Buffer.from(b);
}

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
const faults = [];
try {
  const bytes = await linkedDoc();
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Docs links ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  const until = (expr, ms = 15_000) => app.until(expr, ms);
  const key = (k, code, vk, modifiers = 0) =>
    app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
  const click = async (sel) => {
    const c = await app.run(`(() => { const e = document.querySelector(${sel}); if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
    if (!c) throw new Error(`${sel} is not on screen`);
    for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  };
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const measure = (extra) =>
    app.run(`(() => {
      const coarse = matchMedia("(pointer: coarse)").matches;
      const panel = document.querySelector(${Q(".dlv-doclink")});
      const box = panel?.getBoundingClientRect();
      const small = coarse && panel ? [...panel.querySelectorAll("button,input")].filter((e) => e.getClientRects().length > 0).filter((e) => { const r = e.getBoundingClientRect(); return r.height < 43.5 || (e.tagName === "BUTTON" && r.width < 43.5); }).map((e) => e.getAttribute("aria-label") ?? e.textContent.trim()) : [];
      return { coarse, overflowX: document.documentElement.scrollWidth > innerWidth + 1, panelInside: box ? box.left >= -0.5 && box.right <= innerWidth + 0.5 : null, small, ...${extra} };
    })()`);
  const shot = async (name, said) => {
    await settled();
    await sleep(250);
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    facts.push({ name, ...said });
    console.log(`SHOT ${name} ${J(said)}`);
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      const id = registerKept(app.hub, { project, thread, name: `Regional Review (${device.name} ${theme}).docx`, mime: DOCX, bytes });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
      await until(`[...document.querySelectorAll(${Q('[data-block="1"] .dlv-doc-link')})].some((e) => e.dataset.link === ${J(URL)})`, 30_000);
      await sleep(400);
      const base = `docs-links-${device.name}-${theme}`;

      // (a) The caret in the link, Ctrl+K: the panel in its Edit state.
      await click(Q('[data-block="1"] [data-text]'));
      await until(`!!document.querySelector(${Q('[data-block="1"] textarea')})`);
      const at = LINE.indexOf(LINKED) + 3;
      await app.run(`(() => { const t = document.querySelector(${Q('[data-block="1"] textarea')}); t.focus(); t.setSelectionRange(${at}, ${at}); return true; })()`);
      await key("k", "KeyK", 75, 2);
      await until(`document.querySelector(${Q('.dlv-doclink input[aria-label="Link address"]')})?.value === ${J(URL)}`);
      await app.run(`(document.activeElement?.blur?.(), true)`);
      await until(`[...(CSS.highlights.get("dlv-doclink-target") ?? [])][0]?.toString() === ${J(LINKED)}`);
      const link = await measure(`{ edit: !!document.querySelector(${Q(".dlv-doclink-remove")}), open: document.querySelector(${Q('.dlv-doclink [aria-label="Open link"]')})?.disabled === false, whole: (() => { const f = document.querySelector(${Q('.dlv-doclink input[aria-label="Link address"]')}); return f.scrollWidth <= f.clientWidth + 1; })(), painted: [...(CSS.highlights.get("dlv-doclink-target") ?? [])][0]?.toString() ?? null }`);
      await shot(`${base}-link`, link);
      if (!link.edit || !link.open) faults.push(`${base}-link: the Edit state (Remove, Open) missing`);
      if (!link.whole) faults.push(`${base}-link: the address is cut short`);
      if (link.painted !== LINKED) faults.push(`${base}-link: the linked words not painted (${link.painted})`);
      await app.run(`(document.querySelector(${Q('.dlv-doclink input[aria-label="Link address"]')}).focus(), true)`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${Q(".dlv-doclink")})`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${Q('[data-block="1"] textarea')})`);

      // (b) Highlight colour from the strip, the words "Gulf report" chosen; a swatch aimed at by the keys.
      await click(Q('[data-block="1"] [data-text]'));
      await until(`!!document.querySelector(${Q('[data-block="1"] textarea')})`);
      const from = LINE.indexOf(LINKED);
      await app.run(`(() => { const t = document.querySelector(${Q('[data-block="1"] textarea')}); t.focus(); t.setSelectionRange(${from}, ${from + LINKED.length}); t.dispatchEvent(new Event("select")); return true; })()`);
      await click(Q(".dlv-docs-highlight"));
      await until(`!!document.querySelector(".dlv-docs-hlpalette .dlv-docs-swatch")`);
      // A menu's keys aim at its items in order (ArrowDown); a grid of swatches may also take ArrowRight.
      for (let i = 0; i < 3; i++) await key("ArrowDown", "ArrowDown", 40);
      const aimed = `!!document.querySelector(".dlv-docs-hlpalette .dlv-docs-swatch[data-highlighted]")`;
      if (!(await app.run(aimed))) for (let i = 0; i < 3; i++) await key("ArrowRight", "ArrowRight", 39);
      if (!(await app.run(aimed))) {
        // The keys may not be in the menu (opened by a press): the pointer rests on the fourth swatch instead.
        const c = await app.run(`(() => { const e = document.querySelectorAll(".dlv-docs-hlpalette .dlv-docs-swatch")[3]; const r = e?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
        if (c) for (const dx of [-3, 0]) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + dx, y: c.y, button: "none", buttons: 0 });
      }
      await until(aimed);
      const palette = await measure(`(() => {
        const sw = document.querySelector(".dlv-docs-hlpalette .dlv-docs-swatch[data-highlighted]");
        const menu = document.querySelector(".dlv-docs-hlpalette");
        const swatch = getComputedStyle(sw).backgroundColor;
        const ground = getComputedStyle(menu).backgroundColor;
        const none = document.querySelector(".dlv-docs-hlpalette .dlv-docs-swatch.is-none");
        return { swatch, ground, apart: swatch !== ground && swatch !== "rgba(0, 0, 0, 0)", aimed: sw.getAttribute("aria-label"), noneStruck: none ? getComputedStyle(none, "::after").transform !== "none" : null };
      })()`);
      await shot(`${base}-palette`, palette);
      if (!palette.apart) faults.push(`${base}-palette: the aimed-at swatch (${palette.swatch}) reads as the menu (${palette.ground})`);
      if (palette.noneStruck === false) faults.push(`${base}-palette: None not struck`);
      await key("Escape", "Escape", 27);
      await sleep(200);
      await key("Escape", "Escape", 27);

      // (c) Desktop Dark and Phone Light: "Levant" linked (Ctrl+K, a bare address, Enter), drawn as a link at once.
      if ((device.name === "desktop" && theme === "dark") || (device.name === "phone" && theme === "light")) {
        await until(`!document.querySelector(".dlv-docs-hlpalette")`).catch(() => {});
        await click(Q('[data-block="2"] [data-text]'));
        await until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`);
        await app.run(`(() => { const t = document.querySelector(${Q('[data-block="2"] textarea')}); t.focus(); t.setSelectionRange(4, 10); return true; })()`);
        await key("k", "KeyK", 75, 2);
        await until(`document.activeElement === document.querySelector(${Q('.dlv-doclink input[aria-label="Link address"]')})`);
        await app.send("Input.insertText", { text: "pill.dev/levant" });
        await key("Enter", "Enter", 13);
        await until(`!document.querySelector(${Q(".dlv-doclink")}) && [...document.querySelectorAll(${Q('[data-block="2"] .dlv-doc-link')})].some((e) => e.textContent === "Levant" && e.dataset.link === "https://pill.dev/levant")`);
        await app.run(`(getSelection()?.removeAllRanges(), document.activeElement?.blur?.(), true)`);
        const applied = await measure(`{ drawn: getComputedStyle(document.querySelector(${Q('[data-block="2"] .dlv-doc-link')})).color, box: !!document.querySelector(${Q('[data-block="2"] textarea')}) }`);
        await shot(`${base}-applied`, applied);
        if (applied.box) faults.push(`${base}-applied: a box over the new link`);
      }
    }
  }
  for (const f of facts) {
    if (f.overflowX) faults.push(`${f.name}: scrolls sideways`);
    if (f.panelInside === false) faults.push(`${f.name}: the panel runs off the screen`);
    if ((f.small ?? []).length) faults.push(`${f.name}: under a finger's size: ${f.small.join(", ")}`);
  }
} catch (e) {
  faults.push(String(e?.stack ?? e));
} finally {
  await app.close();
}
writeFileSync(join(out, "docs-links-facts.json"), J({ facts, faults }, null, 2));
console.log(`docs-links-shots: ${facts.length} pictures, ${faults.length} faults`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length || facts.length !== 14 ? 1 : 0);
