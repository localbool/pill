// Health's Machines while a machine restarts into its update, and just after the hub started (waves/active #79272):
// neither is a fault. Every row here is the real hub's (`health.rs`), none drawn by hand:
//
//  - Updating: a paired machine that the hub's rollout book (`fleet.json`) has mid-swap, and that is away;
//  - Reconnecting: the demo's Home server, paired before the hub started again and not back in the moments after it;
//  - Up: the demo's Studio server, which connects again;
//  - Offline: the Home server once those moments are over, then "Offline since" once it has come and gone again.
//
// Updating and Reconnecting are calm rows (no fault's colour, no Fix), their state on the same edge as every other, and
// the foot (the phone's More) says no fault. Once the Home server is offline, the foot names it, never the machine that
// updates, which stays as it was.
//
// HEALTH_SHOTS=<dir> also takes every surface (Desktop 1440x900 mouse, Tablet 834x1194 and Phone 390x844 finger) in Dark
// (ink) and Light (paper), and writes the whole frame and the panel of both scenes; without it, one of each theme.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openApp } from "./browser.mjs";

const J = JSON.stringify;
const SHOTS = process.env.HEALTH_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const RELEASE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release");
const LAPTOP = "Rowan's laptop";

const DARK = ["ink", "dark"];
const LIGHT = ["paper", "light"];
const SURFACES = [
  { name: "desktop", width: 1440, height: 900, coarse: false, themes: SHOTS ? [DARK, LIGHT] : [DARK] },
  { name: "tablet", width: 834, height: 1194, coarse: true, themes: SHOTS ? [DARK, LIGHT] : [] },
  { name: "phone", width: 390, height: 844, coarse: true, themes: SHOTS ? [DARK, LIGHT] : [LIGHT] },
].filter((s) => s.themes.length);

const PANEL = `(document.querySelector('.u-more .u-more-hp') || document.querySelector('.hp.upop:not([hidden])'))`;

async function pointer(app, coarse) {
  const [hover, kind] = coarse ? ["none", "coarse"] : ["hover", "fine"];
  if (coarse) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: hover }, { name: "pointer", value: kind }, { name: "any-hover", value: hover }, { name: "any-pointer", value: kind }] });
}

/** Opens Health: the sidebar foot's mark where there is a foot; on the phone, the dock's More and its Health row. */
async function openHealth(app) {
  if (await app.run(`(document.querySelector('.sft .hm')?.getBoundingClientRect().width ?? 0) > 0`)) {
    await app.run(`(document.querySelector('.sft .hm').click(), true)`);
  } else {
    await app.run(`(document.querySelector('.u-dock-b[data-tab=more]').click(), true)`);
    await app.until(`!!document.querySelector('.u-more .u-more-health')`, 20_000);
    await app.run(`(document.querySelector('.u-more .u-more-health').click(), true)`);
  }
  await app.until(`!!${PANEL}?.querySelector('.hs[aria-label=Machines] .hl')`, 20_000);
}

/** The machines' rows as they are drawn, by name, and what the foot (the phone's More) says of Health. */
const READ = `(() => {
  const hm = document.querySelector('.sft .hm'), more = document.querySelector('.u-dock-b[data-tab=more]');
  const rows = {};
  for (const li of ${PANEL}?.querySelectorAll('.hs[aria-label=Machines] .hl') ?? []) {
    const v = li.querySelector(':scope>.v'), r = document.createRange(); r.selectNodeContents(v);
    rows[li.querySelector(':scope>.n').textContent.trim()] = {
      state: v.textContent.trim(), cls: li.className, fix: !!li.querySelector('.hfx'),
      updating: li.hasAttribute('data-updating'), reconnecting: li.hasAttribute('data-reconnecting'),
      color: getComputedStyle(v).color, font: getComputedStyle(v).font, end: Math.round(r.getBoundingClientRect().right),
    };
  }
  return { rows, line: ${PANEL}?.querySelector('[data-line]')?.dataset.line, foot: (hm?.getBoundingClientRect().width ? hm : more)?.getAttribute('aria-label') ?? '' };
})()`;

/** Reads until `ok` of what is drawn, or throws with the last read. */
async function read(app, what, ok, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await app.run(READ).catch(() => null);
    if (got && ok(got)) return got;
    if (Date.now() > end) throw new Error(`not in time: ${what}: ${J(got)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function shot(app, name) {
  if (!SHOTS) return;
  await app.run(`document.fonts.ready.then(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 1500))])).then(() => true)`);
  const box = await app.run(`(() => { const r = ${PANEL}.getBoundingClientRect(); return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: r.width + 32, height: r.height + 32, scale: 1 }; })()`);
  for (const [file, opts] of [[`${name}.png`, {}], [`${name}-panel.png`, { clip: box }]]) {
    const { data } = await app.send("Page.captureScreenshot", { format: "png", ...opts });
    writeFileSync(join(SHOTS, file), Buffer.from(data, "base64"));
  }
}

/** The Home server dials in and goes away again, given no turn: the hub then knows since when it is away. */
async function homeComesAndGoes(app) {
  const { node, key } = JSON.parse(readFileSync(join(dirname(app.hub), "home-node.json"), "utf8"));
  cmd(app.hub, "node.pause", { node });
  const child = spawn(join(RELEASE, "examples/stand_in_node"), ["--hub", readFileSync(join(app.hub, "nodes.addr"), "utf8").trim(), "--node", node, "--key", key, "--carries", J({ harnesses: [] })], { stdio: ["pipe", "ignore", "ignore"] });
  try {
    await read(app, "the Home server up", (g) => g.rows["Home server"]?.state === "Up", 15_000);
  } finally {
    child.kill("SIGTERM");
  }
}

const calm = (row) => assert.deepEqual([row.cls, row.fix], ["hl", false], `a calm row, no Fix: ${J(row)}`);
const wrong = (row) => assert.deepEqual([row.cls, row.fix, row.updating, row.reconnecting], ["hl bad hfl", true, false, false], `a fault, with its Fix: ${J(row)}`);

for (const s of SURFACES) {
  test(`Health's machines at ${s.name} ${s.width}x${s.height}: updating and reconnecting are calm, offline is a fault`, async (t) => {
    const app = await openApp({ width: s.width, height: s.height, restartable: true, signal: t.signal });
    try {
      await pointer(app, s.coarse);
      const laptop = JSON.parse(execFileSync(join(RELEASE, "pill-hub"), ["pair", LAPTOP, "--data", app.hub], { encoding: "utf8" })).node;
      assert.ok(laptop, "the laptop is paired");
      for (const [mode, theme] of s.themes) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.sft .hm, .u-dock-b[data-tab=more]')`, 30_000);
        await openHealth(app);

        // The laptop restarts into its update as the hub itself starts again.
        const now = Date.now();
        writeFileSync(join(app.hub, "fleet.json"), J({ target: "9.9.9", started_at: now, nodes: { [laptop]: { name: LAPTOP, state: "swapping", wave: 0, at: now } } }));
        await app.restartHub();
        const start = await read(app, "the machines just after the hub's start", (g) => g.line === "Connected" && g.rows["Studio server"]?.state === "Up" && g.rows["Home server"]?.state === "Reconnecting", 14_000);
        const at = J(start);
        const [up, updating, reconnecting] = ["Studio server", LAPTOP, "Home server"].map((n) => start.rows[n]);
        assert.deepEqual([updating.state, updating.updating, updating.reconnecting], ["Updating", true, false], at);
        assert.deepEqual([reconnecting.state, reconnecting.updating, reconnecting.reconnecting], ["Reconnecting", false, true], at);
        for (const row of [up, updating, reconnecting]) {
          calm(row);
          assert.deepEqual([row.color, row.font, row.end], [up.color, up.font, up.end], `said as Up is, on the same edge: ${at}`);
        }
        assert.doesNotMatch(start.foot, /offline|not working|not answering|behind/i, `no fault: ${at}`);
        await shot(app, `${s.name}-${theme}-updating-reconnecting`);

        // Its moment over, the Home server is a fault, and the one the foot names; the laptop still updates.
        const over = await read(app, "the Home server offline", (g) => g.rows["Home server"]?.state === "Offline", 25_000);
        wrong(over.rows["Home server"]);
        await homeComesAndGoes(app);
        const end = await read(app, "the Home server offline since", (g) => /^Offline since \d\d:\d\d$/.test(g.rows["Home server"]?.state) && /Home server offline/.test(g.foot), 15_000);
        wrong(end.rows["Home server"]);
        calm(end.rows[LAPTOP]);
        assert.equal(end.rows[LAPTOP].state, "Updating", J(end));
        assert.ok(!end.foot.includes(LAPTOP), `the foot never blames the laptop: ${J(end)}`);
        await shot(app, `${s.name}-${theme}-updating-offline`);
      }
    } finally {
      await app.close();
    }
  });
}
