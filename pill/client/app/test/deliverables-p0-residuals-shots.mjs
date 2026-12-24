// Pictures of the Deliverables P0 residuals (itm_01MA5GBKZVEP10AEPP787DKGHH, UI Quality Gate Layer 3): Notice Focus from
// a Hive's notice about a worker's file, a draft waiting, at FIRST PAINT (the page at its top, nothing scrolled into
// view): its one "Send updates to thread" in view on every surface (a phone's in the page's foot, beside Dismiss); the
// question Dismiss asks while something waits, in the column and Expanded (Escape closes it alone); Expanded with the
// same one Send; and a notice from no thread (the
// member's own), no Comment and Start thread alone.
// Desktop 1440x900, tablet 834x1194, iPad landscape 1376x1032 and phone 390x844 (touch, coarse pointer but the desktop),
// Ink (dark) and Paper (light). Not a test: a step that fails is noted and its picture taken as the screen stands; the
// notes say so, and the run exits 1.
// CHROME=… node test/deliverables-p0-residuals-shots.mjs <folder> [--emit]   (--emit: a small WebP copy of each picture)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables, uploadKept, VERSIONS, workbook } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "shots/deliverables-p0-residuals");
const emit = process.argv.includes("--emit");
mkdirSync(out, { recursive: true });
const notes = [];
let failed = 0;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["ipad-landscape", 1376, 1032],
  ["phone", 390, 844],
]) {
  const app = await openApp({ width, height, ...(device === "phone" ? { scale: 1 } : {}) });
  const touch = device !== "desktop";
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
    const post = (text, key, by, block) => {
      const o = cmd(app.hub, "notice.post", { text, key, ...(project ? { project } : {}), ...(by ? { thread: by } : {}) }, by);
      const id = J(o).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.key === key)?.id;
      cmd(app.hub, "deliverable.pin", { notice: id, deliverables: [block] });
      return id;
    };
    const stamp = Date.now().toString(36);
    const fromHive = post("The board pack workbook is ready for you.\n\nRev 2 has the October actuals.", `r-hive-${stamp}`, hive, { deliverable: world.deliverable, revision: world.head });
    // A file no thread made (a file a thread made gives Notice Focus that thread, whoever posted the notice).
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const att = uploadKept(app.hub, "loose_figures.xlsx", XLSX, workbook(VERSIONS[0]));
    const loose = J(cmd(app.hub, "deliverable.register", { ...(project ? { project } : {}), name: "Loose figures (XLSX)", media_type: XLSX, source: { kind: "artifact", attachment: att } })).match(/del_[0-9A-HJKMNP-TV-Z]{26}/)?.[0];
    const mine = post("The loose figures, for the record", `r-mine-${stamp}`, null, { deliverable: loose });

    const shot = async (scene, theme) => {
      await wait(700);
      const name = `${device}-${theme}-${scene}`;
      await app.shot(join(out, `${name}.png`));
      if (emit) {
        const scale = device === "phone" ? 1 : 0.6;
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
    const SEND = `[...document.querySelectorAll('.akn-focus button[aria-label="Send updates to thread"]')].filter((b) => b.offsetParent)`;

    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      }
      if (device === "phone") await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });

      // 1. A draft waiting, Notice Focus at first paint: the one Send in view, Dismiss stepped back.
      const draft = `Split the hiring line by quarter (${theme})`;
      cmd(app.hub, "deliverable.note_add", { deliverable: world.deliverable, revision: world.head, selector: { kind: "whole" }, body: draft, send: false });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(fromHive)} } })`);
      await step(`notice ${theme}: pending at first paint`, async () => {
        await app.until(`${SEND}.length === 1`, 30_000);
        await top();
        await wait(400);
        const f = await seen();
        notes.push(`${device} ${theme} first paint: ${J(f)}`);
        if (!f.includes("*Send updates to thread") || f.includes("*Dismiss")) throw new Error(`in view at first paint: ${J(f)}`);
        const trays = await app.run(`document.querySelectorAll('.akn-focus .dlv-tray-foot').length`);
        if (trays !== 1) throw new Error(`${trays} trays`);
      });
      await shot("notice-pending-first-paint", theme);

      // 2. Dismiss while it waits: asked first.
      await step(`notice ${theme}: Dismiss asks`, async () => {
        await app.run(`[...document.querySelectorAll('.akn-foot .akn-actions button')].find((b) => b.textContent.trim() === 'Dismiss').click()`);
        await app.until(`!!document.querySelector('.u-confirm')?.textContent.includes('Dismiss without sending?')`, 10_000);
      });
      await shot("notice-dismiss-confirm", theme);
      await app.run(`[...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === 'Keep')?.click()`);
      await app.until(`!document.querySelector('.u-confirm')`, 10_000).catch(() => {});

      // 3. Expanded (Full screen on a phone): the same one Send, in the file's own foot.
      await step(`notice ${theme}: Expanded`, async () => {
        await app.run(`document.querySelector('.akn-focus .dlv-expand')?.click()`);
        await app.until(`!!document.querySelector('.akn-focus .dlv-host-foot.has-tray') && ${SEND}.length === 1`, 20_000);
        const f = await seen();
        notes.push(`${device} ${theme} Expanded: ${J(f)}`);
        if (f.filter((x, i) => f.indexOf(x) !== i).length || !f.includes("*Send updates to thread")) throw new Error(`foot ${J(f)}`);
      });
      await shot("notice-expanded-pending", theme);
      // Expanded, Dismiss while it waits: the question over the file, Escape closes it alone.
      await step(`notice ${theme}: Expanded Dismiss asks`, async () => {
        await app.run(`[...document.querySelectorAll('.dlv-host-foot .akn-actions button')].find((b) => b.textContent.trim() === 'Dismiss').click()`);
        await app.until(`!!document.querySelector('.u-confirm')?.textContent.includes('Dismiss without sending?') && !document.querySelector('.u-confirm').closest('[inert]')`, 10_000);
      });
      await shot("notice-expanded-dismiss-confirm", theme);
      await step(`notice ${theme}: Escape closes the question alone`, async () => {
        for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.until(`!document.querySelector('.u-confirm')`, 10_000);
        await wait(300);
        if (!(await app.run(`!!document.querySelector('.akp-file:not([data-placement="panel"]) .dlv-host-foot')`))) throw new Error("Expanded closed with the question");
      });
      // Sent from there: the draft goes to the Hive, and the next theme starts with nothing waiting.
      await app.run(`${SEND}[0]?.click()`);
      await app.until(`${SEND}.length === 0`, 20_000).catch(() => {});
      await app.run(`document.querySelector('.akn-focus .dlv-back, .akn-focus [aria-label="Back to the notice"]')?.click()`);

      // 4. The member's own notice, from no thread: Start thread alone, no Comment.
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(mine)} } })`);
      await step(`notice ${theme}: from no thread`, async () => {
        await app.until(`[...document.querySelectorAll('.akn-foot .akn-actions button')].some((b) => b.textContent.trim() === 'Start thread') && !!document.querySelector('.akn-focus .dlv')`, 30_000);
        await wait(1500);
        await top();
        const f = await seen();
        notes.push(`${device} ${theme} no thread: ${J(f)}`);
        if (J(f) !== J(["*Dismiss", "Start thread"])) throw new Error(`foot ${J(f)}`);
      });
      await shot("notice-no-thread", theme);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(failed ? `${failed} step(s) failed` : "every step passed");
process.exit(failed ? 1 : 0);
