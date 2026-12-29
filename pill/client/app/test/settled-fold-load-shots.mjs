// Pictures of the sidebar's Settled fold as a device that holds nothing loads the app, for looking at by eye (UI Quality
// Gate L3): Home and a project with nothing settled (no Settled at all), then a project with some (Settled and its count,
// closed as it loads, then opened). Desktop 1440x900, tablet 834x1194 and phone 390x844 (both touch, coarse pointer), Ink
// (dark) and Paper (light). Not a test, though what each picture shows of Settled is checked and kept in `facts.json`.
// CHROME=… node test/settled-fold-load-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, openAppWithRoom as openApp } from "./browser.mjs";
import { reloadCold } from "./cold-device.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/settled-fold-load");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const facts = [];
const SETTLED = `document.querySelector('.col section.tfl[aria-label=Settled]')`;
const FACT = `(() => { const f = ${SETTLED}; return f ? { count: f.querySelector('.rc')?.textContent ?? null, open: f.querySelector('.fh').getAttribute('aria-expanded') === 'true', rows: f.querySelectorAll('li.trw').length } : null; })()`;

function seed(hub) {
  const made = (name, args) => cmd(hub, name, args).result.output.row.id;
  const project = (name, open, settled) => {
    const id = made("project.create", { name });
    const threads = [...settled, ...open].map((title) => made("thread.create", { project: id, title, harness: "claude-code" }));
    for (const thread of threads.slice(0, settled.length)) cmd(hub, "thread.archive", { thread });
    return id;
  };
  return {
    fresh: project("Field notes", ["Plan the autumn survey", "Which lens for the marsh?", "Sort last week's photos"], []),
    worked: project("Orchard launch", ["Draft the opening day plan", "Signs for the car park", "Who runs the cider press?"], ["Pick the opening date", "Quote for the marquee", "Order the paper bags"]),
  };
}

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const app = await openApp({ width, height });
  try {
    const at = seed(app.hub);
    const touch = device !== "desktop";
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      const shoot = async (scene, want) => {
        const fact = await app.run(FACT);
        const said = await app.run(`document.documentElement.dataset.mode`);
        facts.push({ device, theme, scene, settled: fact });
        if (said !== mode || J(fact) !== J(want)) throw new Error(`${device} ${theme} ${scene}: ${said}, Settled ${J(fact)}, not ${J(want)}`);
        await app.shot(join(out, `${device}-${theme}-${scene}.png`));
      };
      // Each place loaded by a device that holds nothing, its pages read.
      const load = async (project) => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
        if (device === "phone") await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
        if (touch) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        }
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
        await wait(500);
        await reloadCold(app);
        await app.until(`__pill.the().status.workingSetActive === true && __pill.the().status.caughtUp === true && !!document.querySelector('.col li.trw')`, 30_000);
        await wait(2000);
      };
      await load(null);
      await shoot("1-home-none-settled", null);
      await load(at.fresh);
      await shoot("2-project-none-settled", null);
      await load(at.worked);
      await shoot("3-project-settled-closed", { count: "3", open: false, rows: 0 });
      await app.run(`(${SETTLED}.querySelector('.fh').click(), true)`);
      await wait(900);
      await shoot("4-project-settled-open", { count: "3", open: true, rows: 3 });
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "facts.json"), `${J(facts, null, 1)}\n`);
console.log(J(facts));
