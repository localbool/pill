// Pictures of Start thread with no auto-send (waves/active #20239, UI Quality Gate Layer 2): Notice Focus's Start
// thread and Files' Start thread each open a new thread's composer with the brief at its head, "Not sent", folded and
// then opened. Desktop 1440x900, tablet 834x1194 and phone 390x844 (both touch, coarse pointer), Ink (dark) and Paper
// (light). Each step also checks that no thread was made. Not a test: a step that fails is noted and its picture taken
// as the screen stands; the notes say so, and the run exits 1.
// CHROME=… node test/no-auto-send-shots.mjs <folder> [--emit]   (--emit: a small WebP copy of each picture beside its PNG)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "shots/no-auto-send");
const emit = process.argv.includes("--emit");
mkdirSync(out, { recursive: true });
const notes = [];
let failed = 0;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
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
    cmd(app.hub, "deliverable.note_add", { deliverable: world.deliverable, revision: world.head, selector: { kind: "whole" }, body: "Round the totals.", send: false });
    const film = join(dirname(app.hub), "files", "Film");
    const nodes = rows(app.hub, "node").filter((n) => !n.revoked);
    const node = (nodes.find((n) => n.name === "Studio server") ?? nodes[0])?.id;
    // Threads by title: the demo's own routines and helpers make threads of their own while the pictures are taken.
    const threads = () => rows(app.hub, "thread");
    const shot = async (scene, theme) => {
      await wait(600);
      const name = `${device}-${theme}-${scene}`;
      await app.shot(join(out, `${name}.png`));
      if (emit) {
        // A small copy for a handoff: WebP, desktop and tablet at 0.6, written beside the PNG.
        const scale = device === "phone" ? 1 : 0.6;
        const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 30, clip: { x: 0, y: 0, width, height, scale } });
        writeFileSync(join(out, `${name}.webp`), Buffer.from(g.data, "base64"));
      }
    };
    const briefShots = async (flow, theme, made) => {
      await step(`${flow} ${theme}: the brief, Not sent`, async () => {
        await app.until(`location.hash.endsWith('/new') && document.querySelector('.brc .brn')?.textContent === 'Not sent'`, 15_000);
      });
      await shot(`${flow}-brief-folded`, theme);
      await step(`${flow} ${theme}: opened`, async () => {
        await app.run(`document.querySelector('.brc .brt').click()`);
        await app.until(`document.querySelector('.brc .brt').getAttribute('aria-expanded') === 'true'`, 5_000);
      });
      await shot(`${flow}-brief-open`, theme);
      await step(`${flow} ${theme}: nothing made before Start`, async () => {
        const b = await app.run(`__pill.briefs.get()`);
        const fresh = threads().filter((t) => !made.has(t.id));
        if (fresh.some((t) => t.title === b.title)) throw new Error(`a thread "${b.title}" made before Start`);
        if (fresh.length) notes.push(`${device} ${theme} ${flow}: other threads made meanwhile (not this brief's): ${J(fresh.map((t) => t.title))}`);
        notes.push(`${device} ${theme} ${flow}: ${b.kind} · ${b.subject} · facts ${J(b.facts)} · carry ${J(b.deliverableCarry ?? null)}`);
      });
      // Left without Start: the brief goes, nothing is sent.
      await app.run(`document.querySelector('.brc [aria-label="Remove the brief"]')?.click()`);
    };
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

      // 1. Notice Focus → Start new thread (the notice's thread posted it; its own send is the file's tray).
      const START = `[...document.querySelectorAll('.akn-actions button')].find((b) => /^Start (new )?thread/.test(b.textContent.trim()))`;
      await app.run(`__pill.go({ project: ${J(world.project)}, screen: { kind: "needs", notice: ${J(world.notice)} } })`);
      await step(`notice ${theme}: Start thread`, async () => {
        await app.until(`${START}?.textContent.trim() === 'Start new thread'`, 30_000);
      });
      await shot("notice-focus", theme);
      const before = new Set(threads().map((t) => t.id));
      await step(`notice ${theme}: press`, () => app.run(`${START}.click()`));
      await briefShots("notice", theme, before);

      // 2. Files → the file Expanded (Full screen on a phone) → words typed → Start thread.
      const filesBefore = new Set(threads().map((t) => t.id));
      await app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${J(node)}, path: ${J(join(film, "Shot list.txt"))}${device === "phone" ? "" : ', view: "expanded"'} } })`);
      // The reader's More > Start thread (no Steer field to type words into first, #38561).
      const MORE = `document.querySelector('section.dlv[data-context=files] [aria-label="More"]')`;
      const SEND = `[...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent.trim() === 'Start thread')`;
      await step(`files ${theme}: the reader's Start thread`, async () => {
        await app.until(`!!${MORE}`, 30_000);
        await app.run(`${MORE}.click()`);
        await app.until(`!!${SEND}`, 10_000);
      });
      await shot("files-reader", theme);
      await step(`files ${theme}: press`, async () => {
        await app.run(`${SEND}.click()`);
      });
      await step(`files ${theme}: nothing left inert`, async () => {
        await app.until(`location.hash.endsWith('/new')`, 15_000);
        const inert = await app.run(`[...document.querySelectorAll('[inert]')].filter((e) => !e.closest('.dlv-park')).map((e) => e.tagName + '.' + e.className)`);
        if (inert.length) throw new Error(`inert: ${J(inert)}`);
        // Nothing typed to carry: the draft holds the brief alone, never sent.
      });
      await briefShots("files", theme, filesBefore);
      await app.run(`localStorage.removeItem('pill:draft:new:home')`);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(failed ? `${failed} step(s) failed` : "every step passed");
process.exit(failed ? 1 : 0);
