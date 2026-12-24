#!/usr/bin/env node
// With no default model picked, on the real app over a real hub (UI Quality Gate, layer 3): a new Home thread opens on the
// model last used and runs on it; New project's team starts on it; a project whose Hive has no model says so over its
// composer, picked there in one press; a project an agent asks for (`project.create`) comes to Inbox with its team on a
// model, and the yes lands in its Project setup; and with nothing to run on, Enter sends nothing and asks for a model.
// Desktop 1440x900 (mouse), Tablet 834x1194 and Phone 390x844 (finger), in Dark (ink) and Light (paper).
//
//   CHROME=/path/to/chrome node test/model-fallback-shots.mjs --out /tmp/model-fallback [--frames desk,tablet,phone]
//
// Needs the release hub and the stand-in node, as every test that opens the app does. A failed check exits 1.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { J, askOf, cmd, madeId, rows, sleep, waitFor } from "./asks-interactive-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/model-fallback");
const ONLY = flag("frames", "desk,tablet,phone").split(",");
mkdirSync(OUT, { recursive: true });
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => ONLY.includes(f.name));
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const MODES = [["ink", "dark"], ["paper", "light"]];

const checks = [];
const check = (what, ok, got = null) => {
  checks.push({ what, ok: !!ok, got });
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${ok ? "" : ` ${J(got)?.slice(0, 600)}`}`);
};
const CHIP = `document.querySelector('.comp-r .u-mp-chip')`;
const ROW = `document.querySelector('.cmp-model')`;
/** What a row over the composer measures: inside the screen, on a ground of its own, its controls pills, on one line and,
 *  under a finger, 44px. */
const MEASURE = (finger) => `(() => {
  const r = ${ROW}; if (!r) return ['no row'];
  const out = []; const b = r.getBoundingClientRect(); const s = getComputedStyle(r);
  if (b.left < 8 || b.right > innerWidth - 8) out.push('at the edge');
  if (parseFloat(s.borderTopWidth) > 0 || s.boxShadow !== 'none') out.push('a box line');
  const seen = (e) => { for (; e; e = e.parentElement) { const g = getComputedStyle(e).backgroundColor; if (g !== 'transparent' && !g.endsWith(', 0)')) return g; } return null; };
  if (seen(r) === seen(r.parentElement)) out.push('no ground of its own: ' + seen(r));
  const mid = [...r.querySelectorAll('button')].map((c) => { const q = c.getBoundingClientRect(); return q.top + q.height / 2; });
  if (mid.length && Math.max(...mid) - Math.min(...mid) > 2) out.push('its controls on two lines');
  for (const c of r.querySelectorAll('button')) { if (seen(c) === seen(r)) out.push('lost on its row: ' + c.textContent.trim()); }
  for (const c of r.querySelectorAll('button')) { const q = c.getBoundingClientRect(); const cs = getComputedStyle(c);
    if (parseFloat(cs.borderRadius) < q.height / 2 - 1) out.push('not a pill: ' + c.textContent.trim());
    if (${finger} && q.height < 43.5) out.push('under 44px: ' + c.textContent.trim() + ' ' + q.height);
    if (q.right > innerWidth - 8) out.push('off screen: ' + c.textContent.trim()); }
  if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
  return out; })()`;

async function mode(app, f, m) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.width <= 600 });
  if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${m}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(m)} && __pill.the().status.caughtUp`, 30_000);
}
const go = (app, to) => app.run(`(__pill.go(${J(to)}), true)`);
const shot = async (app, name) => (await sleep(700), app.shot(join(OUT, `${name}.png`)));
const type = async (app, words) => {
  await app.run(`(document.querySelector('.comp [contenteditable]')?.focus(), true)`);
  await app.send("Input.insertText", { text: words });
};
const enter = (app, f) => (f.finger ? app.run(`(document.querySelector('.comp .snd').click(), true)`) : app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }));

for (const f of FRAMES) {
  const open = { width: f.width, height: f.height, webgl: true, chrome: f.finger ? FINGER : HOVER_FLAGS };
  // ── A workspace in use ────────────────────────────────────────────────────────────────────────────────────────────
  let app = await openApp(open);
  try {
    const hub = app.hub;
    cmd(hub, "workspace.set_default_model", { model: "" });
    // One the demo still runs: its Codex threads' provider (OpenRouter) is switched off once they are made (demo/seed.mjs).
    const model = { name: "Sonnet 5.5" };
    const harness = "claude-code";
    const used = madeId(cmd(hub, "thread.create", { title: "Plan the week", model: model.name, harness }));
    cmd(hub, "thread.send", { thread: used, text: "What is on this week?" });
    const project = app.world.projects[0];
    const hive = rows(hub, "role").find((r) => r.project_role === "hive" && r.scope?.project === project);
    for (const [m, theme] of MODES) {
      const at = `${f.name}-${theme}`;
      await mode(app, f, m);
      // 1. Home's new thread: on the model last used, before anything is picked.
      await go(app, { project: null, screen: { kind: "new" } });
      const shown = await app.until(`${CHIP}?.textContent?.includes(${J(model.name)}) && ${CHIP}.textContent`, 20_000).catch(() => app.run(`${CHIP}?.textContent ?? null`));
      check(`${at}: a new Home thread opens on the model last used`, String(shown).includes(model.name), shown);
      await shot(app, `${at}-1-home-last-used`);
      if (theme === "dark") {
        const before = new Set(rows(hub, "thread").map((t) => t.id));
        await type(app, "Draft the launch note");
        await enter(app, f);
        const made = await waitFor("the thread", () => rows(hub, "thread").find((t) => !before.has(t.id) && !t.project)).catch(() => null);
        check(`${at}: and runs on it`, made?.model === model.name, made && { model: made.model, harness: made.harness });
      }
      // 2. New project: its team starts on it.
      await go(app, { project: null, screen: { kind: "none" } });
      await app.run(`(location.hash = '#/settings/projects/add', true)`);
      const team = await app.until(`(() => { const c = [...document.querySelectorAll('.np-role .u-mp-chip')].map((x) => x.textContent); return c.length === 2 && c.every((t) => t.includes(${J(model.name)})) && c; })()`, 20_000).catch(() => app.run(`[...document.querySelectorAll('.np-role .u-mp-chip')].map((x) => x.textContent)`));
      check(`${at}: New project's Hive and Workhorse start on it`, team?.length === 2 && team.every((t) => t.includes(model.name)), team);
      await sleep(900);
      await shot(app, `${at}-2-new-project`);
      await app.run(`(document.querySelector('.np-sh button[aria-label="Close"]')?.click(), true)`);
      // 3. A project whose Hive has no model.
      // Its harness left, as an account removed leaves it, or gone too: said either way.
      cmd(hub, "role.update", { role: hive.id, clear: theme === "dark" ? ["model"] : ["model", "harness"] });
      await go(app, { project, screen: { kind: "new" } });
      await app.until(`!!${ROW}`, 20_000).catch(() => null);
      const faults = await app.run(MEASURE(f.finger));
      check(`${at}: Hive with no model is said over the composer`, faults.length === 0, faults);
      await shot(app, `${at}-3-hive-no-model`);
      await app.run(`(${ROW}?.querySelector('.u-btn.pri')?.click(), true)`);
      const set = await waitFor("Hive's model", () => rows(hub, "role").find((r) => r.id === hive.id && r.model)).catch(() => null);
      check(`${at}: one press sets it`, set?.model === model.name, set?.model);
      check(`${at}: and the row goes`, await app.until(`!${ROW}`, 10_000).then(() => true, () => false));
      // 4. An agent's new project, asked in Inbox with its team.
      const name = `Gong ${f.name} ${theme}`;
      const ask = askOf(cmd(hub, "project.create", { name, metadata: { goals: ["Launch the beta"] } }, used));
      check(`${at}: an agent's project.create is asked`, !!ask && !rows(hub, "project").some((p) => p.name === name), ask?.id);
      if (!ask) continue;
      await go(app, { project: null, screen: { kind: "needs", ask: ask.id } });
      const page = `document.querySelector(${J(`.main.akv[data-ask="${ask.id}"]`)})`;
      await app.until(`!!${page}`, 20_000);
      await app.run(`(${page}.querySelector('button.aki-edit')?.click(), true)`);
      const on = await app.until(`(() => { const c = [...${page}.querySelectorAll('.u-mp-chip')].map((x) => x.textContent); return c.length === 2 && c; })()`, 10_000).catch(() => app.run(`${page}?.textContent?.slice(0, 500)`));
      check(`${at}: with its Hive and Workhorse on a model`, Array.isArray(on) && on.every((t) => t.includes(model.name)), on);
      await shot(app, `${at}-4-project-ask`);
      cmd(hub, "ask.answer", { ask: ask.id, part: ask.parts[0].id, value: { kind: "yes" }, through: "the app" });
      const made = await waitFor("the project", () => rows(hub, "project").find((p) => p.name === name)).catch(() => null);
      const roles = rows(hub, "role").filter((r) => r.scope?.project === made?.id);
      check(`${at}: the yes makes it, ready to run`, roles.length === 2 && roles.every((r) => r.model === model.name), roles.map((r) => r.model));
      await go(app, { project: made.id, screen: { kind: "thread", id: made.setup_thread } });
      await app.until(`!!document.querySelector('.comp')`, 20_000);
      check(`${at}: its Project setup says nothing is missing`, await app.run(`!${ROW}`));
      await shot(app, `${at}-5-project-setup`);
    }
  } catch (e) {
    // The other sizes still run.
    check(`${f.name}: a workspace in use, to its end`, false, `${e?.message} ${e?.stdout ?? ""}`);
  } finally {
    await app.close();
  }
  // ── A workspace with nothing to run on: a model there, its account off ────────────────────────────────────────────
  app = await openApp({ ...open, bare: true });
  try {
    const hub = app.hub;
    cmd(hub, "harness.add", { name: "claude-code", version: "1" });
    cmd(hub, "account.add", { name: "Anthropic", kind: "key", format: "anthropic", address: "https://api.anthropic.com", credential: "demo-anthropic", models: { "Sonnet 5.5": "" } });
    cmd(hub, "account.turn_off", { account: "Anthropic" });
    // The demo's own, there even with nothing seeded (demo/run.mjs): it serves Gemini 3 Pro.
    cmd(hub, "account.turn_off", { account: "Antigravity" });
    for (const [m, theme] of MODES) {
      const at = `${f.name}-${theme}`;
      await mode(app, f, m);
      await go(app, { project: null, screen: { kind: "new" } });
      await app.until(`!!document.querySelector('.comp [contenteditable]')`, 30_000);
      await sleep(1_500);
      const runsOn = await app.run(`__pill.the().read("settings.defaults", {}).then((d) => d.runs_on ?? null)`);
      check(`${at}: the hub has nothing to run on`, runsOn === null, runsOn);
      const before = rows(hub, "thread").length;
      await type(app, "Plan the launch");
      await enter(app, f);
      await app.until(`!!${ROW} || !!document.querySelector('.sub-setup')`, 10_000).catch(() => null);
      const said = await app.run(`(${ROW} || document.querySelector('.sub-setup'))?.textContent ?? null`);
      check(`${at}: with nothing to run on, a model is asked for`, !!said, said);
      await sleep(500);
      check(`${at}: and nothing is sent`, rows(hub, "thread").length === before, { before, after: rows(hub, "thread").length });
      check(`${at}: the words stay`, await app.run(`document.querySelector('.comp [contenteditable]')?.textContent?.includes('Plan the launch')`));
      await shot(app, `${at}-6-pick-a-model`);
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await sleep(400);
      const faults = await app.run(MEASURE(f.finger));
      check(`${at}: its row sits right`, faults.length === 0, faults);
      await shot(app, `${at}-7-no-model-picked`);
    }
  } catch (e) {
    // The other sizes still run.
    check(`${f.name}: nothing to run on, to its end`, false, `${e?.message} ${e?.stdout ?? ""}`);
  } finally {
    await app.close();
  }
}
const fails = checks.filter((c) => !c.ok);
writeFileSync(join(OUT, "checks.json"), JSON.stringify(checks, null, 2));
console.log(`${checks.length - fails.length}/${checks.length} checks pass; pictures in ${OUT}`);
process.exit(fails.length ? 1 : 0);
