// A card's crop cut at its foot (DL-2C polish, waves/active #21329): in a real Chromium on the real demo hub, a thread's
// cards on a desktop (152px crops) and a phone (390 by 844, a finger; 132px crops). A Markdown file whose words run on
// past the crop is marked cut and fades over its last line, never ended cut through a line; one short enough to fit is
// never marked and draws no mask, nor is a four-line note whose last line fits while its body's bottom padding runs on
// past the crop (waves/active #33754 P2-1: padding is not words). An audio and a video card are never marked nor masked
// anywhere above their play mark, which stands inside the crop, drawn whole (`#22912` P2-1: a fade over every card faded
// those marks). Scrolled to its end, the long file's reader is no longer cut. With no page: deliverables-inline-cut-units.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { CUT_FACTS, seedCut, showCard } from "./deliverables-inline-cut-seed.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, crop: 152 },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, crop: 132 },
];

test("a long file's crop fades at its foot; a note that fits (its padding running on), a short one, a voice note and a film never do", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, listen: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    step("a thread with a long, a fitting and a short Markdown file, a voice note and a film");
    const w = await seedCut(app, project);
    console.log(`seeded ${J(w)}`);
    for (const d of DEVICES) {
      step(`${d.name} (${d.width} by ${d.height})`);
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
      const card = (id) => `.th .dlc[data-deliverable="${id}"]`;
      await app.until(`[${J(w.long)}, ${J(w.fit)}, ${J(w.short)}, ${J(w.audio)}, ${J(w.video)}].every((id) => !!document.querySelector('.th .dlc[data-deliverable="' + id + '"]'))`, 30_000);
      // Each card in sight in turn, so its crop opens its file (a crop opens near the screen).
      for (const id of [w.long, w.fit, w.short, w.audio, w.video]) {
        await app.run(showCard(card(id)));
        await app.until(`(() => { const c = document.querySelector(${J(`${card(id)} .dlc-crop`)}); return !!c.querySelector('.dlv-canvas[data-side=main]') && !c.querySelector('.dlv-state'); })()`, 20_000);
      }
      // Every crop's media has its length (the play mark's words), and a frame for the watcher to read.
      await app.until(`[...document.querySelectorAll('.th .dlc-crop .dla-media-badge')].length >= 2`, 20_000).catch(() => null);
      await sleep(600);
      const facts = await app.run(CUT_FACTS);
      console.log(`${d.name}: ${J(facts)}`);
      const by = (id) => facts.find((f) => f.deliverable === id);
      const long = by(w.long);
      const short = by(w.short);
      const fit = by(w.fit);
      // Every crop's canvas stands on the crop's foot: the fade is drawn where the crop ends.
      for (const f of facts) {
        assert.ok(f.canvas, `a canvas in the crop: ${J(f)}`);
        assert.ok(Math.abs(f.canvas.bottom - f.crop.bottom) <= 1, `the canvas ends at the crop's foot: ${J(f)}`);
      }
      assert.equal(long?.crop.h, d.crop, `the crop's height: ${J(long)}`);
      assert.equal(long.runsOn, true, `the long file runs on past its crop: ${J(long)}`);
      assert.equal(long.cut, true, `a crop whose words run on is marked cut: ${J(long)}`);
      assert.match(long.mask, /linear-gradient/, `and fades at its foot: ${J(long)}`);
      // The note that fits: its last line inside the crop, and its reader runs on past it by its body's padding alone (on
      // a phone, where the 132px crop is shorter than its four lines and padding: the band #33754 P2-1 was found in).
      assert.ok(fit?.ink !== null && fit.ink <= d.crop, `its last line ends inside the crop: ${J(fit)}`);
      if (d.name === "phone") assert.ok(fit.over > 1, `its reader runs on past the crop by padding: ${J(fit)}`);
      assert.equal(fit.cut, false, `a note whose last line fits is never marked: ${J(fit)}`);
      assert.equal(fit.mask, "none", `nor masked: ${J(fit)}`);
      assert.equal(short?.runsOn, false, `the short file fits: ${J(short)}`);
      assert.equal(short.cut, false, `a file that fits is never marked: ${J(short)}`);
      assert.equal(short.mask, "none", `nor masked: ${J(short)}`);
      for (const id of [w.audio, w.video]) {
        const m = by(id);
        assert.equal(m?.cut, false, `a player's crop is never marked: ${J(m)}`);
        assert.equal(m.mask, "none", `nor masked: ${J(m)}`);
        assert.ok(m.badge, `its play mark is drawn: ${J(m)}`);
        assert.equal(m.badge.inside, true, `inside the crop: ${J(m)}`);
        assert.equal(m.badge.masked, false, `and never faded by a mask on it or above it: ${J(m)}`);
      }

      step(`${d.name}: the long file's reader scrolled to its end is no longer cut`);
      await app.run(`(() => { const r = document.querySelector(${J(`${card(w.long)} .dla-md`)}); r.scrollTop = r.scrollHeight; return true; })()`);
      await app.until(`!document.querySelector(${J(`${card(w.long)} .dlv-canvas[data-side=main]`)}).hasAttribute('data-cut')`, 5_000);
    }
    const errors = app.said.filter((x) => x.level === "error").map((x) => x.text);
    assert.deepEqual(errors.filter((t) => /inlineClip|data-cut|ResizeObserver loop/.test(t)), [], J(errors.slice(0, 10)));
  } finally {
    await app.close();
  }
});
