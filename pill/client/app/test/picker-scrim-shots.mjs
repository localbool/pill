// Pictures of Settings › Models' Default model picker (UI Quality Gate L2/L3; waves/active #37458): the popover on the
// desktop (1440x900, mouse) and an iPad (834x1194, touch, coarse pointer), and the phone's sheet (390x844, touch,
// coarse pointer) after a finger dragged down its scrim, still up. Ink (dark) and Paper (light). Not a test: what each
// picture showed is written to notes.txt beside it.
// CHROME=… node test/picker-scrim-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots/picker-scrim");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const MODELS = `__pill.go({ project: null, screen: { kind: "settings-page", area: "models" } })`;
const DM = `document.querySelector('.us-page .u-set-models .u-mp-chip[aria-label^="Default model"]')`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, threads: 40, hover: !touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(MODELS);
      await app.until(`!!${DM}`, 20_000);
      await app.run(`${DM}.click()`);
      await app.until(`!!document.querySelector('.u-mp .u-mp-q')`, 15_000);
      await wait(900);
      let dragged = "";
      if (device === "phone") {
        // A finger dragged down the scrim, and its fling run out: the sheet stays up.
        const touchAt = (type, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 195, y, id: 1 }] });
        await touchAt("touchStart", 40);
        for (let i = 1; i <= 10; i++) {
          await touchAt("touchMove", 40 + 20 * i);
          await wait(16);
        }
        await touchAt("touchEnd");
        await wait(900);
        dragged = " after a 200px drag down its scrim";
      }
      const seen = await app.run(`(() => { const m = document.querySelector('.u-mp'); if (!m) return { open: false }; const r = m.getBoundingClientRect(); return { open: true, presentation: m.dataset.presentation ?? 'popover', driver: m.dataset.driver ?? '', box: [r.top, r.bottom, r.left, r.right].map(Math.round) }; })()`);
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode}-default-model-picker.png`;
      await app.shot(join(out, name));
      notes.push(`${name}${dragged}: ${JSON.stringify(seen)}`);
      await app.run(`document.querySelector('.u-mp .u-mp-sheet-h [aria-label=Close]')?.click() ?? document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await wait(600);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
