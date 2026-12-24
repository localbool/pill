// Iter 1.6 · Canvas first: pictures for the Step 3 visual audit, with what changed measured beside each
// (`canvas-focus-probe.mjs` PROBE16, in `audit.json`). The File Format Showcase on the demo hub; a desktop (1440×900),
// an iPad on its side (1180×820) and upright (834×1194) and a phone (390×844), the last three under a finger; Dark and
// Light. Views: the workbook's head (Rev 2) with its proposal waiting (the bar's pill), the proposal (Rev 3, its one
// strip), an older revision (Rev 1, Edit Rev 2), the document with its outline put away and shown, and the PDF.
//
//   CHROME=… node test/canvas-focus-shots.mjs <folder>     SHOTS_FORMAT=webp SHOTS_QUALITY=72 SHOTS_DSF=1

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { device } from "./minimal-chrome-probe.mjs";
import { DEVICES, PROBE16, openFile, openProposalByPill, pickRevision, showOutline } from "./canvas-focus-probe.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "canvas-focus-shots");
mkdirSync(out, { recursive: true });
const FORMAT = ["jpeg", "webp"].includes(process.env.SHOTS_FORMAT ?? "webp") ? (process.env.SHOTS_FORMAT ?? "webp") : "png";
const QUALITY = Number(process.env.SHOTS_QUALITY) || 72;
const DSF = Number(process.env.SHOTS_DSF) || 1;
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const app = await openApp({ width: 1440, height: 900 });
const audit = [];
try {
  const w = await seedShowcase(app.hub, { log: () => {} });
  await sleep(600);
  const VIEWS = [
    { name: "xlsx-rev2-pill", open: () => openFile(app, w, "xlsx") },
    { name: "xlsx-rev3-proposed", open: () => openProposalByPill(app, w) },
    {
      name: "xlsx-rev1-older",
      open: async () => {
        await openFile(app, w, "xlsx");
        await pickRevision(app, "Rev 1");
      },
    },
    { name: "docx-outline-closed", open: () => openFile(app, w, "docx") },
    {
      name: "docx-outline-open",
      open: async () => {
        await openFile(app, w, "docx");
        await showOutline(app);
      },
    },
    { name: "pdf-expanded", open: () => openFile(app, w, "pdf") },
  ];
  for (const d of DEVICES) {
    await device(app, d, DSF);
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(400);
      for (const v of VIEWS) {
        const file = `${v.name}-${d.name}-${mode.name}.${FORMAT === "jpeg" ? "jpg" : FORMAT}`;
        let missing = null;
        try {
          await v.open();
        } catch (e) {
          missing = String(e?.message ?? e).slice(0, 240);
        }
        await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`).catch(() => {});
        const facts = await app.run(PROBE16).catch(() => null);
        const g = await app.send("Page.captureScreenshot", FORMAT === "png" ? { format: "png" } : { format: FORMAT, quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        audit.push({ file, view: v.name, device: d.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""}`);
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
