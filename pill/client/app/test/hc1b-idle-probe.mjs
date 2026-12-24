// What an idle thread costs the page (ADEMark A6, HC-1B), for the record: a thread open with its Desk pal, the
// composer's mic and Read aloud, left alone for 10 s. Counts every requestAnimationFrame the page asks for, every
// interval fire and the long tasks, and says how the Pill Pal stood (live or its still picture, software read by
// name or by cost). `--force-live` holds the pal live on software WebGL, as the pillpal tests do. Not a test.
// CHROME=… node test/hc1b-idle-probe.mjs [--force-live]

import { openApp } from "./browser.mjs";

const force = process.argv.includes("--force-live");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const BOOT = `${force ? "window.__pillPalForceLive = true;" : ""}
(() => {
  const c = (window.__idle = { raf: 0, fires: 0, long: 0, longMs: 0 });
  const raf = window.requestAnimationFrame.bind(window);
  c.sites = {};
  window.requestAnimationFrame = (fn) => {
    c.raf++;
    if (c.on) { const at = (new Error().stack || '').split('\\n').slice(2, 4).map((l) => l.trim().replace(/^at /, '').replace(/https?:\\/\\/[^/]+/, '')).join(' < '); c.sites[at] = (c.sites[at] || 0) + 1; }
    return raf(fn);
  };
  const set = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...rest) => set((...a) => { c.fires++; return typeof fn === 'function' ? fn(...a) : undefined; }, ms, ...rest);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { c.long++; c.longMs += e.duration; } }).observe({ type: 'longtask', buffered: false }); } catch {}
})();`;

const app = await openApp({ width: 1440, height: 900, webgl: true, threads: 5 });
try {
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: BOOT });
  await app.run(`window.__stale = true; location.reload()`);
  await app.until(`!window.__stale && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  const thread = app.world.threads[0];
  await app.run(`__pill.go({ project: ${J(app.world.projects[0])}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#msg') && document.querySelectorAll('.th .ag p').length > 0`, 30_000);
  // settle: the pal mounted (or kept its still picture), its first frames drawn, the stills' renderer retired
  await wait(8000);
  const st0 = await app.run(`window.__pillPal ? __pillPal.stats().rendered : null`);
  await app.run(`(window.__idle.on = true)`);
  const at0 = await app.run(`({ ...window.__idle })`);
  await wait(10_000);
  const at1 = await app.run(`({ ...window.__idle })`);
  const state = await app.run(`({ renderer: (() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return null; const e = gl.getExtension('WEBGL_debug_renderer_info'); const n = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); gl.getExtension('WEBGL_lose_context')?.loseContext(); return n; })(), pal: [...document.querySelectorAll('.pps, .ab-av')].map((e) => e.dataset.pal), stage: window.__pillStage ? __pillStage.stats() : null, stills: window.__pillPal ? __pillPal.stats() : null })`);
  console.log(
    "IDLE " +
      J({
        chrome: await app.send("Browser.getVersion").then((v) => v.product).catch(() => null),
        forceLive: force,
        rafPerSec: (at1.raf - at0.raf) / 10,
        intervalFiresPerSec: (at1.fires - at0.fires) / 10,
        longTasks: at1.long - at0.long,
        longTaskMs: Math.round(at1.longMs - at0.longMs),
        rafSites: Object.entries(at1.sites).sort((a, b) => b[1] - a[1]).slice(0, 6),
        stillsDrawnInWindow: st0 === null ? null : (await app.run(`__pillPal.stats().rendered`)) - st0,
        ...state,
      }),
  );
} finally {
  await app.close();
}
