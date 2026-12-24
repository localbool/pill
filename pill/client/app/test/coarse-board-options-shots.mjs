// Pictures of a board channel's Options popover open (UI Quality Gate L2/L3): its rows 44px under a finger and on a
// phone's frame, 32 with a mouse. Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse
// pointer), Ink (dark) and Paper (light). Each picture is the popover and the channel tree around it (a JPEG clip at
// 1x, small enough to hand on); what each measured is written to notes.txt beside them. Not a test.
// CHROME=… node test/coarse-board-options-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/coarse-board-options");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const measure = `(() => {
  const m = document.querySelector('.ab-menu[data-open]');
  const t = document.querySelector('.s10m .ab-more[aria-label="Options for #dev/hub"]');
  const r = m.getBoundingClientRect(), tr = t.getBoundingClientRect();
  return {
    rows: [...m.querySelectorAll('.ab-mi')].map((e) => [e.textContent.trim(), Math.round(e.getBoundingClientRect().height * 10) / 10]),
    menu: [r.left, r.top, r.right, r.bottom].map(Math.round), trigger: [tr.left, tr.top, tr.right, tr.bottom].map(Math.round),
    vw: innerWidth, vh: innerHeight,
  };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
      if (await app.run(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'hidden'`)) {
        await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-tree]').click()`);
        await app.until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`);
        await wait(400);
      }
      await app.run(`document.querySelector('.s10m .ab-more[aria-label="Options for #dev/hub"]').click()`);
      await app.until(`document.querySelectorAll('.ab-menu[data-open] .ab-mi').length >= 3`, 10_000);
      await wait(400);
      const m = await app.run(measure);
      // The popover with its trigger row and the tree around it: 300px to either side, 160 above, 120 below, in the window.
      const x = Math.max(0, Math.min(m.menu[0], m.trigger[0]) - 300), y = Math.max(0, Math.min(m.menu[1], m.trigger[1]) - 160);
      const w = Math.min(m.vw, Math.max(m.menu[2], m.trigger[2]) + 300) - x, h = Math.min(m.vh, Math.max(m.menu[3], m.trigger[3]) + 120) - y;
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode}-options.jpg`;
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 72, clip: { x, y, width: w, height: h, scale: 1 } });
      writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      notes.push(`${name}: rows=${J(m.rows)} menu=${J(m.menu)} window=${m.vw}x${m.vh}`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
