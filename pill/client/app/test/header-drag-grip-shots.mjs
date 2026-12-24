// Pictures for the Layer 3 visual audit of board waves/active #25809 (itm_01MA4JT0G3RY2E4HEM392EZP5Y): the page
// headers with the title's drag grip (`.dgr`) gone. A thread's header (a short title under the pointer, a long title
// wrapped, its title being renamed), an outcome's header (`.mh.omh` wide, `.pgh.wrh` on a phone) and the same outcome
// with a task open beside it (the task's own `.ih` head wide, the narrow task header, the phone's task screen). At a
// computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper
// (light). An iPad with a trackpad too (834x1194, Blink's settings: its first pointer a finger, hover:none and
// pointer:coarse, yet any-hover:hover, where the grip used to show), the pointer over the thread's title. Each picture's page is read for a grip anywhere, sideways overflow, and (an outcome's wide head) its
// controls on the title's first line, in order, clear of the title: anything found is noted in notes.json and the
// script exits 1. Beside each PNG, a compact WebP of the same frame (`webp/`). `SHOTS_DEVICES=desktop,phone` takes
// only those.
// CHROME=… node test/header-drag-grip-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "header-drag-grip-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => {
  const r = JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  if (r.ok === false || r.error) throw new Error(`${name}: ${J(r).slice(0, 300)}`);
  return r;
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
  { name: "tablet-trackpad", width: 834, height: 1194, finger: false, trackpad: true, only: ["thread-short", "thread-long"] },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

const SHORT = "Header grip check";
const LONG = "A very long thread title that keeps going well past the header's width so that it has to wrap onto further lines";
const OUTCOME = "Ship the header without its drag grip so the title and its controls read cleanly\nSecond line of the outcome's title";
const TASK = "Check every page header at desktop, tablet and phone widths once the grip has gone from beside the title";

/** Grips anywhere, and sideways overflow of the page. */
const FOUND = `(() => { const bad = []; const g = document.querySelectorAll('.dgr').length; if (g) bad.push(g + ' .dgr grip(s)'); const d = document.documentElement; if (d.scrollWidth > innerWidth + 1) bad.push('page ' + d.scrollWidth + '>' + innerWidth); return bad; })()`;
/** An outcome's wide head: each control on the title's first line, left to right in order, none over the title. */
const OMH = `(() => { const h = document.querySelector('.main .mh.omh'); if (!h || !h.checkVisibility()) return null; const bad = []; const t = h.querySelector(':scope>h1.tt').getBoundingClientRect(); let last = t.right; for (const sel of ['.srch', '.omc', '.omb', '.sy-st']) { for (const e of h.querySelectorAll(':scope>' + sel)) { if (!e.checkVisibility()) continue; const r = e.getBoundingClientRect(); if (!r.width) continue; if (sel === '.srch' && r.top > t.top + 40) continue; if (r.top > t.top + 8) bad.push(sel + ' below the first line (' + Math.round(r.top - t.top) + ')'); if (r.left < last - 1) bad.push(sel + ' overlaps what comes before it (' + Math.round(r.left) + '<' + Math.round(last) + ')'); last = r.right; } } if (last > h.getBoundingClientRect().right + 1) bad.push('controls past the head'); return bad; })()`;
const POINTER = `['(hover: none)', '(pointer: coarse)', '(any-hover: hover)', '(any-hover: none)'].filter((q) => matchMedia(q).matches)`;
const centreOf = (sel) => `(() => { const r = document.querySelector(${J(sel)})?.getBoundingClientRect(); return r ? [r.left + Math.min(r.width / 2, 80), r.top + r.height / 2] : null; })()`;

for (const d of DEVICES) {
  // Headless Chrome takes its pointers from Blink's settings (browser.mjs's HOVER_FLAGS), not from media emulation:
  // the trackpad's iPad answers a finger first (hover 1, coarse 2) with a pointer that hovers beside it (any-hover 2,
  // coarse 2|fine 4).
  const app = d.trackpad
    ? await openApp({ width: d.width, height: d.height, chrome: ["--blink-settings=primaryHoverType=1,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=6"] })
    : await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    const lean = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
    const project = lean.project;
    const short = cmd(app.hub, "thread.create", { title: SHORT, harness: "claude-code" }).result.output.row.id;
    const long = cmd(app.hub, "thread.create", { title: LONG, harness: "claude-code" }).result.output.row.id;
    cmd(app.hub, "outcome.create", { project, title: OUTCOME });
    const outcome = rows(app.hub, "outcome").find((o) => o.title === OUTCOME).id;
    const task = cmd(app.hub, "item.file", { project, outcome, title: TASK, closes_on: { kind: "manual" } }).result.output.item;

    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const SCENES = [
      { key: "thread-short", project: null, screen: { kind: "thread", id: short }, ready: `document.querySelector('#th-title')?.textContent === ${J(SHORT)}`, hover: "#th-title>.th-title-btn" },
      { key: "thread-long", project: null, screen: { kind: "thread", id: long }, ready: `document.querySelector('#th-title')?.textContent === ${J(LONG)}`, hover: "#th-title>.th-title-btn" },
      { key: "thread-rename", project: null, screen: { kind: "thread", id: short }, ready: `document.querySelector('#th-title')?.textContent === ${J(SHORT)}`, rename: true },
      { key: "outcome", project, screen: { kind: "outcome", id: outcome }, ready: `!!document.querySelector('.s10e :is(.mh.omh,.pgh.wrh)>h1.tt')`, hover: ".s10e :is(.mh.omh,.pgh.wrh)>h1.tt" },
      { key: "outcome-task", project, screen: { kind: "outcome", id: outcome, item: task }, ready: `!!document.querySelector('.main.s10e.tko>.mh.omh h1.tt .tb, .main.s10e .pgh.wrh>.who.wr>h1') && !!document.querySelector('.main.s10e .itm')`, hover: ".s10e :is(.ih>.itt,.mh.omh>h1.tt,.pgh.wrh h1)" },
    ];
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      for (const s of SCENES.filter((x) => !d.only || d.only.includes(x.key))) {
        const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${s.key}.png`;
        try {
          await app.run(`(__pill.go({ project: ${J(s.project)}, screen: ${J(s.screen)} }), true)`);
          await app.until(s.ready, 20_000);
          await wait(600);
          if (s.rename) {
            await app.run(`(document.querySelector('#th-title>.th-title-btn').click(), true)`);
            await app.until(`!!document.querySelector('#th-title>.th-title-in')`, 5_000);
          }
          // A mouse over the title, where the grip used to show (a finger has none to hover).
          if (s.hover && !d.finger) {
            const at = await app.run(centreOf(s.hover));
            if (at) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] });
          }
          await wait(400);
          await app.shot(join(out, file));
          const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
          writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
          const found = [...(await app.run(FOUND)), ...((await app.run(OMH)) ?? [])];
          if (s.rename) await app.run(`(document.activeElement?.blur(), true)`);
          const pointer = await app.run(POINTER);
          if (d.trackpad && J(pointer) !== J(["(hover: none)", "(pointer: coarse)", "(any-hover: hover)"])) found.push(`not an iPad with a trackpad: ${J(pointer)}`);
          screens.push({ file, hash: await app.run("location.hash"), pointer, found });
          if (found.length) notes.push(`${file}: ${found.join("; ")}`);
        } catch (e) {
          notes.push(`${file}: ${String(e?.message ?? e).slice(0, 240)}`);
          await app.shot(join(out, file)).catch(() => {});
        }
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), JSON.stringify({ notes, screens }, null, 2));
console.log(JSON.stringify({ notes, screens }, null, 2));
process.exit(notes.length ? 1 : 0);
