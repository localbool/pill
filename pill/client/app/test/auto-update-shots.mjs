// Pictures for the UI Quality Gate's look by eye of the fleet Auto-update wave (waves/active #36382): Settings >
// Updates with its Version section (Running, What's new, Release track, Auto-update) and a release found, and a
// machine's page in Places with its Work rows (no Updates row any more), at the desktop (1440x900, a mouse), a tablet
// (834x1194, a finger) and a phone (390x844, a finger), each in Ink (Dark) and Paper (Light): 12 pictures, plus Auto-update
// open on its other modes on the desktop. Every measure is said (`facts.json`); one that misses its floor is said again
// at the end and the run exits 1. Not a test of the suite.
// CHROME=… node test/auto-update-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const facts = [];
const misses = [];
const shots = [];
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}
async function shoot(app, name) {
  await wait(450);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const bytes = Buffer.from(data, "base64");
  writeFileSync(join(out, `${name}.png`), bytes);
  shots.push({ name: `${name}.png`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  console.log(`shot ${name}.png ${bytes.length} B`);
}
async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}

const UPD = `document.querySelector('.us-page .us-col[aria-label="Updates"]')`;
const VERSION = `${UPD}?.querySelector('section.us-sec[data-sec-name="Version"]')`;
const AUTO = `${UPD}?.querySelector('[data-row=auto-update]')`;
const TRACK = `${UPD}?.querySelector('[data-row=track]')`;
const sec = (name) => `document.querySelector(${J(`.us-page section[data-sec-name="${name}"]`)})`;
/** Sideways: the document's overflow, and every shown element past the viewport. */
const SIDEWAYS = `(() => {
  const vw = document.documentElement.clientWidth;
  const past = [...document.querySelectorAll('.us-page *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > vw + 0.5 && !e.closest('[style*="overflow"], .u-scroll'); }).slice(0, 5).map((e) => e.className || e.tagName);
  return { doc: document.documentElement.scrollWidth - vw, past };
})()`;
/** Version's rows: names in order, and where Release track's and Auto-update's choices end and how tall the rows are. */
const VERSION_FACTS = `(() => {
  const end = (li) => { const v = li?.querySelector('.us-row-e'); return v ? Math.round(v.getBoundingClientRect().right * 10) / 10 : null; };
  // A row's room around its words: its height less its words' block (a line that wraps makes a row taller, not roomier).
  const h = (li) => (li ? Math.round(li.getBoundingClientRect().height - li.querySelector('.us-row-t').getBoundingClientRect().height) : null);
  const lines = (li) => { const s = li?.querySelector('.us-row-s'); return s ? Math.round(s.getBoundingClientRect().height / parseFloat(getComputedStyle(s).lineHeight || "20")) : null; };
  const names = [...${VERSION}.querySelectorAll('.us-rows > li .us-row-n')].map((n) => n.textContent.trim());
  const a = ${AUTO}, t = ${TRACK};
  return { names, autoEnd: end(a), trackEnd: end(t), autoH: h(a), trackH: h(t), autoTall: a ? Math.round(a.getBoundingClientRect().height) : null, trackTall: t ? Math.round(t.getBoundingClientRect().height) : null, autoLines: lines(a), trackLines: lines(t), line: a?.querySelector('.us-row-s')?.textContent ?? null, shown: a?.querySelector('.us-pick-v')?.textContent ?? null };
})()`;

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    const studio = rows(app.hub, "node").find((n) => n.name === "Studio server");
    cmd(app.hub, "workspace.set_auto_update", { auto_update: "non_interrupting" });
    for (const m of ["ink", "paper"]) {
      const tag = (s) => `${s}-${view}-${m === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m)} && !!document.querySelector('.col, .main')`, 30_000);
      await wait(400);
      hold(tag("view"), "pointer", (await app.run(`matchMedia('(pointer: coarse)').matches`)) === finger, finger);

      // 1. Settings > Updates: a release found, the Redpill track offered so both choices draw, Auto-update under it.
      await attempt(tag("updates"), async () => {
        const at = tag("updates");
        await app.run(`__pill.fleet.fixture({ state: "available", redpill: true })`);
        await app.run(`(location.hash = '#/settings/updates', true)`);
        await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Updates' && !!${AUTO} && !!${TRACK}`, 15_000);
        await app.until(`(${AUTO})?.querySelector('.us-pick-v')?.textContent === 'Non-interrupting only'`, 10_000);
        const v = await app.run(VERSION_FACTS);
        hold(at, "Version: Running, What's new, Release track, Auto-update", J(v.names) === J(["Running", "What's new", "Release track", "Auto-update"]), v.names);
        hold(at, "Auto-update's choice ends where Release track's does (≤1.5px)", v.autoEnd !== null && Math.abs(v.autoEnd - v.trackEnd) <= 1.5, v);
        // One line each: the same row. A line that wraps grows the row past the floor one-line rows are held to, so it
        // keeps the row's own padding (8 above and below) and is never shorter than Release track's.
        if (v.autoLines === v.trackLines) hold(at, "Auto-update's row as tall as Release track's (≤1px)", Math.abs(v.autoTall - v.trackTall) <= 1, v);
        else hold(at, "Auto-update's wrapped row: never shorter than Release track's, 16+ around its words", v.autoTall >= v.trackTall && v.autoH >= 16, v);
        hold(at, "its line and choice", v.line === "Install updates that don't interrupt running threads" && v.shown === "Non-interrupting only", v);
        if (finger) {
          const tap = await app.run(`(() => { const s = ${AUTO}.querySelector('select'); const r = s.getBoundingClientRect(); const li = ${AUTO}.getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), rowW: Math.round(li.width) }; })()`);
          hold(at, "a finger's target: at least 44 tall", tap.h >= 44, tap);
        }
        const side = await app.run(SIDEWAYS);
        hold(at, "nothing sideways", side.doc <= 0 && !side.past.length, side);
        await app.run(`${VERSION}.scrollIntoView({ block: 'start' })`);
        await shoot(app, at);
      });

      // 2. A machine's page in Places: Work has no Updates row; the rest as it was.
      await attempt(tag("places-machine"), async () => {
        const at = tag("places-machine");
        await app.run(`__pill.fleet.clear()`);
        await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ${J([studio.id])} } })`);
        await app.until(`!!${sec("Work")}?.querySelector('li.pao input')`, 15_000);
        const work = await app.run(`[...${sec("Work")}.querySelectorAll('.us-rows > li .us-row-n')].map((k) => k.textContent.trim())`);
        hold(at, "Work: no Updates row", !work.includes("Updates") && work.includes("At once") && work.includes("Idle timeout (min)"), work);
        const side = await app.run(SIDEWAYS);
        hold(at, "nothing sideways", side.doc <= 0 && !side.past.length, side);
        await app.run(`${sec("Work")}.scrollIntoView({ block: 'start' })`);
        await shoot(app, at);
      });

      // 3. On the desktop, Auto-update on its other two modes.
      if (view === "desktop") {
        for (const [mode, name] of [["off", "Off"], ["all", "All updates"]]) {
          await attempt(tag(`updates-auto-${mode}`), async () => {
            cmd(app.hub, "workspace.set_auto_update", { auto_update: mode });
            await app.run(`__pill.fleet.fixture({ state: "available", redpill: true })`);
            await app.run(`(location.hash = '#/settings/updates', true)`);
            await app.until(`(${AUTO})?.querySelector('.us-pick-v')?.textContent === ${J(name)}`, 15_000);
            await app.run(`${VERSION}.scrollIntoView({ block: 'start' })`);
            await shoot(app, tag(`updates-auto-${mode}`));
          });
        }
        cmd(app.hub, "workspace.set_auto_update", { auto_update: "non_interrupting" });
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ facts, shots, misses }, null, 1));
console.log(`\n${shots.length} pictures in ${out}`);
if (misses.length) {
  console.log(`\n${misses.length} missed:\n${misses.join("\n")}`);
  process.exit(1);
}
