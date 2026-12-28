// Pictures of an integration's page (its head: icon, line, what sets it apart, the way in) and the pushed bar's Back,
// for looking at by eye: the UI quality gate's screenshot pack (engineering/ui-quality-gate, Layer 3), with the
// geometry each picture was taken at (where the page's name starts against the column, Back's box, the way in's edges).
// At a desktop's 1440x900 (a mouse), an iPad's 1024x768 and 834x1194 and a phone's 390x844 (a finger), in Ink and Paper.
// Then the 13-inch iPad Pro's landscape for Hetzner Cloud, and Audio & Video Converter's Add sheet on the desktop.
// Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-detail-polish-shots.mjs <folder>
//
// Before anything is connected: Hetzner Cloud (a key), Audio & Video Converter (no sign-in, the long "Add …"), Notion
// (its vendor's server, the tier chip), Your Browser (what it is taken for) and the area. Then GitHub connected with a
// profile, through the hub's own commands as a member makes it (target/release/pill-hub): its page, the profile's page
// (another pushed bar) and the area with its Connected tab.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "integrations-detail-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const geometry = {};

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

/** Where the page's parts stand: the name against the column's start edge, Back's box, the head and its way in. */
const GEO = `(() => {
  const R = (e) => (e ? e.getBoundingClientRect() : null);
  const r = (n) => Math.round(n * 10) / 10;
  const page = document.querySelector('.us-page');
  const col = page?.querySelector('.us-col');
  if (!col) return null;
  const cs = getComputedStyle(col);
  const colL = R(col).left + parseFloat(cs.paddingLeft);
  const colR = R(col).right - parseFloat(cs.paddingRight);
  const t = page.querySelector('#us-t');
  const back = page.querySelector('.u-bar > .u-cr');
  const ic = page.querySelector('.um-int-intro .um-int-ic');
  const btn = page.querySelector('.um-int-intro .um-int-connect');
  const lead = page.querySelector('.um-int-intro .um-int-lead');
  return {
    at: document.documentElement.dataset.uAt ?? null,
    coarse: matchMedia('(pointer: coarse)').matches,
    title: t?.textContent.trim() ?? null,
    titleToColumn: t ? r(R(t).left - colL) : null,
    paneToBack: back ? r(R(back).left - R(page).left) : null,
    back: back ? { w: r(R(back).width), h: r(R(back).height), gapToTitle: t ? r(R(t).left - R(back).right) : null } : null,
    iconToColumn: ic ? r(R(ic).left - colL) : null,
    connect: btn ? { label: btn.textContent.trim(), endToColumnEnd: r(colR - R(btn).right), w: r(R(btn).width), h: r(R(btn).height), belowCopy: lead ? R(btn).top >= R(lead).bottom : null } : null,
    leadMidToIconMid: lead && ic ? r(R(lead).top + 10 - (R(ic).top + R(ic).height / 2)) : null,
    overflowX: document.scrollingElement.scrollWidth > innerWidth,
  };
})()`;

async function shot(app, name, ready, tag) {
  const key = `${name}-${tag}`;
  try {
    await app.until(ready, 12_000);
    await wait(450);
    const file = join(out, `${key}.png`);
    await app.shot(file);
    taken.push(file);
    geometry[key] = await app.run(GEO);
  } catch (e) {
    missed.push(`${key}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const UNCONNECTED = [
  ["hetzner-cloud", "Hetzner Cloud"],
  ["ffmpeg", "Audio & Video Converter"],
  ["notion", "Notion"],
  ["your-browser", "Your Browser"],
];

async function before(app, tag) {
  for (const [id, name] of UNCONNECTED) {
    await settings(app, id);
    await shot(app, `offer-${id}`, `${TITLE} === ${J(name)} && !!document.querySelector('.us-page .um-int-intro')`, tag);
  }
  await settings(app);
  await shot(app, "root", `${TITLE} === 'Integrations' && !!document.querySelector('.um-int-tabs')`, tag);
}

async function after(app, tag) {
  await settings(app, "github");
  await shot(app, "connected-github", `${TITLE} === 'GitHub' && !!document.querySelector('.us-page .um-int-intro') && !!document.querySelector('.us-page .us-sec')`, tag);
  await settings(app, "github", "work");
  await shot(app, "profile-github-work", `/Work/.test(${TITLE})`, tag);
  await settings(app);
  await shot(app, "root-connected", `${TITLE} === 'Integrations' && !!document.getElementById('um-int-tab-connected')`, tag);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["ipad-land", 1024, 768, true],
  ["ipad-port", 834, 1194, true],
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
      await open(app, mode, finger);
      await before(app, `${view}-${mode === "ink" ? "dark" : "light"}`);
    }
    const nodes = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
    const studio = nodes.find((n) => /studio/i.test(String(n.name))) ?? nodes[0];
    for (const [what, name, args] of [
      ["connect github", "integration.connect", { integration_id: "github", default_node: studio?.id }],
      ["github Work", "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } }],
    ]) {
      const o = cmd(app.hub, name, args);
      if (o?.ok === false || o?.result?.ok === false) missed.push(`seed ${what} [${view}]: ${J(o).slice(0, 200)}`);
    }
    const signed = signInSeeded(HUB, app.hub);
    if (signed.refused.length) missed.push(`seed signed in [${view}]: ${J(signed.refused).slice(0, 200)}`);
    for (const mode of ["ink", "paper"]) {
      await open(app, mode, finger);
      await after(app, `${view}-${mode === "ink" ? "dark" : "light"}`);
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

// Step 4 extras. The 13-inch iPad Pro's landscape (1366x1024, a finger): wide enough for Back to hang in the margin,
// so Hetzner Cloud's name starts on the column's edge. And the Add sheet of an entry with nothing to sign in to
// (Audio & Video Converter), on the desktop: what sets it apart is its opening sentence.
const SHEET = `document.querySelector('.um-int-sheet .um-int-setup-main')`;
const SHEET_GEO = `(() => {
  const main = ${SHEET};
  if (!main) return null;
  // The fields' wrapper (.um-int-setup-held) is display: contents, so its children are the column's own (#40777 m2).
  const first = [...main.querySelectorAll(':scope > :not(.um-int-setup-held), :scope > .um-int-setup-held > *')].find((e) => e.getClientRects().length);
  const say = main.querySelector('.um-int-say');
  return { firstIsApart: !!first && first === say, apart: say?.textContent.trim() ?? null, overflowX: document.scrollingElement.scrollWidth > innerWidth };
})()`;
const EXTRAS = [
  ["ipad-pro-land", 1366, 1024, true, "hetzner"],
  ["desktop", 1440, 900, false, "sheet"],
].filter(([view]) => !process.env.SHOTS_EXTRAS_OFF);
for (const [view, width, height, finger, what] of EXTRAS) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      await open(app, mode, finger);
      if (what === "hetzner") {
        await settings(app, "hetzner-cloud");
        await shot(app, "offer-hetzner-cloud", `${TITLE} === "Hetzner Cloud" && !!document.querySelector('.us-page .um-int-intro')`, tag);
        continue;
      }
      await settings(app, "ffmpeg");
      const add = `document.querySelector('.us-page .um-int-intro .um-int-connect')`;
      try {
        await app.until(`${TITLE} === "Audio & Video Converter" && !!${add}`, 12_000);
        await app.run(`${add}.click()`);
      } catch (e) {
        missed.push(`sheet-ffmpeg-${tag}: no Add to open: ${String(e.message ?? e).slice(0, 160)}`);
        continue;
      }
      await shot(app, "sheet-ffmpeg", `!!${SHEET}?.querySelector('.um-int-say')`, tag);
      if (geometry[`sheet-ffmpeg-${tag}`] !== undefined) geometry[`sheet-ffmpeg-${tag}`] = { page: geometry[`sheet-ffmpeg-${tag}`], sheet: await app.run(SHEET_GEO) };
      await app.run(`document.querySelector('.um-int-sheet .u-sheet-x')?.click()`).catch(() => {});
    }
  } catch (e) {
    missed.push(`${view} extras: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "geometry.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed, geometry }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
for (const [k, g] of Object.entries(geometry)) console.log(`geo ${k}: ${J(g)}`);
if (missed.length) console.log(`shots: not taken:\n  ${missed.join("\n  ")}`);
