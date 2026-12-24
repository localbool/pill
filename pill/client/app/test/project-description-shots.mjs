// Screenshots of HM-10's two surfaces, for a look (the UI Quality Gate's Layer 3): in Dark and in Light, at 1440x900
// (mouse), 834x1194 and 390x844 (finger). A project's settings with its Description row set and not set, the
// Description sheet (as typed, and over the most). New project asks no description: its Hive asks it in Project setup.
//   node test/project-description-shots.mjs [out dir] [--modes ink,paper] [--widths 1440,834,390] [--emit]
//   (a release pill-hub built, CHROME set). `--emit` also prints each shot as one `SHOT <name> <base64 webp>` line, at
//   1x and in WebP, for a box whose files are not kept after it (a cloud sandbox's job): its PNGs stay at 2x.
import { mkdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const out = argv[0] && !argv[0].startsWith("--") ? argv[0] : "/tmp/hm10-screenshots";
mkdirSync(out, { recursive: true });
const emit = argv.includes("--emit");
const MODES = (flag("--modes") ?? "ink,paper").split(",");
const widths = (flag("--widths") ?? "1440,834,390").split(",").map(Number);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
].filter(([w]) => widths.includes(w));
const ROW = `[...document.querySelectorAll('.pjp .pjr')].find((r) => r.querySelector('.pjr-n')?.textContent.trim() === 'Description')`;
const SHEET = `[...document.querySelectorAll('.u-sheet')].find((s) => s.querySelector('.u-sheet-h > :first-child')?.textContent.trim() === 'Description')`;
const FIELD = `${SHEET}?.querySelector('textarea.u-input')`;
const setValue = (el, proto, value) => `(() => { const i = ${el}; if (!i) return false; Object.getOwnPropertyDescriptor(${proto}.prototype, 'value').set.call(i, ${J(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const SAID = "Writes and ships the harbor guides: release notes, the docs site and the onboarding tour. Coordinate here before changing anything a new member reads first.";
const shots = [];

const app = await openApp({ realistic: true });
try {
  const base = `http://127.0.0.1:${app.port}/`;
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 60_000);
  const projects = await app.run(`new Promise((done) => { const off = __pill.the().watchList({ kind: "project" }, (keys) => { if (keys.length) { off(); done(keys); } }); setTimeout(() => done([]), 5000); })`);
  const [said, unsaid] = projects;
  if (!said || !unsaid) throw new Error(`the demo needs two projects: ${J(projects)}`);
  await app.run(`(async () => { const p = __pill.the(); await p.send("project.set_description", { project: ${J(said)}, description: ${J(SAID)} }).answer; await p.send("project.set_description", { project: ${J(unsaid)} }).answer; return true; })()`);
  const go = async (mode, hash, ready, ms = 20_000) => {
    await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}${hash}` });
    await app.until(ready, ms).catch(() => console.error(`not ready: ${hash} (${ready})`));
    await wait(900);
  };
  const shot = async (name) => {
    const path = `${out}/${name}.png`;
    await app.shot(path);
    shots.push(path);
    if (emit) {
      // At 1x for the line: the same frame, a quarter of the pixels (drawn smaller, not laid out again: the browser
      // keeps its launch scale, browser.mjs).
      const [w, h] = current;
      const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 60, clip: { x: 0, y: 0, width: w, height: h, scale: 1 / app.scale } });
      console.log(`SHOT ${name} ${g.data}`);
    }
  };
  let current = [1440, 900];
  for (const mode of MODES) {
    for (const [w, h, finger] of VIEWPORTS) {
      current = [w, h];
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: w <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      const at = `${mode === "ink" ? "dark" : "light"}-${w}x${h}`;
      await go(mode, `#/settings/projects/${said}`, `!!${ROW}?.querySelector('.pjr-s')`);
      await shot(`${at}-1-project-settings-description-set`);
      await go(mode, `#/settings/projects/${unsaid}`, `${ROW}?.querySelector('.pjv')?.textContent.trim() === 'Not set'`);
      await shot(`${at}-2-project-settings-description-not-set`);
      await go(mode, `#/settings/projects/${said}`, `!!${ROW}?.querySelector('.pjr-s')`);
      await app.run(`${ROW}.click()`);
      await app.until(`!!${FIELD}`, 10_000).catch(() => console.error(`${at}: no Description sheet`));
      await wait(600);
      await shot(`${at}-3-description-sheet`);
      await app.run(setValue(FIELD, "HTMLTextAreaElement", "y".repeat(301)));
      await app.run(`[...${SHEET}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')?.click()`);
      await app.until(`!!${SHEET}?.querySelector('.u-field[data-state=error]')`, 5_000).catch(() => console.error(`${at}: no fault said`));
      await wait(300);
      await shot(`${at}-4-description-sheet-too-long`);
    }
  }
  console.log(J(shots, null, 1));
} finally {
  await app.close();
}
