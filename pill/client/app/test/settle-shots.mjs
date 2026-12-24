// Pictures of settling and snoozing on a touch screen, for looking at by eye: a project's discussions, a row
// swiped open, Select with two picked and its bar, the Snoozed and Settled folds, and Needs you with a snoozed
// thread's ask. iPhone and iPad widths, Ink and Paper, touch emulated. Not a test: a step the build lacks is noted
// and its picture taken as the screen stands.
// CHROME=… node test/settle-shots.mjs <folder> [label]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]);
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "shots");
const label = process.argv[3] ?? "";
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const LIST = ".col section[aria-label=Discussions]";
/** Scrolls only the element's own scroller (the column, a screen) to it: the app's frame never moves. */
const reveal = (el, end = false) => `((el) => { if (!el) return; let s = el.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (!s) return; const r = el.getBoundingClientRect(), b = s.getBoundingClientRect(); if (${end} || r.bottom > b.bottom) s.scrollTop += r.bottom - b.bottom + 8; else if (r.top < b.top) s.scrollTop -= b.top - r.top + 8; })(${el})`;
const rowAt = (i) => `document.querySelectorAll(${J(`${LIST} li.trw`)})[${i}]`;

for (const [device, width, height] of [["iphone", 393, 852], ["ipad", 820, 1180], ["ipad-wide", 1180, 820]]) {
  const app = await openApp({ width, height });
  const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  const drag = async (el, dx, dy, from = "right") => {
    await app.run(reveal(el));
    await wait(150);
    const b = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const x = from === "right" ? b.x + b.w - 24 : b.x + 16;
    const y = b.y + b.h / 2;
    await touch("touchStart", x, y);
    for (let i = 1; i <= 10; i++) {
      await touch("touchMove", x + (dx * i) / 10, y + (dy * i) / 10);
      await wait(16);
    }
    await touch("touchEnd");
  };
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 200)}`);
    }
  };
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    const hubThreads = () => rows(app.hub, "thread").filter((t) => t.project === project);
    const fresh = async (mode, screen = { kind: "none" }) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
      await wait(700);
    };
    const shot = async (name, mode) => {
      await wait(450);
      await app.shot(join(out, `${[label, device, name, mode].filter(Boolean).join("-")}.png`));
    };
    for (const mode of ["ink", "paper"]) {
      await fresh(mode);
      await app.until(`document.querySelectorAll(${J(`${LIST} li.trw`)}).length >= 4`, 20_000);
      await shot("list", mode);

      await tryStep("swipe", async () => {
        // The list moves while its threads' turns run: swiped again until the row it holds stays open.
        for (let i = 0; i < 3 && (await app.run(`${rowAt(1)}?.dataset.sw ?? ''`)) !== "open"; i++) {
          await drag(rowAt(1), -150, 0);
          await wait(400);
        }
        notes.push(`${device} ${mode}: swiped row open: ${await app.run(`${rowAt(1)}.dataset.sw ?? 'no'`)}`);
      });
      await shot("swiped", mode);


      // One snoozed and one settled, then both folds opened.
      const ts = hubThreads().filter((t) => t.state !== "archived" && !(Number(t.snoozed_until ?? 0) > Date.now()));
      const names = await app.run(`[...document.querySelectorAll(${J(`${LIST} li.trw .row .one`)})].map((e) => e.textContent)`);
      const a = ts.find((t) => t.title === names[3]);
      const b = ts.find((t) => t.title === names[4]);
      if (a) cmd(app.hub, "thread.snooze", { thread: a.id, until: Date.now() + 86_400_000 });
      if (b) cmd(app.hub, "thread.archive", { thread: b.id });
      await wait(800);
      await tryStep("folds", async () => {
        for (const f of ["Snoozed", "Settled"]) await app.run(`document.querySelector('.col .tfl[aria-label=${f}] .fh[aria-expanded=false]')?.click()`);
        await app.run(reveal(`document.querySelector('.col .tfl[aria-label=Settled]')`, true));
      });
      await shot("folds", mode);

      // Needs you, with the first ask's thread snoozed.
      const ask = rows(app.hub, "ask").find((x) => x.state === "open" && !x.for_hive && !x.held && x.thread && hubThreads().some((t) => t.id === x.thread));
      if (ask) cmd(app.hub, "thread.snooze", { thread: ask.thread, until: Date.now() + 3_600_000 });
      await fresh(mode, { kind: "needs" });
      await tryStep("needs", async () => {
        await app.run(`for (const b of document.querySelectorAll('.gp h2 .fw[aria-expanded=false]')) b.click()`);
        await wait(300);
        await drag(`document.querySelector('.ng .al li')`, -150, 0);
      });
      await shot("needs", mode);

      if (a) cmd(app.hub, "thread.snooze", { thread: a.id });
      if (b) cmd(app.hub, "thread.unarchive", { thread: b.id });
      if (ask) cmd(app.hub, "thread.snooze", { thread: ask.thread });
      await wait(600);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, `${label || "shots"}-notes.txt`), notes.join("\n") + "\n");
console.log(notes.join("\n"));
