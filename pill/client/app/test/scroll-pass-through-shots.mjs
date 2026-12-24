// Pictures for the 4-layer UI gate's visual audit of the feed scroll-trap fix (shell/scrollPassThrough.ts and the CSS
// that hands overscroll on): a thread with a reply's wide viz table, an inline view and code, scrolled so they sit in
// the pane, and an ask with its draft, each at a desktop's 1440x900 (mouse), a tablet's 834x1194 (finger) and a
// phone's 390x844 (finger), Dark and Light. The fix changes no box's size or colour: these are for looking at by eye,
// beside the same views on main. On the app as a person meets it (demo/run.mjs: a real hub, a stand-in node).
//
//   CHROME=<headless chrome> node test/scroll-pass-through-shots.mjs --out <dir>
//
// Writes <dir>/<nn>-<surface>-<device>-<mode>.png and <dir>/manifest.json. Exit 1 on any step that throws.

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp, synced } from "./browser.mjs";

const OUT = resolve(process.argv[process.argv.indexOf("--out") + 1] ?? "scroll-shots");
mkdirSync(OUT, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const manifest = { tool: "scroll-pass-through-shots", shots: [], notes: [] };

const app = await openApp({ width: 1440, height: 900, hover: true });
let code = 0;
try {
  const base = await app.run("location.origin + location.pathname");
  const project = app.world.projects[0];
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Scroll past", harness: "claude-code" }).answer`);
  const thread = made.output.row.id;
  await synced(app, thread);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: "Show me the canvas" }).answer`);
  await app.until(`!!document.querySelector('.th .vtbl .vts') && !!document.querySelector('.th .vhv iframe.vfr')`, 45_000);
  await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return r && r.state !== 'running'; })()`, 30_000);
  const ask = rows(app.hub, "ask").find((a) => a.title === "Answer Morgan on the API change");

  let touched = false;
  let n = 0;
  const frame = async (f, mode) => {
    if (!f.finger && touched) {
      await app.renew();
      touched = false;
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
    if (f.finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      touched = true;
    }
    await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  };
  const shot = async (surface, f, theme) => {
    await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    await sleep(500);
    const file = `${String(++n).padStart(2, "0")}-${surface}-${f.name}-${theme}.png`;
    await app.shot(join(OUT, file));
    const facts = await app.run(`(() => ({ pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', overflowX: document.scrollingElement.scrollWidth > innerWidth + 1 }))()`);
    manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, theme, ...facts });
    console.log(`shot: ${file}`);
  };

  for (const [mode, theme] of MODES) {
    for (const f of FRAMES) {
      await frame(f, mode);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`!!document.querySelector('.th .vtbl .vts')`, 20_000);
      await app.run(`document.querySelector('.th .vtbl').scrollIntoView({ block: 'start' })`);
      await shot("thread-table", f, theme);
      await app.run(`document.querySelector('.th .vhv').scrollIntoView({ block: 'center' })`);
      await shot("thread-view-code", f, theme);
      if (ask) {
        await app.run(`__pill.go({ project: ${J(ask.project ?? null)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
        await app.until(`!!document.querySelector('.main.akv[data-ask] .akv-a')`, 15_000);
        await shot("ask-draft", f, theme);
      } else manifest.notes.push("no draft ask in the seed");
    }
  }
} catch (e) {
  code = 1;
  manifest.notes.push(String(e?.stack ?? e));
  console.error(e);
} finally {
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  await app.close();
}
process.exit(code);
