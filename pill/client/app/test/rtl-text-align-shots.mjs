// The app's words by their own direction, right to left, in the real app (itm_01MADMSY1FWQZ0HH06A0Y46CX2): the UI
// quality gate's screenshot pack and the owner's sign-off for the app-wide `text-align` audit. The board's
// `.scr{text-align:left}` (board9c.css) and every sibling physical `text-align` outside Deliverables now say
// `start`/`end`. Home, Inbox, Settings (General, Places) and the Assistant, at desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), Ink (dark) and Paper (light), left to right and right to left.
//
// Beside each picture (manifest.json), a census of every drawn element with words of its own whose computed
// `text-align` is still a physical `left` or `right`, outside Deliverables (`.dlv*`) and an element's own inline style
// (a Markdown table column's alignment, say). It exits 1 when a right-to-left page has one, or any picture in the
// matrix was missed.
//
//   CHROME=… node test/rtl-text-align-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = resolve(process.argv[2] ?? "rtl-text-align-shots");
mkdirSync(root, { recursive: true });

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["dark", "ink"],
  ["light", "paper"],
];
const DIRS = ["rtl", "ltr"];
const SURFACES = [
  { name: "home", hash: "/" },
  { name: "inbox", hash: "/inbox" },
  { name: "settings-general", hash: "/settings/general" },
  { name: "settings-places", hash: "/settings/places" },
  { name: "assistant", hash: "/assistant" },
];

async function coarse(app, on) {
  await app.send("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
}

/** Every drawn element with words of its own whose computed alignment is a physical side, and how many were read. */
const CENSUS = `(() => {
  const out = [];
  let read = 0;
  for (const e of document.querySelectorAll('body *')) {
    if (!e.checkVisibility?.() || !e.getClientRects().length) continue;
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    read++;
    const a = getComputedStyle(e).textAlign;
    if (a !== 'left' && a !== 'right') continue;
    // Deliverables is its own track; an element's (or an ancestor's) inline alignment is its content's, not a sheet's.
    if (e.closest('[class*="dlv"]')) continue;
    let own = null;
    for (let x = e; x && x !== document.body; x = x.parentElement) if (x.style?.textAlign) { own = x; break; }
    if (own) continue;
    const path = [];
    for (let x = e; x && x !== document.body && path.length < 4; x = x.parentElement) path.unshift(x.tagName.toLowerCase() + (x.classList.length ? '.' + [...x.classList].slice(0, 3).join('.') : ''));
    out.push({ align: a, at: path.join(' > '), words: e.textContent.trim().slice(0, 40) });
  }
  return { read, physical: out };
})()`;

const app = await openApp({ realistic: true });
const taken = [];
const missed = [];
const manifest = [];
try {
  for (const view of VIEWS)
    for (const [theme, mode] of MODES)
      for (const s of SURFACES)
        for (const dir of DIRS) {
          const tag = `${s.name}-${view.name}-${theme}-${dir}`;
          try {
            await coarse(app, view.finger);
            await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
            await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#${s.hash}` });
            await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 30_000);
            await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
            await wait(900);
            const census = await app.run(CENSUS);
            const file = join(root, `${tag}.png`);
            await app.shot(file);
            taken.push(file);
            manifest.push({ surface: s.name, viewport: `${view.name} ${view.width}x${view.height} ${view.finger ? "coarse" : "fine"}`, theme, dir, file: `${tag}.png`, census });
            console.log(`ok   ${tag} read ${census.read}, physical ${census.physical.length}${census.physical.length ? " " + J(census.physical.slice(0, 5)) : ""}`);
          } catch (e) {
            missed.push(`${tag}: ${String(e.message ?? e).slice(0, 200)}`);
            console.log(`MISS ${tag}: ${String(e.message ?? e).slice(0, 200)}`);
          }
        }
} finally {
  await app.close?.();
}
writeFileSync(join(root, "manifest.json"), J({ taken: taken.length, missed, manifest }, null, 2));
const pinned = manifest.filter((m) => m.dir === "rtl" && m.census.physical.length);
if (pinned.length) console.log(`right to left with words pinned to a physical side: ${pinned.map((m) => `${m.file} (${m.census.physical.length})`).join(", ")}`);
console.log(`taken ${taken.length}, missed ${missed.length}`);
const expected = VIEWS.length * MODES.length * SURFACES.length * DIRS.length;
if (missed.length || taken.length !== expected) console.log(`missed ${missed.length} of the ${expected} pictures in the matrix: ${missed.map((m) => m.split(":")[0]).join(", ")}`);
process.exit(taken.length === expected && !missed.length && !pinned.length ? 0 : 1);
