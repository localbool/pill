// Find in file routed to the Office editors' own Find (`itm_01MAARQ9FG6FQDGVHZQ69C9XSP`): pictures of the real app for
// the visual audit and the owner's sign-off, on the demo hub with the File Format Showcase seeded; Dark and Light.
//
//   - A desktop (1440×900, a mouse): the document Expanded, its bar's Find pressed, the document's own Find bar open
//     (no surface field); the workbook, More › Find in file, its Find and replace panel open.
//   - A tablet upright (834×1194), under a finger: More › Find in file on the document and on the workbook, each
//     editor's own Find open (no surface row).
//   - A phone upright (390×844), under a finger: More › Find in file on the document, the workbook and the deck, a
//     search typed (`region`, `Gulf`, `launch`): the top bar is the Find (its count inside the field), the bottom bar the
//     Replace row, a workbook's formula bar given way, as a phone's Docs, Sheets and Slides draw it.
//
// Each picture's facts (every Find bar shown, the bar's Find pressed, where the keys are) go to `facts.json`; a step that
// fails still leaves a `…-missing.png` and says why there.
//
//   CHROME=… node test/deliverables-office-find-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-office-find-shots");
mkdirSync(out, { recursive: true });
const MAIN = "section.dlv:not([data-placement=inline])";
const DOCFIND = ".dlv-docfind:not(.dlv-doclink):not(.dlv-mfind-foot)";
const READY = { docx: ".dlv-office-docwrap .dlv-docs-head", xlsx: ".dlv-grid td", pptx: ".dlv-office-deck .dlv-od-slide" };
const BAR = { docx: DOCFIND, xlsx: ".dlv-ss-find:not(.dlv-mfind-foot)", pptx: ".dlv-sp-find:not(.dlv-mfind-foot)" };
/** What a phone's shots search for: words the showcase's files hold. */
const QUERY = { docx: "region", xlsx: "Gulf", pptx: "launch" };
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const STATE = `(() => {
  const shown = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length > 0).length;
  const s = document.querySelector(${J(MAIN)});
  const a = document.activeElement;
  return {
    placement: s?.dataset.placement ?? null,
    generic: shown(${J(`${MAIN} .dlv-find`)}),
    doc: shown(${J(DOCFIND)}),
    sheet: shown(${J(BAR.xlsx)}),
    deck: shown(${J(BAR.pptx)}),
    phoneTop: shown(${J(`${MAIN} .dlv-bar-find .dlv-mfind-top`)}) > 0,
    phoneFoot: shown(${J(`${MAIN} .dlv-bottom-find .dlv-mfind-foot`)}) > 0,
    count: s?.querySelector(".dlv-mfind-n, .dlv-docfind-count, .dlv-ss-find-n, .dlv-sp-find-n")?.textContent.trim() ?? null,
    pressed: s?.querySelector(".dlv-find-btn")?.getAttribute("aria-pressed") ?? null,
    focus: !a || a === document.body ? "body" : (a.className || a.tagName).toString().slice(0, 80),
    coarse: matchMedia("(pointer: coarse)").matches,
    paper: document.documentElement.dataset.theme ?? null,
    view: [innerWidth, innerHeight],
  };
})()`;

const app = await openApp({ width: 1440, height: 900, hover: true });
const facts = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);
  let d = DEVICES[0];
  const mouse = (type, x, y) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
  const key = (k, vk) => app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: vk }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk }));
  const middle = (find) => app.run(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ inline: "nearest", block: "nearest" }); const r = e.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  const press = async (find) => {
    const at = await middle(find);
    if (!at) throw new Error(`not drawn: ${find}`);
    if (d.touch) {
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y, id: 1 }] });
      await sleep(50);
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await mouse("mouseMoved", at.x, at.y);
      await mouse("mousePressed", at.x, at.y);
      await mouse("mouseReleased", at.x, at.y);
    }
  };
  const menuOpen = `[...document.querySelectorAll("[role=menu]")].some((m) => m.getClientRects().length > 0)`;
  const item = (words) => `[...document.querySelectorAll("[role=menu] [role^=menuitem]")].find((x) => x.getClientRects().length > 0 && x.textContent.trim() === ${J(words)})`;
  const moreFind = async () => {
    const more = `document.querySelector(${J(`${MAIN} [aria-label="More"]`)})`;
    await press(more);
    await app.until(menuOpen, 5_000).catch(() => app.run(`(${more}.click(), true)`));
    await app.until(`!!(${item("Find in file")})`, 5_000);
    await sleep(300);
    await press(item("Find in file"));
    await app.until(`!(${menuOpen})`, 5_000).catch(async () => {
      await app.run(`((${item("Find in file")})?.click(), true)`);
      await app.until(`!(${menuOpen})`, 5_000);
    });
  };
  const settled = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
  const shot = async (file, said) => {
    await settled();
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    facts.push({ file, ...said, state: await app.run(STATE).catch(() => null) });
    console.log(`SHOT ${file}${said.missing ? ` (missing: ${said.missing})` : ""}`);
  };
  const open = async (kind) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector(${J(MAIN)})`, 15_000).catch(() => {});
    await sleep(650);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[kind].deliverable)} } })`);
    await app.until(`!!document.querySelector(${J(`${MAIN} ${READY[kind]}`)})`, 45_000);
    await sleep(1400);
  };
  const close = async () => {
    for (let i = 0; i < 3 && (await app.run(`${menuOpen} || !!document.querySelector(${J(`${DOCFIND}, ${BAR.xlsx}, ${BAR.pptx}, ${MAIN} .dlv-find`)})`)); i++) {
      await key("Escape", 27);
      await sleep(300);
    }
    await app.run(`(document.activeElement?.blur?.(), true)`);
  };

  for (const dev of DEVICES) {
    d = dev;
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await sleep(300);
    for (const mode of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(600);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(400);
      for (const kind of d.name === "phone" ? ["docx", "xlsx", "pptx"] : ["docx", "xlsx"]) {
        const via = kind === "docx" && !d.touch ? "bar-find" : "more-find";
        const name = `${kind}-${via}-${d.name}-${mode}.png`;
        const about = { kind, via, device: d.name, mode };
        try {
          await open(kind);
          if (via === "bar-find") await press(`document.querySelector(${J(`${MAIN} .dlv-find-btn`)})`);
          else await moreFind();
          await app.until(`!!document.querySelector(${J(BAR[kind])})`, 8_000);
          await sleep(500);
          if (d.name === "phone") {
            // A search typed, so the picture shows the Find at work: the count in the field, the matches marked.
            await app.send("Input.insertText", { text: QUERY[kind] });
            if (kind === "xlsx") await key("Enter", 13);
            await app.until(`/\\d/.test(document.querySelector(${J(`${MAIN} .dlv-bar-find .dlv-mfind-n`)})?.textContent ?? "")`, 15_000);
          }
          await sleep(700);
          if (!d.touch) await mouse("mouseMoved", d.width - 40, d.height - 40);
          await shot(name, about);
        } catch (e) {
          await shot(name.replace(/\.png$/, "-missing.png"), { ...about, missing: String(e?.message ?? e).slice(0, 240) }).catch(() => {});
        }
        await close();
      }
    }
  }
} finally {
  writeFileSync(join(out, "facts.json"), JSON.stringify(facts, null, 1));
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
  await app.close();
}
const missing = facts.filter((f) => f.missing).length;
const doubled = facts.filter((f) => f.state && f.state.generic > 0).length;
// Every picture's facts read (a phone's too): one that could not be read is a failure, never a pass unseen.
const unread = facts.filter((f) => !f.missing && !f.state).length;
const flat = facts.filter((f) => f.device === "phone" && (f.state?.phoneTop !== true || f.state?.phoneFoot !== true)).length;
console.log(`FACTS ${facts.length} pictures, ${missing} missing, ${unread} unread, ${doubled} with the surface's field open, ${flat} phone pictures without the top bar Find and the Replace row`);
if (missing || unread || doubled || flat) process.exitCode = 1;
