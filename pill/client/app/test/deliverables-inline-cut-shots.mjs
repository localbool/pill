// Pictures of a thread's cards whose crops are cut at their foot or not (DL-2C polish, waves/active #21329), for looking
// at by eye (the 4-layer UI gate's layer 3): a long Markdown file (faded over its last line), a four-line note whose
// last line fits (no fade, its padding running on), a short one (no fade), a voice note and a film (their play marks
// whole at the crop's foot). A desktop (1440 by 900), a tablet (834 by 1194, a
// finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a scene that does not come is still
// shot, and named in manifest.json with what was missing, beside each crop's facts (CUT_FACTS) and where each scene's
// cards stood in the screen as it was taken (`framing`): a card not in sight is named missing too.
//
//   CHROME=… [SHOT_DEVICES=desktop,phone] node test/deliverables-inline-cut-shots.mjs <folder> [webp|png]
//
// Writes <scene>-<device>-<mode>.<ext> (scene: words, players) and manifest.json. WebP by default (SHOT_QUALITY, 80).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { CUT_FACTS, seedCut, showCard } from "./deliverables-inline-cut-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-inline-cut-shots");
const format = process.argv[3] === "png" ? "png" : "webp";
const QUALITY = Number(process.env.SHOT_QUALITY ?? 80);
mkdirSync(out, { recursive: true });

const ALL_DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const only = (process.env.SHOT_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = only.length ? ALL_DEVICES.filter((d) => only.includes(d.name)) : ALL_DEVICES;
const MODES = ["dark", "light"];

const manifest = [];
const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1, listen: true });
try {
  const project = app.world.projects[0];
  const w = await seedCut(app, project);
  console.log(`seeded ${J(w)}`);
  const card = (id) => `.th .dlc[data-deliverable="${id}"]`;
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const drawn = (id) => app.until(`(() => { const c = document.querySelector(${J(`${card(id)} .dlc-crop`)}); return !!c && !!c.querySelector('.dlv-canvas[data-side=main]') && !c.querySelector('.dlv-state'); })()`, 20_000).then(() => true, () => false);
  /**
   * Puts `first` at the top of the thread's own scroller (the nearest box above the card that scrolls), with 16px over
   * it. A thread held at its end takes a scroll the page makes back to its end (Thread.tsx `stuck`): a wheel up on the
   * scroller, as the reader's own, lets go of the end first. Returns the card's top under the scroller's, or null.
   */
  const toTop = (first) => `(() => {
    const c = document.querySelector(${J(card(first))});
    if (!c) return null;
    let m = c.parentElement;
    while (m && !(/(auto|scroll)/.test(getComputedStyle(m).overflowY) && m.scrollHeight > m.clientHeight)) m = m.parentElement;
    if (!m) return null;
    m.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
    m.scrollTop += c.getBoundingClientRect().top - m.getBoundingClientRect().top - 16;
    return Math.round(c.getBoundingClientRect().top - m.getBoundingClientRect().top);
  })()`;
  /** Where each card stands in the screen now: its top and foot, and whether it is all in sight. */
  const framing = (ids) =>
    app.run(`(() => { const vh = innerHeight; return ${J(ids)}.map((id) => {
      const c = document.querySelector('.th .dlc[data-deliverable="' + id + '"]');
      if (!c) return { id, shown: false };
      const r = c.getBoundingClientRect();
      return { id, top: Math.round(r.top), bottom: Math.round(r.bottom), vh, shown: r.top >= 0 && r.top < vh && r.bottom <= vh };
    }); })()`);
  /** Brings `first` to the top of the thread's pane, every card opened on the way. */
  const show = async (first) => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
    const ok = await app.until(`!!document.querySelector(${J(card(w.video))})`, 30_000).then(() => true, () => false);
    if (!ok) return "no cards";
    const missing = [];
    for (const id of [w.long, w.fit, w.short, w.audio, w.video]) {
      await app.run(showCard(card(id)));
      if (!(await drawn(id))) missing.push(id);
    }
    await app.until(`[...document.querySelectorAll('.th .dlc-crop .dla-media-badge-t')].length >= 2`, 10_000).catch(() => null);
    for (let i = 0; i < 6; i++) {
      const off = await app.run(toTop(first));
      await sleep(400);
      if (off !== null && Math.abs(off - 16) <= 2 && Math.abs((await app.run(toTop(first))) - 16) <= 2) break;
    }
    await sleep(700);
    return missing.length ? `crops not drawn: ${missing.join(", ")}` : null;
  };
  /**
   * Right before the picture is taken: the scene's cards are in sight, the first at the top, or put there again (a thread
   * that went back to its end in the meantime). Returns where they stood, and what was not in sight.
   */
  const frame = async (s) => {
    let at = await framing(s.cards);
    for (let i = 0; i < 5 && !at.every((f) => f.shown); i++) {
      await app.run(toTop(s.cards[0]));
      await sleep(500);
      at = await framing(s.cards);
    }
    const out = at.filter((f) => !f.shown).map((f) => f.id);
    return { at, missing: out.length ? `not in sight: ${out.join(", ")}` : null };
  };
  const SCENES = [
    { name: "words", cards: [w.long, w.fit, w.short], open: () => show(w.long) },
    { name: "players", cards: [w.audio, w.video], open: () => show(w.audio) },
  ];
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 1, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      for (const s of SCENES) {
        await reload();
        const file = `${s.name}-${device.name}-${mode}.${format}`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const framed = await frame(s).catch((e) => ({ at: null, missing: `framing failed: ${String(e?.message ?? e).slice(0, 200)}` }));
        const facts = await app.run(CUT_FACTS).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        missing = [missing, framed.missing].filter(Boolean).join("; ") || null;
        const g = await app.send("Page.captureScreenshot", format === "png" ? { format: "png" } : { format: "webp", quality: QUALITY });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, scene: s.name, device: device.name, mode, missing, framing: framed.at, facts });
        console.log(`${file}: ${missing ?? "ok"} framing=${J(framed.at)} ${J(facts)}`);
      }
    }
  }
  const errors = app.said.filter((x) => x.level === "error").map((x) => x.text.slice(0, 300));
  writeFileSync(join(out, "manifest.json"), J({ seeded: w, shots: manifest, errors: errors.slice(0, 20) }, null, 2));
} finally {
  await app.close();
}
