// Pictures of an update under way on Settings > Updates and of the hub-restart overlay, for looking at by eye as the
// UI Quality Gate asks: one machine updating (its whole count, never "0 o…"), a fleet saying its stages (the weighted
// bar, the steps, each machine's stage, the tablet's table), paused (the pause mark) and halted (the warning), and
// "Updating the hub to 0.1.1-redpill.18…" in its later phase on a phone, each at the views its state names (desktop
// 1440x900 a mouse, tablet 834x1194 and phone 390x844 a finger), in Ink and Paper. Not a test.
// CHROME=… node test/updates-progress-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
/** The pictures' webp quality (`SHOT_QUALITY`): lower when they must travel as text. */
const QUALITY = Number(process.env.SHOT_QUALITY) || 72;
const UPD = `document.querySelector('.us-page .us-col[aria-label="Updates"]')`;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

/**
 * Each state: the stand-in fleet's options, the views it is shot at, and the overlay's version when it is up over it
 * (shot in its later phase, past 5 s, the longer words).
 */
const STATES = [
  { name: "one-machine", opts: { state: "rolling", nodes: 1, wave: 0, away: false }, views: ["desktop", "tablet", "phone"] },
  { name: "stages", opts: { state: "rolling", nodes: 24, progress: true }, views: ["tablet", "phone"] },
  // A machine draining, its row in view: "Waiting for 2 to finish", the turns, background agents and jobs it waits on as one.
  { name: "drain", opts: { state: "rolling", nodes: 24, progress: true }, views: ["desktop", "tablet", "phone"], drain: true },
  { name: "paused", opts: { state: "paused", nodes: 24 }, views: ["desktop", "phone"] },
  { name: "halted", opts: { state: "halted", nodes: 24 }, views: ["desktop", "phone"] },
  { name: "overlay", opts: { state: "rolling", nodes: 6, wave: 4, away: false, progress: true }, views: ["phone"], overlay: "0.1.1-redpill.18" },
];

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "webp", quality: QUALITY, captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.webp`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

async function open(app, opts) {
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  await app.run(`__pill.fleet.clear()`);
  await wait(200);
  await app.run(`__pill.fleet.fixture(${J(opts)})`);
  await app.run(`(location.hash = '#/settings/updates', true)`);
  await app.until(`!!${UPD}?.querySelector('section.upu')`, 15_000);
  // The machine list read and drawn, where the update has machines.
  if (opts.scope !== "hub") await app.until(`!!${UPD}?.querySelector('section.us-sec[data-sec-name="Machines"] table')`, 15_000).catch(() => {});
}

let failed = 0;
for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const m of ["ink", "paper"]) {
      for (const { name, opts, views, overlay, drain } of STATES) {
        if (!views.includes(view)) continue;
        try {
          await open(app, opts);
          await mode(app, m);
          if (drain) {
            await app.until(`[...${UPD}.querySelectorAll('section.us-sec[data-sec-name="Machines"] :is(tbody tr, li)')].some((tr) => /Waiting for/.test(tr.textContent))`, 15_000);
            await app.run(`([...${UPD}.querySelectorAll('section.us-sec[data-sec-name="Machines"] :is(tbody tr, li)')].filter((tr) => /Waiting for/.test(tr.textContent)).pop().scrollIntoView({ block: "center" }), true)`);
          }
          if (overlay) {
            await app.run(`__pill.showUpdating(${J(overlay)})`);
            await app.until(`document.querySelector('.uphc [data-phase]')?.textContent === 'Waiting for the hub'`, 8_000);
          }
          await shoot(app, `${view}-${m}-${name}`);
          // What the eye should see, said in words too: the count whole, the steps, the bar.
          console.log(
            `facts ${view}-${m}-${name} ` +
              J(
                await app.run(`(() => {
                  const r = ${UPD}?.querySelector('section.upu');
                  const v = [...(r?.querySelectorAll('li') ?? [])].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === 'Machines updated')?.querySelector('.us-row-v');
                  const bar = r?.querySelector('.upg [role=progressbar]');
                  const col = ${UPD}?.getBoundingClientRect();
                  return {
                    count: v?.textContent ?? null,
                    countWhole: v ? v.scrollWidth <= v.clientWidth + 1 : null,
                    bar: bar ? [bar.getAttribute('aria-label'), bar.getAttribute('aria-valuenow')] : null,
                    steps: [...(r?.querySelectorAll('.upst > li') ?? [])].map((li) => li.dataset.state + ':' + li.textContent),
                    stepsInColumn: [...(r?.querySelectorAll('.upst > li') ?? [])].every((li) => li.getBoundingClientRect().right <= (col?.right ?? 0) + 0.5),
                    sideways: document.scrollingElement.scrollWidth > innerWidth,
                    overlay: document.querySelector('.uph .uphc')?.textContent ?? null,
                    drain: [...(${UPD}?.querySelectorAll('section.us-sec[data-sec-name="Machines"] :is(tbody tr, li)') ?? [])].map((tr) => tr.textContent).filter((t) => /Waiting for/.test(t)),
                  };
                })()`),
              ),
          );
          if (overlay) await app.run(`__pill.showUpdating(null)`);
        } catch (e) {
          failed++;
          console.log(`skip ${view}-${m}-${name}: ${String(e.message).slice(0, 300)}`);
        }
      }
    }
  } finally {
    await app.close();
  }
}
console.log(failed ? `${failed} shots failed` : "all shots taken");
process.exit(failed ? 1 : 0);
