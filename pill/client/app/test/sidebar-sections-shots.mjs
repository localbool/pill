// Pictures of Settings → General's "Sidebar sections" (wave SB-WAIT-1) for looking at by eye (UI Quality Gate L3):
// the section with its switches at first (Working on, Waiting off, Snoozed shown) and turned; Home and Cobalt's
// sidebar with the folds at first, with Waiting on (closed, then open), and with Working off and Snoozed hidden. Desktop
// 1440x900, tablet 834x1194 and phone 390x844 (both touch, coarse pointer), Ink (dark) and Paper (light). Not a test:
// a step the build lacks is noted and its picture taken as the screen stands.
// CHROME=… node test/sidebar-sections-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "shots/sidebar-sections");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const reveal = (el) => `((el) => { if (!el) return false; let s = el.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (s) { const r = el.getBoundingClientRect(), b = s.getBoundingClientRect(); s.scrollTop += r.top - b.top - 24; } return true; })(${el})`;

/** Threads in each fold at Home and in Cobalt: ready, waiting on a wake set for it, snoozed and settled. */
function seed(hub) {
  const cobalt = rows(hub, "project").find((p) => p.name === "Cobalt")?.id;
  const id = (name, args) => made(cmd(hub, name, args));
  const later = Date.now() + 7 * 86_400_000;
  const make = (project, title) => id("thread.create", { ...(project ? { project } : {}), title, harness: "claude-code" });
  for (const project of [null, cobalt]) {
    const at = project ? "talk" : "errand";
    make(project, `Juniper ${at} ready`);
    for (const n of [1, 2]) {
      const waits = make(project, `Juniper ${at} waits ${n}`);
      cmd(hub, "wake.set", { target: { kind: "thread", thread: waits }, due_at: later });
    }
    const nap = make(project, `Juniper ${at} nap`);
    cmd(hub, "thread.snooze", { thread: nap, until: later });
    const done = make(project, `Juniper ${at} done`);
    cmd(hub, "thread.archive", { thread: done });
  }
  return { cobalt };
}

const FIRST = { show_waiting_section: false, hide_working_section: false, hide_snoozed_threads: false };
const WAITING = { ...FIRST, show_waiting_section: true };
const TURNED = { show_waiting_section: true, hide_working_section: true, hide_snoozed_threads: true };

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const app = await openApp({ width, height });
  const touch = device !== "desktop";
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 240)}`);
    }
  };
  try {
    const s = seed(app.hub);
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const prefs = (p) => app.run(`__pill.the().setMemberUiPrefs(${J(p)}).answer.then((a) => a.ok)`);
    const go = async (project, screen = { kind: "none" }) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
      await wait(800);
    };
    const folds = () => app.run(`[...document.querySelectorAll('.col section.tfl')].map((f) => f.getAttribute('aria-label') + ' ' + (f.querySelector('.rc')?.textContent ?? ''))`);
    const openFold = (name) => app.run(`document.querySelector('.col section.tfl[aria-label=${name}] .fh[aria-expanded=false]')?.click()`);
    const shot = async (scene, theme) => {
      await wait(500);
      await app.shot(join(out, `${device}-${theme}-${scene}.png`));
    };
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.the().until((s) => !!s.member)`);

      for (const [state, p] of [
        ["first", FIRST],
        ["turned", TURNED],
      ]) {
        await prefs(p);
        await go(null, { kind: "settings-page", area: "general" });
        await tryStep(`settings ${state}`, async () => {
          await app.until(`!!document.querySelector('section[aria-labelledby=us-ss] [role=switch]')`, 15_000);
          await app.run(reveal(`document.querySelector('section[aria-labelledby=us-ss]')`));
        });
        await shot(`1-settings-sidebar-sections-${state}`, theme);
      }

      for (const [where, project] of [
        ["home", null],
        ["project", s.cobalt],
      ]) {
        await prefs(FIRST);
        await go(project);
        await tryStep(`${where} first`, async () => {
          await app.until(`!!document.querySelector('.col section.tfl[aria-label=Snoozed]')`, 15_000);
          await app.run(reveal(`document.querySelector('.col section.tfl[aria-label=Snoozed]')`));
          notes.push(`${device} ${theme} ${where} first: ${J(await folds())}`);
        });
        await shot(`2-${where}-first`, theme);

        await prefs(WAITING);
        await tryStep(`${where} waiting closed`, async () => {
          await app.until(`!!document.querySelector('.col section.tfl[aria-label=Waiting]')`, 15_000);
          await app.run(reveal(`document.querySelector('.col section.tfl[aria-label=Waiting]')`));
          notes.push(`${device} ${theme} ${where} waiting: ${J(await folds())}`);
        });
        await shot(`3-${where}-waiting-closed`, theme);
        await tryStep(`${where} waiting open`, async () => {
          await openFold("Waiting");
          await app.until(`document.querySelectorAll('.col section.tfl[aria-label=Waiting] li.trw').length >= 2`, 10_000);
          await app.run(reveal(`document.querySelector('.col section.tfl[aria-label=Waiting]')`));
        });
        await shot(`4-${where}-waiting-open`, theme);

        await prefs(TURNED);
        await tryStep(`${where} turned`, async () => {
          await app.until(`!document.querySelector('.col section.tfl[aria-label=Snoozed]')`, 15_000);
          notes.push(`${device} ${theme} ${where} turned: ${J(await folds())}`);
        });
        await shot(`5-${where}-working-off-snoozed-hidden`, theme);
      }
      await prefs(FIRST);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
