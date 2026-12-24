// Pictures of a new discussion's composer carrying four tags (UI Quality Gate L2/L3, waves/active #29183): the strip
// wraps on a phone, each tag whole inside it, 6 apart, its x a 44 square under a finger over no other tag or row.
// Desktop 1440x900 (mouse), tablet 834x1194, phone 390x844 and phone SE 375x667 (touch, coarse pointer), Ink (dark)
// and Paper (light). Each picture is the composer and a band of the thread above it (a JPEG at 1x); what each measured
// (the strip, each tag and its x) is written to notes.txt beside them. Not a test.
// CHROME=… node test/composer-tags-strip-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/composer-tags-strip");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));

const measure = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10); };
  const s = document.querySelector('.mns'), c = document.querySelector('.th>.cmp') ?? document.querySelector('.cmp');
  return {
    strip: box(s), cmp: box(c), vw: innerWidth, vh: innerHeight, phn: !!document.querySelector('.app.phn'),
    chips: [...s.querySelectorAll('.mnc')].map((e) => ({ chip: box(e), x: box(e.querySelector('.mnx')) })),
  };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
  ["phone-se", 375, 667],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device.startsWith("phone") });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
      await app.until(`!!document.querySelector('.comp #msg')`, 15_000);
      await app.run(`(() => {
        const t = document.querySelector('#msg');
        t.focus();
        (t instanceof HTMLTextAreaElement ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '') : (t.value = ''));
        t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
        return true;
      })()`);
      await app.send("Input.insertText", { text: "Have @Hive @Workhorse @Review @Deploy look over the launch notes" });
      await app.until(`document.querySelectorAll('.mns .mnc').length === 4`, 10_000);
      await app.run(`document.activeElement?.blur()`);
      await wait();
      const m = await app.run(measure);
      const top = Math.max(0, m.cmp[1] - 120), bottom = Math.min(m.vh, m.cmp[3] + 8);
      const left = device.startsWith("phone") ? 0 : Math.max(0, m.cmp[0] - 24), right = device.startsWith("phone") ? m.vw : Math.min(m.vw, m.cmp[2] + 24);
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode}-composer-tags.jpg`;
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 80, clip: { x: left, y: top, width: right - left, height: bottom - top, scale: 1 } });
      writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
      notes.push(`${name}: phn=${m.phn} strip=${J(m.strip)} chips=${J(m.chips)} window=${m.vw}x${m.vh}`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
