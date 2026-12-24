// Iter 1.5 · Minimal Office & PDF chrome: pictures for the Step 3 visual audit, with the chrome measured beside each
// (`minimal-chrome-probe.mjs` PROBE, in `audit.json`). The File Format Showcase on the demo hub; a desktop (1440×900),
// an iPad on its side (1194×834) and upright (834×1194) and a phone (390×844), the last three under a finger; Dark and
// Light. Views: the workbook's head (Rev 2) and its proposal (Rev 3, read only), the document, the PDF read and with
// its editor on (Text box chosen), and the document and the workbook beside their thread (the Side Panel).
//
//   CHROME=… node test/minimal-chrome-shots.mjs <folder>     SHOTS_FORMAT=webp SHOTS_QUALITY=72 SHOTS_DSF=1

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { DEVICES, MAIN, PROBE, READY, device, openFile, openPdfText, openProposed } from "./minimal-chrome-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "minimal-chrome-shots");
mkdirSync(out, { recursive: true });
const FORMAT = ["jpeg", "webp"].includes(process.env.SHOTS_FORMAT ?? "webp") ? (process.env.SHOTS_FORMAT ?? "webp") : "png";
const QUALITY = Number(process.env.SHOTS_QUALITY) || 72;
const DSF = Number(process.env.SHOTS_DSF) || 1;
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const app = await openApp({ width: 1440, height: 900, scale: DSF });
const audit = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);
  /** A file opened from its card in the thread: the Side Panel where there is room for one. */
  const beside = async (key) => {
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
    const card = `.dlc[data-deliverable="${w.files[key].deliverable}"]`;
    await app.until(`!!document.querySelector(${J(card)})`, 20_000);
    await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "center" }), true)`);
    await sleep(1500);
    await app.run(`(() => { const c = document.querySelector(${J(card)}); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
    await app.until(`!!document.querySelector(${J(`${MAIN} ${READY[key]}`)})`, 30_000);
    await sleep(1200);
  };
  const VIEWS = [
    { name: "xlsx-rev2", open: () => openFile(app, w, "xlsx") },
    { name: "xlsx-rev3-viewonly", open: () => openProposed(app, w) },
    { name: "docx", open: () => openFile(app, w, "docx") },
    { name: "pdf-view", open: () => openFile(app, w, "pdf") },
    {
      name: "pdf-edit",
      open: () => openPdfText(app, w),
      after: () => app.run(`(document.querySelector(${J(`${MAIN} .pdfe-toggle`)})?.click(), true)`),
    },
    { name: "panel-docx", on: ["desktop", "ipad-land"], open: () => beside("docx") },
    { name: "panel-xlsx", on: ["desktop", "ipad-land"], open: () => beside("xlsx") },
  ];
  for (const d of DEVICES) {
    await device(app, d);
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(400);
      for (const v of VIEWS) {
        if (v.on && !v.on.includes(d.name)) continue;
        const file = `${v.name}-${d.name}-${mode.name}.${FORMAT === "jpeg" ? "jpg" : FORMAT}`;
        let missing = null;
        try {
          await v.open();
        } catch (e) {
          missing = String(e?.message ?? e).slice(0, 240);
        }
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
        const facts = await app.run(PROBE).catch(() => null);
        const g = await app.send("Page.captureScreenshot", FORMAT === "png" ? { format: "png" } : { format: FORMAT, quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        audit.push({ file, view: v.name, device: d.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""}`);
        if (v.after) await v.after().catch(() => {});
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
        await sleep(200);
      }
    }
  }
} finally {
  writeFileSync(join(out, "audit.json"), J(audit, null, 1));
  await app.close();
}
console.log(`${audit.length} pictures in ${out}; ${audit.filter((a) => a.missing).length} with something missing`);
process.exit(0);
