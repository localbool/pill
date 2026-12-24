// Pictures of the Deliverables residuals backlog (itm_01MA6JDDV3FBAAZ0EMST99PB1K, UI Quality Gate Layer 3): Notice
// Focus from a Hive's notice about a worker's workbook (a proposal waiting on it, a draft note waiting for the thread), at
// FIRST PAINT (the page at its top, nothing scrolled into view): its one "Send updates to thread" in view, and how many of
// the sheet's data rows are seen (in view, never under the page's sticky foot); then the question Dismiss asks, and Keep
// giving the focus back to Dismiss (the kit confirm's own return).
// Desktop 1440x900, tablet 834x1194 (touch), phone 390x844 and a phone on its side 844x390 (touch, coarse pointer, the
// phone frame), Ink (dark) and Paper (light). Not a test: a step that fails is noted and its picture taken as the screen
// stands; the notes say so, and the run exits 1.
// CHROME=… node test/deliverables-residuals-backlog-shots.mjs <folder> [--emit]   (--emit: a small WebP copy of each)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "shots/deliverables-residuals-backlog");
const emit = process.argv.includes("--emit");
mkdirSync(out, { recursive: true });
const notes = [];
let failed = 0;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
  ["phone-landscape", 844, 390],
]) {
  const app = await openApp({ width, height });
  const touch = device !== "desktop";
  const phoneish = device.startsWith("phone");
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      failed++;
      notes.push(`FAIL ${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    }
  };
  try {
    const world = seedDeliverables(app.hub);
    const project = world.project;
    const title = `Hive check-in ${Date.now().toString(36)}`;
    cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
    const hive = rows(app.hub, "thread").find((t) => t.title === title)?.id;
    const shot = async (scene, theme) => {
      await wait(700);
      const name = `${device}-${theme}-${scene}`;
      await app.shot(join(out, `${name}.png`));
      if (emit) {
        const scale = phoneish ? 1 : 0.6;
        const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 30, clip: { x: 0, y: 0, width, height, scale } });
        writeFileSync(join(out, `${name}.webp`), Buffer.from(g.data, "base64"));
      }
    };
    const top = () => app.run(`(document.scrollingElement && (document.scrollingElement.scrollTop = 0), [...document.querySelectorAll('.akn-focus, .akn-focus *, .main, .col')].forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }), true)`);
    /** The foot's buttons as they stand now, never scrolled into view: each one in view and on top, the primary `*`. */
    const seen = () =>
      app.run(
        `[...document.querySelectorAll('.akn-focus .akn-actions button, .akn-focus .dlv-tray-foot button.is-primary')].filter((b) => { if (!b.offsetParent || b.closest('[inert]')) return false; const r = b.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) return false; const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!h && (h === b || b.contains(h)); }).map((b) => (b.classList.contains('pri') || b.classList.contains('is-primary') ? '*' : '') + (b.getAttribute('aria-label') || b.textContent.trim()))`,
      );
    /** The sheet's data rows seen now: each row's first cell wholly in view and on top (never under the sticky foot). */
    const rowsSeen = () =>
      app.run(
        `[...document.querySelectorAll('.akn-focus td[role=gridcell][data-cell$=":0"]')].filter((c) => { const r = c.getBoundingClientRect(); if (!r.height || r.top < 0 || r.bottom > innerHeight) return false; const h = document.elementFromPoint(r.left + Math.min(8, r.width / 2), r.top + r.height / 2); return !!h && (h === c || c.contains(h)); }).length`,
      );
    /** What stands over the grid in the file: each piece of chrome by name, with its height. */
    const chrome = () =>
      app.run(
        `(() => { const f = document.querySelector('.akn-focus .akp-file'); if (!f) return null; const pick = { bar: '.dlv-bar', banner: '.dlv-banner-stack', tools: '.dlv-sheet-tools', formula: '.dlv-formula', toolrow: '.dlv-toolrow, .dlv-tool-row', foot: '.dlv-sheet-foot' }; const o = { pinTop: Math.round(f.getBoundingClientRect().top), footTop: Math.round(document.querySelector('.akn-foot')?.getBoundingClientRect().top ?? 0) }; for (const [k, s] of Object.entries(pick)) { const e = f.querySelector(s); if (e && e.offsetParent) o[k] = Math.round(e.getBoundingClientRect().height); } return o; })()`,
      );
    const SEND = `[...document.querySelectorAll('.akn-focus button[aria-label="Send updates to thread"]')].filter((b) => b.offsetParent)`;
    const DISMISS = `[...document.querySelectorAll('.akn-foot .akn-actions button')].find((b) => b.textContent.trim() === 'Dismiss')`;

    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      if (touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      }
      if (phoneish) {
        const turned = width > height ? { screenOrientation: { type: "landscapePrimary", angle: 90 } } : {};
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true, screenWidth: width, screenHeight: height, ...turned });
      }
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      notes.push(`${device} ${theme} frame: ${await app.run(`document.documentElement.dataset.uAt`)}`);

      // A notice of its own each theme, so Dismiss at the end leaves the next one untouched.
      const key = `rb-${theme}-${Date.now().toString(36)}`;
      const o = cmd(app.hub, "notice.post", { text: "The board pack workbook is ready for you.\n\nRev 2 has the October actuals.", key, ...(project ? { project } : {}), thread: hive }, hive);
      const notice = J(o).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.key === key)?.id;
      cmd(app.hub, "deliverable.pin", { notice, deliverables: [{ deliverable: world.deliverable, revision: world.head }] });
      cmd(app.hub, "deliverable.note_add", { deliverable: world.deliverable, revision: world.head, selector: { kind: "whole" }, body: `Split the hiring line by quarter (${theme})`, send: false });

      // 1. First paint: the one Send in view, the proposal's banner over the sheet, and the sheet's rows seen.
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(notice)} } })`);
      await step(`notice ${theme}: first paint`, async () => {
        await app.until(`${SEND}.length === 1 && !!document.querySelector('.akn-focus td[role=gridcell]')`, 30_000);
        await top();
        await wait(600);
        const f = await seen();
        const n = await rowsSeen();
        const c = await chrome();
        const banner = await app.run(`!!document.querySelector('.akn-focus .dlv-proposal')`);
        notes.push(`${device} ${theme} first paint: foot ${J(f)} · rows seen ${n} · proposal banner ${banner} · chrome ${J(c)}`);
        if (!f.includes("*Send updates to thread") || f.includes("*Dismiss")) throw new Error(`Send in view at first paint: ${J(f)}`);
        // A phone on its side is 390px tall: the notice's head fills its first screen, and the file is under it (its Send
        // in the foot is what must be seen). Upright, the column shows the sheet's rows at once (the phone 4 or more).
        const least = device === "phone-landscape" ? 0 : device === "phone" ? 4 : 1;
        if (n < least) throw new Error(`${n} data rows seen at first paint, ${least} wanted (chrome ${J(c)})`);
        if (device === "phone-landscape") {
          const foot = await app.run(`(() => { const f = document.querySelector('.akn-foot'); const s = ${SEND}[0]; const d = [...document.querySelectorAll('.akn-foot .akn-actions button')].find((b) => b.textContent.trim() === 'Dismiss'); return f && s && d ? { h: Math.round(f.getBoundingClientRect().height), oneLine: Math.abs(s.getBoundingClientRect().top - d.getBoundingClientRect().top) < 8 } : null; })()`);
          notes.push(`${device} ${theme} foot: ${J(foot)}`);
          if (!foot?.oneLine) throw new Error(`the foot's Send and Dismiss on one line: ${J(foot)}`);
        }
      });
      await shot("notice-first-paint", theme);

      // 2. Dismiss while it waits: asked first.
      await step(`notice ${theme}: Dismiss asks`, async () => {
        await app.run(`${DISMISS}.click()`);
        await app.until(`!!document.querySelector('.u-confirm')?.textContent.includes('Dismiss without sending?')`, 10_000);
      });
      await shot("notice-dismiss-confirm", theme);
      // 3. Keep: the question unmade, the focus back on the Dismiss that asked.
      await step(`notice ${theme}: Keep gives Dismiss the focus back`, async () => {
        await app.run(`[...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Keep').click()`);
        await app.until(`!document.querySelector('.u-confirm') && document.activeElement === ${DISMISS}`, 10_000);
      });
      await shot("notice-after-keep", theme);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(failed ? `${failed} step(s) failed` : "every step passed");
process.exit(failed ? 1 : 0);
