// Pictures of Settings > Voice > Cleanup with "Skip short dictations" on and "Short under 40 words" (waves/active
// #37041), for the UI Quality Gate's look by eye (layer 3) and the owner's visual sign-off: at the desktop (1440x900, a
// mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Dark (ink) and Light (paper). Cleanup
// is turned on first (the demo's own harness model), so the pictures show it as a member who uses it sees it. Not a
// test: what did not draw as it should is said as FAIL lines, and the run exits 1.
//
//   CHROME=/path/to/chrome node test/dictation-short-skip-shots.mjs [out dir]     (a release pill-hub built)

import { mkdirSync, writeFileSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/short-skip-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const shots = [];

const part = `document.querySelector('.us-page .u-set-voice')`;
const cleanup = `[...(${part}?.querySelectorAll('section') ?? [])].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
const rowNamed = (name) => `[...(${cleanup}?.querySelectorAll('.u-row') ?? [])].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === ${J(name)})`;
const cleanSwitch = `${rowNamed("Clean up dictated text")}?.querySelector('[role=switch]')`;
const skipSwitch = `${rowNamed("Skip short dictations")}?.querySelector('[role=switch]')`;
const shortBox = `${rowNamed("Short under")}?.querySelector('input.us-step-n')`;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

async function session(app, frames) {
  const base = `http://127.0.0.1:${app.port}/`;
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
  // Cleanup on, as a member who uses it has it; the short-dictation setting as it comes (on, 40 words).
  await app.send("Page.navigate", { url: `${base}#/settings/voice` });
  await app.until(`!!${cleanSwitch}`, 30_000).catch(() => fails.push("FAIL Cleanup's switch never drew"));
  if ((await app.run(`${cleanSwitch}?.getAttribute('aria-checked')`)) !== "true") {
    await app.run(`${cleanSwitch}.click()`);
    await app.until(`${cleanSwitch}.getAttribute('aria-checked') === 'true'`, 10_000).catch(() => fails.push("FAIL Cleanup did not turn on"));
  }
  for (const f of frames) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
    if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, look] of MODES) {
      const name = `${f.name}-${look}`;
      await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}#/settings/voice` });
      const ready = `document.documentElement.dataset.mode === ${J(mode)} && ${shortBox}?.value === '40' && ${skipSwitch}?.getAttribute('aria-checked') === 'true' && ${cleanSwitch}?.getAttribute('aria-checked') === 'true' && !!${cleanup}?.querySelector('textarea')`;
      if (!(await app.until(ready, 30_000).then(() => true, () => false))) {
        fails.push(`FAIL ${name}: Cleanup with Skip short on at 40 words never drew`);
        continue;
      }
      // Cleanup's heading at the top of the window, its rows and Prompt in view.
      await app.run(`(() => { ${cleanup}.scrollIntoView({ block: 'start' }); return true; })()`);
      await wait(700);
      const look_ = await app.run(`(() => {
        const ctl = ${rowNamed("Short under")}.querySelector('.u-set-short-ctrl'), col = ${part};
        const c = ctl.getBoundingClientRect(), k = col.getBoundingClientRect(), s = ctl.querySelector('.us-step').getBoundingClientRect(), u = ctl.querySelector('.us-step-u').getBoundingClientRect();
        return {
          names: [...${cleanup}.querySelectorAll('ul.u-list > li .u-row-n')].map((n) => n.textContent.trim()),
          inside: c.right <= k.right + 0.5 && c.left >= k.left - 0.5,
          oneLine: Math.abs((u.top + u.bottom) / 2 - (s.top + s.bottom) / 2) <= 2,
          step: [Math.round(s.width), Math.round(s.height)],
          sideways: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1,
          coarse: matchMedia('(pointer: coarse)').matches,
        };
      })()`);
      if (J(look_.names) !== J(["Clean up dictated text", "Skip short dictations", "Short under", "Model"])) fails.push(`FAIL ${name}: rows ${J(look_.names)}`);
      if (!look_.inside || !look_.oneLine) fails.push(`FAIL ${name}: the count and its unit ${J(look_)}`);
      if (look_.sideways) fails.push(`FAIL ${name}: the page scrolls sideways`);
      if (f.finger && look_.step[1] !== 44) fails.push(`FAIL ${name}: a finger's count is ${look_.step[1]} tall, not 44`);
      const path = `${out}/short-skip-${name}.png`;
      await app.shot(path);
      shots.push({ name, path, frame: [f.width, f.height], finger: f.finger, look: look_ });
    }
  }
}

const mouse = await openApp({ width: 1440, height: 900, hover: true, threads: 1 });
try {
  await session(mouse, FRAMES.filter((f) => !f.finger));
} finally {
  await mouse.close();
}
const finger = await openApp({ width: 834, height: 1194, threads: 1 });
try {
  await session(finger, FRAMES.filter((f) => f.finger));
} finally {
  await finger.close();
}
writeFileSync(`${out}/manifest.json`, J({ shots, fails }, null, 1));
console.log(J(shots.map((s) => s.path), null, 1));
if (fails.length) {
  console.error(fails.join("\n"));
  process.exit(1);
}
