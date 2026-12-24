// Pictures of the device-code setup sheets that ask for something before their sign-in, besides AWS (AWS's are in
// integrations-aws-sso-shots.mjs): Shopify's store address. The UI quality gate's Layer 3 (engineering/ui-quality-gate) for the device-code kind drawing its way's inputs (wave #25788 Review 2
// P2-1), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink (dark) and
// Paper (light), against the branch's own hub and stand-in node:
//
//   shopify-setup      Shopify's sheet for a first profile: its store address, then its sign-in button
//
// Nothing is pressed past the sheet: no sign-in starts, and the machine's calls are answered in the page
// (integrations-stand-in.mjs) should any be made. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-device-fields-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/device-fields-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { STUB as MACHINE } from "./integrations-stand-in.mjs";

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/device-fields-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const taken = [];
const missed = [];
const notes = [];
const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

/** One picture, as PNG; with what the sheet must say, and must never. */
async function shot(app, name, tag, { ready, must = [], never = [] }) {
  const file = `${name}-${tag}.png`;
  try {
    const late = ready ? await app.until(ready, 15_000).then(() => "", () => "not ready in 15s") : "";
    await wait(450);
    const words = String(await app.run(text(".u-sheet")));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    const bad = [...(late ? [late] : []), ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`), ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : [])];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
    if (bad.length) {
      notes.push(`  it said: ${words.replace(/\s+/g, " ").slice(0, 900)}`);
      missed.push(`${file}: ${bad.join("; ")}`);
    }
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

async function sheet(app, integration) {
  // The sheet is drawn by the Integrations area's host: open the integration's page first, then its sheet.
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [integration] })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(300);
  await app.run(`__pill.integrations.openSetup(${J({ integration })})`);
  await app.until(`!!document.querySelector('.u-sheet')`, 10_000).catch(() => {});
  await wait(400);
}

/** The sheet's buttons, as they read. */
const buttons = (app) => app.run(`[...document.querySelectorAll('.u-sheet button')].filter((b) => b.getClientRects().length).map((b) => (b.textContent || '').trim()).filter(Boolean)`);

const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await wait(300);
};

async function walk(app, tag, mode) {
  await open(app, mode);
  await sheet(app, "shopify");
  await shot(app, "shopify-setup", tag, { ready: `${text(".u-sheet")}.includes('Store address')`, must: ["Store address"] });
  notes.push(`shopify-${tag}: buttons ${J(await buttons(app))}`);
  await closeSheets(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: MACHINE() });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
