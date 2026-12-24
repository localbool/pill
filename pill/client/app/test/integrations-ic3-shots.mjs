// Pictures of a hosted MCP server signed in with an API key (Browser Use Cloud) and of Run Cloud's billing guard, for the
// UI quality gate's Layer 3 (engineering/ui-quality-gate), at desktop (1440x900, a mouse), tablet (834x1194, a finger)
// and phone (390x844, a finger), in Ink (dark) and Paper (light), against the branch's own hub and stand-in node:
//
//   a-bucloud-setup     Browser Use Cloud's sheet: one API key, the link to make it, "Test and connect", and its sign-in
//                       kept on the hub (never the machine the connection names: IC-3 V-1)
//   b-bucloud-refused   a made-up key pasted and tested: the hub calls the server with it and, refused, lets it go and
//                       says so (the server is reached for real; with no network, the sheet says it could not reach it
//                       and the key is kept)
//   c-bucloud-page      Browser Use Cloud's page in Settings
//   d-runcloud-page     Run Cloud's page in Settings, as before its billing guard
//
// Nothing is stood in: every call goes to the real hub. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-ic3-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/ic3-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>
//   SHOTS_PRINT_ONLY=a-,b-  SHOTS_PRINT_SCALE=0.5  SHOTS_PRINT_QUALITY=40
//
// Each picture is a PNG in the folder. Those SHOTS_PRINT_ONLY names (all where unset; none with SHOTS_PRINT=0) are also
// printed last, as a smaller WebP copy in base64 between `===SHOT_BEGIN:<file>===` and `===SHOT_END:<file>===` lines,
// for a sandbox whose files do not come back.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/ic3-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PRINT = process.env.SHOTS_PRINT !== "0";
const PRINT_ONLY = (process.env.SHOTS_PRINT_ONLY ?? "").split(",").filter(Boolean);
const PRINT_SCALE = Number(process.env.SHOTS_PRINT_SCALE ?? 0.5);
const PRINT_QUALITY = Number(process.env.SHOTS_PRINT_QUALITY ?? 40);
const printed = [];
const taken = [];
const missed = [];
const notes = [];
/** A key no account has: the server refuses it, and nothing is billed. */
const FAKE_KEY = "bu_ic3screenshotnotarealkey000000";

const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;
const SHEET = `!!document.querySelector('.u-sheet')`;
const click = (app, scope, re) =>
  app.run(`(() => { const re = new RegExp(${J(re.source)}, ${J(re.flags)}); const b = [...document.querySelectorAll(${J(`${scope} button`)})].filter((b) => b.getClientRects().length && !b.disabled && re.test((b.textContent || '').trim())).at(-1); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

/** One picture, as PNG; with what the page must say, and must never. */
async function shot(app, name, tag, { ready, scope = ".u-sheet", must = [], never = [] }) {
  const file = `${name}-${tag}.png`;
  try {
    const late = ready ? await app.until(ready, 20_000).then(() => "", () => "not ready in 20s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    if (PRINT && (!PRINT_ONLY.length || PRINT_ONLY.some((p) => file.startsWith(p)))) {
      const size = await app.run(`[innerWidth, innerHeight]`);
      const small = await app.send("Page.captureScreenshot", { format: "webp", quality: PRINT_QUALITY, clip: { x: 0, y: 0, width: size[0], height: size[1], scale: PRINT_SCALE } });
      const named = file.replace(/\.png$/, ".webp");
      printed.push(`===SHOT_BEGIN:${named}===\n${small.data}\n===SHOT_END:${named}===`);
    }
    const bad = [...(late ? [late] : []), ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`), ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : [])];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
    notes.push(`  it said: ${words.replace(/\s+/g, " ").slice(0, 900)}`);
    if (bad.length) missed.push(`${file}: ${bad.join("; ")}`);
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await wait(300);
};
const page = async (app, integration) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [integration] })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(400);
};
const openSheet = async (app, integration) => {
  await page(app, integration);
  await app.run(`__pill.integrations.openSetup(${J({ integration })})`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
};
/** Pastes into the sheet's sealed field (a covered textarea that takes a paste, never typed keys) as a person does. */
const typeKey = (app, value) =>
  app.run(`(() => { const f = [...document.querySelectorAll('.u-sheet textarea.um-secret-in')].find((t) => t.getClientRects().length); if (!f) return false; f.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${J(value)}); f.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);

async function walk(app, tag, mode) {
  await open(app, mode);
  await openSheet(app, "browser-use-cloud");
  await shot(app, "a-bucloud-setup", tag, { ready: `${text(".u-sheet")}.includes('API key')`, must: ["API key", "Create an API key", "Connect", "Sign-in kept on"], never: ["{", "undefined", "Studio server"] });

  const typed = await typeKey(app, FAKE_KEY);
  notes.push(`b-${tag}: key typed ${typed}`);
  if (!(await click(app, ".u-sheet", /^(Test and connect|Connect)$/))) missed.push(`b-${tag}: no Test and connect`);
  await app.run(`(() => { document.querySelector('.u-sheet .u-sheet-f')?.scrollIntoView({ block: 'end' }); return true; })()`);
  await shot(app, "b-bucloud-refused", tag, { ready: `${text(".u-sheet")}.includes('refused') || ${text(".u-sheet")}.includes('could not') || ${text(".u-sheet")}.includes('did not')`, must: ["Browser Use Cloud", "refused this API key"], never: [FAKE_KEY, "undefined", "never leaves Studio server"] });
  await closeSheets(app);

  await page(app, "browser-use-cloud");
  await shot(app, "c-bucloud-page", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('Browser Use Cloud')`, must: ["Browser Use Cloud", "api.browser-use.com"], never: ["undefined", "never leaves Studio server", "kept on Studio server"] });

  // Run Cloud's page is unchanged by its guard (its tips are agents' and the catalog's): drawn to show it still is.
  await page(app, "run-cloud");
  await shot(app, "d-runcloud-page", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('Run Cloud')`, must: ["Run Cloud", "mcp.run.cloud"], never: ["undefined"] });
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
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

// The pictures last, so a job's newest output holds them whole; then the notes once more.
for (const p of printed) console.log(p);
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
