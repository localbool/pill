// The Office suite's menu bar: pictures for the visual audit and the owner's sign-off, with each bar measured beside
// them (`office-menu-bars-probe.mjs`, in `facts.json`). The File Format Showcase on the demo hub: the workbook, the
// document and the deck; Dark and Light.
//
//   - A desktop (1440×900, a mouse): the bar at rest, a pointer resting on Edit, File open, and the keyboard on Edit.
//   - A tablet upright (834×1194) and a phone (390×844), under a finger: the bar is folded into the strip's Menus
//     button, so the file as it opens, Menus open, and File inside it.
//   - The document's Insert › Table picker from its tool in the strip, a size aimed at: by the pointer on the desktop,
//     by the keys of a keyboard on the tablet and the phone (a row down, a column across, as a grid's arrows move).
//
//   CHROME=… node test/office-menu-bars-shots.mjs <folder>
//   OFFICE_BARS_DIST=<a built app>          (another build's look: before and after)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { device } from "./minimal-chrome-probe.mjs";
import { BAR, BARS, MAIN, MENU, PICKER } from "./office-menu-bars-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "office-menu-bars-shots");
mkdirSync(out, { recursive: true });
const DIST = process.env.OFFICE_BARS_DIST ? resolve(process.env.OFFICE_BARS_DIST) : "";
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

const app = await openApp({ width: 1440, height: 900, hover: true, ...(DIST ? { dist: DIST } : {}) });
const facts = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);
  const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
  const key = (k, vk) => app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: vk }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk }));
  const tap = async (x, y) => {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await sleep(50);
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const menuOpen = `[...document.querySelectorAll("[role=menu]")].some((m) => m.getClientRects().length > 0)`;
  /** The middle of what `find` (a page expression) gives, brought into view first: a strip scrolls sideways on a phone. */
  const middle = (find) => app.run(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  const item = (words) => `[...document.querySelectorAll("[role=menu] [role^=menuitem]")].find((x) => x.getClientRects().length > 0 && x.textContent.trim() === ${J(words)})`;
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const shot = async (file, said, clip) => {
    await settled();
    const g = await app.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    facts.push({ file, ...said });
    console.log(`SHOT ${file}${said.missing ? ` (missing: ${said.missing})` : ""}`);
  };
  const open = async (b, ready) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector(${J(MAIN)})`, 15_000).catch(() => {});
    await sleep(650);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[b.kind].deliverable)} } })`);
    await app.until(`!!document.querySelector(${J(`${MAIN} ${ready}`)})`, 45_000);
    await sleep(1400);
  };
  const close = async () => {
    for (let i = 0; i < 3 && (await app.run(menuOpen)); i++) {
      await key("Escape", 27);
      await sleep(300);
    }
    await app.run(`(document.activeElement?.blur?.(), true)`);
  };

  for (const d of DEVICES) {
    await device(app, d, 0);
    for (const mode of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(600);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(400);
      for (const b of BARS) {
        const name = (view) => `${view}-${b.kind}-${d.name}-${mode}.png`;
        const about = { editor: b.name, device: d.name, mode };
        try {
          if (!d.touch) {
            await open(b, `${b.bar} ${b.word}`);
            await mouse("mouseMoved", 1200, 700);
            await sleep(200);
            const s = await app.run(`(() => { const r = document.querySelector(${J(MAIN)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width) }; })()`);
            const strip = { x: s.x, y: s.y, width: Math.min(s.width, 1000), height: 150 };
            const rest = await app.run(BAR(b));
            await shot(name("rest"), { ...about, view: "rest", bar: rest }, strip);
            const [file, edit] = rest.at;
            await mouse("mouseMoved", edit.x, edit.y);
            await sleep(300);
            await shot(name("pointer"), { ...about, view: "pointer", bar: await app.run(BAR(b)) }, strip);
            await mouse("mouseMoved", file.x, file.y);
            await mouse("mousePressed", file.x, file.y);
            await mouse("mouseReleased", file.x, file.y);
            await app.until(menuOpen, 8_000);
            await mouse("mouseMoved", 1200, 700);
            await sleep(500);
            await shot(name("open"), { ...about, view: "open", bar: await app.run(BAR(b)), menu: await app.run(MENU) }, { x: s.x, y: s.y, width: Math.min(s.width, 640), height: 400 });
            await key("Escape", 27);
            await app.until(`!${menuOpen}`, 8_000).catch(() => {});
            await key("ArrowRight", 39);
            await sleep(300);
            await shot(name("keys"), { ...about, view: "keys", bar: await app.run(BAR(b)) }, strip);
          } else {
            await open(b, b.menus);
            const folded = await app.run(`(() => { const s = document.querySelector(${J(MAIN)}); const shown = (e) => !!e && e.getClientRects().length > 0; return { bar: shown(s.querySelector(${J(b.bar)})), menus: shown(s.querySelector(${J(b.menus)})), coarse: matchMedia("(pointer: coarse)").matches, view: [innerWidth, innerHeight] }; })()`);
            await shot(name("file"), { ...about, view: "file", folded });
            const at = await middle(`document.querySelector(${J(`${MAIN} ${b.menus}`)})`);
            if (!at) throw new Error(`no Menus button (${J(folded)})`);
            await tap(at.x, at.y);
            await app.until(menuOpen, 5_000).catch(() => app.run(`(document.querySelector(${J(`${MAIN} ${b.menus}`)}).click(), true)`));
            await app.until(menuOpen, 5_000);
            await sleep(700);
            const pressed = await app.run(`(() => { const e = document.querySelector(${J(`${MAIN} ${b.menus}`)}); const c = getComputedStyle(e); return { open: e.getAttribute("aria-expanded"), fill: c.backgroundColor, ring: c.boxShadow }; })()`);
            await shot(name("menus"), { ...about, view: "menus", pressed, menu: await app.run(MENU) });
            const fileAt = await middle(item("File"));
            if (!fileAt) throw new Error("no File in Menus");
            // Inside File the list of menus is gone (Edit is not an item); a tap the page did not take is pressed instead.
            const inside = `${menuOpen} && !(${item("Edit")})`;
            await tap(fileAt.x, fileAt.y);
            await app.until(inside, 5_000).catch(async () => {
              await app.run(`((${item("File")})?.click(), true)`);
              await app.until(inside, 5_000);
            });
            await sleep(700);
            await shot(name("menus-file"), { ...about, view: "menus-file", menu: await app.run(MENU) });
          }
        } catch (e) {
          await shot(name("missing"), { ...about, view: "missing", missing: String(e?.message ?? e).slice(0, 240) }).catch(() => {});
        }
        await close();
        if (b.kind !== "docx") continue;
        try {
          const tool = await middle(`document.querySelector(${J(`${MAIN} .dlv-office-tools [aria-label="Insert table"]`)})`);
          if (!tool) throw new Error("no Insert table tool");
          if (d.touch) await tap(tool.x, tool.y);
          else {
            await mouse("mouseMoved", tool.x, tool.y);
            await mouse("mousePressed", tool.x, tool.y);
            await mouse("mouseReleased", tool.x, tool.y);
          }
          await app.until(menuOpen, 5_000).catch(() => app.run(`(document.querySelector(${J(`${MAIN} .dlv-office-tools [aria-label="Insert table"]`)}).click(), true)`));
          await app.until(`!!(${PICKER})`, 5_000);
          await sleep(500);
          if (d.touch) {
            // The keys as a grid's: onto 1 × 1, down two rows, right three columns, to the 3 × 4 the pointer aims at.
            for (const [k, vk] of [["ArrowDown", 40], ["ArrowDown", 40], ["ArrowDown", 40], ["ArrowRight", 39], ["ArrowRight", 39], ["ArrowRight", 39]]) {
              await key(k, vk);
              await sleep(120);
            }
          } else {
            const cell = await middle(`document.querySelector('.dlv-docs-tcell[aria-label="Table 3 × 4"]')`);
            await mouse("mouseMoved", cell.x, cell.y);
          }
          await sleep(350);
          const picker = await app.run(PICKER);
          const view = await app.run(`[innerWidth, innerHeight]`);
          const x = Math.max(0, picker.box.x - 24), y = Math.max(0, picker.box.y - 64);
          await shot(name("table-picker"), { ...about, view: "table-picker", picker }, { x, y, width: Math.min(view[0] - x, picker.box.width + 48), height: Math.min(view[1] - y, picker.box.height + 128) });
        } catch (e) {
          await shot(name("table-picker-missing"), { ...about, view: "table-picker", missing: String(e?.message ?? e).slice(0, 240) }).catch(() => {});
        }
        await close();
      }
    }
  }
} finally {
  writeFileSync(join(out, "facts.json"), JSON.stringify(facts, null, 1));
  await app.close();
}
console.log(`FACTS ${facts.length} pictures, ${facts.filter((f) => f.missing).length} missing`);
