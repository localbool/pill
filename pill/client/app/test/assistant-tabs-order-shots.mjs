// Pictures for the Layer 3 visual audit of board waves/active #19679 (itm_01MA03YAQVHBDX879QMHDNZKQ5): the Assistant
// opened at a bare `#/assistant` (the sidebar's and the dock's address), on its stand-in with contacts, channels and
// three requests waiting. Its tabs read Approved (chosen, where it opens), Channels and routines ("Channels" on a
// phone), then Requests with its count. At a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844
// with a finger, in Ink (dark) and Paper (light). Each picture's page is read for the order, the chosen tab, the
// count and sideways overflow: anything found is noted in notes.json and the script exits 1. Beside each PNG, a compact
// WebP of the same frame at one CSS pixel a pixel (`webp/`), small enough to hand off from a sandbox that keeps only
// its job's printed output. `SHOTS_DEVICES=desktop,phone` takes only those.
// CHROME=… node test/assistant-tabs-order-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "assistant-tabs-order-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

/** Each tab's name as it is read (the phone's short form, drawn for the eye, left out). */
const TAB_NAMES = `[...document.querySelectorAll('.asx .atabs [data-slot=tabs-tab]')].map((t) => { const c = t.cloneNode(true); c.querySelectorAll('[aria-hidden=true]').forEach((e) => e.remove()); return c.textContent.trim().replace(/\\s+/g, ' '); })`;
/** Each tab's words as drawn. */
const TAB_SHOWN = `[...document.querySelectorAll('.asx .atabs [data-slot=tabs-tab]')].map((t) => t.innerText.trim().replace(/\\s+/g, ' '))`;
const CHOSEN = `[...document.querySelectorAll('.asx .atabs [data-slot=tabs-tab]')].findIndex((t) => t.getAttribute('aria-selected') === 'true')`;
const OVERFLOW = `(() => { const d = document.documentElement; const bad = []; if (d.scrollWidth > innerWidth + 1) bad.push('page ' + d.scrollWidth + '>' + innerWidth); const tabs = document.querySelector('.asx .atabs'); if (tabs && tabs.scrollWidth > tabs.clientWidth + 1) bad.push('tabs ' + tabs.scrollWidth + '>' + tabs.clientWidth); for (const t of document.querySelectorAll('.asx .atabs [data-slot=tabs-tab]')) { const r = t.getBoundingClientRect(); if (r.right > innerWidth + 1 || r.left < -1) bad.push('tab off screen: ' + t.textContent.trim()); } return bad; })()`;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-assistant.png`;
      try {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        await app.run(`__pill.assistant.fixture({})`);
        // The sidebar's and the dock's own address: no tab named.
        await app.run(`(location.hash = '#/assistant', true)`);
        await app.until(`!!document.querySelector('.asx .atabs') && !!document.querySelector('.asx .alp')`, 20_000);
        // Side by side (not stacked: the pane 832px or wider), Approved's first contact opens beside the list; stacked
        // (the phone, and an iPad's 834 beside the sidebar), the list alone.
        if (!(await app.run(`document.querySelector('main.asx').classList.contains('astk')`))) await app.until(`!!document.querySelector('.asx .adp .adh')`, 20_000).catch(() => notes.push(`${file}: nothing opened beside the list`));
        await wait(900);
        await app.shot(join(out, file));
        const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
        writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
        const names = await app.run(TAB_NAMES);
        const shown = await app.run(TAB_SHOWN);
        const found = (await app.run(OVERFLOW)).map((x) => `overflow: ${x}`);
        if (J(names) !== J(["Approved", "Channels and routines", "Requests, 3 waiting"])) found.push(`order read: ${J(names)}`);
        if (await app.run(CHOSEN) !== 0) found.push(`chosen tab: ${await app.run(CHOSEN)}`);
        if ((await app.run("location.hash")) !== "#/assistant") found.push(`address: ${await app.run("location.hash")}`);
        if ((await app.run(`document.querySelector('.asx .alp')?.getAttribute('aria-label')`)) !== "Approved contacts") found.push("the list is not Approved's");
        screens.push({ file, hash: await app.run("location.hash"), names, shown, found });
        if (found.length) notes.push(`${file}: ${found.join("; ")}`);
      } catch (e) {
        notes.push(`${file}: ${String(e?.message ?? e).slice(0, 240)}`);
        await app.shot(join(out, file)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), JSON.stringify({ notes, screens }, null, 2));
console.log(JSON.stringify({ notes, screens }, null, 2));
process.exit(notes.length ? 1 : 0);
