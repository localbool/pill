#!/usr/bin/env node
// Send from the end and the sidebar's "Show N more" kept in place (itm_01MA9NXXH02TTXHA9HBCRK5KKN; UI Quality Gate, layer 3):
// a thread just after a message sent from its end (the message on screen above the composer, Jump to latest not
// offered), and a project's discussions scrolled low in the column before and after "Show N more" is pressed (the rows at
// the top of the column where they were). Desktop (1440x900, mouse), Tablet (834x1194) and Phone (390x844) under a
// finger, each in Ink and Paper.
//
//   CHROME=/path/to/chrome node test/scroll-send-sidebar-shots.mjs --out /tmp/qa-scroll

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const OUT = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "/tmp/qa-scroll";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false, modes: ["ink", "paper"] },
  { name: "tablet", width: 834, height: 1194, finger: true, modes: ["ink", "paper"] },
  { name: "phone", width: 390, height: 844, finger: true, modes: ["ink", "paper"] },
];
const MSGS = `document.querySelector('.th .msgs')`;
const COL = `document.querySelector('.app .col')`;

const app = await openApp({ quiet: true, threads: 130, width: 1440, height: 900 });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { shots: [], checks: [] };
try {
  const project = app.world.projects[0];
  // Outcomes past a page above the discussions (as sidebar-scroll.test.mjs seeds them): the column scrolls at every size,
  // so "Show N more" is pressed with the column scrolled, never at its top.
  for (let i = 0; i < 24; i++) cmd(app.hub, "outcome.create", { project, title: `Scroll-kept outcome ${i + 1}` });
  // A thread long enough to scroll, at rest.
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Send from the end", harness: "claude-code" }).answer`);
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  cmd(app.hub, "thread.send", { thread: id, text: "show me a long stream 600" });
  await app.until(`(() => { const s = ${MSGS}; return !!s && s.scrollHeight > s.clientHeight + 2500; })()`, 120_000);
  cmd(app.hub, "thread.interrupt", { thread: id });
  const rest = async () => {
    for (let i = 0; i < 300; i++) {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      if (t && t.state !== "running" && !t.turn) return;
      if (i % 50 === 49) cmd(app.hub, "thread.interrupt", { thread: id });
      await sleep(200);
    }
  };
  await rest();

  let touched = false;
  const shot = async (file, what) => {
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, file), Buffer.from(g.data, "base64"));
    manifest.shots.push({ file, what });
  };
  const tap = async (f, expr) => {
    const p = await app.run(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (f.finger) {
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
  };
  for (const f of FRAMES) {
    for (const mode of f.modes) {
      if (!f.finger && touched) {
        await app.renew();
        touched = false;
      }
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
      if (f.finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        touched = true;
      }
      await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);

      // The thread, at its end; a message sent from there.
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`!!${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
      await sleep(600);
      const mark = `Sent from the end (${f.name}, ${mode})`;
      await app.run(`(() => { const m = document.querySelector('.th #msg'); m.focus(); m.__api?.focus(); return true; })()`);
      await app.send("Input.insertText", { text: mark });
      await app.until(`document.querySelector('.th #msg').textContent.includes(${J(mark)})`, 5_000);
      await tap(f, `document.querySelector('.th .sendc .snd')`);
      await app.until(`[...${MSGS}.querySelectorAll(':scope > [data-k]')].some((a) => a.textContent.includes(${J(mark)}))`, 15_000);
      await sleep(1_200);
      const seen = await app.run(`(() => { const s = ${MSGS}, b = s.getBoundingClientRect(); const me = [...s.querySelectorAll(':scope > [data-k]')].filter((a) => a.textContent.includes(${J(mark)})).pop(); const r = me.getBoundingClientRect(); return { inView: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, gap: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), jump: !!document.querySelector('.th .desk-dn') }; })()`);
      manifest.checks.push({ shot: `thread-sent-${f.name}-${mode}.png`, ...seen });
      await shot(`thread-sent-${f.name}-${mode}.png`, `${f.name} ${mode}: a message sent from the end of the thread`);
      cmd(app.hub, "thread.interrupt", { thread: id });
      await rest();

      // The project's discussions: "Show N more" low in the column, before and after it is pressed.
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      // Show N more and Show less are one button (`data-more-toggle` expand / collapse).
      const ALL = `document.querySelector('.col section[aria-label=Discussions] .row.sb-more[data-more-toggle]')`;
      await app.until(`!!(${ALL}) && ${COL}.clientHeight > 0`, 30_000);
      // Folded again if an earlier frame left it open.
      if (await app.run(`(${ALL}).dataset.moreToggle === 'collapse'`)) await app.run(`((${ALL}).click(), true)`);
      await app.until(`(${ALL}).dataset.moreToggle === 'expand'`, 10_000);
      await app.run(`(() => { const c = ${COL}, b = (${ALL}).getBoundingClientRect(), r = c.getBoundingClientRect(); c.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); c.scrollTop = Math.max(0, Math.round(c.scrollTop + b.top - r.top - r.height * 0.7)); return c.scrollTop; })()`);
      await sleep(700);
      const before = await app.run(`({ top: ${COL}.scrollTop })`);
      // A pair taken unscrolled shows nothing of the column kept in place.
      if (!(before.top > 0)) throw new Error(`${f.name} ${mode}: the column is not scrolled before "Show N more" (${before.top})`);
      await shot(`sidebar-before-all-${f.name}-${mode}.png`, `${f.name} ${mode}: discussions scrolled, "Show N more" low in the column`);
      await tap(f, ALL);
      await app.until(`(${ALL}).dataset.moreToggle === 'collapse'`, 10_000);
      await sleep(900);
      const after = await app.run(`({ top: ${COL}.scrollTop })`);
      manifest.checks.push({ shot: `sidebar-after-all-${f.name}-${mode}.png`, before: before.top, after: after.top, kept: Math.abs(before.top - after.top) <= 1 });
      await shot(`sidebar-after-all-${f.name}-${mode}.png`, `${f.name} ${mode}: just after "Show N more": the rows at the top where they were`);
    }
  }
} finally {
  writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
  console.log(J(manifest, null, 2));
  await app.close();
}
