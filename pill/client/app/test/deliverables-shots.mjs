// Pictures of the Deliverable Surface where it is shown, for looking at by eye (the 4-layer UI gate's layer 3): the
// Side Panel beside its thread with Notes open, Expanded, Compare, the Files reader, an ask's pin and Notice Focus, on
// a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light.
// The demo hub is seeded with a workbook deliverable (deliverables-seed.mjs). Not a test: a surface that does not open
// is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… node test/deliverables-shots.mjs <folder>
//
// Writes <surface>-<device>-<mode>.png (surface: side-panel, expanded, compare, files-reader, ask-pin, notice-focus;
// device: desktop, tablet, phone; mode: dark, light) and manifest.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
// What the page says (console errors, uncaught exceptions) goes in each picture's facts: a blank canvas says why.
await app.listen();
try {
  const w = seedDeliverables(app.hub);
  console.log(`seeded ${J(w)}`);
  await sleep(500);

  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const openNotes = async () => {
    const open = await app.run(`document.querySelector("section.dlv:not([data-placement=inline])")?.dataset.notes === "open"`).catch(() => false);
    if (!open) await app.run(`document.querySelector("section.dlv:not([data-placement=inline]) .dlv-notes-btn")?.click()`).catch(() => {});
    await sleep(400);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };

  const SURFACES = [
    {
      name: "side-panel",
      async open() {
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.deliverable}"]`;
        if (!(await wait(card))) return "no card in the thread";
        // The thread measures its host before a card knows it has room beside it. The crop opens the file beside the
        // thread; the card's button reads Review while a proposal waits, which opens Compare.
        await sleep(1000);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
        if (!(await wait("section.dlv:not([data-placement=inline])"))) return "the file did not open from its card";
        await sleep(800);
        await openNotes();
        const placement = await app.run(`document.querySelector("section.dlv:not([data-placement=inline])")?.dataset.placement`);
        // Under 900px of thread host (the tablet) a card opens the file Expanded (2.4); on the phone, Full screen.
        return placement === "panel" || placement === "mobile" || placement === "fullpage" ? null : `the card opened it ${placement}, not beside the thread`;
      },
    },
    {
      name: "expanded",
      async open() {
        await go({ kind: "deliverable", id: w.deliverable });
        if (!(await wait("section.dlv:not([data-placement=inline])"))) return "no surface";
        await wait("section.dlv:not([data-placement=inline]) .dlv-grid", 15_000);
        await sleep(600);
        return null;
      },
    },
    {
      name: "compare",
      async open() {
        await go({ kind: "deliverable", id: w.deliverable, view: "compare" });
        if (!(await wait("section.dlv[data-placement=compare]"))) return "no Compare";
        if (!(await wait("section.dlv .dlv-compare"))) return "Compare drew one side only";
        // Both revisions read and drawn (a workbook's cells), or a beat for kinds that draw no cells.
        await app.until(`[...document.querySelectorAll("section.dlv .dlv-compare .dlv-side")].filter((d) => [...d.querySelectorAll(".dlv-grid td")].some((c) => c.textContent.trim())).length >= 1`, 15_000).catch(() => null);
        await sleep(900);
        return null;
      },
    },
    {
      name: "files-reader",
      async open() {
        if (!w.node) return "no machine to read from";
        await go({ kind: "files", node: w.node, path: w.filePath }, null);
        if (!(await wait("section.dlv:not([data-placement=inline])"))) return "the reader did not open the file";
        await sleep(900);
        return null;
      },
    },
    {
      name: "ask-pin",
      async open() {
        if (!w.ask) return "no ask was raised";
        await go({ kind: "needs", ask: w.ask });
        if (!(await wait("section.dlv:not([data-placement=inline])"))) return "the ask shows no pinned file";
        await sleep(900);
        return null;
      },
    },
    {
      name: "notice-focus",
      async open() {
        if (!w.notice) return "no notice was posted";
        await go({ kind: "needs", notice: w.notice });
        if (!(await wait("section.dlv:not([data-placement=inline])"))) return "Notice Focus shows no file";
        await sleep(900);
        return null;
      },
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        // The file in view (an ask's pin and Notice Focus sit under words), then said if it was drawn with no room.
        await app.run(`document.querySelector("section.dlv:not([data-placement=inline])")?.scrollIntoView({ block: "nearest" })`).catch(() => {});
        await sleep(200);
        const facts = await app
          .run(`(() => { const s = document.querySelector("section.dlv:not([data-placement=inline])"); if (!s) return null; const r = s.getBoundingClientRect(); return { placement: s.dataset.placement, context: s.dataset.context, notes: s.dataset.notes, w: Math.round(r.width), h: Math.round(r.height), alerts: [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 120)) }; })()`)
          .catch(() => null);
        if (!missing && facts && (facts.w < 200 || facts.h < 120)) missing = `the surface is drawn ${facts.w} by ${facts.h}`;
        // Each side's file as drawn (a workbook's filled cells, a state line), and what the page said since the last one.
        if (facts) {
          facts.sides = await app
            .run(`[...document.querySelectorAll("section.dlv:not([data-placement=inline]) .dlv-side")].map((d) => ({ side: d.dataset.side, shown: getComputedStyle(d).display !== "none", w: Math.round(d.getBoundingClientRect().width), filled: [...d.querySelectorAll(".dlv-grid td")].filter((c) => c.textContent.trim()).length, cells: d.querySelectorAll(".dlv-grid td").length, states: [...d.querySelectorAll(".dlv-state, .dlv-notice")].map((x) => x.textContent.trim().slice(0, 160)) }))`)
            .catch(() => null);
          facts.said = app.said.splice(0).filter((x) => x.level === "error" || x.level === "warning").slice(-8).map((x) => x.text.slice(0, 300));
        }
        await app.shot(join(out, file));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
        // Back to a calm place before the next surface (a full screen or an overlay would cover it).
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
