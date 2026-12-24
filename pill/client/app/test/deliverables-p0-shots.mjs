// Pictures of the Deliverables P0 wave (waves/active #25900, UI Quality Gate Layer 3): a workbook titled for people
// ("Q1 Operating Plan (XLSX)", registered as agents register, with no revision) opened Expanded in the built-in editor,
// never View only; and Notice Focus from the thread that posted it, idle and then with a draft note waiting, in the
// column and Expanded (Full screen on a phone), its one "Send updates to thread" beside Dismiss and Start new thread.
// Part D: Comment on the whole notice, in the Inbox's sheet (a notice with words only) and Expanded on Notice Focus.
// Desktop 1440x900, tablet 834x1194, iPad landscape 1376x1032 and phone 390x844 (touch, coarse pointer but the desktop), Ink (dark) and Paper (light). Not a
// test: a step that fails is noted and its picture taken as the screen stands; the notes say so, and the run exits 1.
// CHROME=… node test/deliverables-p0-shots.mjs <folder> [--emit]   (--emit: a small WebP copy of each picture)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, rows, seedDeliverables, uploadKept, VERSIONS, workbook } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "shots/deliverables-p0");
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
    // As an agent delivers: kept, registered under a title for people, no revision committed.
    const bytes = workbook(VERSIONS[1]);
    const att = uploadKept(app.hub, "q1_operating_plan.xlsx", XLSX, bytes);
    const reg = cmd(app.hub, "deliverable.register", { ...(world.project ? { project: world.project } : {}), thread: world.thread, name: "Q1 Operating Plan (XLSX)", media_type: XLSX, source: { kind: "artifact", attachment: att } }, world.thread);
    const plan = J(reg).match(/del_[0-9A-HJKMNP-TV-Z]{26}/)?.[0];
    if (!plan) throw new Error(`no deliverable registered: ${J(reg).slice(0, 400)}`);
    // A notice with words only, its thread's (Part D: Comment in the Inbox's sheet).
    const key = `p0-d-${Date.now().toString(36)}`;
    const weekly = "Weekly numbers are in\n\nRevenue is up 4% on last week; the Levant line is still behind plan.";
    const posted = cmd(app.hub, "notice.post", { text: weekly, key, ...(world.project ? { project: world.project } : {}), thread: world.thread }, world.thread);
    const textOnly = J(posted).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.text === weekly)?.id;
    notes.push(`${device}: "Q1 Operating Plan (XLSX)" registered with ${hubRead(app.hub, "deliverables.get", { deliverable: plan }).deliverable.revision_count} revision(s)`);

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
    /** What the notice's foot offers now: each button's words, the primary marked `*`. */
    const foot = () =>
      app.run(
        `[...document.querySelectorAll('.akn-focus .akn-actions button, .akn-focus .dlv-tray-foot button.is-primary')].filter((b) => { if (!b.offsetParent || b.closest('[inert]')) return false; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!h && (h === b || b.contains(h)); }).map((b) => (b.classList.contains('pri') || b.classList.contains('is-primary') ? '*' : '') + (b.getAttribute('aria-label') || b.textContent.trim()))`,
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

      // 1. The workbook titled for people, Expanded: the built-in editor, editable.
      await app.run(`__pill.go({ project: ${J(world.project)}, screen: { kind: "deliverable", id: ${J(plan)} } })`);
      await step(`office ${theme}: built in, editable`, async () => {
        // The built-in editor draws "view" while its engine opens the file; it turns to "edit" once open.
        await app.until(`!!document.querySelector('.dlv-office[data-mode]')`, 45_000);
        try {
          await app.until(`document.querySelector('.dlv-office[data-mode]')?.dataset.mode === 'edit'`, 45_000);
        } catch {
          throw new Error(`data-mode="${await app.run(`document.querySelector('.dlv-office[data-mode]')?.dataset.mode`)}", not edit`);
        }
        const legacy = await app.run(`document.body.textContent.includes('View only')`);
        if (legacy) throw new Error("says View only");
      });
      await shot("office-human-title", theme);

      // 2. Notice Focus from its thread, nothing waiting: Dismiss primary, Start new thread, no send.
      await app.run(`__pill.go({ project: ${J(world.project)}, screen: { kind: "needs", notice: ${J(world.notice)} } })`);
      await step(`notice ${theme}: idle`, async () => {
        await app.until(`[...document.querySelectorAll('.akn-actions button')].some((b) => b.textContent.trim() === 'Start new thread')`, 30_000);
        const f = await foot();
        notes.push(`${device} ${theme} notice idle: ${J(f)}`);
        if (J(f) !== J(["*Dismiss", "Start new thread", "Comment"])) throw new Error(`foot ${J(f)}`);
      });
      await shot("notice-idle", theme);

      // 3. A draft note waiting: the one send back to the thread, Dismiss stepped back.
      const draft = `Check the hiring line (${theme})`;
      cmd(app.hub, "deliverable.note_add", { deliverable: world.deliverable, revision: world.head, selector: { kind: "whole" }, body: draft, send: false });
      await step(`notice ${theme}: pending, column`, async () => {
        await app.until(`${SEND}.length === 1`, 30_000);
        const f = await foot();
        notes.push(`${device} ${theme} notice pending: ${J(f)}`);
        if (!f.includes("*Send updates to thread") || f.includes("*Dismiss")) throw new Error(`foot ${J(f)}`);
      });
      await shot("notice-pending", theme);

      // 4. Expanded (Full screen on a phone): the same one send, beside the notice's own foot.
      await step(`notice ${theme}: Expanded`, async () => {
        await app.run(`document.querySelector('.akn-focus .dlv-expand')?.click()`);
        await app.until(`!!document.querySelector('.akn-focus .dlv-host-foot.has-tray') && ${SEND}.length === 1`, 20_000);
        const f = await foot();
        notes.push(`${device} ${theme} notice Expanded pending: ${J(f)}`);
        const twice = f.filter((x, i) => f.indexOf(x) !== i);
        if (twice.length || !f.includes("*Send updates to thread")) throw new Error(`foot ${J(f)}`);
      });
      await shot("notice-expanded-pending", theme);

      // 5. Sent: to the thread that posted the notice, the foot back to Dismiss primary.
      await step(`notice ${theme}: sent`, async () => {
        await app.run(`${SEND}[0].click()`);
        await app.until(`${SEND}.length === 0`, 20_000);
        const read = () => hubRead(app.hub, "deliverables.notes", { deliverable: world.deliverable }).notes.find((n) => n.body === draft);
        let sent = read();
        for (let i = 0; i < 40 && sent?.batch_state !== "sent"; i++) {
          await wait(250);
          sent = read();
        }
        if (sent?.batch_state !== "sent" || sent.thread !== world.thread) throw new Error(`the draft: ${J(sent)}`);
      });
      await shot("notice-expanded-sent", theme);

      // 6. Part D: a comment on the whole notice, its field open in the file's foot (Expanded).
      const COMMENT = (scope) => `[...document.querySelectorAll(${J(`${scope} button`)})].find((b) => b.textContent.trim() === 'Comment' && b.offsetParent)`;
      await step(`notice ${theme}: Comment open, Expanded`, async () => {
        await app.run(`${COMMENT(".dlv-host-foot")}.click()`);
        await app.until(`!!document.querySelector('.dlv-host-foot .nc-input')`, 5_000);
        await app.run(`(() => { const f = document.querySelector('.dlv-host-foot .nc-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, 'Good to go for the board pack.'); f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      });
      await shot("notice-expanded-comment", theme);
      await app.run(`document.querySelector('.nc-box .btn:not(.pri)')?.click()`);

      // 7. The Inbox's sheet, a notice with words only: idle, then Comment open.
      await app.run(`__pill.go({ project: ${J(world.project)}, screen: { kind: "needs" } })`);
      await step(`sheet ${theme}: idle`, async () => {
        // The Inbox's row: the desktop list's, or the phone's (MobileInbox).
        const row = J(`.akno-face[data-notice="${textOnly}"], .mbi-face[data-notice="${textOnly}"]`);
        // A phone's Inbox opens on Asks: its Notices tab holds the row.
        await app.until(`!!document.querySelector(${row}) || !!document.querySelector('#mbi-tab-notices')`, 30_000);
        await app.run(`document.querySelector(${row}) ? true : (document.querySelector('#mbi-tab-notices').click(), true)`);
        await app.until(`!!document.querySelector(${row})`, 30_000);
        await app.run(`document.querySelector(${row}).click()`);
        await app.until(`!!${COMMENT(".u-sheet.mbi-sheet")}`, 10_000);
      });
      await shot("sheet-idle", theme);
      await step(`sheet ${theme}: Comment open`, async () => {
        await app.run(`${COMMENT(".u-sheet.mbi-sheet")}.click()`);
        await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .nc-input')`, 5_000);
        await app.run(`(() => { const f = document.querySelector('.u-sheet.mbi-sheet .nc-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, 'Can we split this by region?'); f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const clip = await app.run(`(() => { const b = document.querySelector('.u-sheet.mbi-sheet .nc-box').getBoundingClientRect(); const s = document.querySelector('.u-sheet.mbi-sheet .u-sheet-in, .u-sheet.mbi-sheet').getBoundingClientRect(); return { l: Math.round(b.left - s.left), r: Math.round(s.right - b.right) }; })()`);
        notes.push(`${device} ${theme} sheet comment clearance: ${J(clip)}`);
        if (clip.l < 8 || clip.r < 8) throw new Error(`the field kisses the sheet's edge: ${J(clip)}`);
      });
      await shot("sheet-comment", theme);
      await app.run(`document.querySelector('.u-sheet.mbi-sheet .u-sheet-x')?.click()`);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(failed ? `${failed} step(s) failed` : "every step passed");
process.exit(failed ? 1 : 0);
