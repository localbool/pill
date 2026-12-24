// The one visible change of the `:has()` wave (wiki waves/active #42014, design/screens.css): an open queue entry's
// padding (`.sec` --pad 24, `.qw` 4px) was held to the app's frame (`.scr:has(.qda>.btn)`), so it reached any `.s10h`
// overlay opened over the queue (Search, Go to file); it is now held to the queue's own pane. For each build given:
// the queue with an entry open, then Search and Go to file over it, Desktop 1440x900 (a mouse) and Tablet 834x1194 (a
// finger), Ink and Paper, each with what the overlay's `.sec`/`.qw` computed to. On the last build also a role's
// sheet, whose help-tip labels (`[data-has-inf]`) are read against the `:has(>.inf)` they stand for. Not a test.
//
// CHROME=… node test/css-has-queue-shots.mjs <folder> <name>=<dist folder> [<name>=<dist folder> …]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const [outArg, ...builds] = process.argv.slice(2);
const out = resolve(outArg ?? "css-has-queue");
mkdirSync(out, { recursive: true });
const VIEWS = [
  { name: "desktop", width: 1440, height: 900, coarse: false },
  { name: "tablet", width: 834, height: 1194, coarse: true },
];
const results = [];
const setMode = (app, mode) => app.run(`(() => { document.documentElement.dataset.mode = ${J(mode)}; const s = document.querySelector('.scr.app'); if (s) s.dataset.mode = ${J(mode)}; return true; })()`);
const go = (app, project, screen) => app.run(`(__pill.go({ project: ${J(project ?? null)}, screen: ${J(screen)} }), true)`);
const esc = (app) => app.run(`(document.activeElement?.blur?.(), document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
/** What an overlay's own `.sec` and `.qw` computed to, and the queue's. */
const READ = (overlay) => `(() => {
  const o = document.querySelector(${J(overlay)});
  const pad = (e) => e && { pad: getComputedStyle(e).getPropertyValue('--pad').trim(), pr: getComputedStyle(e).paddingRight };
  return {
    overlay: !!o,
    overlaySec: o ? o.querySelectorAll('.sec').length : null, overlayQw: o ? o.querySelectorAll('.qw').length : null,
    overlayFirstSec: pad(o?.querySelector('.sec')), overlayFirstQw: pad(o?.querySelector('.qw')),
    queueOpen: !!document.querySelector('.main.s10h .qda > .btn'),
    queueQw: pad(document.querySelector('.main.s10h .qw')), queueSec: pad(document.querySelector('.main.s10h .sec')),
  };
})()`;

for (const spec of builds) {
  const [name, dist] = spec.split("=");
  for (const v of VIEWS) {
    const app = await openApp({ width: v.width, height: v.height, quiet: true, hover: !v.coarse, dist: resolve(dist) });
    try {
      if (v.coarse) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      }
      const project = app.world.projects[0];
      for (const mode of ["ink", "paper"]) {
        const shot = async (what, overlay) => {
          const file = `${what}-${name}-${v.name}-${mode}.png`;
          await setMode(app, mode);
          await sleep(300);
          await app.shot(join(out, file));
          const data = await app.run(READ(overlay));
          results.push({ build: name, view: v.name, mode, what, file, ...data });
        };
        try {
          await setMode(app, mode);
          await go(app, project, { kind: "queue" });
          await app.until(`!!document.querySelector('.main.s10h .qe .qeb')`, 30_000);
          await app.run(`(() => { const b = document.querySelector('.main.s10h .qe .qeb[aria-expanded=false]'); b?.click(); return true; })()`);
          await app.until(`!!document.querySelector('.main.s10h .qda > .btn')`, 10_000);
          await shot("queue-open", ".main.s10h");
          // Search over it.
          await app.run(`(document.querySelector('.app.r27 > .sh [aria-label=Search]')?.click(), true)`);
          await app.until(`!!document.querySelector('.s10h.srw')`, 10_000);
          await shot("queue-search", ".s10h.srw");
          await esc(app);
          await app.until(`!document.querySelector('.s10h.srw')`, 5_000).catch(() => {});
          // Go to file over it (Ctrl+P, the app's own shortcut).
          await app.run(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true })), true)`);
          await app.until(`!!document.querySelector('.s10h.fx-gw')`, 10_000);
          await shot("queue-goto", ".s10h.fx-gw");
          await esc(app);
        } catch (e) {
          results.push({ build: name, view: v.name, mode, what: "queue", error: String(e?.message ?? e).slice(0, 300) });
          await esc(app).catch(() => {});
        }
        // A role's sheet: its help-tip labels against the `:has()` they stand for (the last build, the branch).
        if (spec === builds.at(-1)) {
          try {
            await go(app, project, { kind: "roles" });
            await app.until(`!!document.querySelector('button[aria-label^="Edit "]')`, 20_000);
            await app.run(`(document.querySelector('button[aria-label^="Edit "]').click(), true)`);
            await app.until(`!!document.querySelector('.stfr')`, 10_000);
            await setMode(app, mode);
            await sleep(300);
            const file = `roles-edit-${name}-${v.name}-${mode}.png`;
            await app.shot(join(out, file));
            const eq = await app.run(`(() => { const n = (s) => document.querySelectorAll(s).length; const first = document.querySelector('[data-has-inf] > :first-child'); return { hasInf: n(':is(.ilb,.hlp):has(>.inf)'), dataInf: n(':is(.ilb,.hlp)[data-has-inf]'), firstWs: first && getComputedStyle(first).whiteSpace }; })()`);
            results.push({ build: name, view: v.name, mode, what: "roles-edit", file, ...eq });
          } catch (e) {
            results.push({ build: name, view: v.name, mode, what: "roles-edit", error: String(e?.message ?? e).slice(0, 300) });
          }
          await esc(app).catch(() => {});
        }
      }
    } finally {
      await app.close();
    }
  }
}
writeFileSync(join(out, "queue.json"), J(results, null, 1));
for (const r of results) console.log(`queue-shots: ${J(r)}`);
const bad = results.filter((r) => r.error || (r.what === "roles-edit" && (r.hasInf !== r.dataInf || r.dataInf === 0)));
console.log(`queue-shots: ${results.length - bad.length}/${results.length} ok`);
if (bad.length) process.exitCode = 1;
