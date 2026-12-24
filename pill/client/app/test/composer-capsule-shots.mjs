// Pictures and measures of a thread's composer at rest, for the padding at its start: a desktop's wide window and a
// narrow one, an iPad on its side and upright, and a phone, Dark and Light, on the real app and a real hub. What the hub
// offers is PILL_DEMO_HUB_ENV's (capsules are on unless it is '{"PILL_HUB_FEATURES":"-capsules"}').
// Not a test: `<frame>-<dark|light>.png` and `measures.json` go to <folder>, and the measures to stdout too.
// Needs target/release/pill-hub and the stand-in node.
// CHROME=… node test/composer-capsule-shots.mjs <folder> [--measure]   (--measure: no pictures)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/composer-capsule");
const pictures = !process.argv.includes("--measure");
mkdirSync(out, { recursive: true });

const FRAMES = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "desktop-narrow", width: 1000, height: 800 },
  { name: "ipad-landscape", width: 1194, height: 834, finger: true },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MEASURE = `(() => {
  const c = document.querySelector('.app.r27>.th form.comp'), b = c.getBoundingClientRect(), s = getComputedStyle(c);
  const at = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - b.left, r: b.right - r.right, b: b.bottom - r.bottom, w: r.width, h: r.height, painted: el.clientHeight, radius: getComputedStyle(el).borderBottomLeftRadius }; };
  return {
    capsule: document.documentElement.hasAttribute('data-capsule'), desk: document.querySelector('.th>.desk')?.dataset.desk, deskIn: c.classList.contains('desk-in'),
    comp: { x: b.left, w: b.width, pl: s.paddingLeft, pr: s.paddingRight, pt: s.paddingTop, pb: s.paddingBottom, radius: s.borderBottomLeftRadius },
    attach: at(c.querySelector('[aria-label=Attach]')), send: at(c.querySelector('.sendc>button[type=submit]')),
    chips: [...c.querySelectorAll(':scope>.comp-r .u-btn:is(.u-mp-chip,.u-mp-place)')].filter((e) => e.getClientRects().length && !e.closest('.pkp')).map((e) => ({ words: e.textContent.trim(), ...at(e) })),
  };
})()`;
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

const measures = {};
const app = await openApp({ width: 1440, height: 900, quiet: true });
try {
  const project = app.world.projects[0];
  let rested = null;
  // The project said, not read off the thread's row: just after a reload the row may not be here yet, and the sidebar would be Home's.
  const go = (id) => app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  const REST = `document.querySelector('.app.r27>.th>.desk')?.dataset.desk === 'rest' && !!document.querySelector('.app.r27>.th form.comp>.comp-r .u-btn')`;
  // A project's thread that has come to rest.
  for (const end = Date.now() + 90_000; !rested && Date.now() < end; )
    for (const id of app.world.threads) {
      if ((await app.run(`__pill.the().row('thread', ${J(id)})?.project`)) !== project) continue;
      await go(id);
      if (await app.until(REST, 2_000).then(() => true, () => false)) {
        rested = id;
        break;
      }
    }
  if (!rested) throw new Error("no thread of the project's came to rest");
  for (const mode of ["ink", "paper"]) {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
    for (const f of FRAMES) {
      const finger = !!f.finger;
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Emulation.setEmulatedMedia", { features: [["hover", finger ? "none" : "hover"], ["any-hover", finger ? "none" : "hover"], ["pointer", finger ? "coarse" : "fine"], ["any-pointer", finger ? "coarse" : "fine"]].map(([name, value]) => ({ name, value })) });
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: finger });
      await go(rested);
      await app.until(REST, 15_000);
      await new Promise((r) => setTimeout(r, 900));
      await app.run(frames);
      const name = `${f.name}-${mode === "ink" ? "dark" : "light"}`;
      measures[name] = await app.run(MEASURE);
      console.log(`${name} ${J(measures[name])}`);
      if (pictures) writeFileSync(join(out, `${name}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    }
  }
} finally {
  await app.close();
}
writeFileSync(join(out, "measures.json"), JSON.stringify(measures, null, 1) + "\n");
