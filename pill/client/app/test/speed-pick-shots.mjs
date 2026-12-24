// Pictures of the speed control (Option A) in the live app, for the owner's visual sign-off (Live-App-Only): the real
// app against a real hub (demo/run.mjs), speeds staged through a stand-in pill-router (speed-seed.mjs). Desktop 1440x900,
// tablet 834x1194 and phone 390x844 (a finger's pointer on both), Dark and Light:
//   01 a Standard-only model open (no control, +0px)        02 a 2-tier model open, Fast chosen
//   03 a 3-tier model on the 7-stop ladder, Ultra Fast       04-06 the shut chip: Standard, Fast, Ultra Fast
//   07 a project role's picker (Option A)                    08 Dictation's cleanup / 08b Memory model / 08c Naming
//      threads (no control)                                  03b the 3-tier model under OpenCode (takes no speed)
//   09 a new project's roles (the default model at Fast: they start at Standard), one open
//   10-11 (phone) the shut chip on a 320px phone: the choice line steps down, the bolts stay
//   12 (phone) the 3-tier control open on a 320px sheet: Ultra Fast whole
//
//   node test/speed-pick-shots.mjs <out dir>       (SHOTS_DEVICES=desktop,phone to pick)
// Each picture's measures and each step that failed go to notes.txt; it exits 1 when a step failed.
//
// Needs `pill/target/release/pill-hub` and the stand-in node (`npm -C ../sync run stand-in`), and the built app.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { MP, openPicker, pickRow, search, rowOf, showView } from "./model-picker-ui.mjs";
import { HARNESS, cmd, rows, stageModels } from "./speed-seed.mjs";

const out = resolve(process.argv[2] ?? "speed-pick-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const failed = [];
const fail = (what) => {
  notes.push(what);
  failed.push(what);
};
const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));
if (!DEVICES.length) {
  console.error(`SHOTS_DEVICES=${process.env.SHOTS_DEVICES} names no device: desktop, tablet or phone`);
  process.exit(1);
}
const chip = `document.querySelector('.comp .u-mp-chip')`;
const seg = (word) => `[...document.querySelectorAll('${MP} .u-mp-spd-o')].find((o) => o.textContent.trim() === ${J(word)})`;
const OVERLAP = `(() => { const s = [...document.querySelectorAll('${MP} .u-mp-stop')].filter((e) => getComputedStyle(e).visibility !== 'hidden').map((e) => e.getBoundingClientRect()); const bad = []; for (let i = 1; i < s.length; i++) if (s[i].left < s[i - 1].right + 4) bad.push(i); return bad; })()`;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  let m;
  try {
    m = await stageModels(app.hub);
  } catch (e) {
    fail(`${d.name}: staging failed: ${e.message}`);
    await app.close();
    continue;
  }
  const project = rows(app.hub, "project").find((p) => p.state !== "archived")?.id ?? null;
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      fail(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 300)}`);
    }
  };
  for (const mode of ["ink", "paper"]) {
    const shot = async (name, extra = {}) => {
      await wait(500);
      const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
      await app.shot(join(out, file));
      const geo = await app.run(`(() => { const b = document.querySelector('${MP}'); if (!b) return null; const r = b.getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), dock: b.style.getPropertyValue('--u-mp-dock') || 'base' }; })()`);
      notes.push(`${file}: ${J({ box: geo, overlap: geo ? await app.run(OVERLAP) : [], ...extra })}`);
    };
    const home = async () => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] : [] });
      await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
      await app.until(`!!${chip}`, 20_000);
    };
    const close = async () => {
      if (!(await app.run(`!!document.querySelector('${MP}')`))) return;
      if (d.width <= 600) await app.run(`document.querySelector('${MP} [aria-label=Close]')?.click()`);
      else {
        await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      }
      await app.until(`!document.querySelector('${MP}')`, 5_000);
    };
    /** Picks a row, then shows its harness's view (the search cleared), so the list is the chosen model's own. */
    const choose = async (name) => {
      await pickRow(app, name, HARNESS[name]);
      await showView(app, HARNESS[name]);
      await wait(300);
    };
    const stop = (word) => app.run(`[...document.querySelectorAll('${MP} .u-mp-stop')].find((s) => s.textContent === ${J(word)})?.click()`);

    await tryStep(`${mode} picker`, async () => {
      await home();
      await openPicker(app, chip);
      await choose(m.one);
      await shot("01-standard-only-open");
      await choose(m.two);
      await app.run(`${seg("Fast")}?.click()`);
      await shot("02-two-tier-fast-open");
      await choose(m.three);
      await app.run(`${seg("Ultra Fast")}?.click()`);
      await app.run(`[...document.querySelectorAll('${MP} .u-mp-stop')].find((s) => s.textContent === 'Max')?.click()`);
      await shot("03-three-tier-ultrafast-7-stops-open");
      // The same model under OpenCode, which takes no speed: no control, Standard.
      await app.run(`document.querySelector('${MP} .u-mp-hs [aria-label="OpenCode"]')?.click()`);
      await wait(300);
      await shot("03b-opencode-twin-no-speed", { strip: await app.run(`!!document.querySelector('${MP} .u-mp-spd')`) });
      await close();
    });
    await tryStep(`${mode} chips`, async () => {
      // The shut chip on each: picked and closed, the composer in sight.
      for (const [n, name, speed] of [["04", m.three, "Standard"], ["05", m.two, "Fast"], ["06", m.three, "Ultra Fast"]]) {
        await openPicker(app, chip);
        await choose(name);
        await app.run(`${seg(speed)}?.click()`);
        await close();
        await shot(`${n}-chip-${speed.toLowerCase().replace(" ", "")}`, { fit: await app.run(`${chip}?.parentElement?.dataset.pkFit ?? null`), chip: await app.run(`${chip}?.getAttribute('aria-label')`) });
      }
    });
    // A narrow phone (320x568): the choice line steps down (`data-pk-fit`), the speed's word leaves with the effort's,
    // its bolts stay.
    if (d.name === "phone")
      await tryStep(`${mode} narrow chips`, async () => {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });
        await home();
        await app.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });
        await wait(600);
        for (const [n, name, effort, speed] of [["10", m.three, "Max", "Ultra Fast"], ["11", m.two, "High", "Fast"]]) {
          await openPicker(app, chip);
          await choose(name);
          await stop(effort);
          await app.run(`${seg(speed)}?.click()`);
          await close();
          await wait(400);
          const line = await app.run(`(() => { const r = ${chip}?.parentElement; const s = ${chip}?.querySelector('.u-mp-chip-s'); return { fit: r?.dataset.pkFit ?? null, word: s ? getComputedStyle(s.querySelector('span')).display : null, bolts: s?.querySelectorAll('svg path').length ?? 0, over: r ? r.scrollWidth - r.clientWidth : null }; })()`);
          await shot(`${n}-chip-narrow-320-${speed.toLowerCase().replace(" ", "")}`, { line, chip: await app.run(`${chip}?.getAttribute('aria-label')`) });
        }
        // The 3-tier control open on the 320px sheet: every choice's words whole.
        await openPicker(app, chip);
        await choose(m.three);
        await app.run(`${seg("Ultra Fast")}?.click()`);
        const cut = await app.run(`[...document.querySelectorAll('${MP} .u-mp-spd-o > span')].filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent)`);
        await shot("12-narrow-320-three-tier-open", { cut });
        await close();
        await home();
      });
    await tryStep(`${mode} roles`, async () => {
      if (!project) throw new Error("no project in the demo");
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "roles" } })`);
      const roleChip = `document.querySelector('.rlc .u-mp-chip')`;
      await app.until(`!!${roleChip}`, 20_000);
      await openPicker(app, roleChip);
      await choose(m.three);
      await shot("07-roles-picker-option-a");
      // Back as it was: the role at Standard.
      await app.run(`${seg("Standard")}?.click()`);
      await close();
    });
    await tryStep(`${mode} dictation`, async () => {
      await app.run(`__pill.openSystem("Dictation", null, true)`);
      const cleanup = `[...document.querySelectorAll('.us-page .u-set-voice section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
      await app.until(`!!${cleanup}?.querySelector('.u-mp-chip')`, 20_000);
      await openPicker(app, `${cleanup}.querySelector('.u-mp-chip')`);
      for (const name of [m.two, m.three]) {
        await search(app, name);
        await wait(300);
        if (!(await app.run(`!!${rowOf(name, HARNESS[name])}`))) continue;
        await app.run(`${rowOf(name, HARNESS[name])}.querySelector('.u-mp-pick').click()`);
        break;
      }
      await search(app, "");
      await shot("08-dictation-cleanup-no-speed", { strip: await app.run(`!!document.querySelector('${MP} .u-mp-spd')`) });
      await close();
    });
    await tryStep(`${mode} memory`, async () => {
      await app.run(`__pill.openSystem("Memory", null, true)`);
      const trigger = `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'Memory model')?.querySelector('.u-mp-chip')`;
      await app.until(`!!${trigger}`, 20_000);
      await openPicker(app, trigger);
      for (const name of [m.two, m.three]) {
        await search(app, name);
        await wait(300);
        if (!(await app.run(`!!${rowOf(name, HARNESS[name])}`))) continue;
        await app.run(`${rowOf(name, HARNESS[name])}.querySelector('.u-mp-pick').click()`);
        break;
      }
      await search(app, "");
      await shot("08b-memory-model-no-speed", { strip: await app.run(`!!document.querySelector('${MP} .u-mp-spd')`) });
      await close();
    });
    await tryStep(`${mode} naming`, async () => {
      await app.run(`(location.hash = '#/settings/models/naming', true)`);
      const trigger = `document.querySelector('.us-page .u-set-models')?.querySelector('.u-mp-chip:not([aria-label="Add fallback"])')`;
      await app.until(`!!${trigger}`, 20_000);
      await openPicker(app, trigger);
      await search(app, m.two);
      await wait(300);
      if (await app.run(`!!${rowOf(m.two, HARNESS[m.two])}`)) await app.run(`${rowOf(m.two, HARNESS[m.two])}.querySelector('.u-mp-pick').click()`);
      await wait(300);
      if (await app.run(`!!document.querySelector('${MP} .u-mp-q')`)) await search(app, "");
      if (!(await app.run(`!!document.querySelector('${MP}')`))) await openPicker(app, trigger);
      await shot("08c-naming-threads-no-speed", { strip: await app.run(`!!document.querySelector('${MP} .u-mp-spd')`) });
      await close();
    });
    await tryStep(`${mode} new project`, async () => {
      cmd(app.hub, "workspace.set_default_model", { model: m.two, speed: "fast" });
      await home();
      await app.run(`window.__pillNewProject?.open(); true`);
      const plinth = `document.querySelector('.np-role .u-mp-chip')`;
      await app.until(`document.querySelectorAll('.np-role .u-mp-chip').length >= 2`, 20_000);
      const faces = await app.run(`[...document.querySelectorAll('.np-role .u-mp-chip')].map((c) => c.getAttribute('aria-label'))`);
      await openPicker(app, plinth);
      await search(app, "");
      await shot("09-new-project-roles-standard", { plinths: faces });
      await close();
      cmd(app.hub, "workspace.set_default_model", { model: m.two });
    });
  }
  m.router.close();
  await app.close();
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
if (failed.length) {
  console.error(`${failed.length} failed:\n${failed.join("\n")}`);
  process.exitCode = 1;
}
