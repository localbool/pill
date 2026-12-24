// A Settings section's note ("2 of 3 on") and its head action (Add provider, Check for updates) beside its name, right to
// left (itm_01MAFQ4TAN, waves/active #53126): each stands at the section's end by the words' direction (accounts.css,
// `inset-inline-end`), the left edge right to left and the right edge left to right, and never over the section's
// name; a note's own words keep their order ("2 of 3 on", never "of 3 on 2"), and what stands beside the name is on
// its line: their middles within 1px (the note stood 2 high on the desk's frame). Held whether a `dir` attribute or the
// page's CSS `direction` turns the page, and left to right too, as the probe's own control. A desktop (1440x900, a
// mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), Ink and Paper. On the phone a head action
// goes under its section's rows (static), so there it is only held clear of the name. The same without a page is
// uux-rtl-polish.test.mjs.
//
// It needs a browser and a hub (CHROME, target/release/pill-hub), so CI's browser-free run leaves it to `npm test`.
// SETTINGS_RTL_SHOTS=<folder> also keeps a picture of each route, frame, mode and direction (UI Quality Gate, layer 2).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const SHOTS = process.env.SETTINGS_RTL_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const COARSE = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const FINE = [
  { name: "hover", value: "hover" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "hover" },
  { name: "any-pointer", value: "fine" },
];
const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
/** Left to right (the control), then right to left by a `dir` attribute and by the page's CSS `direction` alone. */
const WAYS = {
  ltr: [`true`, `true`],
  attr: [`document.documentElement.dir = 'rtl'; true`, `document.documentElement.removeAttribute('dir'); true`],
  css: [`document.documentElement.style.direction = 'rtl'; true`, `document.documentElement.style.removeProperty('direction'); true`],
};
/**
 * The routes: Claude Code's page (its Models note, the reported screen) and Models (Providers' Add provider). `ready` is
 * the first of them drawn; the rest of the page's are waited for by their number standing still (`settled`).
 */
const ROUTES = [
  { name: "claude-code", hash: "#/settings/models/claude-code", ready: `!!document.querySelector('.us-page .u-set-col > .u-set-sec > .u-set-note')` },
  { name: "models", hash: "#/settings/models", ready: `!!document.querySelector('.u-set-models .u-set-head-act .u-btn')` },
];

/** How many notes and head actions stand in the page's sections now, drawn. */
const ENDS = `[...document.querySelectorAll('.u-set-col > .u-set-sec > :is(.u-set-note, .u-set-head-act)')].filter((e) => e.getClientRects().length).length`;
/** Waits until that number has stood still for a second: a slow page draws one section after another. */
async function settled(app, at) {
  let last = -1;
  for (let i = 0, still = 0; i < 80; i++) {
    const n = await app.run(ENDS);
    still = n === last ? still + 1 : 0;
    if (n > 0 && still >= 4) return;
    last = n;
    await wait(250);
  }
  assert.fail(`${at}: its sections never settled (${last} notes and head actions at the last)`);
}

async function at(app, v, mode) {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: v.finger ? COARSE : FINE });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

async function shot(app, name) {
  if (!SHOTS) return;
  await wait(300);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

/**
 * In the page: every Settings section with a note or a head action beside its name. Each such end item, when it is
 * placed beside the name (absolute), stands at the section's end by direction (its left edge on the section's left
 * right to left, its right edge on the section's right left to right), its middle on the name's line, and never over
 * the name's own words; when it goes under the rows (static, on a phone), it is only held clear of the name. Says how
 * many of each it read.
 */
const SEC_HEADS = `(() => {
  const bad = [];
  let notes = 0, acts = 0, beside = 0;
  const name = (sec) => (sec.querySelector(':scope > h2')?.textContent ?? '').trim();
  for (const sec of document.querySelectorAll('.u-set-col > .u-set-sec')) {
    const h2 = sec.querySelector(':scope > h2');
    if (!h2 || !h2.getClientRects().length) continue;
    const rg = document.createRange();
    rg.selectNodeContents(h2);
    const w = rg.getBoundingClientRect();
    const s = sec.getBoundingClientRect();
    const rtl = getComputedStyle(sec).direction === 'rtl';
    for (const el of sec.querySelectorAll(':scope > .u-set-note, :scope > .u-set-head-act')) {
      if (!el.getClientRects().length) continue;
      const note = el.classList.contains('u-set-note');
      if (note) notes++; else acts++;
      const r = el.getBoundingClientRect();
      const what = (note ? 'note "' + el.textContent.trim() + '"' : 'head action') + ' of "' + name(sec) + '" (' + (rtl ? 'rtl' : 'ltr') + ')';
      const x = Math.min(r.right, w.right) - Math.max(r.left, w.left), y = Math.min(r.bottom, w.bottom) - Math.max(r.top, w.top);
      if (x > 0.5 && y > 0.5) bad.push(what + ': ' + Math.round(r.left) + '..' + Math.round(r.right) + ' over the name ' + Math.round(w.left) + '..' + Math.round(w.right));
      // A note in Latin words ("2 of 3 on") reads left to right on any page: its first character left of its last.
      const t = note ? el.firstChild : null;
      if (t && t.nodeType === 3 && /[A-Za-z]/.test(t.data) && t.data.trim().length > 1) {
        const ch = (i) => { const c = document.createRange(); c.setStart(t, i); c.setEnd(t, i + 1); return c.getBoundingClientRect().left; };
        if (ch(t.data.search(/\\S/)) >= ch(t.data.trimEnd().length - 1)) bad.push(what + ': its words out of order');
      }
      if (getComputedStyle(el).position !== 'absolute') continue;
      beside++;
      const off = rtl ? r.left - s.left : s.right - r.right;
      if (Math.abs(off) > 1) bad.push(what + ': ' + Math.round(off) + 'px from the section\\'s end (' + Math.round(r.left) + '..' + Math.round(r.right) + ' in ' + Math.round(s.left) + '..' + Math.round(s.right) + ')');
      const mid = (r.top + r.bottom) / 2 - (w.top + w.bottom) / 2;
      if (Math.abs(mid) > 1) bad.push(what + ': ' + Math.abs(mid).toFixed(1) + 'px ' + (mid < 0 ? 'above' : 'below') + ' the name\\'s line');
      // The name starts at the other edge: the end item and the name on opposite sides.
      if (rtl ? r.left > w.left : r.right < w.right) bad.push(what + ': on the name\\'s side, not its end');
    }
  }
  return { notes, acts, beside, bad };
})()`;

test("a Settings section's note and head action at the section's end by direction, never over its name, by `dir` and by CSS `direction`, every frame, Dark and Light (itm_01MAFQ4TAN)", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const failures = [];
    const seen = {};
    const counts = {};
    for (const v of VIEWS) {
      for (const m of MODES) {
        await at(app, v, m.mode);
        for (const route of ROUTES) {
          console.log(`step: ${v.name} ${m.name} ${route.name}`);
          await app.run(`location.hash = ${J(route.hash)}; true`);
          await app.until(route.ready, 20_000);
          await settled(app, `${v.name} ${m.name} ${route.name}`);
          // The first section with a note or head action in view, so the picture shows what is held.
          await app.run(`(document.querySelector('.u-set-col > .u-set-sec:has(> .u-set-note)') ?? document.querySelector('.u-set-col > .u-set-sec:has(> .u-set-head-act)'))?.scrollIntoView({ block: 'center' }); true`);
          await wait(300);
          for (const [way, [on, off]] of Object.entries(WAYS)) {
            await app.run(on);
            await wait(250);
            const dir = await app.run(`getComputedStyle(document.querySelector('.u-set-col') ?? document.body).direction`);
            assert.equal(dir, way === "ltr" ? "ltr" : "rtl", `${v.name} ${route.name}: ${way} took`);
            const got = await app.run(SEC_HEADS);
            // What this pass read, so one that drew none is never passed by another that did: Claude Code's Models note on
            // every frame, and Models' head actions, beside their names but on the phone.
            seen[`${v.name} ${m.name} ${route.name} ${way}`] = [got.notes, got.acts, got.beside];
            const at = `${v.name} ${m.name} ${route.name} ${way}: ${J(got)}`;
            if (route.name === "claude-code") assert.ok(got.notes >= 1, `no section note: ${at}`);
            else assert.ok(got.acts >= 1 && (v.name === "phone" || got.beside >= 1), `no head action beside its name: ${at}`);
            // And as many as the same route drew left to right, in the first mode, on this frame: none skipped for being late.
            const want = (counts[`${v.name} ${route.name}`] ??= [got.notes, got.acts, got.beside]);
            assert.deepEqual([got.notes, got.acts, got.beside], want, `[notes, head actions, beside] not this frame's first pass's: ${at}`);
            if (got.bad.length) failures.push(`${v.name} ${m.name} ${route.name} ${way}:\n    ${got.bad.join("\n    ")}`);
            await shot(app, `settings-${route.name}-${v.name}-${m.name}-${way}`);
            await app.run(off);
          }
        }
      }
    }
    console.log(`read: ${J(seen)}`);
    assert.deepEqual(failures, [], `a section's note or head action out of place:\n${failures.join("\n")}`);
  } finally {
    await app.close();
  }
});
