// Pictures of where a new integration's level starts, for looking at by eye: the UI quality gate's screenshot pack
// (engineering/ui-quality-gate, Layer 3) for "every integration defaults to its highest offered level". Not a test: it
// says what it could not reach and goes on, and writes what each picture shows selected beside it (levels.json).
//
//   CHROME=… node test/integrations-default-tier-shots.mjs <folder>
//
// On the real app and a real hub (demo/run.mjs, target/release/pill-hub):
//   - Resend's Connect sheet (three levels): "Can do" starts at Admin. Desktop 1440x900 (a mouse), tablet 834x1194 and
//     phone 390x844 (a finger), in Ink and Paper.
//   - LaunchDarkly's Connect sheet (two levels): Standard. Desktop, Ink.
//   - GitHub's Access sheet for a place, "Every profile" turned on: Level starts at Admin. Desktop, Ink and Paper.
//     GitHub is connected with one Admin profile first, through the hub's own commands as a member makes it.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "integrations-default-tier-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const levels = {};

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const settings = (app, ...path) => app.run(`__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", ...(path.length ? { path } : {}) })} })`);
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent.trim() ?? '')`;
const SHEET = `document.querySelector('.um-int-sheet')`;

/** What the open sheet shows chosen: the "Can do" segment's pressed option and its line, or the Access sheet's Level. */
const CHOSEN = `(() => {
  const sheet = ${SHEET};
  if (!sheet) return null;
  const can = sheet.querySelector('[data-k="can"]');
  const pressed = can ? [...can.querySelectorAll('[aria-pressed="true"], [aria-checked="true"], [aria-selected="true"], [data-state="checked"], [data-checked], [data-selected]')].map((e) => e.textContent.trim()).filter(Boolean) : [];
  // The Level choice's own chosen value: the row's shown word, else its select's chosen option (never an option's text).
  const pick = [...sheet.querySelectorAll('.us-pick')].find((r) => /^\\s*Level\\b/.test(r.innerText || ''));
  const chosen = pick?.querySelector('.us-pick-v')?.textContent.trim() || pick?.querySelector('select')?.selectedOptions?.[0]?.textContent.trim() || null;
  return {
    can: can ? { chosen: pressed[0] ?? null, says: (can.innerText || '').replace(/\\s+/g, ' ').trim() } : null,
    every: [...sheet.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-checked')),
    level: chosen,
    overflowX: document.scrollingElement.scrollWidth > innerWidth,
  };
})()`;

/** A picture once `ready` holds; with `still`, only if that holds again right before it is taken (else false). */
async function shot(app, name, ready, tag, what = CHOSEN, still = "", quiet = false) {
  const key = `${name}-${tag}`;
  try {
    await app.until(ready, 15_000);
    await wait(500);
    if (still && !(await app.run(still))) throw new Error("gone before the picture");
    const file = join(out, `${key}.png`);
    await app.shot(file);
    if (!taken.includes(file)) taken.push(file);
    levels[key] = await app.run(what);
    return true;
  } catch (e) {
    if (!quiet) missed.push(`${key}: ${String(e.message ?? e).slice(0, 200)}`);
    return false;
  }
}

const closeSheet = (app) => app.run(`document.querySelector('.um-int-sheet .u-sheet-x')?.click()`).catch(() => {});

/** An integration's Connect sheet, opened from its page. */
async function connectSheet(app, id, name, tag) {
  await settings(app, id);
  const add = `document.querySelector('.us-page .um-int-intro .um-int-connect')`;
  try {
    await app.until(`${TITLE} === ${J(name)} && !!${add}`, 15_000);
    await app.run(`${add}.click()`);
  } catch (e) {
    missed.push(`connect-${id}-${tag}: no Connect to open: ${String(e.message ?? e).slice(0, 160)}`);
    return;
  }
  await shot(app, `connect-${id}`, `!!${SHEET}?.querySelector('[data-k="can"]')`, tag);
  await closeSheet(app);
}

/**
 * GitHub's Access sheet for its first place, with "Every profile" turned on. Opened once the page's address has
 * settled (a sheet opened while the first navigation lands is closed by it), and pictured only while it is still
 * open; a sheet closed under it is opened again, once.
 */
async function accessSheet(app, tag) {
  await settings(app, "github");
  const row = `document.querySelector('section[data-sec-name="Access"] button[aria-label^="GitHub in "]')`;
  const on = `${SHEET}?.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true' && /Level/.test(${SHEET}.innerText)`;
  try {
    await app.until(`${TITLE} === 'GitHub' && !!(${row})`, 15_000);
    const hash = await app.run("location.hash");
    await wait(800);
    await app.until(`location.hash === ${J(hash)} && ${TITLE} === 'GitHub'`, 5_000);
  } catch (e) {
    missed.push(`access-github-${tag}: ${String(e.message ?? e).slice(0, 200)}`);
    return;
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (!(await app.run(`!!${SHEET}`))) await app.run(`(${row}).click()`);
      await app.until(`!!${SHEET}?.querySelector('[role="switch"]')`, 10_000);
      if ((await app.run(`${SHEET}.querySelector('[role="switch"]').getAttribute('aria-checked')`)) !== "true") await app.run(`${SHEET}.querySelector('[role="switch"]').click()`);
    } catch (e) {
      if (attempt === 2) missed.push(`access-github-${tag}: ${String(e.message ?? e).slice(0, 200)}`);
      continue;
    }
    if (await shot(app, "access-github-every-profile", on, tag, CHOSEN, `!!(${SHEET}) && ${on}`, attempt === 1)) break;
  }
  await closeSheet(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

const open = async (app, mode, wanted) => {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
  if (wanted && !(await app.run(`matchMedia('(pointer: coarse)').matches`))) missed.push(`${mode}: no coarse pointer where one was wanted`);
};

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      await open(app, mode, finger);
      await connectSheet(app, "resend", "Resend", tag);
      if (view !== "desktop") continue;
      if (mode === "ink") {
        await connectSheet(app, "launchdarkly", "LaunchDarkly", tag);
      }
    }
    if (view === "desktop") {
      const nodes = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
      const studio = nodes.find((n) => /studio/i.test(String(n.name))) ?? nodes[0];
      for (const [what, name, args] of [
        ["connect github", "integration.connect", { integration_id: "github", default_node: studio?.id }],
        ["github Work", "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "admin" }],
      ]) {
        const o = cmd(app.hub, name, args);
        if (o?.ok === false || o?.result?.ok === false) missed.push(`seed ${what}: ${J(o).slice(0, 200)}`);
      }
      for (const mode of ["ink", "paper"]) {
        await open(app, mode, false);
        await accessSheet(app, `desktop-${mode === "ink" ? "dark" : "light"}`);
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "levels.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed, levels }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
for (const [k, g] of Object.entries(levels)) console.log(`level ${k}: ${J(g)}`);
if (missed.length) console.log(`shots: not taken:\n  ${missed.join("\n  ")}`);
