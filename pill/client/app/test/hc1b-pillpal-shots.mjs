// Pictures for the UI Quality Gate's visual pass on HC-1B (PillPal idle gating, warm shaders, idle timers): a thread
// with its Desk pal drawn by the live renderer (software WebGL, forced live as the pillpal tests do, held to one pose),
// and at the desktop also as this box really shows it (its still picture), the composer's mic and Read aloud
// on the agent's reply, at the desktop (1440x900, a mouse), two tablets (1024x768 and 834x1194, a finger) and a phone
// (390x844, a finger), each in Ink (dark) and Paper (light). Beside each picture, how the pal stood: frames drawn and
// frames asked for over 5 s at rest (0 asked is the gate), and the 500ms clocks armed (0 while idle). Not a test.
// CHROME=… node test/hc1b-pillpal-shots.mjs <folder> [--webp] (PNG by default; WebP to carry them out of a sandbox)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
const fmt = process.argv.includes("--webp") ? "webp" : "png";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 1024, 768, true],
  ["tablet-portrait", 834, 1194, true],
  ["phone", 390, 844, true],
];
const BOOT = `window.__pillPalForceLive = true;
(() => {
  const set = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
  const live = new Map();
  window.setInterval = (fn, ms, ...rest) => { const id = set(fn, ms, ...rest); live.set(id, Number(ms) || 0); return id; };
  window.clearInterval = (id) => { live.delete(id); return clear(id); };
  window.__intervals = (ms) => [...live.values()].filter((m) => ms === undefined || m === ms).length;
})();
(() => {
  const local = { name: 'Local voice', lang: 'en-US', localService: true, voiceURI: 'local', default: true };
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  if (window.speechSynthesis) { speechSynthesis.getVoices = () => [local]; speechSynthesis.speak = () => {}; speechSynthesis.cancel = () => {}; }
})();`;

const report = [];
const t0 = Date.now();
const say = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
/** Never hang on a page that is slow to answer (software WebGL on a loaded box): give up on the step instead. */
const guard = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: no answer in ${ms}ms`)), ms))]);

// `live`: the pal drawn by the live renderer, held to one still pose (reduced motion) so software WebGL draws it once
// and the page stays free to answer; `still`: what this box really shows (SwiftShader is read as software: the still
// picture). Both at the device's 2x.
const ONLY = (process.env.HC1B_VIEWS || "").split(",").filter(Boolean);
const PASSES = [...VIEWS.map((v) => [...v, "live"]), [...VIEWS[0], "still"]].filter(([view]) => !ONLY.length || ONLY.includes(view));
for (const [view, width, height, finger, pass] of PASSES) {
  say(`open ${view} ${width}x${height} ${pass}`);
  const app = await guard(openApp({ width, height, webgl: true, threads: 1, hover: !finger }), 90_000, "openApp");
  try {
    await guard(app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: finger }), 15_000, "metrics");
    if (finger) await guard(app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }), 15_000, "touch");
    if (pass === "live") await guard(app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }), 15_000, "media");
    await guard(app.send("Page.addScriptToEvaluateOnNewDocument", { source: pass === "live" ? BOOT : BOOT.replace("window.__pillPalForceLive = true;", "") }), 15_000, "boot");
    await guard(app.run(`window.__stale = true; location.reload()`), 15_000, "reload");
    await guard(app.until(`!window.__stale && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000), 45_000, "app");
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    await guard(app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`), 15_000, "go");
    await guard(app.until(`!!document.querySelector('#msg') && document.querySelectorAll('.th .ag p').length > 0`, 30_000), 45_000, "thread");
    for (const m of ["ink", "paper"]) {
      const name = `${view}-${m === "ink" ? "dark" : "light"}${pass === "still" ? "-still" : ""}`;
      try {
        await guard(app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`), 15_000, "mode");
        // the pal drawn (live, or its still picture), then at rest
        await guard(app.until(`!!document.querySelector('.pps[data-pal=live], .ab-av[data-pal=3d]') || !document.querySelector('.pps, .ab-av')`, 30_000), 45_000, "pal").catch((e) => say(name, String(e.message)));
        await guard(app.until(`!window.__pillStage || !__pillStage.stats().running`, 20_000), 30_000, "rest").catch((e) => say(name, String(e.message)));
        await wait(600);
        const before = await guard(app.run(`window.__pillStage ? __pillStage.stats() : null`), 15_000, "stats");
        await wait(5000);
        const after = await guard(app.run(`window.__pillStage ? __pillStage.stats() : null`), 15_000, "stats");
        const facts = await guard(app.run(`({ pal: [...document.querySelectorAll('.pps, .ab-av')].map((e) => e.dataset.pal), mics: document.querySelectorAll('.vb').length, reads: document.querySelectorAll('.plb').length, clocks500: __intervals(500) })`), 15_000, "facts");
        const { data } = await guard(app.send("Page.captureScreenshot", { format: fmt, ...(fmt === "png" ? {} : { quality: 92 }), captureBeyondViewport: false }), 60_000, "shot");
        writeFileSync(join(out, `${name}.${fmt}`), Buffer.from(data, "base64"));
        const row = { name, width, height, pass, ...facts, frames5s: after && before ? after.frames - before.frames : null, asked5s: after && before ? after.asked - before.asked : null, checks: after?.checks ?? null, napping: after?.napping ?? null };
        report.push(row);
        say(JSON.stringify(row));
      } catch (e) {
        say(`skip ${name}: ${String(e.message).slice(0, 300)}`);
      }
    }
  } catch (e) {
    say(`skip ${view} ${pass}: ${String(e.message).slice(0, 300)}`);
  } finally {
    await guard(app.close(), 30_000, "close").catch(() => null);
  }
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
say("shots done");
process.exit(0);
